import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';

/** Un MP3 mínimo: lo que mira el servidor es la marca del principio, no el nombre del archivo. */
const mp3 = (fill = 7) => Buffer.concat([Buffer.from('ID3'), Buffer.alloc(200, fill)]);
const wav = () =>
  Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(120, 2)]);

async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-sonidos-'));
  const app = await startPlatform({ dataDirectory: directory, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-sonidos-') && !child.includes(sep));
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
      headers: { 'X-Requested-With': 'GymPASS', Cookie: 'gympass_platform=' + token, ...(init.headers || {}) },
    });
  const upload = (path: string, bytes: Buffer, type = 'audio/mpeg', token = superadmin.token) =>
    call(path, { method: 'POST', headers: { 'Content-Type': type }, body: new Uint8Array(bytes) }, token);
  return { app, directory, call, upload, adminToken: admin.token, gym };
}

test('una voz subida se publica en el catálogo solo cuando tiene entrada y rechazo', async (t) => {
  const { directory, call, upload } = await fixture(t);

  assert.deepEqual(await (await call('/api/sounds')).json(), { voices: [], replaced: [], default_voice: '' });

  const creada = await call('/api/platform/sounds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'voz-ana', name: 'Ana', gender: 'female' }),
  });
  assert.equal(creada.status, 201);

  // Con un solo audio todavía no se ofrece: el rechazo es el aviso que no puede faltar.
  assert.equal((await upload('/api/platform/sounds/voz-ana/clips/entrada', mp3())).status, 201);
  assert.deepEqual((await (await call('/api/sounds')).json()).voices, []);

  assert.equal((await upload('/api/platform/sounds/voz-ana/clips/denegado', wav(), 'audio/wav')).status, 201);
  const catalogo = await (await call('/api/sounds')).json();
  assert.deepEqual(catalogo.voices, [
    { id: 'voz-ana', name: 'Ana', gender: 'female', moments: ['denegado', 'entrada'], created_at: catalogo.voices[0].created_at },
  ]);

  // La extensión sale del tipo enviado, no del nombre: el disco queda legible.
  assert.deepEqual(readdirSync(join(directory, 'sonidos')).sort(), ['voz-ana-denegado.wav', 'voz-ana-entrada.mp3']);

  const audio = await call('/sonidos/voz-ana/entrada');
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
  assert.equal(Buffer.from(await audio.arrayBuffer()).length, mp3().length);

  // Sin audio de salida, el lector repite el de entrada: no hay archivo que pedir.
  assert.equal((await call('/sonidos/voz-ana/salida')).status, 404);
});

test('el servidor rechaza un audio que no lo es, uno sin sitio y una voz con identificador reservado', async (t) => {
  const { call, upload } = await fixture(t);
  await call('/api/platform/sounds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'voz-ana', name: 'Ana', gender: 'female' }),
  });

  // Un ejecutable renombrado a .mp3 no suena en ningún navegador: se corta antes de publicarlo.
  const falso = await upload('/api/platform/sounds/voz-ana/clips/entrada', Buffer.from('MZ ejecutable'));
  assert.equal(falso.status, 415);

  const grande = await upload('/api/platform/sounds/voz-ana/clips/entrada', Buffer.concat([Buffer.from('ID3'), Buffer.alloc(5 * 1024 * 1024)]));
  assert.equal(grande.status, 413);

  const momento = await upload('/api/platform/sounds/voz-ana/clips/inventado', mp3());
  assert.equal(momento.status, 400);

  // `entry` es uno de los audios de la aplicación: una voz no puede llamarse así.
  const reservado = await call('/api/platform/sounds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'entry', name: 'Choque', gender: 'male' }),
  });
  assert.equal(reservado.status, 400);

  const sinFicha = await upload('/api/platform/sounds/voz-inexistente/clips/entrada', mp3());
  assert.equal(sinFicha.status, 404);
});

test('reemplazar un audio de la aplicación lo anuncia en el catálogo y restaurarlo lo devuelve', async (t) => {
  const { call, upload } = await fixture(t);

  assert.equal((await upload('/api/platform/sounds/denied/clips/unico', mp3())).status, 201);
  assert.deepEqual((await (await call('/api/sounds')).json()).replaced, ['denied']);
  assert.equal((await call('/sonidos/denied/unico')).status, 200);

  const borrado = await call('/api/platform/sounds/denied', { method: 'DELETE' });
  assert.equal(borrado.status, 200);
  assert.deepEqual((await (await call('/api/sounds')).json()).replaced, []);
  assert.equal((await call('/sonidos/denied/unico')).status, 404);

  // Un audio suelto solo admite su único momento.
  assert.equal((await upload('/api/platform/sounds/denied/clips/entrada', mp3())).status, 400);
});

test('la voz predeterminada exige audios y se olvida al quitar la voz', async (t) => {
  const { call, upload } = await fixture(t);
  await call('/api/platform/sounds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'voz-ana', name: 'Ana', gender: 'female' }),
  });

  const pronto = await call('/api/platform/sounds/default', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice: 'subida:voz-ana' }),
  });
  assert.equal(pronto.status, 404);

  await upload('/api/platform/sounds/voz-ana/clips/entrada', mp3());
  await upload('/api/platform/sounds/voz-ana/clips/denegado', mp3(9));
  const fijada = await call('/api/platform/sounds/default', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice: 'subida:voz-ana' }),
  });
  assert.equal((await fijada.json()).default_voice, 'subida:voz-ana');

  await call('/api/platform/sounds/voz-ana', { method: 'DELETE' });
  const final = await (await call('/api/sounds')).json();
  assert.deepEqual(final, { voices: [], replaced: [], default_voice: '' });
});

test('solo el superadministrador administra los sonidos; el catálogo es público', async (t) => {
  const { call, upload, adminToken } = await fixture(t);

  assert.equal((await call('/api/platform/sounds', {}, adminToken)).status, 403);
  assert.equal((await upload('/api/platform/sounds/denied/clips/unico', mp3(), 'audio/mpeg', adminToken)).status, 403);
  assert.equal(
    (
      await call(
        '/api/platform/sounds',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'x', name: 'X', gender: 'male' }) },
        adminToken,
      )
    ).status,
    403,
  );
  // La pantalla del lector pregunta qué audios pedir antes de iniciar sesión.
  const anonimo = await fetch(new URL('/api/sounds', (await call('/api/health')).url));
  assert.equal(anonimo.status, 200);
});
