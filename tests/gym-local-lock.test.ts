import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';
import { pairReplica } from '../server/replication.ts';

function limpiar(root: string) {
  const hijo = relative(tmpdir(), root);
  assert.ok(hijo.startsWith('gympass-lock-') && !hijo.includes(sep));
  rmSync(root, { recursive: true, force: true });
}

/**
 * Uso exclusivo: cuando un dispositivo pasa a «Local independiente» se queda el gimnasio para él
 * y nadie más entra, ni por la web ni con otra copia. El dispositivo aislado no vuelve a hablar
 * con el servidor, así que el bloqueo solo puede tomarse y soltarse en el único momento en que ese
 * cambio sí habla: al gastar el permiso del superadministrador.
 */
async function montar(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'gympass-lock-'));
  const app = await startPlatform({ dataDirectory: root, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    limpiar(root);
  });
  const owner = await app.store.bootstrap({ name: 'Dueño', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Prueba', slug: 'prueba' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  const otro = app.store.createGym(owner, { name: 'Otro', slug: 'otro' });
  app.tenants.provision(otro);
  app.store.markGymProvisioned(otro.id);
  await app.store.createMember(owner, gym.id, { name: 'Ana', email: 'ana@example.test', password: 'Prueba123456', role: 'admin' });
  // Una identidad por correo, así que el otro gimnasio lleva su propio administrador.
  await app.store.createMember(owner, otro.id, { name: 'Beto', email: 'beto@example.test', password: 'Prueba123456', role: 'admin' });
  const ana = await app.store.login({ email: 'ana@example.test', password: 'Prueba123456' });
  const beto = await app.store.login({ email: 'beto@example.test', password: 'Prueba123456' });
  /** El permiso de un solo uso, atado al gimnasio como lo piden la copia y el teléfono. */
  const permiso = async (gymId?: string) =>
    (await app.store.authorizeConnection({ email: 'owner@example.test', password: 'Prueba123456', gymId })).token;
  const aislar = async (gymId: string, device_name: string, device_kind = 'mobile') =>
    app.store.consumeConnectionAuthorization(await permiso(gymId), { work: 'isolated', device_kind, device_name });
  return { app, gym, otro, owner, ana, beto, permiso, aislar };
}

test('aislar un dispositivo deja el gimnasio en uso exclusivo y cierra la puerta a los demás', async (t) => {
  const f = await montar(t);
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
  await f.aislar(f.gym.id, 'la tablet de recepción');

  const lock = f.app.store.gymLocalLock(f.gym.id);
  assert.equal(lock?.device_name, 'la tablet de recepción');
  assert.equal(lock?.device_kind, 'mobile');

  // La web del administrador ya no entra, y el mensaje dice qué dispositivo lo tiene.
  assert.throws(
    () => f.app.store.authorizeSync(f.ana.token, f.gym.id),
    (error: any) => error.status === 423 && /uso exclusivo por «la tablet de recepción»/.test(error.message),
  );
  // Ni el lector automático, que es otra puerta de entrada al mismo gimnasio.
  assert.throws(() => f.app.store.authorizeSync(f.ana.token, f.gym.id, undefined, false, true), (error: any) => error.status === 423);
  // Ni el inicio de sesión del móvil, que avisa antes de dejar entrar.
  await assert.rejects(
    f.app.store.mobileLogin({ email: 'ana@example.test', password: 'Prueba123456', gymId: f.gym.id }),
    (error: any) => error.status === 423,
  );
  // Los demás gimnasios de la misma cuenta siguen funcionando: el bloqueo es de uno solo.
  assert.ok(f.app.store.authorizeSync(f.beto.token, f.otro.id));
});

test('otra copia vinculada tampoco sincroniza mientras el gimnasio está en uso exclusivo', async (t) => {
  const f = await montar(t);
  const auth = f.app.store.authorizeSync(f.ana.token, f.gym.id);
  const pair = await f.app.tenants.withTenant(f.gym, async (ctx) =>
    pairReplica(ctx, auth, { name: 'Windows', kind: 'desktop' }, f.app.store.linkedCredentialRevision(auth.user.id)),
  );
  const copia = () =>
    fetch(f.app.url + `/api/gyms/${f.gym.id}/sync/snapshot`, {
      headers: { Authorization: 'Bearer ' + pair.token, 'X-Requested-With': 'GymPASS' },
    });
  const antes = await copia();
  assert.equal(antes.status, 200, 'antes del bloqueo la copia sincroniza');
  // Sin leerla entera, el servidor sigue con la base abierta y Windows no deja borrar la carpeta.
  await antes.arrayBuffer();

  await f.aislar(f.gym.id, 'la tablet de recepción');
  const bloqueada = await copia();
  assert.equal(bloqueada.status, 423);
  assert.match((await bloqueada.json()).error, /uso exclusivo/);
});

test('devolver el dispositivo al modo con servidor libera el gimnasio', async (t) => {
  const f = await montar(t);
  await f.aislar(f.gym.id, 'la tablet de recepción');
  assert.ok(f.app.store.gymLocalLock(f.gym.id));
  // Es el mismo camino que recorre el teléfono o la computadora al volver: gasta otro permiso.
  f.app.store.consumeConnectionAuthorization(await f.permiso(f.gym.id), { work: 'server', device_kind: 'mobile' });
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
  assert.ok(f.app.store.authorizeSync(f.ana.token, f.gym.id), 'el administrador vuelve a entrar');
});

test('el superadministrador libera el gimnasio cuando el dispositivo ya no va a devolverlo', async (t) => {
  const f = await montar(t);
  await f.aislar(f.gym.id, 'la tablet perdida');
  // El administrador del gimnasio no puede saltarse el bloqueo por su cuenta.
  assert.throws(() => f.app.store.releaseGymLocalLock(f.ana.session.user, f.gym.id), (error: any) => error.status === 403);
  assert.ok(f.app.store.gymLocalLock(f.gym.id), 'el bloqueo sigue puesto');

  assert.deepEqual(f.app.store.releaseGymLocalLock(f.owner, f.gym.id), { ok: true, released: true });
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
  assert.ok(f.app.store.authorizeSync(f.ana.token, f.gym.id));
  // Liberar lo que ya está libre no es un error, para que el botón se pueda pulsar dos veces.
  assert.deepEqual(f.app.store.releaseGymLocalLock(f.owner, f.gym.id), { ok: true, released: false });
});

test('el superadministrador sigue entrando y la ficha del gimnasio dice quién lo tiene', async (t) => {
  const f = await montar(t);
  await f.aislar(f.gym.id, 'la tablet de recepción', 'desktop');
  // Quien tiene que poder liberarlo no puede quedarse fuera: el superadmin entra por soporte,
  // que es su camino normal, y el uso exclusivo no se lo cierra.
  const dueño = await f.app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const soporte = await f.app.store.createSupport(dueño.token, f.gym.id, 'Revisar el uso exclusivo');
  assert.ok(f.app.store.authorizeSync(dueño.token, f.gym.id, soporte.support_token));
  const ficha = f.app.store.listGyms(f.owner).find((entry) => entry.id === f.gym.id);
  assert.equal(ficha?.local_lock?.device_name, 'la tablet de recepción');
  assert.equal(ficha?.local_lock?.device_kind, 'desktop');
  assert.equal(f.app.store.listGyms(f.owner).find((entry) => entry.id === f.otro.id)?.local_lock, null);
});

test('un permiso no puede bloquear un gimnasio que no es el suyo, ni dos dispositivos a la vez', async (t) => {
  const f = await montar(t);
  // El permiso lleva el gimnasio desde que lo pide la copia: lo que diga quien lo gasta no cuenta.
  f.app.store.consumeConnectionAuthorization(await f.permiso(f.otro.id), {
    work: 'isolated',
    device_kind: 'mobile',
    device_name: 'la tablet de recepción',
  });
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null, 'el gimnasio ajeno no se bloquea');
  assert.ok(f.app.store.gymLocalLock(f.otro.id));

  await f.aislar(f.gym.id, 'la tablet de recepción');
  await assert.rejects(f.aislar(f.gym.id, 'la computadora del mostrador'), (error: any) =>
    error.status === 409 && /ya tiene este gimnasio en uso exclusivo/.test(error.message),
  );
  assert.equal(f.app.store.gymLocalLock(f.gym.id)?.device_name, 'la tablet de recepción');
});

test('un permiso sin gimnasio no bloquea nada, que es el caso de abrir el servidor desde la web', async (t) => {
  const f = await montar(t);
  f.app.store.consumeConnectionAuthorization(await f.permiso(), { work: 'isolated', device_kind: 'desktop' });
  assert.equal(f.app.store.gymLocalLock(f.gym.id), null);
  assert.equal(f.app.store.gymLocalLock(f.otro.id), null);
});
