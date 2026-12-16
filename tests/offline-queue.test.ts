import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError, NetworkError } from '../src/api.ts';
import {
  OfflineAccessQueue,
  type QueueIdentity,
  type QueuedAccess,
  type StoredAccess,
  type QueueStore,
} from '../src/offline-queue.ts';

const alice: QueueIdentity = { installation_id: 'installation-one', actor_id: 'actor-alice', role: 'operator' };
const bob: QueueIdentity = { installation_id: 'installation-one', actor_id: 'actor-bob', role: 'admin' };
function movement(id: string, owner: QueueIdentity = alice): QueuedAccess {
  return {
    request_id: id,
    installation_id: owner.installation_id,
    actor_id: owner.actor_id,
    zone_id: 'general',
    zone_name: 'Acceso general',
    direction: 'entry',
    code: 'credential-private',
    queued_at: 100,
    attempts: 0,
  };
}
function memoryStore(initial: StoredAccess[] = []) {
  const rows = new Map(initial.map((row) => [row.request_id, structuredClone(row)]));
  const store: QueueStore = {
    async list() {
      return structuredClone([...rows.values()]);
    },
    async insert(record) {
      if (!rows.has(record.request_id)) rows.set(record.request_id, structuredClone(record));
      return structuredClone(rows.get(record.request_id)!);
    },
    async remove(id) {
      rows.delete(id);
    },
    async update(id, identity, changes) {
      const record = rows.get(id);
      if (!record || record.actor_id !== identity.actor_id || record.installation_id !== identity.installation_id)
        throw new Error('El movimiento no pertenece a esta sesión.');
      rows.set(id, { ...record, ...changes });
    },
  };
  return { store, rows };
}
const approved = { allowed: 1, person_name: 'Private person', reason: 'OK' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('replay sends only the signed-in actor and installation while retaining legacy and other accounts', async () => {
  const legacy = movement('legacy') as StoredAccess;
  delete legacy.actor_id;
  delete legacy.installation_id;
  const { store, rows } = memoryStore([
    movement('alice'),
    movement('bob', bob),
    movement('other-installation', { ...alice, installation_id: 'installation-two' }),
    legacy,
  ]);
  const sent: unknown[] = [];
  const queue = new OfflineAccessQueue(store, async (body) => {
    sent.push(body);
    return approved;
  });
  await queue.setIdentity(alice);
  assert.deepEqual(queue.snapshot(), { pending: 1, held: 0, blocked: 3, legacy: 1, sending: false, lastError: '' });
  assert.deepEqual(await queue.flush(), { sent: 1, failed: 0 });
  assert.deepEqual(sent, [
    {
      request_id: 'alice',
      zone_id: 'general',
      direction: 'entry',
      code: 'credential-private',
      expected_actor_id: 'actor-alice',
      expected_installation_id: 'installation-one',
    },
  ]);
  assert.deepEqual([...rows.keys()], ['bob', 'other-installation', 'legacy']);
});

test('a permanent failure holds its place for the first attempts and the owner can set it aside, without losing the record', async () => {
  const { store, rows } = memoryStore([movement('gone'), { ...movement('valid'), queued_at: 200 }]);
  const calls: string[] = [];
  const queue = new OfflineAccessQueue(store, async (body) => {
    calls.push(body.request_id);
    if (body.request_id === 'gone') throw new HttpError(404, 'Persona no encontrada');
    return approved;
  });
  await queue.setIdentity(alice);
  await queue.flush();
  await queue.flush();
  assert.deepEqual(calls, ['gone', 'gone']);
  assert.equal(rows.size, 2);
  await queue.setReview('gone', true);
  assert.deepEqual(await queue.flush(), { sent: 1, failed: 0 });
  assert.deepEqual([...rows.keys()], ['gone']);
  assert.equal(rows.get('gone')?.code, movement('gone').code);
  assert.equal(rows.get('gone')?.request_id, 'gone');
  assert.equal(rows.get('gone')?.last_error, 'Persona no encontrada');
  assert.equal(queue.snapshot().held, 1);
  const reopened = new OfflineAccessQueue(store, async (body) => {
    calls.push(body.request_id);
    return approved;
  });
  await reopened.setIdentity(alice);
  assert.deepEqual(await reopened.flush(), { sent: 0, failed: 0 });
  await reopened.setReview('gone', false);
  assert.deepEqual(await reopened.flush(), { sent: 1, failed: 0 });
  assert.equal(calls.at(-1), 'gone');
  assert.equal(rows.size, 0);
});

test('a permanent failure sets itself aside on the third attempt and stops blocking the rest', async () => {
  const { store, rows } = memoryStore([movement('gone'), { ...movement('valid'), queued_at: 200 }]);
  const calls: string[] = [];
  const queue = new OfflineAccessQueue(store, async (body) => {
    calls.push(body.request_id);
    if (body.request_id === 'gone') throw new HttpError(404, 'Persona no encontrada');
    return approved;
  });
  await queue.setIdentity(alice);
  // Los dos primeros intentos conservan el orden: nada pasa por delante del movimiento atascado.
  await queue.flush();
  await queue.flush();
  assert.deepEqual(calls, ['gone', 'gone']);
  assert.equal(rows.get('gone')?.review_required, undefined);
  // El tercero lo aparta solo y el siguiente movimiento por fin sale.
  assert.deepEqual(await queue.flush(), { sent: 1, failed: 1 });
  assert.deepEqual(calls, ['gone', 'gone', 'gone', 'valid']);
  assert.equal(rows.get('gone')?.review_required, true);
  assert.equal(rows.get('gone')?.attempts, 3);
  assert.equal(rows.get('gone')?.last_error, 'Persona no encontrada');
  assert.equal(rows.get('gone')?.code, movement('gone').code);
  assert.equal(rows.has('valid'), false);
  assert.match(queue.snapshot().lastError, /apartó/i);
  assert.equal(queue.snapshot().held, 1);
  assert.equal(queue.snapshot().pending, 0);
  // Apartado no es perdido: el operador lo reactiva y conserva su misma clave.
  await queue.setReview('gone', false);
  assert.deepEqual(await queue.flush(), { sent: 0, failed: 1 });
  assert.equal(calls.at(-1), 'gone');
  assert.equal(rows.has('gone'), true);
});

test('a retryable status never sets a movement aside, however many attempts it takes', async () => {
  for (const status of [401, 403, 409, 429, 500, 503]) {
    const { store, rows } = memoryStore([movement('stuck'), { ...movement('behind'), queued_at: 200 }]);
    const queue = new OfflineAccessQueue(store, async () => {
      throw new HttpError(status, 'No autorizado');
    });
    await queue.setIdentity(alice);
    for (let attempt = 0; attempt < 5; attempt++) await queue.flush();
    assert.equal(rows.get('stuck')?.review_required, undefined, `${status} no debe apartar el movimiento`);
    assert.equal(rows.size, 2);
    assert.equal(queue.snapshot().held, 0);
  }
});

test('review lists and changes are limited to the signed-in owner and refuse viewers and active sends', async () => {
  const { store, rows } = memoryStore([movement('alice'), movement('bob', bob)]);
  const entered = deferred<void>();
  const release = deferred<void>();
  const queue = new OfflineAccessQueue(store, async () => {
    entered.resolve();
    await release.promise;
    return approved;
  });
  await queue.setIdentity(alice);
  assert.deepEqual(
    (await queue.reviewRecords()).map((row) => row.request_id),
    ['alice'],
  );
  await assert.rejects(queue.setReview('bob', true), /pertenece/i);
  const sending = queue.flush();
  await entered.promise;
  await assert.rejects(queue.setReview('alice', true), /envío/i);
  release.resolve();
  await sending;
  await queue.setIdentity({ ...bob, role: 'viewer' });
  assert.deepEqual(await queue.reviewRecords(), []);
  await assert.rejects(queue.setReview('bob', true), /permiso/i);
  assert.equal(rows.get('bob')?.review_required, undefined);
});

test('review listing does not reveal records after the identity changes during storage read', async () => {
  const { store } = memoryStore([movement('alice')]);
  const queue = new OfflineAccessQueue(store, async () => approved);
  await queue.setIdentity(alice);
  const release = deferred<StoredAccess[]>();
  store.list = () => release.promise;
  const listing = queue.reviewRecords();
  const switched = queue.setIdentity(bob);
  release.resolve([movement('alice')]);
  await switched;
  assert.deepEqual(await listing, []);
});

test('capture and enqueue refuse a viewer and a capture from an earlier session', async () => {
  const { store, rows } = memoryStore();
  const queue = new OfflineAccessQueue(store, async () => approved);
  await queue.setIdentity(alice);
  const capture = queue.capture(alice);
  await queue.setIdentity(bob);
  await assert.rejects(queue.enqueue(movement('old'), capture), /sesión/i);
  await queue.setIdentity({ ...alice, role: 'viewer' });
  assert.throws(() => queue.capture({ ...alice, role: 'viewer' }), /permiso/i);
  assert.equal(rows.size, 0);
});

test('an existing request id cannot be adopted by another account or assigned to legacy rows', async () => {
  const legacy = movement('legacy') as StoredAccess;
  delete legacy.actor_id;
  const { store, rows } = memoryStore([movement('owned-by-bob', bob), legacy]);
  const queue = new OfflineAccessQueue(store, async () => approved);
  await queue.setIdentity(alice);
  const capture = queue.capture(alice);
  await assert.rejects(queue.enqueue(movement('owned-by-bob'), capture), /identificador/i);
  await assert.rejects(queue.enqueue(movement('legacy'), capture), /identificador/i);
  assert.equal(rows.get('owned-by-bob')?.actor_id, 'actor-bob');
  assert.equal(rows.get('legacy')?.actor_id, undefined);
});

test('enqueue preserves the original request and refuses a changed payload for the same id', async () => {
  const { store, rows } = memoryStore([movement('same')]);
  const queue = new OfflineAccessQueue(store, async () => approved);
  await queue.setIdentity(alice);
  const capture = queue.capture(alice);
  const saved = await queue.enqueue({ ...movement('same'), queued_at: 999 }, capture);
  assert.equal(saved?.queued_at, 100);
  await assert.rejects(queue.enqueue({ ...movement('same'), direction: 'exit' }, capture), /identificador/i);
  assert.equal(rows.get('same')?.direction, 'entry');
});

test('logout or a viewer session never replays movements and reports retained rows', async () => {
  const { store, rows } = memoryStore([movement('alice')]);
  let calls = 0;
  const queue = new OfflineAccessQueue(store, async () => {
    calls++;
    return approved;
  });
  await queue.flush();
  await queue.setIdentity({ ...alice, role: 'viewer' });
  await queue.flush();
  assert.equal(calls, 0);
  assert.equal(rows.size, 1);
  assert.equal(queue.snapshot().pending, 1);
  assert.equal(queue.snapshot().blocked, 1);
});

test('a session switch aborts an in-flight replay and never starts the previous actors next record', async () => {
  const { store, rows } = memoryStore([movement('alice-one'), movement('alice-two'), movement('bob', bob)]);
  const entered = deferred<void>();
  const release = deferred<void>();
  const sent: string[] = [];
  let firstSignal: AbortSignal | undefined;
  const queue = new OfflineAccessQueue(store, async (body, signal) => {
    sent.push(body.request_id);
    if (body.request_id === 'alice-one') {
      firstSignal = signal;
      entered.resolve();
      await release.promise;
      throw new DOMException('Cancelled', 'AbortError');
    }
    return approved;
  });
  await queue.setIdentity(alice);
  const oldFlush = queue.flush();
  await entered.promise;
  await queue.setIdentity(bob);
  const newFlush = queue.flush();
  assert.equal(firstSignal?.aborted, true);
  release.resolve();
  await oldFlush;
  await newFlush;
  assert.deepEqual(sent, ['alice-one', 'bob']);
  assert.deepEqual([...rows.keys()], ['alice-one', 'alice-two']);
  assert.equal(queue.snapshot().lastError, '');
});

for (const status of [401, 403, 409, 500]) {
  test(`HTTP ${status} retains pending movements without deleting or advancing the queue`, async () => {
    const { store, rows } = memoryStore([movement('one'), movement('two')]);
    const queue = new OfflineAccessQueue(store, async () => {
      throw new HttpError(status, 'No autorizado');
    });
    await queue.setIdentity(alice);
    assert.deepEqual(await queue.flush(), { sent: 0, failed: 1 });
    assert.deepEqual([...rows.keys()], ['one', 'two']);
    assert.equal(queue.snapshot().pending, 2);
    assert.ok(queue.snapshot().lastError);
  });
}

test('a network failure retains the original movement and request id', async () => {
  const { store, rows } = memoryStore([movement('one')]);
  const queue = new OfflineAccessQueue(store, async () => {
    throw new NetworkError();
  });
  await queue.setIdentity(alice);
  assert.deepEqual(await queue.flush(), { sent: 0, failed: 0 });
  assert.equal(rows.get('one')?.request_id, 'one');
});

test('a final access denial removes only the processed row and reports its decision', async () => {
  const { store, rows } = memoryStore([movement('denied')]);
  const queue = new OfflineAccessQueue(store, async () => ({
    allowed: 0,
    person_name: 'Alice guest',
    reason: 'BLOCKED',
  }));
  await queue.setIdentity(alice);
  assert.deepEqual(await queue.flush(), { sent: 0, failed: 1 });
  assert.equal(rows.size, 0);
  assert.match(queue.snapshot().lastError, /Alice guest/);
});

test('an old response cannot reveal another accounts movement details after a session change', async () => {
  const { store, rows } = memoryStore([movement('alice')]);
  const entered = deferred<void>();
  const release = deferred<void>();
  const queue = new OfflineAccessQueue(store, async () => {
    entered.resolve();
    await release.promise;
    return { allowed: 0, person_name: 'Alice private guest', reason: 'BLOCKED' };
  });
  await queue.setIdentity(alice);
  const flushing = queue.flush();
  await entered.promise;
  await queue.setIdentity(bob);
  release.resolve();
  await flushing;
  assert.equal(rows.size, 0);
  assert.equal(queue.snapshot().lastError, '');
});
