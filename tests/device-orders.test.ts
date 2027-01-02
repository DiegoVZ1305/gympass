import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPlatform } from '../server/platform.ts';
import { pairReplica } from '../server/replication.ts';
import { ReplicaClient } from '../server/replica-client.ts';
import { SqliteDatabase } from '../server/database.ts';
import { Backups } from '../server/backups.ts';

/**
 * El superadministrador decide desde su panel qué equipo trabaja en local independiente. El equipo
 * recoge la orden con su propia vinculación: aquí se recorre con una copia de escritorio de verdad.
 */
async function montar(t: any) {
  process.env.GYMPASS_SYNC_TEST = '1';
  const root = mkdtempSync(join(tmpdir(), 'gympass-orders-'));
  const app = await startPlatform({ dataDirectory: join(root, 'cloud'), port: 0, allowHttp: true });
  const open: { replica: ReplicaClient; db: SqliteDatabase }[] = [];
  const close = async (copy: { replica: ReplicaClient; db: SqliteDatabase }) => {
    open.splice(open.indexOf(copy), 1);
    await copy.replica.stop();
    copy.db.close();
  };
  t.after(async () => {
    for (const copy of [...open]) await close(copy);
    await app.close();
    delete process.env.GYMPASS_SYNC_DISABLED;
    rmSync(root, { recursive: true, force: true });
  });
  const owner = await app.store.bootstrap({ name: 'Dueño', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Prueba', slug: 'prueba' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  await app.store.createMember(owner, gym.id, { name: 'Ana', email: 'ana@example.test', password: 'Prueba123456', role: 'admin' });
  const sesion = await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const ana = await app.store.login({ email: 'ana@example.test', password: 'Prueba123456' });
  const api = async (path: string, method = 'GET', body?: unknown, token = sesion.token) => {
    const response = await fetch(app.url + '/api/platform/gyms/' + gym.id + path, {
      method,
      headers: { Cookie: 'gympass_platform=' + token, 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS', Origin: app.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  /** La misma carpeta abierta en un modo u otro, como hace GymPASS de escritorio al reiniciarse. */
  const abrir = (name: string, mode: 'server' | 'isolated' = 'server') => {
    const folder = join(root, name);
    mkdirSync(folder, { recursive: true });
    if (mode === 'isolated') process.env.GYMPASS_SYNC_DISABLED = '1';
    else delete process.env.GYMPASS_SYNC_DISABLED;
    const file = join(folder, 'gympass.sqlite');
    const db = new SqliteDatabase(file);
    const replica = new ReplicaClient(db, folder, new Backups(db.raw, file, join(folder, 'backups')), () => {});
    delete process.env.GYMPASS_SYNC_DISABLED;
    const copy = { replica, db, modes: [] as string[], close: () => close(copy) };
    replica.onWorkMode = (value) => copy.modes.push(value);
    open.push(copy);
    return copy;
  };
  const vincular = async (name: string) => {
    const copy = abrir(name);
    await copy.replica.link({ server: app.url, email: 'ana@example.test', password: 'Prueba123456', name });
    return copy;
  };
  const vencerAviso = (copy: { replica: ReplicaClient }) => {
    (copy.replica as any).work.applies_at = Date.now() - 1;
  };
  const equipo = async (name: string) => (await api('/devices')).data.devices.find((device: any) => device.name === name);
  return { app, gym, owner, ana, api, abrir, vincular, vencerAviso, equipo };
}

test('la orden del panel aísla el equipo y lo devuelve sin escribir ninguna clave en él', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  await pc.replica.checkWork();
  let device = await f.equipo('Mostrador');
  assert.equal(device.supported, true, 'el equipo ya preguntó por sus órdenes');
  assert.equal(device.isolated, false);

  assert.equal((await f.api('/devices/' + device.id + '/order', 'POST', { mode: 'isolated' })).status, 201);
  await pc.replica.checkWork();
  assert.deepEqual(pc.modes, [], 'primero avisa en pantalla');
  assert.equal(pc.replica.status().work_order?.mode, 'isolated');
  assert.ok(pc.replica.status().work_order!.applies_at! > Date.now() + 50000);
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null, 'el gimnasio no se cierra mientras dura el aviso');
  f.vencerAviso(pc);
  await pc.replica.checkWork();
  assert.deepEqual(pc.modes, ['isolated']);
  assert.equal(f.app.store.gymLocalLock(f.gym.id)?.device_id, device.id);
  assert.throws(() => f.app.store.authorizeSync(f.ana.token, f.gym.id), (error: any) => error.status === 423);
  await pc.close();

  // Más de una semana aislado: la copia base ya venció en el equipo y en el servidor.
  const viejo = Date.now() - 20 * 86400000;
  const aislado = f.abrir('Mostrador', 'isolated');
  const state = (aislado.replica as any).state();
  const original = state.base.issued_at;
  state.base.issued_at = viejo;
  state.base.expires_at = viejo + 7 * 86400000;
  (aislado.replica as any).save(state);
  await f.app.tenants.withTenant(f.gym, async (ctx) => {
    ctx.db.raw.prepare('UPDATE sync_leases SET issued_at=?,expires_at=? WHERE issued_at=?').run(viejo, viejo + 7 * 86400000, original);
    ctx.db.raw.prepare('UPDATE sync_devices SET expires_at=?').run(Date.now() - 1);
  });
  aislado.db.raw
    .prepare("INSERT INTO people(id,name,document,kind,status,created_at) VALUES('p-aislado','Socia aislada','DOC-1','member','active',?)")
    .run(Date.now());
  await aislado.replica.checkWork();
  assert.deepEqual(aislado.modes, [], 'sin una orden de volver, sigue aislado');
  device = await f.equipo('Mostrador');
  assert.equal(device.isolated, true);

  assert.equal((await f.api('/devices/' + device.id + '/order', 'POST', { mode: 'server' })).status, 201);
  await aislado.replica.checkWork();
  f.vencerAviso(aislado);
  await aislado.replica.checkWork();
  assert.deepEqual(aislado.modes, ['server']);
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
  await aislado.close();

  const vuelta = f.abrir('Mostrador');
  await vuelta.replica.synchronize();
  const status = vuelta.replica.status();
  assert.equal(status.conflict, null, status.error);
  assert.equal(status.revoked, false);
  assert.equal(status.pending, 0, status.error);
  await f.app.tenants.withTenant(f.gym, async (ctx) =>
    assert.equal(ctx.db.raw.prepare("SELECT name FROM people WHERE id='p-aislado'").get()?.name, 'Socia aislada'),
  );
  // La renovación del plazo no puede dejar una copia sin cambios con la fecha ya vencida.
  await vuelta.replica.synchronize();
  assert.ok((vuelta.replica as any).state().base.expires_at > Date.now());
  assert.ok(f.app.store.authorizeSync(f.ana.token, f.gym.id), 'el administrador vuelve a entrar');
});

test('los avisos de GymPASS llegan a la app con su consulta, también en local independiente', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  const aviso = f.app.store.createAnnouncement(f.owner, { title: 'Nueva versión', body: 'Descárgala', severity: 'warning', display: 'download' });
  await pc.replica.checkWork();
  assert.deepEqual(pc.replica.announcements.map((row) => [row.title, row.display]), [['Nueva versión', 'download']]);
  await pc.close();
  const aislado = f.abrir('Mostrador', 'isolated');
  await aislado.replica.checkWork();
  assert.equal(aislado.replica.announcements.length, 1);
  f.app.store.revokeAnnouncement(f.owner, aviso.id);
  await aislado.replica.checkWork();
  assert.equal(aislado.replica.announcements.length, 0, 'retirarlo también lo quita de la app');
});

test('volver sin haber cambiado nada tampoco deja la copia vencida', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  await pc.replica.checkWork();
  const { id } = await f.equipo('Mostrador');
  const state = (pc.replica as any).state();
  const device = { id, kind: 'desktop', name: 'Mostrador' } as any;
  await f.app.tenants.withTenant(f.gym, async (ctx) =>
    ctx.db.raw.prepare('INSERT OR REPLACE INTO sync_leases VALUES(?,?,?,?)').run(device.id, state.base.revision, Date.now() - 20 * 86400000, Date.now() + 7 * 86400000),
  );
  await pc.replica.synchronize();
  assert.equal(pc.replica.status().error, '');
  assert.ok((pc.replica as any).state().base.expires_at > Date.now() + 86400000);
});

test('un equipo que no puede enviar sus cambios no se aísla y el panel dice por qué', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  await pc.replica.checkWork();
  const { id } = await f.equipo('Mostrador');
  await f.api('/devices/' + id + '/order', 'POST', { mode: 'isolated' });
  const state = (pc.replica as any).state();
  (pc.replica as any).save({ ...state, conflict: 'dos cobros distintos' });
  (pc.replica as any).synchronize = async () => pc.replica.status();
  await pc.replica.checkWork();
  assert.deepEqual(pc.modes, []);
  assert.match((await f.equipo('Mostrador')).order.detail, /conflicto.*dos cobros distintos/);
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
  (pc.replica as any).save({ ...state, conflict: null });
  await pc.replica.checkWork();
  assert.equal((await f.equipo('Mostrador')).order.detail, '', 'resuelto el motivo, la orden sigue');
  assert.ok(pc.replica.status().work_order?.applies_at);
});

test('cancelar detiene la orden, también durante el minuto de aviso', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  await pc.replica.checkWork();
  const { id } = await f.equipo('Mostrador');
  await f.api('/devices/' + id + '/order', 'POST', { mode: 'isolated' });
  await pc.replica.checkWork();
  f.vencerAviso(pc);
  assert.equal((await f.api('/devices/' + id + '/order', 'DELETE')).status, 200);
  await pc.replica.checkWork();
  assert.deepEqual(pc.modes, []);
  assert.equal(pc.replica.status().work_order, null);
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
});

test('si el equipo se apaga entre el servidor y el reinicio, termina el cambio al volver', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  await pc.replica.checkWork();
  const { id } = await f.equipo('Mostrador');
  await f.api('/devices/' + id + '/order', 'POST', { mode: 'isolated' });
  await pc.replica.checkWork();
  f.vencerAviso(pc);
  await pc.replica.checkWork();
  assert.equal((await f.api('/devices/' + id + '/order', 'DELETE')).status, 409, 'lo aplicado ya no se cancela');
  await pc.close();
  const reabierto = f.abrir('Mostrador');
  await reabierto.replica.checkWork();
  assert.deepEqual(reabierto.modes, ['isolated'], 'sin volver a esperar: el gimnasio ya es suyo');
});

test('solo el superadministrador ordena, y un solo equipo puede quedarse el gimnasio', async (t) => {
  const f = await montar(t);
  const uno = await f.vincular('Uno');
  const dos = await f.vincular('Dos');
  await uno.replica.checkWork();
  await dos.replica.checkWork();
  const a = await f.equipo('Uno'), b = await f.equipo('Dos');
  const orden = (id: string, mode: string, token?: string) => f.api('/devices/' + id + '/order', 'POST', { mode }, token);
  assert.equal((await f.api('/devices', 'GET', undefined, f.ana.token)).status, 403);
  assert.equal((await orden(a.id, 'isolated', f.ana.token)).status, 403);
  assert.equal((await orden(a.id, 'otro')).status, 400);
  assert.equal((await orden(a.id, 'server')).status, 409, 'ya trabaja con el servidor');
  assert.equal((await orden(a.id, 'isolated')).status, 201);
  assert.equal((await orden(b.id, 'isolated')).status, 409);
  // Un equipo no puede aplicar la orden de otro.
  const { order } = await f.equipo('Uno');
  const config = (dos.replica as any).configuration;
  const ajena = await fetch(f.app.url + '/api/gyms/' + f.gym.id + '/sync/work-mode/apply', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
    body: JSON.stringify({ id: order.id, mode: 'isolated' }),
  });
  assert.equal(ajena.status, 409);
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
});

test('el lector de accesos aparece en la lista pero no admite órdenes', async (t) => {
  const f = await montar(t);
  const auth = f.app.store.authorizeSync(f.ana.token, f.gym.id);
  const lector = await f.app.tenants.withTenant(f.gym, async (ctx) =>
    pairReplica(ctx, auth, { name: 'Lector', kind: 'mobile' }, f.app.store.linkedCredentialRevision(auth.user.id)),
  );
  assert.equal((await f.equipo('Lector')).manageable, false);
  assert.equal((await f.api('/devices/' + lector.id + '/order', 'POST', { mode: 'isolated' })).status, 409);
});

test('un candado tomado en el propio equipo anula la orden anterior del panel', async (t) => {
  const f = await montar(t);
  const pc = await f.vincular('Mostrador');
  await pc.replica.checkWork();
  const { id } = await f.equipo('Mostrador');
  await f.api('/devices/' + id + '/order', 'POST', { mode: 'isolated' });
  const permiso = await f.app.store.authorizeConnection({ email: 'owner@example.test', password: 'Prueba123456', gymId: f.gym.id, deviceId: id });
  f.app.store.consumeConnectionAuthorization(permiso.token, { work: 'isolated', device_kind: 'desktop', device_name: 'PC-01' });
  const device = await f.equipo('Mostrador');
  assert.equal(device.order, null);
  assert.equal(device.isolated, true, 'el panel sabe cuál es y puede pedirle que vuelva');
});
