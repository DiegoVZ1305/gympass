import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';
import { pairReplica } from '../server/replication.ts';

function limpiar(root: string) {
  const hijo = relative(tmpdir(), root);
  assert.ok(hijo.startsWith('gympass-staff-') && !hijo.includes(sep));
  rmSync(root, { recursive: true, force: true });
}

/**
 * En la nube el personal vive en `platform_users` y `gym_memberships`, pero las copias leen la
 * tabla `members` del gimnasio. Hasta 5.9.4 esa tabla solo recibia la cuenta que habia vinculado
 * el equipo, asi que un gimnasio con dos personas mostraba una sola en el escritorio y en el movil.
 */
async function montar(t: any, kind: 'desktop' | 'mobile' = 'desktop') {
  const root = mkdtempSync(join(tmpdir(), 'gympass-staff-'));
  const app = await startPlatform({ dataDirectory: root, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    limpiar(root);
  });
  const owner = await app.store.bootstrap({ name: 'Owner', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Prueba', slug: 'prueba' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  // Dos personas en el personal, como el gimnasio de prueba.
  await app.store.createMember(owner, gym.id, {
    name: 'Ana Admin',
    email: 'ana@example.test',
    password: 'Prueba123456',
    role: 'admin',
  });
  await app.store.createMember(owner, gym.id, {
    name: 'Beto Cajero',
    email: 'beto@example.test',
    password: 'Prueba123456',
    role: 'operator',
  });
  const login = await app.store.login({ email: 'ana@example.test', password: 'Prueba123456' });
  const auth = app.store.authorizeSync(login.token, gym.id);
  const pair = await app.tenants.withTenant(gym, async (ctx) =>
    pairReplica(ctx, auth, { name: kind === 'desktop' ? 'Windows' : 'Teléfono', kind }, app.store.linkedCredentialRevision(auth.user.id)),
  );
  const cabeceras = {
    Authorization: 'Bearer ' + pair.token,
    'X-GymPASS-Session-Plans': '1',
    'X-GymPASS-Renewal-Contacts': '1',
    'X-GymPASS-Product-Costs': '1',
    'X-Requested-With': 'GymPASS',
  };
  const copia = async () =>
    (await fetch(app.url + `/api/gyms/${gym.id}/sync/snapshot`, { headers: cabeceras })).json();
  return { app, gym, pair, cabeceras, copia, owner };
}

for (const kind of ['desktop', 'mobile'] as const) {
  test(`la copia ${kind} recibe todo el personal del gimnasio, no solo quien la vinculó`, async (t) => {
    const f = await montar(t, kind);
    const snapshot = await f.copia();
    const members = snapshot.tables.find((table: any) => table.name === 'members');
    assert.ok(members, 'la copia debe incluir la tabla de personal');
    const correos = members.rows.map((row: any) => row.email).sort();
    assert.deepEqual(correos, ['ana@example.test', 'beto@example.test']);
    for (const row of members.rows) {
      assert.ok(String(row.password_hash).includes(':'), 'el personal viaja con su contraseña para poder entrar sin Internet');
      assert.equal(Number(row.active), 1);
    }
    assert.equal(members.rows.find((row: any) => row.email === 'beto@example.test').role, 'operator');
  });
}

test('el personal nuevo invalida la copia para que el equipo lo descargue', async (t) => {
  const f = await montar(t);
  const primera = await f.copia();
  await f.app.store.createMember(f.owner, f.gym.id, { name: 'Caro Consulta', email: 'caro@example.test', password: 'Prueba123456', role: 'viewer' });
  const segunda = await f.copia();
  assert.notEqual(segunda.revision, primera.revision, 'la revisión debe cambiar al cambiar el personal');
  const members = segunda.tables.find((table: any) => table.name === 'members');
  assert.equal(members.rows.length, 3);
});

test('el alta de personal desde el teléfono se registra en la plataforma', async (t) => {
  const f = await montar(t, 'mobile');
  const alta = await fetch(f.app.url + `/api/gyms/${f.gym.id}/sync/staff`, {
    method: 'POST',
    headers: { ...f.cabeceras, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'dani@example.test', name: 'Dani Recepción', role: 'operator', password: 'Prueba123456' }),
  });
  assert.equal(alta.status, 200, await alta.text());
  // Queda en la plataforma, que es la dueña de las identidades, y puede iniciar sesión.
  const staff = f.app.store.gymStaff(f.gym.id).map((p) => p.email).sort();
  assert.deepEqual(staff, ['ana@example.test', 'beto@example.test', 'dani@example.test']);
  const login = await f.app.store.login({ email: 'dani@example.test', password: 'Prueba123456' });
  assert.ok(login.token, 'el personal creado desde el teléfono debe poder entrar');
  // Y baja en la copia siguiente.
  const members = (await f.copia()).tables.find((table: any) => table.name === 'members');
  assert.equal(members.rows.length, 3);
});

test('una copia no puede dar de alta personal con un correo que ya existe', async (t) => {
  const f = await montar(t, 'mobile');
  const alta = await fetch(f.app.url + `/api/gyms/${f.gym.id}/sync/staff`, {
    method: 'POST',
    headers: { ...f.cabeceras, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.test', name: 'Suplantado', role: 'admin', password: 'Prueba123456' }),
  });
  assert.equal(alta.status, 409);
  assert.match((await alta.json()).error, /plataforma|cuenta/i);
});

test('instalar la copia con el personal nuevo no rompe por las sesiones abiertas', async (t) => {
  const f = await montar(t);
  const snapshot = await f.copia();
  const members = snapshot.tables.find((table: any) => table.name === 'members');
  // Se reproduce lo que hace la copia: borrar el personal y volver a escribirlo, con una sesión
  // abierta de alguien que ya no figura (un superadministrador que vinculó el equipo).
  await f.app.tenants.withTenant(f.gym, async (ctx) => {
    const raw = ctx.db.raw;
    raw.exec("INSERT OR REPLACE INTO members(email,user_id,name,role,active,password_hash) VALUES('super@example.test','super-id','Super','admin',1,'x:y')");
    raw.exec("INSERT OR REPLACE INTO sessions(hash,user_id,expires) VALUES('h-super','super-id'," + (Date.now() + 86400000) + ')');
    raw.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON');
    try {
      raw.exec('DELETE FROM members');
      for (const row of members.rows)
        raw
          .prepare('INSERT INTO members(email,user_id,name,role,active,password_hash) VALUES(?,?,?,?,?,?)')
          .run(row.email, row.user_id, row.name, row.role, row.active, row.password_hash);
      raw.exec('DELETE FROM sessions WHERE user_id NOT IN(SELECT user_id FROM members)');
      raw.exec('COMMIT');
    } catch (error) {
      raw.exec('ROLLBACK');
      throw error;
    }
    const cuenta = (sql: string) => Number((raw.prepare(sql).get() as { n: number }).n);
    assert.equal(cuenta("SELECT COUNT(*) n FROM sessions WHERE user_id='super-id'"), 0);
    assert.equal(cuenta('SELECT COUNT(*) n FROM members'), 2);
  });
});
