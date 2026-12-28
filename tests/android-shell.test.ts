import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { isAndroidApp, placeList } from '../src/android-shell.ts';

const field = (top: number, left = 330) => ({ top, bottom: top + 44, left, width: 312 });

test('la lista se abre pegada al campo, no arriba ni a todo el ancho', () => {
  const screen = { width: 1180, height: 690 };
  assert.deepEqual(placeList(field(323), { width: 180, height: 110 }, screen), { top: 373, left: 330, width: 312, maxHeight: 305 });
  // Sin sitio debajo, encima del campo.
  assert.equal(placeList(field(600), { width: 180, height: 300 }, screen).top, 294);
});

test('una lista larga nunca se sale de la pantalla, ni con el teclado abierto', () => {
  for (const screen of [{ width: 1180, height: 690 }, { width: 800, height: 360 }, { width: 390, height: 844 }, { width: 1180, height: 260 }])
    for (const top of [-80, 10, 150, 300, screen.height - 20]) {
      const height = 1100, at = placeList(field(top, screen.width - 60), { width: 260, height }, screen);
      assert.ok(at.top >= 12 && at.top + Math.min(height, at.maxHeight) <= screen.height - 12, JSON.stringify([screen, top, at]));
      assert.ok(at.left >= 12 && at.left + at.width <= screen.width - 12);
    }
});

test('solo la app de Android cambia el desplegable del sistema', () => {
  assert.equal(isAndroidApp('Mozilla/5.0 (Linux; Android 15; SM-X210; wv) Chrome/140 GymPASS-Android/5.3.0'), true);
  assert.equal(isAndroidApp('Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537.36'), false);
  assert.equal(isAndroidApp('Mozilla/5.0 (iPad; CPU OS 18_0) GymPASS-Android/5.3.0'), false);
});

test('en apaisado se usa el menú lateral de la página, fijo o contraído, y el contenido se ajusta', () => {
  const css = (name: string) => readFileSync(new URL('../src/styles/' + name, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const landscape = css('landscape.css');
  assert.match(landscape, /\.app-shell \.sidebar \{ width: 220px;[^}]*transform: none; visibility: visible;/);
  assert.match(landscape, /\.app-shell \.workspace \{ margin-left: 220px;/);
  assert.match(landscape, /\.sidebar-collapsed \.sidebar \{ width: 72px;/);
  assert.match(landscape, /\.sidebar-collapsed \.workspace \{ margin-left: 72px;/);
  assert.match(landscape, /\.app-shell \.mobile-navigation \{ display: none;/);
  // El aspecto contraído también tiene que valer en un teléfono apaisado de menos de 851 px.
  const phone = '@media (min-width: 851px), (orientation: landscape) and (min-width: 600px) and (max-height: 700px) {';
  assert.equal(css('shared-ui.css').split(phone).length, 2);
  assert.equal(css('shell.css').split(phone).length, 4);
});
