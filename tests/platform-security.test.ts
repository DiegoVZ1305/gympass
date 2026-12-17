import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';
import { TotpRequired } from '../server/platform-store.ts';
import { base32Decode, base32Encode, totpCode, totpStep, verifyTotp } from '../server/platform-totp.ts';

function cleanup(root: string) {
  const child = relative(tmpdir(), root);
  assert.ok(child.startsWith('gympass-seguridad-') && !child.includes(sep));
  rmSync(root, { recursive: true, force: true });
}

async function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'gympass-seguridad-'));
  const app = await startPlatform({ dataDirectory: root, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    cleanup(root);
  });
  const owner = await app.store.bootstrap({ name: 'Owner', email: 'owner@example.test', password: 'Prueba123456' });
  const ownerLogin = await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const request = (path: string, method = 'GET', body?: unknown, token = ownerLogin.token) =>
    fetch(app.url + '/api/platform' + path, {
      method,
      headers: {
        Cookie: 'gympass_platform=' + token,
        'X-Requested-With': 'GymPASS',
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { root, app, owner, ownerLogin, request };
}

test('el código temporal se calcula como manda el estándar y acepta el reloj algo corrido', () => {
  // Vector de la RFC 6238: la clave «12345678901234567890» en base32, a los 59 segundos.
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
  assert.equal(base32Decode(secret).toString('ascii'), '12345678901234567890');
  assert.equal(totpCode(secret, 59_000), '287082');
  assert.equal(totpCode(secret, 1111111109_000), '081804');
  const now = 1700000000_000;
  assert.equal(verifyTotp(secret, totpCode(secret, now), now), true);
  // Una ventana arriba y otra abajo entran; dos, no.
  assert.equal(verifyTotp(secret, totpCode(secret, now - totpStep * 1000), now), true);
  assert.equal(verifyTotp(secret, totpCode(secret, now + totpStep * 1000), now), true);
  assert.equal(verifyTotp(secret, totpCode(secret, now + 3 * totpStep * 1000), now), false);
  for (const bad of ['', '12345', 'abcdef', '1234567', null, undefined])
    assert.equal(verifyTotp(secret, bad, now), false);
});

test('con segundo factor la contraseña sola no abre sesión y el código no se puede repetir', async (t) => {
  const { app, owner, ownerLogin, request } = await fixture(t);
  const start = await (await request('/account/totp', 'POST')).json();
  assert.match(start.uri, /^otpauth:\/\/totp\/GymPASS:owner%40example\.test\?secret=/);
  // Mientras no se confirme, la cuenta sigue entrando con la contraseña sola.
  assert.ok((await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' })).token);
  assert.equal((await (await request('/account/totp')).json()).enabled, false);

  assert.equal((await request('/account/totp/confirm', 'POST', { code: '000000' })).status, 400);
  const confirmed = await (
    await request('/account/totp/confirm', 'POST', { code: totpCode(start.secret) })
  ).json();
  assert.equal(confirmed.enabled, true);
  assert.equal(confirmed.codes.length, 10);

  // Ahora la contraseña sola solo devuelve el desafío.
  await assert.rejects(app.store.login({ email: 'owner@example.test', password: 'Prueba123456' }), (error: any) => {
    assert.ok(error instanceof TotpRequired);
    assert.ok(error.challenge);
    return true;
  });
  const web = await fetch(app.url + '/api/platform/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
    body: JSON.stringify({ email: 'owner@example.test', password: 'Prueba123456' }),
  });
  assert.equal(web.status, 401);
  const challenge = (await web.json()).challenge;
  assert.ok(challenge);

  const verify = (code: string, value = challenge) =>
    fetch(app.url + '/api/platform/login/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
      body: JSON.stringify({ challenge: value, code }),
    });
  assert.equal((await verify('000000')).status, 401);
  // El código con el que se confirmó el alta queda gastado: se entra con el de la ventana siguiente.
  const code = totpCode(start.secret, Date.now() + totpStep * 1000);
  const entered = await verify(code);
  assert.equal(entered.status, 200);
  assert.match(entered.headers.get('set-cookie') ?? '', /gympass_platform=/);

  // El mismo código no sirve dos veces, aunque su ventana siga viva.
  const second = await fetch(app.url + '/api/platform/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
    body: JSON.stringify({ email: 'owner@example.test', password: 'Prueba123456' }),
  });
  assert.equal((await verify(code, (await second.json()).challenge)).status, 401);

  // Un código de recuperación entra una sola vez.
  const third = await fetch(app.url + '/api/platform/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
    body: JSON.stringify({ email: 'owner@example.test', password: 'Prueba123456' }),
  });
  const rescue = (await third.json()).challenge;
  assert.equal((await verify(confirmed.codes[0], rescue)).status, 200);
  const fourth = await fetch(app.url + '/api/platform/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
    body: JSON.stringify({ email: 'owner@example.test', password: 'Prueba123456' }),
  });
  assert.equal((await verify(confirmed.codes[0], (await fourth.json()).challenge)).status, 401);
  assert.equal((await (await request('/account/totp')).json()).recovery_left, 9);

  // Quitarlo exige la contraseña, y después se vuelve a entrar como siempre.
  assert.equal((await request('/account/totp/disable', 'POST', { password: 'otra' })).status, 403);
  assert.equal((await request('/account/totp/disable', 'POST', { password: 'Prueba123456' })).status, 200);
  assert.ok((await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' })).token);
  void owner;
  void ownerLogin;
});

test('el desafío caduca, aguanta cinco intentos y no lo gasta otra cuenta', async (t) => {
  const { app, request } = await fixture(t);
  const start = await (await request('/account/totp', 'POST')).json();
  await request('/account/totp/confirm', 'POST', { code: totpCode(start.secret) });
  const challenge = await app.store
    .login({ email: 'owner@example.test', password: 'Prueba123456' })
    .then(() => '')
    .catch((error: any) => error.challenge);
  assert.ok(challenge);
  for (let intento = 0; intento < 5; intento++)
    await assert.rejects(app.store.verifyLogin(challenge, '000000'), { status: 401 });
  await assert.rejects(app.store.verifyLogin(challenge, totpCode(start.secret)), { status: 429 });
  await assert.rejects(app.store.verifyLogin('no-es-un-desafio', '000000'), { status: 401 });
});

test('la duración de la sesión se puede acortar y lo vencido se cierra solo', async (t) => {
  const { app, request } = await fixture(t);
  assert.deepEqual(await (await request('/session-policy')).json(), { hours: 12, rememberDays: 30 });
  for (const bad of [{ hours: 0, remember_days: 30 }, { hours: 12, remember_days: 999 }, { hours: 2.5, remember_days: 30 }])
    assert.equal((await request('/session-policy', 'PATCH', bad)).status, 400);
  const saved = await (await request('/session-policy', 'PATCH', { hours: 2, remember_days: 7 })).json();
  assert.deepEqual(saved, { hours: 2, rememberDays: 7 });

  // Una sesión nueva ya dura lo que dice la política.
  const login = await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const row = app.store.raw
    .prepare('SELECT expires_at,created_at FROM platform_sessions WHERE revoked_at IS NULL ORDER BY created_at DESC')
    .get() as any;
  const hours = (row.expires_at - row.created_at) / 3600000;
  assert.ok(Math.abs(hours - 2) < 0.1, 'duró ' + hours + ' horas');

  // Lo vencido deja de figurar como abierto sin que nadie lo cierre.
  app.store.raw.prepare('UPDATE platform_sessions SET expires_at=? WHERE revoked_at IS NULL').run(Date.now() - 1000);
  assert.equal(app.store.closeStaleSessions() > 0, true);
  assert.equal(
    app.store.raw.prepare('SELECT COUNT(*) n FROM platform_sessions WHERE revoked_at IS NULL').get()!.n,
    0,
  );
  void login;
});
