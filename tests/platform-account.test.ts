import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';

async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-cuenta-'));
  const app = await startPlatform({ dataDirectory: directory, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-cuenta-') && !child.includes(sep));
    rmSync(directory, { recursive: true, force: true });
  });
  const owner = await app.store.bootstrap({ name: 'Dueña', email: 'owner@example.test', password: 'Prueba123456' });
  const login = await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Gimnasio Centro', slug: 'gimnasio-centro' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  await app.store.createMember(owner, gym.id, {
    name: 'Admin',
    email: 'admin@example.test',
    password: 'Prueba123456',
    role: 'admin',
  });
  const admin = await app.store.login({ email: 'admin@example.test', password: 'Prueba123456' });
  // El servidor exige la cabecera propia en toda escritura: sin ella responde 403 antes de mirar nada mas.
  const request = (path: string, init: RequestInit = {}, token = login.token) =>
    fetch(app.url + path, {
      ...init,
      headers: {
        Cookie: 'gympass_platform=' + token,
        'X-Requested-With': 'GymPASS',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string>),
      },
    });
  return { app, owner, login, admin, gym, request };
}

test('el arranque del gimnasio avisa de los términos pendientes y deja de avisar al firmarlos', async (t) => {
  const f = await fixture(t);
  const boot = async () =>
    (await (await f.request('/api/gyms/' + f.gym.id + '/bootstrap?compact=1', {}, f.admin.token)).json()).platform;
  assert.equal((await boot()).terms_pending, true);
  f.app.store.acceptTerms(f.owner, f.gym.id);
  assert.equal((await boot()).terms_pending, false);
});

test('una versión nueva del texto vuelve a dejar el ticket pendiente', async (t) => {
  const f = await fixture(t);
  f.app.store.acceptTerms(f.owner, f.gym.id);
  assert.equal(f.app.store.termsPending(f.gym.id), false);
  f.app.store.raw.prepare("UPDATE gym_terms SET version='beta-anterior' WHERE gym_id=?").run(f.gym.id);
  assert.equal(f.app.store.termsPending(f.gym.id), true);
  // Un gimnasio sin ticket abierto todavía también cuenta como pendiente.
  f.app.store.raw.prepare('DELETE FROM gym_terms WHERE gym_id=?').run(f.gym.id);
  assert.equal(f.app.store.termsPending(f.gym.id), true);
});

test('cambiar la contraseña exige la actual, cierra las sesiones abiertas y deja constancia', async (t) => {
  const f = await fixture(t);
  const change = (body: unknown, token = f.login.token) =>
    f.request('/api/platform/password', { method: 'POST', body: JSON.stringify(body) }, token);

  const wrong = await change({ current: 'Equivocada123', password: 'Nueva12345678' });
  assert.equal(wrong.status, 403);
  assert.equal((await f.request('/api/platform/status')).status, 200);

  const short = await change({ current: 'Prueba123456', password: '123' });
  assert.equal(short.status, 400);

  const ok = await change({ current: 'Prueba123456', password: 'Nueva12345678' });
  assert.equal(ok.status, 200);
  // La sesión que hizo el cambio también queda cerrada: hay que volver a entrar.
  assert.equal((await (await f.request('/api/platform/status')).json()).user, null);
  await assert.rejects(f.app.store.login({ email: 'owner@example.test', password: 'Prueba123456' }));
  const again = await f.app.store.login({ email: 'owner@example.test', password: 'Nueva12345678' });
  assert.ok(again.token);
  assert.equal(
    f.app.store.listAudit(f.owner).filter((row: any) => row.action === 'password.changed').length,
    1,
  );
});

test('cada cuenta guarda su apariencia y la recibe al entrar desde otro equipo', async (t) => {
  const f = await fixture(t);
  const boot = async (token: string) =>
    (await (await f.request('/api/gyms/' + f.gym.id + '/bootstrap?compact=1', {}, token)).json()).account_appearance;
  const save = (body: unknown, token = f.admin.token) =>
    f.request('/api/platform/appearance', { method: 'PATCH', body: JSON.stringify(body) }, token);

  assert.equal(await boot(f.admin.token), null);
  assert.equal((await save({ theme: 'dark' })).status, 200);
  assert.equal((await save({ accent: '#2455A4' })).status, 200);
  assert.equal((await save({ theme: 'rosa' })).status, 400);
  assert.equal((await save({ role: 'admin' })).status, 400);

  const elsewhere = await f.app.store.login({ email: 'admin@example.test', password: 'Prueba123456' });
  assert.deepEqual(await boot(elsewhere.token), { theme: 'dark', accent: '#2455a4' });
  // La de una cuenta no cambia la de otra.
  await f.app.store.createMember(f.owner, f.gym.id, { name: 'Caja', email: 'caja@example.test', password: 'Prueba123456', role: 'operator' });
  const desk = await f.app.store.login({ email: 'caja@example.test', password: 'Prueba123456' });
  assert.equal(await boot(desk.token), null);
});
