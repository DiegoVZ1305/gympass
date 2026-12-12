import assert from 'node:assert/strict';
import { test } from 'node:test';
import { componentHarness, componentStubs, elementText, findElement } from './component-harness.ts';

const android = { name: 'GymPASS-Android-5.9.9.apk', platform: 'android', version: '5.9.9', bytes: 67927013 };
const windows = { name: 'GymPASS-Setup-5.9.9.exe', platform: 'windows', version: '5.9.9', bytes: 146586537 };

function mount(userAgent: string, published: unknown, t: { after: (fn: () => void) => void }) {
  const h = componentHarness({ navigator: { userAgent } });
  t.after(() => h.cleanup());
  const { default: AppDownloads } = h.load('../src/AppDownloads.tsx', {
    './icons': componentStubs,
    './styles/app-downloads.css': {},
    './api': { api: async () => published },
  });
  h.render(AppDownloads);
  return h;
}

for (const userAgent of [
  'Mozilla/5.0 Chrome/130.0',
  'Mozilla/5.0 Android Chrome/130.0',
  'Mozilla/5.0 GymPASS-Android/4.5.2',
  'Mozilla/5.0 GymPASSConnection/replica',
  'Mozilla/5.0 GymPASSConnection/remote',
  'Mozilla/5.0 Electron/45.0',
]) {
  test(`las descargas solo aparecen en el navegador: ${userAgent}`, async (t) => {
    const tree = await mount(userAgent, { android, windows }, t).settle();
    if (userAgent.includes('GymPASS') || userAgent.includes('Electron')) assert.equal(tree, null);
    else {
      // Del propio dominio: nunca un enlace a otro sitio.
      for (const extension of ['.apk', '.exe']) {
        const link = findElement(tree, (element) => element.type === 'a' && element.props.href.endsWith(extension));
        assert.match(link.props.href, /^\/descargas\/GymPASS-(?:Android|Setup)-\d+\.\d+\.\d+\.(?:apk|exe)$/);
      }
      assert.match(elementText(tree), /v5\.9\.9/);
    }
  });
}

test('solo se ofrece lo que el servidor tiene publicado', async (t) => {
  // Mientras no se suba el instalador de Windows, su boton no existe: nunca se enlaza un 404.
  const soloAndroid = await mount('Mozilla/5.0 Chrome/130.0', { android, windows: null }, t).settle();
  findElement(soloAndroid, (element) => element.type === 'a' && element.props.href.endsWith('.apk'));
  assert.throws(() => findElement(soloAndroid, (element) => element.type === 'a' && element.props.href.endsWith('.exe')));
});

test('sin instaladores publicados no se muestra la sección', async (t) => {
  assert.equal(await mount('Mozilla/5.0 Chrome/130.0', { android: null, windows: null }, t).settle(), null);
});

test('si el servidor no responde la sección desaparece en vez de ofrecer un enlace roto', async (t) => {
  const h = componentHarness({ navigator: { userAgent: 'Mozilla/5.0 Chrome/130.0' } });
  t.after(() => h.cleanup());
  const { default: AppDownloads } = h.load('../src/AppDownloads.tsx', {
    './icons': componentStubs,
    './styles/app-downloads.css': {},
    './api': {
      api: async () => {
        throw Error('Sin conexión con el servidor.');
      },
    },
  });
  h.render(AppDownloads);
  assert.equal(await h.settle(), null);
});
