import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';

/** Cuentas centrales, sesiones abiertas, resumen y salud: el control que faltaba en el panel. */
async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-control-'));
  const app = await startPlatform({ dataDirectory: directory, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-control-') && !child.includes(sep));
    rmSync(directory, { recursive: true, force: true });
  });
  const owner = await app.store.bootstrap({ name: 'Dueña', email: 'owner@example.test', password: 'Prueba123456' });
  const superadmin = await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Centro', slug: 'centro' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  await app.store.createMember(owner, gym.id, {
    name: 'Admin',
    email: 'admin@example.test',
    password: 'Prueba123456',
    role: 'admin',
  });
  const admin = await app.store.login({ email: 'admin@example.test', password: 'Prueba123456' });
  const call = (path: string, init: RequestInit = {}, token = superadmin.token) =>
    fetch(app.url + path, {
      ...init,
      headers: {
        'X-Requested-With': 'GymPASS',
        'Content-Type': 'application/json',
        Cookie: 'gympass_platform=' + token,
        ...(init.headers || {}),
      },
    });
  const send = (path: string, method: string, body?: unknown, token = superadmin.token) =>
    call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, token);
  return { app, owner, gym, call, send, superadmin, admin };
}

test('las cuentas centrales se crean, se desactivan y nunca dejan la plataforma sin superadministrador', async (t) => {
  const { call, send, owner } = await fixture(t);

  const inicial = await (await call('/api/platform/accounts')).json();
  assert.deepEqual(
    inicial.accounts.map((account: any) => [account.email, account.global_role, account.gyms.length]),
    [
      ['admin@example.test', 'user', 1],
      ['owner@example.test', 'superadmin', 0],
    ],
  );
  // La cuenta del gimnasio aparece con el gimnasio al que entra: antes no salía en ninguna lista.
  assert.deepEqual(inicial.accounts[0].gyms[0].role, 'admin');

  const creada = await send('/api/platform/accounts', 'POST', {
    name: 'Segunda',
    email: 'Segunda@Example.test',
    password: 'Prueba123456',
    superadmin: true,
  });
  assert.equal(creada.status, 201);
  const segunda = (await creada.json()).account;
  assert.equal(segunda.email, 'segunda@example.test');
  assert.equal(segunda.global_role, 'superadmin');

  const repetida = await send('/api/platform/accounts', 'POST', {
    name: 'Otra',
    email: 'segunda@example.test',
    password: 'Prueba123456',
  });
  assert.equal(repetida.status, 409);

  // Nadie se desactiva a sí mismo: dejaría el panel sin nadie dentro.
  assert.equal((await send('/api/platform/accounts/' + owner.id, 'PATCH', { active: false })).status, 409);

  // Con dos superadministradores se puede degradar al otro; con uno solo, no.
  assert.equal((await send('/api/platform/accounts/' + segunda.id, 'PATCH', { superadmin: false })).status, 200);
  assert.equal((await send('/api/platform/accounts/' + owner.id, 'PATCH', { superadmin: false })).status, 409);
});

test('desactivar una cuenta cierra su sesión y cambiar su contraseña deja fuera a las demás', async (t) => {
  const { call, send, admin, app, gym } = await fixture(t);

  const abiertas = await (await call('/api/platform/sessions')).json();
  assert.equal(abiertas.sessions.length, 2);
  assert.equal(abiertas.sessions.filter((session: any) => session.current).length, 1);

  const cuentas = await (await call('/api/platform/accounts')).json();
  const adminAccount = cuentas.accounts.find((account: any) => account.email === 'admin@example.test');
  assert.equal(adminAccount.open_sessions, 1);

  // `status` nunca responde 401: dice quién hay dentro, y con la sesión cerrada no hay nadie.
  const dentro = async (token: string) => (await (await call('/api/platform/status', {}, token)).json()).user !== null;
  assert.equal(await dentro(admin.token), true);

  assert.equal((await send('/api/platform/accounts/' + adminAccount.id, 'PATCH', { active: false })).status, 200);
  assert.equal(await dentro(admin.token), false);

  await send('/api/platform/accounts/' + adminAccount.id, 'PATCH', { active: true });
  const vuelta = await app.store.login({ email: 'admin@example.test', password: 'Prueba123456' });
  assert.equal(await dentro(vuelta.token), true);
  await send('/api/platform/accounts/' + adminAccount.id + '/password', 'POST', { password: 'Nueva12345678' });
  assert.equal(await dentro(vuelta.token), false);
  assert.ok(gym.id);
});

test('una sesión abierta se cierra desde el panel, menos la propia', async (t) => {
  const { call, send, admin } = await fixture(t);

  const antes = await (await call('/api/platform/sessions')).json();
  const propia = antes.sessions.find((session: any) => session.current);
  const ajena = antes.sessions.find((session: any) => !session.current);
  assert.equal(ajena.user_email, 'admin@example.test');

  assert.equal((await send('/api/platform/sessions/' + propia.id, 'DELETE')).status, 409);
  assert.equal((await send('/api/platform/sessions/' + ajena.id, 'DELETE')).status, 200);
  assert.equal((await (await call('/api/platform/status', {}, admin.token)).json()).user, null);
  // Cerrarla dos veces no es un error nuevo: ya no está abierta.
  assert.equal((await send('/api/platform/sessions/' + ajena.id, 'DELETE')).status, 404);

  const despues = await (await call('/api/platform/sessions')).json();
  assert.equal(despues.sessions.length, 1);
});

test('el resumen reúne lo que estaba repartido y marca el gimnasio sin accesos', async (t) => {
  const { call, app, gym } = await fixture(t);

  const resumen = await (await call('/api/platform/overview')).json();
  assert.equal(resumen.gyms.total, 1);
  assert.equal(resumen.gyms.active, 1);
  assert.equal(resumen.gyms.terms_pending, 1);
  assert.equal(resumen.members.total, 0);
  assert.equal(resumen.central.superadmins, 1);
  assert.equal(resumen.central.sessions, 2);
  assert.equal(resumen.sounds.voices, 0);
  assert.deepEqual(resumen.installers, { android: null, windows: null });
  // Un gimnasio recién creado todavía no registró un acceso: eso es justo lo que hay que ver.
  assert.deepEqual(
    resumen.activity.quiet.map((entry: any) => [entry.name, entry.last_access]),
    [['Centro', null]],
  );

  await app.tenants.withTenant(gym, async (ctx) => {
    ctx.db.raw
      .prepare(
        'INSERT INTO people(id,name,document,kind,status,created_at) VALUES(?,?,?,?,?,?)',
      )
      .run('p1', 'Socia', 'doc-1', 'member', 'active', Date.now());
  });
  const conSocia = await (await call('/api/platform/overview')).json();
  assert.equal(conSocia.members.total, 1);
});

test('la salud del servidor informa disco, memoria y el tamaño de cada base', async (t) => {
  const { call } = await fixture(t);

  const salud = await (await call('/api/platform/health-report')).json();
  assert.ok(salud.disk.total_bytes > 0);
  assert.ok(salud.disk.free_bytes > 0);
  assert.ok(salud.memory_bytes.resident > 0);
  assert.ok(salud.uptime_seconds >= 0);
  assert.equal(typeof salud.node, 'string');
  assert.ok(salud.storage.platform_db_bytes > 0);
  assert.deepEqual(
    salud.databases.map((database: any) => database.name),
    ['Centro'],
  );
  assert.ok(salud.databases[0].bytes > 0);
});

test('una copia se crea, se lista y se borra desde el panel, también en un gimnasio archivado', async (t) => {
  const { call, send, gym } = await fixture(t);
  const copias = '/api/platform/gyms/' + gym.id + '/backups';

  const creada = await send(copias, 'POST');
  assert.equal(creada.status, 201);
  const copia = await creada.json();
  assert.match(copia.id, /^gympass-\d{13}-[a-f\d-]{36}$/);
  assert.deepEqual(
    (await (await call(copias)).json()).copies.map((entry: any) => entry.id),
    [copia.id],
  );

  // Archivado se siguen pudiendo borrar copias: es justo donde el disco se queda ocupado sin uso.
  await send('/api/platform/gyms/' + gym.id, 'PATCH', { archived: true });
  assert.equal((await send(copias + '/' + copia.id, 'DELETE')).status, 200);
  assert.deepEqual((await (await call(copias)).json()).copies, []);
  // Pero no restaurar ni importar, que sí tocan los datos vivos.
  assert.equal((await send(copias + '/' + copia.id + '/restore', 'POST', { confirm: 'RESTAURAR' })).status, 409);

  assert.equal((await send(copias + '/' + copia.id, 'DELETE')).status, 404);
  assert.equal((await send(copias + '/no-es-un-respaldo', 'DELETE')).status, 400);
});

test('el registro de actividad se filtra por gimnasio, cuenta, tipo y fechas', async (t) => {
  const { call, send, gym, owner } = await fixture(t);
  await send('/api/platform/gyms/' + gym.id + '/backups', 'POST');

  const todo = await (await call('/api/platform/audit')).json();
  assert.ok(todo.audit.length >= 3);
  assert.ok(todo.groups.includes('backup') && todo.groups.includes('gym'));

  const soloCopias = await (await call('/api/platform/audit?group=backup')).json();
  assert.deepEqual([...new Set(soloCopias.audit.map((entry: any) => entry.action))], ['backup.created']);

  const porGimnasio = await (await call('/api/platform/audit?gym_id=' + gym.id)).json();
  assert.ok(porGimnasio.audit.length && porGimnasio.audit.every((entry: any) => entry.gym_id === gym.id));

  // El admin del gimnasio tambien entro al crearse la sesion: por cuenta se ve menos que el total.
  const porCuenta = await (await call('/api/platform/audit?user_id=' + owner.id)).json();
  assert.ok(porCuenta.audit.length && porCuenta.audit.length < todo.audit.length);
  assert.ok(porCuenta.audit.every((entry: any) => entry.user_id === owner.id));

  // Un rango que termina ayer no puede contener nada de hoy.
  const ayer = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  assert.deepEqual((await (await call('/api/platform/audit?to=' + ayer)).json()).audit, []);
  assert.ok((await (await call('/api/platform/audit?from=' + ayer)).json()).audit.length > 0);
  assert.equal((await (await call('/api/platform/audit?limit=1')).json()).audit.length, 1);
});

test('el control central es solo del superadministrador', async (t) => {
  const { call, send, admin } = await fixture(t);
  for (const path of ['/api/platform/accounts', '/api/platform/sessions', '/api/platform/overview', '/api/platform/health-report', '/api/platform/audit'])
    assert.equal((await call(path, {}, admin.token)).status, 403, path);
  assert.equal(
    (await send('/api/platform/accounts', 'POST', { name: 'X', email: 'x@example.test', password: 'Prueba123456' }, admin.token)).status,
    403,
  );
});
