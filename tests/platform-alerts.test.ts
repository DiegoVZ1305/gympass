import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../server/platform-store.ts';
import {
  alertSettings,
  alertsMessage,
  collectAlerts,
  markAlertsSent,
  pendingAlerts,
  setAlertSettings,
} from '../server/platform-alerts.ts';

const day = 86400_000;

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'gympass-avisos-'));
  const store = new PlatformStore(root);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const owner = await store.bootstrap({ name: 'Owner', email: 'owner@test.com', password: 'Prueba123456' });
  const gym = store.createGym(owner, { name: 'Centro', slug: 'centro' });
  store.markGymProvisioned(gym.id);
  const invitation = store.invite(owner, gym.id, { name: 'Ana', email: 'ana@test.com', role: 'admin' });
  await store.acceptInvitation({ token: invitation.token, password: 'Prueba123456' });
  store.updateGym(owner, gym.id, { status: 'active' });
  return { store, owner, gym };
}

test('los avisos salen cuando toca, se ajustan y no se repiten', async (t) => {
  const { store, owner, gym } = await fixture(t);
  const now = Date.parse('2026-06-15T12:00:00Z');
  // Mensualidad vencida hace tiempo y términos sin firmar desde el alta.
  store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 15000,
    start_month: '2026-04',
    due_day: 10,
    plan: 'monthly',
  });
  store.billing.account(owner, gym.id);
  store.raw.prepare('UPDATE gyms SET created_at=? WHERE id=?').run(now - 40 * day, gym.id);

  const context = {
    disk: { free_bytes: 5 * 1024 ** 3, total_bytes: 100 * 1024 ** 3 },
    backupFailedAt: now,
    lastAccess: { [gym.id]: now - 30 * day },
  };
  const alerts = collectAlerts(store, context, now);
  const keys = alerts.map((alert) => alert.key.split(':')[0]).sort();
  assert.deepEqual([...new Set(keys)], ['backup', 'disk', 'overdue', 'quiet', 'terms']);
  assert.match(alertsMessage(alerts), /Queda poco disco/);

  // Mandados una vez, dejan de estar pendientes.
  assert.equal(pendingAlerts(store.raw, alerts).length, alerts.length);
  markAlertsSent(store.raw, alerts, now);
  assert.equal(pendingAlerts(store.raw, collectAlerts(store, context, now)).length, 0);
  // Al día siguiente el disco vuelve a avisar, porque sigue lleno hoy. La copia fallida no:
  // su aviso es el de aquel fallo, no uno nuevo. El del gimnasio tampoco se repite.
  const tomorrow = now + day;
  const again = pendingAlerts(store.raw, collectAlerts(store, context, tomorrow)).map((alert) =>
    alert.key.split(':')[0],
  );
  assert.deepEqual([...new Set(again)].sort(), ['disk']);
  // Un fallo nuevo sí vuelve a avisar.
  const fresh = pendingAlerts(
    store.raw,
    collectAlerts(store, { ...context, backupFailedAt: tomorrow }, tomorrow),
  ).map((alert) => alert.key.split(':')[0]);
  assert.deepEqual([...new Set(fresh)].sort(), ['backup', 'disk']);
});

test('los umbrales mandan: con el disco holgado y sin retraso no hay nada que avisar', async (t) => {
  const { store, owner, gym } = await fixture(t);
  const now = Date.parse('2026-06-15T12:00:00Z');
  store.raw.prepare('UPDATE gyms SET created_at=? WHERE id=?').run(now - 2 * day, gym.id);
  const quiet = collectAlerts(
    store,
    { disk: { free_bytes: 60 * 1024 ** 3, total_bytes: 100 * 1024 ** 3 }, lastAccess: { [gym.id]: now - day } },
    now,
  );
  assert.deepEqual(quiet, []);

  // Apagados, no sale ninguno aunque el disco este lleno.
  setAlertSettings(store, owner, {
    enabled: false,
    disk_percent: 90,
    overdue_days: 5,
    quiet_days: 14,
    terms_days: 7,
  });
  assert.equal(alertSettings(store.raw).enabled, false);
  assert.deepEqual(
    collectAlerts(store, { disk: { free_bytes: 1024, total_bytes: 100 * 1024 ** 3 } }, now),
    [],
  );

  // Y los valores se validan antes de guardarse.
  for (const bad of [{ disk_percent: 10 }, { overdue_days: 0 }, { quiet_days: 999 }, { terms_days: 1.5 }])
    assert.throws(
      () =>
        setAlertSettings(store, owner, {
          enabled: true,
          disk_percent: 90,
          overdue_days: 5,
          quiet_days: 14,
          terms_days: 7,
          ...bad,
        }),
      { status: 400 },
      JSON.stringify(bad),
    );
});

test('un gimnasio archivado o dado de baja no genera avisos', async (t) => {
  const { store, owner, gym } = await fixture(t);
  const now = Date.parse('2026-06-15T12:00:00Z');
  store.raw.prepare('UPDATE gyms SET created_at=? WHERE id=?').run(now - 40 * day, gym.id);
  const context = { lastAccess: { [gym.id]: now - 60 * day } };
  assert.ok(collectAlerts(store, context, now).length > 0);
  store.updateGym(owner, gym.id, { archived: true });
  assert.deepEqual(collectAlerts(store, context, now), []);
  store.updateGym(owner, gym.id, { archived: false });
  store.deleteGym(owner, gym.id);
  assert.deepEqual(collectAlerts(store, context, now), []);
});

test('solo un superadministrador cambia los avisos', async (t) => {
  const { store } = await fixture(t);
  const admin = await store.login({ email: 'ana@test.com', password: 'Prueba123456' });
  assert.throws(
    () =>
      setAlertSettings(store, admin.session.user, {
        enabled: true,
        disk_percent: 80,
        overdue_days: 5,
        quiet_days: 14,
        terms_days: 7,
      }),
    { status: 403 },
  );
});
