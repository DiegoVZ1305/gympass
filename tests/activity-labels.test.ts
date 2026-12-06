import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { activityDetail, gymActionLabel, platformActionLabel } from '../src/activity-labels.ts';

function sources(folder: string) {
  const directory = fileURLToPath(new URL('../' + folder + '/', import.meta.url));
  return readdirSync(directory)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join('\n');
}

/** Las claves que el código escribe en `audit(...)` o en un `INSERT INTO audit`. */
function auditedActions(code: string) {
  const found = new Set<string>();
  for (const match of code.matchAll(/\baudit\((?:[^,()]+,\s*)?'([a-z_]+(?:\.[a-z_]+)+)'/g)) found.add(match[1]);
  for (const match of code.matchAll(/INSERT INTO audit[\s\S]{0,160}?'([a-z_]+(?:\.[a-z_]+)+)'/g)) found.add(match[1]);
  return [...found];
}

function knownActions() {
  return new Set([...auditedActions(sources('lib')), ...auditedActions(sources('server'))]);
}

test('cada acción registrada dentro de un gimnasio tiene su frase en español', () => {
  const actions = auditedActions(sources('lib'));
  assert.ok(actions.length > 20, 'se esperaban muchas acciones, se hallaron ' + actions.length);
  for (const action of actions)
    assert.ok(!gymActionLabel(action).includes('·'), `falta la traducción de «${action}» en activity-labels.ts`);
});

// En `server/` conviven las acciones del registro central y alguna del propio gimnasio.
test('cada acción del registro central tiene su frase en español', () => {
  const actions = auditedActions(sources('server'));
  assert.ok(actions.length > 15, 'se esperaban muchas acciones, se hallaron ' + actions.length);
  for (const action of actions)
    assert.ok(
      !platformActionLabel(action).includes('·') || !gymActionLabel(action).includes('·'),
      `falta la traducción de «${action}» en activity-labels.ts`,
    );
});

test('las frases se leen como las diría una persona, no como una clave', () => {
  assert.equal(gymActionLabel('pos.sale.created'), 'Se cobró una venta');
  assert.equal(gymActionLabel('pos.product.updated'), 'Se actualizó un producto');
  assert.equal(gymActionLabel('pos.sale.voided'), 'Se anuló una venta');
  assert.equal(platformActionLabel('gym.created'), 'Se creó el gimnasio');
  // Lo que le pasa a la propia cuenta se cuenta en primera persona del que lo hizo.
  assert.equal(platformActionLabel('session.login'), 'Entró a la plataforma');
  // Ninguna frase arrastra guiones bajos, puntos ni palabras en inglés del nombre interno.
  for (const action of [...knownActions()])
    for (const label of [gymActionLabel(action), platformActionLabel(action)])
      if (!label.includes('·')) assert.doesNotMatch(label, /[._]|[a-z]+_[a-z]+/);
});

test('una acción desconocida se muestra legible en vez de en clave', () => {
  assert.equal(gymActionLabel('algo.nuevo_aqui'), 'Algo · nuevo aqui');
});

test('el detalle acompaña solo cuando aporta algo y nunca vuelca el JSON de una corrección', () => {
  assert.equal(activityDetail({ action: 'period.closed', entity_id: '2026-11' }), 'Mes 2026-11');
  assert.equal(activityDetail({ action: 'blocklist.added', entity_id: 'CI-15' }), 'Documento CI-15');
  assert.equal(activityDetail({ action: 'gym_session.corrected', entity_id: '{"entry_id":1}' }), '');
  assert.equal(activityDetail({ action: 'person.created', entity_id: 'f2b1-uuid' }), '');
});
