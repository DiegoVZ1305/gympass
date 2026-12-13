import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { accessVoiceMode, findReaderVoice, readerVoiceId, readerVoices, readerVoiceSound } from '../lib/access-feedback.ts';

const carpeta = new URL('../public/sounds/lector/', import.meta.url);

test('cada voz del lector tiene sus tres frases y ningún archivo sobra', () => {
  const esperados = new Set<string>();
  for (const voz of readerVoices)
    for (const [allowed, direction] of [[true, 'entry'], [true, 'exit'], [false, 'entry']] as const)
      esperados.add(readerVoiceSound(voz.id, allowed, direction).replace('lector/', '') + '.mp3');

  const enDisco = readdirSync(carpeta).sort();
  // Sin esto un audio que falte se descubre recién cuando alguien pasa su credencial.
  assert.deepEqual(enDisco, [...esperados].sort());
  for (const nombre of enDisco)
    assert.ok(statSync(new URL(nombre, carpeta)).size > 1024, nombre + ' parece vacío');
});

test('el nombre del archivo sale del momento del acceso', () => {
  assert.equal(readerVoiceSound('daniel', true, 'entry'), 'lector/daniel-entrada');
  assert.equal(readerVoiceSound('daniel', true, 'exit'), 'lector/daniel-salida');
  // Denegado manda sobre la dirección: no existe «salida denegada» aparte.
  assert.equal(readerVoiceSound('daniel', false, 'entry'), 'lector/daniel-denegado');
  assert.equal(readerVoiceSound('daniel', false, 'exit'), 'lector/daniel-denegado');
});

test('la preferencia guardada se reconoce y una inventada cae en la voz del dispositivo', () => {
  for (const voz of readerVoices) {
    const id = readerVoiceId(voz);
    assert.equal(accessVoiceMode(id), id, id);
    assert.equal(findReaderVoice(id)?.id, voz.id);
  }
  for (const malo of ['lector:', 'lector:nadie', 'lector:../secreto', 'otro:daniel', '', null, 7])
    assert.equal(accessVoiceMode(malo), '', String(malo));
});

test('las voces se presentan sin repetirse y con su género', () => {
  assert.equal(new Set(readerVoices.map((voz) => voz.id)).size, readerVoices.length);
  assert.equal(new Set(readerVoices.map((voz) => voz.name)).size, readerVoices.length);
  for (const voz of readerVoices) {
    assert.match(voz.id, /^[a-z]+$/, voz.id);
    assert.ok(voz.gender === 'female' || voz.gender === 'male', voz.id);
  }
});
