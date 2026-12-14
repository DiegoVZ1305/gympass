import test from 'node:test';
import assert from 'node:assert/strict';
import { cardDimensions, cardSvg } from '../lib/card.ts';
import { componentHarness } from './component-harness.ts';

test('la credencial muestra el plan y conserva el QR sin insertar fotos antiguas', async () => {
  const calls: string[] = [];
  const h = componentHarness();
  const { credentialCardData } = h.load('../src/credential-cards.ts', {
    './api': { api: async () => ({ name: 'Ana Pérez', document: '123', person_kind: 'member', person_id: 'ana', photo_path: 'antigua.png', code: 'PERMANENT-QR', plan_name: '15 sesiones < mensual' }) },
    './card-download': { inlineLogo: async () => null, inlinePhoto: async () => { calls.push('photo'); return 'data:image/png;base64,AAAA'; } },
    '../lib/domain': { kindLabels: { member: 'Socio' } }, '../lib/branding': { displayBrandColor: () => '#636b2f' },
  });
  const card = await credentialCardData('qr', { name: 'Gym', brand_color: '#636b2f' });
  assert.equal(card.plan_name, '15 sesiones < mensual');
  assert.equal(card.code, 'PERMANENT-QR');
  assert.deepEqual(calls, []);
  const svg = cardSvg({ ...card, photo: 'data:image/png;base64,AAAA' });
  assert.match(svg, /15 sesiones &lt; mensual/);
  assert.doesNotMatch(svg, /photoClip|data:image\/png;base64,AAAA/);
});

test('el nombre del gimnasio encabeza la credencial y GymPASS queda al pie', () => {
  const base = {
    name: 'Nicole Arancibia', document: '7929710', subtitle: 'Miembro', organization: 'Gimnasio Central',
    code: 'PERMANENT-QR', expires: null, plan_name: '14 días', header: '#636b2f',
  };
  const svg = cardSvg(base);
  // El nombre del gimnasio, antes una línea pequeña bajo el logotipo, ahora es el titular.
  assert.match(svg, /font-size="42" font-weight="700" fill="#ffffff">Gimnasio Central</);
  // GymPASS baja al pie, dentro de su pastilla, y ya no ocupa la franja de arriba.
  const logo = svg.indexOf('aria-label="GymPASS"');
  assert.ok(logo > svg.indexOf('Gimnasio Central'), 'el logotipo va después del nombre del gimnasio');
  assert.match(svg, /width="126" height="30" href="data:image\/svg\+xml/);
  // Un nombre largo reparte en dos líneas más pequeñas en vez de salirse de la tarjeta.
  assert.match(cardSvg({ ...base, organization: 'Centro Deportivo Municipal del Norte' }), /font-size="31"/);
});

test('la credencial se gira y adapta la tinta al fondo elegido, con el QR siempre sobre blanco', () => {
  const base = {
    name: 'Nicole Arancibia', document: '7929710', subtitle: 'Miembro', organization: 'Gimnasio Central',
    code: 'PERMANENT-QR', expires: null, header: '#636b2f',
  };
  const vertical = cardSvg(base);
  const horizontal = cardSvg({ ...base, orientation: 'horizontal' });
  assert.match(vertical, /width="638" height="1012"/);
  assert.match(horizontal, /width="1012" height="638"/);
  assert.equal(cardDimensions({ ...base, orientation: 'horizontal' }).width, 1012);
  assert.equal(cardDimensions(base).width, 638);

  // Fondo claro: tinta oscura. Fondo oscuro: tinta clara, o los datos quedarían invisibles.
  assert.match(cardSvg({ ...base, background_color: '#f6f3ec' }), /rx="34" fill="#f6f3ec"/);
  assert.match(cardSvg({ ...base, background_color: '#f6f3ec' }), /fill="#16191d"/);
  const oscura = cardSvg({ ...base, background_color: '#121c2e' });
  assert.match(oscura, /font-size="34" font-weight="700" fill="#ffffff"/);
  assert.doesNotMatch(oscura, /font-size="34" font-weight="700" fill="#16191d"/);
  // El recuadro del QR no sigue al fondo: el lector necesita su zona blanca.
  for (const svg of [oscura, horizontal]) assert.match(svg, /rx="18" fill="#ffffff"/);
});
