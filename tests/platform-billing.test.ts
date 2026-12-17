import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../server/platform-store.ts';

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'gympass-billing-'));
  const store = new PlatformStore(root);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const owner = await store.bootstrap({ name: 'Dueño', email: 'owner@test.com', password: '123456' });
  const gym = store.createGym(owner, { name: 'Centro', slug: 'centro' });
  store.markGymProvisioned(gym.id);
  const invitation = store.invite(owner, gym.id, { name: 'Ana', email: 'ana@test.com', role: 'admin' });
  const admin = await store.acceptInvitation({ token: invitation.token, password: '123456' });
  return { store, owner, gym, admin };
}

test('missing months are charged once, fees are snapshots, and debt never suspends a gym', async (t) => {
  const { store, owner, gym } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  assert.equal(store.billing.account(owner, gym.id).config, null);
  store.billing.configure(owner, gym.id, { monthly_fee_cents: 15000, start_month: '2026-01', due_day: 10, plan: 'monthly' });
  let account = store.billing.account(owner, gym.id);
  assert.deepEqual(
    account.charges.map((c) => c.month),
    ['2026-03', '2026-02', '2026-01'],
  );
  assert.equal(account.balance_cents, 45000);
  assert.equal(account.charges[0].status, 'overdue');
  store.billing.configure(owner, gym.id, { monthly_fee_cents: 20000, start_month: '2026-01', due_day: 20, plan: 'monthly' });
  t.mock.method(Date, 'now', () => Date.parse('2026-04-15T15:00:00Z'));
  account = store.billing.account(owner, gym.id);
  assert.deepEqual(
    account.charges.map((c) => c.amount_cents),
    [20000, 15000, 15000, 15000],
  );
  assert.equal(account.charges[0].status, 'pending');
  assert.equal(store.getGym(gym.id)?.status, 'active');
  assert.equal(store.billing.account(owner, gym.id).charges.length, 4);
});

test('partial payments are atomic, replay-safe and reversible without erasing history', async (t) => {
  const { store, owner, gym } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  store.billing.configure(owner, gym.id, { monthly_fee_cents: 15000, start_month: '2026-03', due_day: 28, plan: 'monthly' });
  const charge = store.billing.account(owner, gym.id).charges[0];
  const input = {
    request_id: 'payment-001',
    charge_id: charge.id,
    amount_cents: 5000,
    paid_on: '2026-03-15',
    method: 'transfer' as const,
    reference: 'QR 100',
  };
  const payment = store.billing.pay(owner, gym.id, input);
  assert.equal(store.billing.pay(owner, gym.id, input).id, payment.id);
  assert.throws(() => store.billing.pay(owner, gym.id, { ...input, amount_cents: 4000 }), { status: 409 });
  assert.throws(() => store.billing.pay(owner, gym.id, { ...input, request_id: 'too-much', amount_cents: 10001 }), {
    status: 409,
  });
  assert.equal(store.billing.account(owner, gym.id).charges[0].status, 'partial');
  store.billing.pay(owner, gym.id, { ...input, request_id: 'remaining', amount_cents: 10000 });
  assert.equal(store.billing.account(owner, gym.id).charges[0].status, 'paid');
  store.billing.voidPayment(owner, gym.id, payment.id, 'Registro duplicado');
  store.billing.voidPayment(owner, gym.id, payment.id, 'Registro duplicado');
  const account = store.billing.account(owner, gym.id);
  assert.equal(account.balance_cents, 5000);
  assert.equal(account.payments.length, 2);
  assert.equal(account.payments.find((p) => p.id === payment.id)?.void_reason, 'Registro duplicado');
  assert.equal(store.billing.pay(owner, gym.id, input).id, payment.id);
});

test('suspension and archive preserve their current month but skip inactive months even without consultation', async (t) => {
  const { store, owner, gym, admin } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-01-15T15:00:00Z'));
  store.billing.configure(owner, gym.id, { monthly_fee_cents: 10000, start_month: '2026-01', due_day: 10, plan: 'monthly' });
  store.updateGym(owner, gym.id, { status: 'suspended' });
  t.mock.method(Date, 'now', () => Date.parse('2026-04-15T15:00:00Z'));
  store.updateGym(owner, gym.id, { status: 'active' });
  store.updateGym(owner, gym.id, {
    archived: true,
    contact_name: 'Cobros',
    contact_email: 'pay@test.com',
    contact_phone: '+591 1234',
  });
  assert.equal(store.listGyms(admin).length, 0);
  assert.equal(store.listGyms(owner).length, 0);
  assert.equal(store.listGyms(owner, 'archived').length, 1);
  assert.throws(() => store.listMembers(admin, gym.id), { status: 403 });
  const login = await store.login({ email: admin.email, password: '123456' });
  await assert.rejects(store.authorize(login.token, gym.id), { status: 403 });
  t.mock.method(Date, 'now', () => Date.parse('2026-07-15T15:00:00Z'));
  store.updateGym(owner, gym.id, { archived: false });
  const account = store.billing.account(owner, gym.id);
  assert.deepEqual(
    account.charges.map((c) => c.month),
    ['2026-07', '2026-04', '2026-01'],
  );
  assert.equal(store.getGym(gym.id)?.contact_email, 'pay@test.com');
});

test('reopening the registry preserves contacts, archived state, charge snapshots and payments', async (t) => {
  const { store, owner, gym } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  store.billing.configure(owner, gym.id, { monthly_fee_cents: 10000, start_month: '2026-01', due_day: 10, plan: 'monthly' });
  const charge = store.billing.account(owner, gym.id).charges[0];
  const payment = store.billing.pay(owner, gym.id, {
    request_id: 'persist',
    charge_id: charge.id,
    amount_cents: 3000,
    paid_on: '2026-03-15',
    method: 'cash',
  });
  store.updateGym(owner, gym.id, { archived: true, contact_email: 'billing@test.com' });
  const reopened = new PlatformStore(store.root);
  try {
    assert.equal(reopened.getGym(gym.id)?.archived, true);
    assert.equal(reopened.getGym(gym.id)?.contact_email, 'billing@test.com');
    const account = reopened.billing.account(owner, gym.id);
    assert.equal(account.balance_cents, 27000);
    assert.equal(account.payments[0].id, payment.id);
    assert.equal(account.config?.monthly_fee_cents, 10000);
    assert.equal(account.charges.length, 3);
  } finally {
    reopened.close();
  }
});

test('reactivating a migrated suspended gym without billing history starts in the current month', async (t) => {
  const { store, owner, gym } = await fixture(t);
  store.updateGym(owner, gym.id, { status: 'suspended' });
  store.raw.prepare('DELETE FROM platform_billing_intervals WHERE gym_id=?').run(gym.id);
  t.mock.method(Date, 'now', () => Date.parse('2026-07-15T15:00:00Z'));
  store.billing.configure(owner, gym.id, { monthly_fee_cents: 10000, start_month: '2026-01', due_day: 10, plan: 'monthly' });
  store.updateGym(owner, gym.id, { status: 'active' });
  assert.deepEqual(
    store.billing.account(owner, gym.id).charges.map((charge) => charge.month),
    ['2026-07'],
  );
});

test('only a live superadmin administers billing and malformed money, dates and due days are rejected', async (t) => {
  const { store, owner, gym, admin } = await fixture(t);
  assert.throws(() => store.billing.account(admin, gym.id), { status: 403 });
  assert.throws(() => store.billing.configure(admin, gym.id, {} as any), { status: 403 });
  const config = { monthly_fee_cents: 10000, start_month: '2026-01', due_day: 28, plan: 'monthly' as const };
  for (const patch of [
    { due_day: 29 },
    { monthly_fee_cents: 1.2 },
    { monthly_fee_cents: -1 },
    { start_month: '2026-13' },
    { plan: 'semanal' as any },
  ])
    assert.throws(() => store.billing.configure(owner, gym.id, { ...config, ...patch }), { status: 400 });
  store.billing.configure(owner, gym.id, config);
  const charge = store.billing.account(owner, gym.id).charges[0];
  assert.throws(
    () =>
      store.billing.pay(owner, gym.id, {
        request_id: 'a',
        charge_id: charge.id,
        amount_cents: 100,
        paid_on: '2026-02-30',
        method: 'cash',
      }),
    { status: 400 },
  );
  store.raw.prepare('UPDATE platform_users SET global_role=? WHERE id=?').run('user', owner.id);
  assert.throws(() => store.billing.account(owner, gym.id), { status: 403 });
});

test('each plan charges its own periods and the one-time payment stops renewing', async (t) => {
  const { store, owner, gym } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 120000,
    start_month: '2026-01',
    due_day: 10,
    plan: 'annual',
  });
  let account = store.billing.account(owner, gym.id);
  assert.deepEqual(
    account.charges.map((charge) => charge.month),
    ['2026-01'],
  );
  assert.equal(account.config?.plan, 'annual');
  // El siguiente cobro del plan anual es el aniversario del mes de inicio.
  t.mock.method(Date, 'now', () => Date.parse('2027-02-15T15:00:00Z'));
  account = store.billing.account(owner, gym.id);
  assert.deepEqual(
    account.charges.map((charge) => charge.month),
    ['2027-01', '2026-01'],
  );
  assert.equal(account.next_due_on, '2026-01-10');
  store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 500000,
    start_month: '2026-01',
    due_day: 10,
    plan: 'one_time',
  });
  t.mock.method(Date, 'now', () => Date.parse('2030-06-15T15:00:00Z'));
  account = store.billing.account(owner, gym.id);
  assert.deepEqual(
    account.charges.map((charge) => charge.month),
    ['2027-01', '2026-01'],
  );
  const pending = [...account.charges].reverse();
  for (const charge of pending)
    store.billing.pay(owner, gym.id, {
      request_id: 'saldar-' + charge.month,
      charge_id: charge.id,
      amount_cents: charge.balance_cents,
      paid_on: '2030-06-15',
      method: 'cash',
    });
  account = store.billing.account(owner, gym.id);
  assert.equal(account.balance_cents, 0);
  // Pago unico saldado: no hay proximo cobro que recordar.
  assert.equal(account.next_due_on, null);
});

test('the account carries the alta date and the contact used to remind the gym', async (t) => {
  const { store, owner, gym } = await fixture(t);
  store.updateGym(owner, gym.id, { contact_name: 'Cobros', contact_phone: '59171234567' });
  const account = store.billing.account(owner, gym.id);
  assert.equal(account.gym.created_at, store.getGym(gym.id)?.created_at);
  assert.equal(account.gym.contact_phone, '59171234567');
  assert.equal(account.gym.contact_name, 'Cobros');
  assert.equal(account.gym.editable, true);
  store.deleteGym(owner, gym.id);
  assert.equal(store.billing.account(owner, gym.id).gym.editable, false);
});

test('a gym given up leaves the monthly summary but keeps its account', async (t) => {
  const { store, owner, gym } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 15000,
    start_month: '2026-03',
    due_day: 10,
    plan: 'monthly',
  });
  assert.equal(store.billing.summary(owner, '2026-03').rows.length, 1);
  store.deleteGym(owner, gym.id);
  const summary = store.billing.summary(owner, '2026-03');
  assert.equal(summary.rows.length, 0);
  assert.equal(summary.balance_cents, 0);
  assert.equal(store.billing.account(owner, gym.id).balance_cents, 15000);
  store.restoreGym(owner, gym.id);
  assert.equal(store.billing.summary(owner, '2026-03').rows.length, 1);
});

test('the summary reports plan, alta, phone and next charge of every gym', async (t) => {
  const { store, owner, gym } = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  store.updateGym(owner, gym.id, { contact_phone: '59171234567' });
  store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 15000,
    start_month: '2026-03',
    due_day: 28,
    plan: 'annual',
  });
  const row = store.billing.summary(owner, '2026-03').rows[0];
  assert.equal(row.plan, 'annual');
  assert.equal(row.contact_phone, '59171234567');
  assert.equal(row.created_at, store.getGym(gym.id)?.created_at);
  assert.equal(row.next_due_on, '2026-03-28');
});

test('cada pago lleva un comprobante correlativo por año', async (t) => {
  const { store, owner, gym } = await fixture(t);
  const other = store.createGym(owner, { name: 'Otro', slug: 'otro' });
  store.markGymProvisioned(other.id);
  // Sin administrador activo un gimnasio no se activa, y sin activarse no genera cargos.
  await store.createMember(owner, other.id, {
    name: 'Luis',
    email: 'luis@test.com',
    password: '123456',
    role: 'admin',
  });
  store.updateGym(owner, other.id, { status: 'active' });
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T15:00:00Z'));
  for (const target of [gym, other])
    store.billing.configure(owner, target.id, {
      monthly_fee_cents: 10000,
      start_month: '2026-03',
      due_day: 28,
      plan: 'monthly',
    });
  const pay = (target: { id: string }, request: string, paidOn: string) =>
    store.billing.pay(owner, target.id, {
      request_id: request,
      charge_id: store.billing.account(owner, target.id).charges[0].id,
      amount_cents: 1000,
      paid_on: paidOn,
      method: 'cash',
    });
  assert.equal(pay(gym, 'uno', '2026-03-10').receipt, '2026-0001');
  // El correlativo es de toda la plataforma, no de cada gimnasio.
  assert.equal(pay(other, 'dos', '2026-03-11').receipt, '2026-0002');
  assert.equal(pay(gym, 'tres', '2026-03-12').receipt, '2026-0003');
  // Repetir la misma operación devuelve el pago de antes, con su mismo número.
  assert.equal(
    store.billing.pay(owner, gym.id, {
      request_id: 'tres',
      charge_id: store.billing.account(owner, gym.id).charges[0].id,
      amount_cents: 1000,
      paid_on: '2026-03-12',
      method: 'cash',
    }).receipt,
    '2026-0003',
  );
  // El año nuevo empieza de uno.
  t.mock.method(Date, 'now', () => Date.parse('2027-02-15T15:00:00Z'));
  assert.equal(pay(gym, 'cuatro', '2027-01-05').receipt, '2027-0001');
  // Anular conserva el número en el historial: el comprobante emitido no se reutiliza.
  const voided = store.billing.account(owner, gym.id).payments.find((entry) => entry.receipt === '2027-0001')!;
  store.billing.voidPayment(owner, gym.id, voided.id, 'Error de caja');
  assert.equal(pay(gym, 'cinco', '2027-01-06').receipt, '2027-0002');
});
