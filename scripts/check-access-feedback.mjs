import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accessPresentation, accessVoiceMode, feedbackAnnouncement, feedbackSound, feedbackTiming, preferredSpanishVoice,
  readerVoiceSound, soundSlug, soundUrl, uploadedVoice, uploadedVoiceId, uploadedVoiceSound,
} from '../lib/access-feedback.ts';

test('la voz anuncia el movimiento y el nombre, priorizando voces locales en español', () => {
  assert.equal(feedbackAnnouncement('entry', '  Ana   Pérez  '), 'Entrando, Ana Pérez.');
  assert.equal(feedbackAnnouncement('exit', 'José Núñez'), 'Saliendo, José Núñez.');
  assert.equal(feedbackAnnouncement('entry'), 'Entrando.');
  const local = { name: 'Español', lang: 'es-BO', localService: true, default: true };
  const natural = { name: 'Microsoft Dalia Online (Natural)', lang: 'es-MX', localService: false, default: false };
  const english = { ...natural, name: 'English Neural', lang: 'en-US' };
  assert.equal(preferredSpanishVoice([local, english, natural]), local);
  assert.equal(preferredSpanishVoice([local, natural], true, { voiceURI: 'es-MX:Microsoft Dalia Online (Natural)' }), natural);
  assert.equal(feedbackAnnouncement('entry', ' Ana Pérez ', false), 'Acceso denegado, Ana Pérez.');
  assert.equal(preferredSpanishVoice([local, natural], false), local);
  assert.equal(preferredSpanishVoice([english]), undefined);
});

test('los avisos de entrada, salida y rechazo conservan identidad, vigencia y sonidos distintos', () => {
  const event = { allowed: 1, direction: 'entry', person_name: 'Ana Pérez', zone_name: 'General', reason: 'OK',
    membership: { managed: true, valid_until: '2026-12-08', sessions_remaining: 7 } };
  const entry = accessPresentation(event);
  assert.equal(entry.title, 'Entrada registrada');
  assert.equal(entry.initials, 'AP');
  assert.equal(entry.color, '#2e7d4f');
  assert.match(entry.detail, /General · Acceso autorizado/);
  assert.equal(entry.membership, 'Plan vigente hasta 2026-12-08 · 7 sesiones disponibles');
  assert.equal(feedbackSound(event), 'entry');
  const exit = { ...event, direction: 'exit' };
  assert.equal(accessPresentation(exit).title, 'Salida registrada');
  assert.equal(feedbackSound(exit), 'exit');
  const denied = { ...event, allowed: 0, reason: 'MEMBERSHIP_REQUIRED' };
  assert.equal(accessPresentation(denied).title, 'Acceso denegado');
  assert.equal(accessPresentation(denied).color, '#b3261e');
  assert.ok(!accessPresentation(denied).detail.includes('MEMBERSHIP_REQUIRED'));
  assert.equal(feedbackSound(denied), 'denied');
  assert.equal(feedbackTiming.enter + feedbackTiming.hold + feedbackTiming.exit, feedbackTiming.total);
  assert.equal(feedbackTiming.total, 4000);
});

test('una voz subida se reconoce por su forma, no por el catálogo, y cae en el audio que tenga', () => {
  // La preferencia se guarda tal cual: el equipo puede estar sin conexión cuando la elige.
  assert.equal(accessVoiceMode('subida:voz-ana'), 'subida:voz-ana');
  assert.equal(uploadedVoice('subida:voz-ana'), 'voz-ana');
  // `entry` es un audio de la aplicación: nunca es el identificador de una voz subida.
  assert.equal(uploadedVoice('subida:entry'), undefined);
  assert.equal(uploadedVoice('subida:Voz Ana'), undefined);
  assert.equal(accessVoiceMode('subida:Voz Ana'), '');
  assert.equal(uploadedVoiceId('voz-ana'), 'subida:voz-ana');
  assert.equal(soundSlug('  Voz de Ana Pérez  '), 'voz-de-ana-perez');
  assert.equal(soundSlug('¡¿!'), '');

  // Sin audio propio de salida, la salida se anuncia con el de entrada.
  assert.equal(uploadedVoiceSound('voz-ana', true, 'exit', ['entrada', 'denegado']), 'subidas/voz-ana/entrada');
  assert.equal(uploadedVoiceSound('voz-ana', true, 'exit', ['entrada', 'salida', 'denegado']), 'subidas/voz-ana/salida');
  assert.equal(uploadedVoiceSound('voz-ana', false, 'entry'), 'subidas/voz-ana/denegado');
});

test('cada audio sale de su sitio: lo subido de /sonidos y lo del código de /sounds', () => {
  const catalog = { voices: [], replaced: ['denied'], default_voice: '' };
  assert.equal(soundUrl('entry'), '/sounds/entry.wav');
  assert.equal(soundUrl(readerVoiceSound('lily', true, 'entry')), '/sounds/lector/lily-entrada.mp3');
  assert.equal(soundUrl('subidas/voz-ana/entrada'), '/sonidos/voz-ana/entrada');
  // Un audio reemplazado por el superadministrador cambia de dirección sin tocar quien lo pide.
  assert.equal(soundUrl('denied', catalog), '/sonidos/denied/unico');
  assert.equal(soundUrl('entry', catalog), '/sounds/entry.wav');
});
