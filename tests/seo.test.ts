import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { startPlatform } from '../server/platform.ts';

const origin = 'https://gympass.site';
const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('la landing conserva lo que Google necesita para mostrarla', () => {
  const landing = read('public/landing.html');
  assert.match(landing, /<html lang="es">/);
  // La landing responde en la raiz y en /info con el mismo contenido: una sola direccion canonica
  // evita que Google reparta la pagina entre las dos.
  assert.match(landing, /<link rel="canonical" href="https:\/\/gympass\.site\/" \/>/);
  assert.match(landing, /<meta name="google-site-verification" content="[\w-]{40,}" \/>/);
  assert.match(landing, /<meta name="robots" content="index,follow/);
  assert.match(landing, /<meta name="description" content="[^"]{80,160}"/);
  assert.match(landing, /<title>[^<]{20,65}<\/title>/);
  assert.match(landing, /<meta property="og:image" content="https:\/\/gympass\.site\/og-gympass\.jpg" \/>/);

  // Un error de sintaxis aqui no rompe la pagina: Google simplemente deja de leer los datos.
  const structured = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(landing);
  assert.ok(structured, 'La landing debe declarar datos estructurados.');
  const graph = JSON.parse(structured[1])['@graph'];
  const types = new Set(graph.map((node: { '@type': string }) => node['@type']));
  for (const expected of ['Organization', 'WebSite', 'WebPage', 'SoftwareApplication', 'FAQPage'])
    assert.ok(types.has(expected), expected);
  const program = graph.find((node: { '@type': string }) => node['@type'] === 'SoftwareApplication');
  assert.equal(program.softwareVersion, JSON.parse(read('package.json')).version);

  // La aplicacion apunta a las mismas busquedas sin contenido propio: indexarla le resta a la landing.
  assert.match(read('index.html'), /<meta name="robots" content="noindex,follow" \/>/);
  assert.match(read('public/404.html'), /<meta name="robots" content="noindex"/);
});

test('la landing ofrece las descargas sin fijar ninguna version', () => {
  const landing = read('public/landing.html');
  const script = read('public/landing/landing.js');
  // El bloque llega oculto: si el servidor no tiene nada publicado, no se ofrece una descarga
  // que no existe.
  assert.match(landing, /<div class="descargas" id="descargas" hidden>/);
  assert.match(landing, /<div class="descargas-opciones" id="descargas-opciones"><\/div>/);
  // La version sale del servidor, no del HTML: publicar una entrega no obliga a editar la pagina.
  const bloque = landing.slice(landing.indexOf('id="descargas"'), landing.indexOf('class="cinta"'));
  assert.ok(!/\d+\.\d+\.\d+/.test(bloque), 'el bloque de descargas no debe fijar una version');
  assert.ok(script.includes("fetch('/api/downloads'"), 'la landing debe preguntar que hay publicado');
  assert.ok(script.includes('`/descargas/${name}`'), 'los enlaces deben salir del propio dominio');
  assert.ok(script.includes('descargas.hidden = false'), 'el bloque solo se muestra si hay algo');

  // Un cambio en el CSS o el JS sin subir la marca deja a los visitantes con la copia vieja.
  const marcas = [...landing.matchAll(/\/landing\/[\w.-]+\?v=(\w+)/g)].map(([, marca]) => marca);
  assert.ok(marcas.length >= 3, 'se esperaban las marcas de version de la landing');
  assert.equal(new Set(marcas).size, 1, 'todas las marcas de la landing deben ir juntas');
});

test('robots y sitemap describen solo las paginas publicas', () => {
  const robots = read('public/robots.txt');
  // Rastrear un instalador de 147 MB gasta el presupuesto de rastreo y no aporta nada.
  for (const path of ['/api/', '/c/', '/descargas/']) assert.match(robots, new RegExp('^Disallow: ' + path + '$', 'm'));
  assert.match(robots, new RegExp('^Sitemap: ' + origin + '/sitemap\\.xml$', 'm'));

  const sitemap = read('public/sitemap.xml');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
  assert.deepEqual(urls, [origin + '/', origin + '/privacidad.html']);
  for (const [, date] of sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g))
    assert.match(date, /^20\d\d-\d\d-\d\d$/);
  // Nada en el sitemap puede estar bloqueado ni marcado noindex.
  assert.ok(!urls.some((url) => /\/(api|c|descargas|app)\//.test(url)));
});

test('la landing se sirve en la raiz y en /info, y /landing.html manda a una sola direccion', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gympass-seo-'));
  // fetch no deja fijar el Host, asi que el host de prueba es el que sirve la landing en su raiz.
  const app = await startPlatform({
    dataDirectory: directory,
    port: 0,
    publicOrigin: origin,
    host: '127.0.0.1',
    landingHosts: '127.0.0.1',
  });
  t.after(async () => {
    await app.close();
    const child = relative(tmpdir(), directory);
    assert.ok(child.startsWith('gympass-seo-') && !child.includes(sep));
    rmSync(directory, { recursive: true, force: true });
  });
  const landing = read('dist/landing.html');
  for (const path of ['/', '/info', '/info/']) {
    const page = await fetch(app.url + path);
    assert.equal(page.status, 200, path);
    assert.equal(await page.text(), landing, path);
  }
  const alias = await fetch(app.url + '/landing.html', { redirect: 'manual' });
  assert.equal(alias.status, 301);
  await alias.text();

  for (const [path, type] of [
    ['/robots.txt', 'text/plain; charset=utf-8'],
    ['/sitemap.xml', 'application/xml; charset=utf-8'],
    // Una voz del lector debe salir como audio, no como descarga binaria.
    ['/sounds/lector/daniel-entrada.mp3', 'audio/mpeg'],
  ]) {
    const file = await fetch(app.url + path);
    assert.equal(file.status, 200, path);
    assert.equal(file.headers.get('content-type'), type, path);
  }
  // Una ruta inventada no debe entregar la aplicacion: Google no debe indexar paginas inexistentes.
  const missing = await fetch(app.url + '/promociones-2026');
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /noindex/);
});
