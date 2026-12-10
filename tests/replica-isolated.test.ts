import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDatabase } from '../server/database.ts';
import { ReplicaClient } from '../server/replica-client.ts';

function client(isolated: boolean) {
  if (isolated) process.env.GYMPASS_SYNC_DISABLED = '1';
  else delete process.env.GYMPASS_SYNC_DISABLED;
  const root = mkdtempSync(join(tmpdir(), 'gympass-replica-'));
  const db = new SqliteDatabase(':memory:');
  const replica = new ReplicaClient(db, root, {} as any, () => {});
  return { replica, db, cleanup: () => { db.close(); rmSync(root, { recursive: true, force: true }); delete process.env.GYMPASS_SYNC_DISABLED; } };
}
const state = (conflict: string | null) => JSON.stringify({ base: { tables: [], triggers: [], assets: {}, revision: 1, expires_at: Date.now() + 86400000, issued_at: 1, installation_id: 'x', gym_id: 'g', user: { id: 'u' } }, pending: null, conflict, revoked: false, last_success: 1, last_error: '', last_clock: 0 });

test('en local independiente un conflicto antiguo no bloquea el logo ni el personal', (t) => {
  const { replica, db, cleanup } = client(true);
  t.after(cleanup);
  (replica as any).configuration = { server: 'https://gympass.site', gym_id: 'g', user_id: 'u', token: 't', device_id: 'd' };
  db.raw.prepare('INSERT INTO replica_state VALUES(1,?)').run(state('conflicto'));
  assert.doesNotThrow(() => replica.requireWritable());
});

test('con servidor, un conflicto sigue bloqueando las escrituras', (t) => {
  const { replica, db, cleanup } = client(false);
  t.after(cleanup);
  (replica as any).configuration = { server: 'https://gympass.site', gym_id: 'g', user_id: 'u', token: 't', device_id: 'd' };
  db.raw.prepare('INSERT INTO replica_state VALUES(1,?)').run(state('conflicto'));
  assert.throws(() => replica.requireWritable(), /conflicto/);
});

test('en local independiente ninguna operación llega al servidor', async (t) => {
  const { replica, cleanup } = client(true);
  t.after(cleanup);
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw Error('no debe consultarse'); }) as any;
  t.after(() => { globalThis.fetch = original; });
  await assert.rejects(replica.link({ email: 'a@b.c', password: 'x' }), /local independiente/);
  assert.equal(calls, 0);
});
