import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';

async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-conexion-'));
  const app = await startPlatform({ dataDirectory: directory, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-conexion-') && !child.includes(sep));
    rmSync(directory, { recursive: true, force: true });
  });
  const owner = await app.store.bootstrap({ name: 'Dueña', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Gimnasio Centro', slug: 'gimnasio-centro' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  await app.store.createMember(owner, gym.id, {
    name: 'Admin',
    email: 'admin@example.test',
    password: 'Prueba123456',
    role: 'admin',
  });
  const post = (path: string, body: unknown) =>
    fetch(app.url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
      body: JSON.stringify(body),
    });
  return { app, gym, post };
}

const authorize = (body: unknown, f: Awaited<ReturnType<typeof fixture>>) =>
  f.post('/api/platform/connection-authorize', body);
const consume = (token: unknown, f: Awaited<ReturnType<typeof fixture>>) =>
  f.post('/api/platform/connection-authorization/consume', { token });

test('solo la contraseña del superadministrador abre un cambio de modo de conexión', async (t) => {
  const f = await fixture(t);

  const wrongPassword = await authorize({ email: 'owner@example.test', password: 'otra-cosa' }, f);
  assert.equal(wrongPassword.status, 401);

  const gymAdmin = await authorize({ email: 'admin@example.test', password: 'Prueba123456' }, f);
  assert.equal(gymAdmin.status, 403, 'un administrador de gimnasio no puede cambiar el modo');
  assert.match((await gymAdmin.json()).error, /superadministrador/i);

  const granted = await authorize({ email: 'owner@example.test', password: 'Prueba123456', gym_id: f.gym.id }, f);
  assert.equal(granted.status, 200);
  const { token, expires_at } = await granted.json();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.ok(expires_at > Date.now() && expires_at <= Date.now() + 10 * 60000);
  assert.equal(
    f.app.store.raw.prepare("SELECT COUNT(*) n FROM platform_audit WHERE action='connection.authorized'").get()!.n,
    1,
  );
});

test('el permiso se gasta en un solo cambio y caduca', async (t) => {
  const f = await fixture(t);
  const { token } = await (await authorize({ email: 'owner@example.test', password: 'Prueba123456' }, f)).json();

  const applied = await consume(token, f);
  assert.equal(applied.status, 200);
  assert.deepEqual(await applied.json(), { ok: true });
  assert.equal(
    f.app.store.raw.prepare("SELECT COUNT(*) n FROM platform_audit WHERE action='connection.applied'").get()!.n,
    1,
  );

  const reused = await consume(token, f);
  assert.equal(reused.status, 403, 'un permiso ya gastado no sirve para un segundo equipo');

  for (const invalid of ['', 'corto', 'z'.repeat(64), null, 12]) {
    assert.equal((await consume(invalid, f)).status, 403, String(invalid));
  }

  const expired = await (await authorize({ email: 'owner@example.test', password: 'Prueba123456' }, f)).json();
  f.app.store.raw
    .prepare('UPDATE connection_authorizations SET expires_at=? WHERE consumed_at IS NULL')
    .run(Date.now() - 1000);
  assert.equal((await consume(expired.token, f)).status, 403, 'un permiso vencido no aplica el cambio');
});

test('cada equipo necesita su propio permiso y los vencidos no se acumulan', async (t) => {
  const f = await fixture(t);
  const first = await (await authorize({ email: 'owner@example.test', password: 'Prueba123456' }, f)).json();
  const second = await (await authorize({ email: 'owner@example.test', password: 'Prueba123456' }, f)).json();
  assert.notEqual(first.token, second.token);
  assert.equal((await consume(first.token, f)).status, 200);
  assert.equal((await consume(second.token, f)).status, 200);

  // Pedir uno nuevo limpia los gastados y los vencidos en lugar de dejarlos crecer sin límite.
  await authorize({ email: 'owner@example.test', password: 'Prueba123456' }, f);
  assert.equal(
    f.app.store.raw.prepare('SELECT COUNT(*) n FROM connection_authorizations').get()!.n,
    1,
  );
});
