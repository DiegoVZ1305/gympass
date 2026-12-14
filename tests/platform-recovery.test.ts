import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';
import type { Mail } from '../server/mailer.ts';

async function fixture(t: test.TestContext, withMail = true) {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-recuperar-'));
  const sent: Mail[] = [];
  const app = await startPlatform({
    dataDirectory: directory,
    port: 0,
    allowHttp: true,
    ...(withMail ? { sendMail: async (mail: Mail) => void sent.push(mail) } : {}),
  });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-recuperar-') && !child.includes(sep));
    rmSync(directory, { recursive: true, force: true });
  });
  await app.store.bootstrap({ name: 'Dueña', email: 'owner@example.test', password: 'Prueba123456' });
  const post = (path: string, body: unknown) =>
    fetch(app.url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
      body: JSON.stringify(body),
    });
  return { app, sent, post };
}

test('desde el inicio de sesión llega el enlace al correo y sirve para poner otra contraseña', async (t) => {
  const f = await fixture(t);
  const response = await f.post('/api/platform/recovery/request', { email: ' Owner@Example.test ' });
  assert.equal(response.status, 200);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'owner@example.test');
  const link = /#recovery=([a-f\d]{64})/.exec(f.sent[0].text);
  assert.ok(link, 'el correo debe llevar el enlace: ' + f.sent[0].text);
  assert.ok(f.sent[0].text.includes(f.app.url + '/#recovery='));
  const accepted = await f.post('/api/platform/recovery/accept', { token: link[1], password: 'Nueva1234567' });
  assert.equal(accepted.status, 200);
  const login = await f.app.store.login({ email: 'owner@example.test', password: 'Nueva1234567' });
  assert.equal(login.session.user.email, 'owner@example.test');
  // Un solo uso: el mismo enlace ya no vale.
  assert.equal((await f.post('/api/platform/recovery/accept', { token: link[1], password: 'Otra12345678' })).status, 400);
});

test('un correo sin cuenta recibe la misma respuesta y no genera ningún mensaje', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.post('/api/platform/recovery/request', { email: 'nadie@example.test' })).status, 200);
  assert.equal(f.sent.length, 0);
});

test('pedir el enlace una y otra vez agota el cupo de la cuenta', async (t) => {
  const f = await fixture(t);
  for (let intento = 0; intento < 5; intento++)
    assert.equal((await f.post('/api/platform/recovery/request', { email: 'owner@example.test' })).status, 200);
  const blocked = await f.post('/api/platform/recovery/request', { email: 'owner@example.test' });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers.get('retry-after'));
  assert.equal(f.sent.length, 5);
  // Cada petición invalida la anterior: solo el último enlace restablece la contraseña.
  const tokens = f.sent.map((mail) => /#recovery=([a-f\d]{64})/.exec(mail.text)![1]);
  assert.equal((await f.post('/api/platform/recovery/accept', { token: tokens[0], password: 'Nueva1234567' })).status, 400);
  assert.equal((await f.post('/api/platform/recovery/accept', { token: tokens[4], password: 'Nueva1234567' })).status, 200);
});

test('sin correo configurado lo dice en vez de dar por enviado el enlace', async (t) => {
  const f = await fixture(t, false);
  const response = await f.post('/api/platform/recovery/request', { email: 'owner@example.test' });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /correo/i);
});
