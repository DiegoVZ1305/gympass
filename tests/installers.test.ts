import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';

async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-instaladores-'));
  const app = await startPlatform({ dataDirectory: directory, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-instaladores-') && !child.includes(sep));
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
  const publish = (name: string, bytes: Buffer, token = superadmin.token) =>
    call(
      '/api/platform/installers/' + name,
      { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(bytes) },
      token,
    );
  return { app, directory, call, publish, adminToken: admin.token };
}

test('el superadministrador publica un instalador y la página pasa a ofrecerlo', async (t) => {
  const { directory, call, publish } = await fixture(t);

  const vacio = await (await call('/api/platform/installers')).json();
  assert.deepEqual(vacio, { installers: [] });
  // Sin nada subido la pagina no ofrece descargas, en vez de enlazar a un 404.
  assert.deepEqual(await (await fetch(new URL('/api/downloads', (await call('/api/health')).url))).json(), {
    android: null,
    windows: null,
  });

  const apk = Buffer.alloc(5000, 3);
  const subida = await publish('GymPASS-Android-5.9.9.apk', apk);
  assert.equal(subida.status, 201);
  assert.deepEqual((await subida.json()).installer.version, '5.9.9');
  // El directorio no existia: la subida lo crea, sin tener que tocar cPanel.
  assert.deepEqual(readFileSync(join(directory, 'descargas', 'GymPASS-Android-5.9.9.apk')), apk);

  const publicado = await (await call('/api/downloads')).json();
  assert.equal(publicado.android.name, 'GymPASS-Android-5.9.9.apk');
  assert.equal(publicado.android.bytes, apk.length);
  assert.equal(publicado.windows, null);

  // Y ya se descarga de verdad desde el dominio.
  const descarga = await call('/descargas/GymPASS-Android-5.9.9.apk');
  assert.equal(descarga.status, 200);
  assert.equal(descarga.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.deepEqual(Buffer.from(await descarga.arrayBuffer()), apk);
});

test('la versión más nueva es la que se ofrece, aunque se suba fuera de orden', async (t) => {
  const { call, publish } = await fixture(t);
  for (const version of ['5.9.9', '5.10.0', '5.9.10']) await publish(`GymPASS-Android-${version}.apk`, Buffer.alloc(100, 1));

  const { installers } = await (await call('/api/platform/installers')).json();
  // Por numero y no por texto: 5.10.0 va sobre 5.9.10, y este sobre 5.9.9.
  assert.deepEqual(
    installers.map((installer: { version: string }) => installer.version),
    ['5.10.0', '5.9.10', '5.9.9'],
  );
  assert.equal((await (await call('/api/downloads')).json()).android.version, '5.10.0');

  // Al borrar la mas nueva, la pagina vuelve sola a la anterior.
  const borrado = await call('/api/platform/installers/GymPASS-Android-5.10.0.apk', { method: 'DELETE' });
  assert.equal(borrado.status, 200);
  assert.equal((await (await call('/api/downloads')).json()).android.version, '5.9.10');
});

test('solo el superadministrador publica, y solo nombres de instalador', async (t) => {
  const { call, publish, adminToken, directory } = await fixture(t);
  writeFileSync(join(directory, 'secreto.txt'), 'privado');

  // Un administrador de gimnasio no tiene nada que hacer aqui.
  assert.equal((await call('/api/platform/installers', {}, adminToken)).status, 403);
  assert.equal((await publish('GymPASS-Android-5.9.9.apk', Buffer.alloc(10), adminToken)).status, 403);
  // Y sin sesion tampoco.
  assert.equal((await fetch(new URL('/api/platform/installers', (await call('/api/health')).url))).status, 401);

  // El nombre decide el sistema y la version: cualquier otra cosa se rechaza antes de tocar el disco.
  for (const name of [
    'GymPASS-Android-5.9.9.exe',
    'GymPASS-Setup-5.9.9.apk',
    'notas.txt',
    'GymPASS-Android-5.9.apk',
    '..%2F..%2Fapp.js',
  ]) {
    const rechazado = await publish(name, Buffer.alloc(10));
    assert.ok(rechazado.status === 400 || rechazado.status === 404, name + ' -> ' + rechazado.status);
    await rechazado.text();
  }
  assert.deepEqual(await (await call('/api/platform/installers')).json(), { installers: [] });
  assert.equal(readFileSync(join(directory, 'secreto.txt'), 'utf8'), 'privado');
});

test('un envío rechazado no pisa la versión publicada ni deja basura en el directorio', async (t) => {
  const { call, publish, directory } = await fixture(t);
  const bueno = Buffer.alloc(4000, 9);
  assert.equal((await publish('GymPASS-Setup-5.9.9.exe', bueno)).status, 201);
  const descargas = join(directory, 'descargas');

  // Un cuerpo que no es un archivo se rechaza antes de abrir nada.
  const tipoMalo = await call('/api/platform/installers/GymPASS-Setup-5.9.9.exe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(tipoMalo.status, 415);
  await tipoMalo.text();

  // Y un nombre invalido tampoco llega al disco.
  const nombreMalo = await publish('GymPASS-Setup-5.9.9.apk', Buffer.alloc(10));
  assert.equal(nombreMalo.status, 400);
  await nombreMalo.text();

  assert.deepEqual(readFileSync(join(descargas, 'GymPASS-Setup-5.9.9.exe')), bueno);
  // El temporal de una subida se limpia siempre: el directorio solo guarda instaladores.
  assert.deepEqual(readdirSync(descargas), ['GymPASS-Setup-5.9.9.exe']);
});

test('publicar otra firma de la misma versión reemplaza el archivo entero', async (t) => {
  const { call, publish, directory } = await fixture(t);
  assert.equal((await publish('GymPASS-Setup-5.9.9.exe', Buffer.alloc(4000, 9))).status, 201);
  const nuevo = Buffer.alloc(1200, 4);
  assert.equal((await publish('GymPASS-Setup-5.9.9.exe', nuevo)).status, 201);

  assert.deepEqual(readFileSync(join(directory, 'descargas', 'GymPASS-Setup-5.9.9.exe')), nuevo);
  assert.deepEqual(readdirSync(join(directory, 'descargas')), ['GymPASS-Setup-5.9.9.exe']);
  const { installers } = await (await call('/api/platform/installers')).json();
  assert.equal(installers.length, 1);
  assert.equal(installers[0].bytes, nuevo.length);
});
