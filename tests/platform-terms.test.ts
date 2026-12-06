import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { PlatformStore, termsBody, termsVersion } from '../server/platform-store.ts';

async function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'gympass-terminos-'));
  const store = new PlatformStore(root);
  t.after(() => {
    store.close();
    const child = relative(tmpdir(), root);
    assert.ok(child.startsWith('gympass-terminos-') && !child.includes(sep));
    rmSync(root, { recursive: true, force: true });
  });
  const owner = await store.bootstrap({ name: 'Dueña', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = store.createGym(owner, { name: 'Gimnasio Centro', slug: 'gimnasio-centro' });
  return { store, owner, gym };
}

test('crear un gimnasio abre su ticket de términos, pendiente y con el texto de la beta', async (t) => {
  const { store, owner, gym } = await fixture(t);
  assert.equal(store.getGym(gym.id)!.terms_accepted_at, null);
  const terms = store.gymTerms(owner, gym.id);
  assert.equal(terms.accepted_at, null);
  assert.equal(terms.version, termsVersion);
  assert.equal(terms.body, termsBody);
  assert.match(terms.body, /fase beta/);
  assert.equal(terms.gym_name, 'Gimnasio Centro');
});

test('aceptar deja firmado quién y cuándo, queda en la actividad y no se vuelve a firmar', async (t) => {
  const { store, owner, gym } = await fixture(t);
  const accepted = store.acceptTerms(owner, gym.id);
  assert.ok(accepted.accepted_at);
  assert.equal(accepted.accepted_name, 'Dueña');
  assert.equal(accepted.accepted_email, 'owner@example.test');
  assert.equal(store.getGym(gym.id)!.terms_accepted_name, 'Dueña');
  assert.equal(store.listGyms(owner).find((row) => row.id === gym.id)!.terms_accepted_at, accepted.accepted_at);
  const entries = store.listAudit(owner).filter((row: any) => row.action === 'gym.terms.accepted');
  assert.equal(entries.length, 1);
  assert.equal((entries[0] as any).gym_id, gym.id);
  // Repetirlo no cambia la firma original ni añade otra línea a la actividad.
  assert.equal(store.acceptTerms(owner, gym.id).accepted_at, accepted.accepted_at);
  assert.equal(store.listAudit(owner).filter((row: any) => row.action === 'gym.terms.accepted').length, 1);
});
