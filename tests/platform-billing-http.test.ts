import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../server/platform-store.ts';
import { createPlatformApi } from '../server/platform-api.ts';

test('central HTTP billing enforces superadmin, gym isolation, idempotency and archive filtering', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gympass-billing-http-'));
  const store = new PlatformStore(root);
  const owner = await store.bootstrap({ name: 'Dueño', email: 'owner@test.com', password: '123456' });
  const gym = store.createGym(owner, { name: 'Centro', slug: 'centro' });
  store.markGymProvisioned(gym.id);
  const invite = store.invite(owner, gym.id, { name: 'Ana', email: 'ana@test.com', role: 'admin' });
  await store.acceptInvitation({ token: invite.token, password: '123456' });
  const other = store.createGym(owner, { name: 'Otro', slug: 'otro' });
  const ownerLogin = await store.login({ email: owner.email, password: '123456' });
  const adminLogin = await store.login({ email: 'ana@test.com', password: '123456' });
  const handler = createPlatformApi(store, { provisionGym: async () => {} });
  const server = createServer((req, res) => void handler(req, res, new URL(req.url!, 'http://localhost')));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/platform`;
  async function request(path: string, method = 'GET', input?: unknown, token = ownerLogin.token) {
    const res = await fetch(origin + path, {
      method,
      headers: { Cookie: 'gympass_platform=' + token, 'Content-Type': 'application/json' },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    return { status: res.status, data: await res.json() };
  }
  const current = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
  }).format(Date.now());
  const route = `/gyms/${gym.id}/billing`;
  assert.equal((await request(route, 'GET', undefined, adminLogin.token)).status, 403);
  assert.equal((await request(route, 'GET', undefined, '')).status, 401);
  assert.equal(
    (await request(route, 'PATCH', { monthly_fee_cents: 15000, start_month: current, due_day: 28, plan: 'semanal' }))
      .status,
    400,
  );
  const account = await request(route, 'PATCH', {
    monthly_fee_cents: 15000,
    start_month: current,
    due_day: 28,
    plan: 'monthly',
  });
  assert.equal(account.status, 200, JSON.stringify(account.data));
  const payment = {
    request_id: 'http-payment',
    charge_id: account.data.charges[0].id,
    amount_cents: 5000,
    paid_on: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(Date.now()),
    method: 'cash',
  };
  const paid = await request(route + '/payments', 'POST', payment);
  assert.equal(paid.status, 201, JSON.stringify(paid.data));
  assert.equal((await request(route + '/payments', 'POST', payment)).data.payment.id, paid.data.payment.id);
  assert.equal((await request(route + '/payments', 'POST', { ...payment, amount_cents: 1000 })).status, 409);
  assert.equal(
    (await request(`/gyms/${other.id}/billing/payments`, 'POST', { ...payment, request_id: 'wrong-gym' })).status,
    404,
  );
  assert.equal((await request(route + '/payments', 'POST', payment, adminLogin.token)).status, 403);
  assert.equal(
    (
      await request(`/gyms/${other.id}/billing/payments/${paid.data.payment.id}/void`, 'POST', {
        reason: 'Error de caja',
      })
    ).status,
    404,
  );
  assert.equal(
    (await request(route + `/payments/${paid.data.payment.id}/void`, 'POST', { reason: 'Error de caja' })).status,
    200,
  );
  assert.equal((await request(route)).data.balance_cents, 15000);
  const summary = await request('/billing?month=' + current);
  assert.equal(summary.status, 200);
  assert.equal(summary.data.balance_cents, 15000);
  assert.equal((await request('/billing?month=' + current, 'GET', undefined, adminLogin.token)).status, 403);
  assert.equal(
    (await request(`/gyms/${gym.id}`, 'PATCH', { archived: true, contact_email: 'pay@test.com' })).status,
    200,
  );
  assert.equal(
    (await request('/gyms')).data.gyms.some((g: any) => g.id === gym.id),
    false,
  );
  assert.equal((await request('/gyms?archived=1')).data.gyms[0].id, gym.id);
  assert.equal((await request('/gyms?archived=1', 'GET', undefined, adminLogin.token)).data.gyms.length, 0);
  assert.equal((await request(`/gyms/${gym.id}`, 'PATCH', { archived: false })).data.gym.contact_email, 'pay@test.com');
  assert.equal((await request(route)).data.config.plan, 'monthly');
  assert.equal((await request(route)).data.gym.created_at > 0, true);
  // Dar de baja saca al gimnasio del resumen de mensualidades, pero su cuenta sigue consultable.
  assert.equal(
    (await request('/billing?month=' + current)).data.rows.some((r: any) => r.gym_id === gym.id),
    true,
  );
  assert.equal((await request(`/gyms/${gym.id}`, 'DELETE')).status, 200);
  assert.equal(
    (await request('/billing?month=' + current)).data.rows.some((r: any) => r.gym_id === gym.id),
    false,
  );
  assert.equal((await request(route)).data.balance_cents, 15000);
});
