import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '../server/database.ts';
import { Service } from '../lib/service.ts';
import { PosService } from '../lib/pos.ts';

const day = 86400_000;

async function fixture(t: test.TestContext, role: 'admin' | 'operator' = 'admin') {
  // Mediodía local: adelantar días completos no cambia de fecha por el huso.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T16:00:00Z') });
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  db.raw.exec("INSERT INTO settings(id,owner,name,timezone) VALUES(1,'owner','Gym','America/La_Paz')");
  const admin = new Service(db, { id: 'owner', email: 'admin@example.test', name: 'Admin', role: 'admin' });
  const service =
    role === 'admin'
      ? admin
      : new Service(db, { id: 'caja', email: 'caja@example.test', name: 'Caja', role: 'operator' });
  const pos = new PosService(service);
  const person = await admin.savePerson({
    name: 'Ana Pérez',
    document: 'CI-15',
    kind: 'member',
    status: 'active',
    phone: '59171234567',
  });
  // El plan empieza hoy: en cuanto pasa un día ya no se puede anular, que es el caso real.
  const plan = await new PosService(admin).savePlan({
    name: 'Mensual',
    unit: 'months',
    duration: 1,
    price_cents: 19000,
  });
  const sell = (payment_method: 'cash' | 'transfer' | 'card' = 'transfer', start_date?: string) =>
    new PosService(admin).checkout({
      request_id: randomUUID(),
      person_id: person.id,
      payment_method,
      ...(start_date ? { start_date } : {}),
      lines: [{ kind: 'plan', id: plan.id, quantity: 1 }],
    });
  return { db, pos, sell, person };
}

test('corregir la forma de cobro mueve la venta de columna y deja el rastro', async (t) => {
  const { pos, sell } = await fixture(t);
  const sale = await sell('transfer');
  const fixed = await pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: 'Se cobró en efectivo' });
  assert.equal(fixed.payment_method, 'cash');
  assert.equal(fixed.method_fixed_from, 'transfer');
  assert.equal(fixed.method_fixed_reason, 'Se cobró en efectivo');
  assert.equal(fixed.method_fixed_by, 'admin@example.test');
  assert.equal(typeof fixed.method_fixed_at, 'number');
  // Ni el importe ni el plan se tocan: no es una devolución.
  assert.equal(fixed.total_cents, sale.total_cents);
  assert.equal(fixed.status, 'paid');
  assert.deepEqual(
    fixed.memberships.map((m) => [m.status, m.start_date, m.end_date]),
    sale.memberships.map((m) => [m.status, m.start_date, m.end_date]),
  );
});

test('se corrige aunque el plan ya empezó y la venta ya no se pueda anular', async (t) => {
  const { db, pos, sell, person } = await fixture(t);
  const sale = await sell('transfer');
  // Una entrada del socio consume el plan: a partir de aquí anular está prohibido.
  const event = db.raw
    .prepare(
      `INSERT INTO events(request_key,payload_hash,person_id,person_name,zone_id,zone_name,direction,method,
       allowed,reason,actor,occurred_at,local_date)
       VALUES(?,'hash',?,'Ana Pérez','general','General','entry','qr',1,'ok','admin@example.test',?,?)
       RETURNING id`,
    )
    .get(randomUUID(), person.id, Date.now(), '2026-12-01') as { id: number };
  assert.equal(
    db.raw.prepare('SELECT COUNT(*) n FROM pos_membership_uses WHERE event_id=?').get(event.id)!.n,
    1,
    'la entrada debe consumir el plan por el disparador pos_access_use',
  );
  t.mock.timers.tick(3 * day);
  // Este es el callejón sin salida que reportó el gimnasio: con el socio ya dentro, ni anular se puede.
  await assert.rejects(pos.voidSale(sale.id, { reason: 'Mal cobrada' }), /ya comenzó o se consumió una sesión/);
  const fixed = await pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: 'Se anotó QR por error' });
  assert.equal(fixed.payment_method, 'cash');
  assert.equal(fixed.method_fixed_from, 'transfer');
});

test('el arqueo del día pasa el importe a la forma de cobro corregida', async (t) => {
  const { pos, sell } = await fixture(t);
  const sale = await sell('transfer');
  const range = new URLSearchParams({ period: 'day', from: '2026-12-01', to: '2026-12-01' });
  const before = (await pos.report(range)).by_method;
  assert.deepEqual(
    before.map((row) => [row.payment_method, row.total_cents]),
    [['transfer', 19000]],
  );
  await pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: 'Entró en efectivo' });
  const after = (await pos.report(range)).by_method;
  assert.deepEqual(
    after.map((row) => [row.payment_method, row.total_cents]),
    [['cash', 19000]],
  );
});

test('una venta anulada ya no cambia de forma de cobro', async (t) => {
  const { pos, sell } = await fixture(t);
  const sale = await sell('transfer', '2027-06-01');
  await pos.voidSale(sale.id, { reason: 'Cobro duplicado' });
  await assert.rejects(
    pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: 'Tarde' }),
    /anulada ya no cambia/,
  );
});

test('repetir la misma forma de cobro se rechaza y no ensucia el rastro', async (t) => {
  const { db, pos, sell } = await fixture(t);
  const sale = await sell('cash');
  await assert.rejects(
    pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: 'Sin cambio' }),
    /ya está registrada con esa forma de cobro/,
  );
  assert.equal(db.raw.prepare('SELECT method_fixed_at FROM pos_sales WHERE id=?').get(sale.id)!.method_fixed_at, null);
});

test('el motivo y una forma de cobro conocida son obligatorios', async (t) => {
  const { pos, sell } = await fixture(t);
  const sale = await sell('transfer');
  await assert.rejects(pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: ' ' }));
  await assert.rejects(pos.fixSaleMethod(sale.id, { payment_method: 'qr' as never, reason: 'Motivo' }));
});

test('la corrección es solo del administrador: el cajero no la puede hacer', async (t) => {
  const { pos, sell } = await fixture(t, 'operator');
  const sale = await sell('transfer');
  await assert.rejects(pos.fixSaleMethod(sale.id, { payment_method: 'cash', reason: 'Lo cobré yo' }));
});

test('la base rechaza cambiar la forma de cobro sin dejar rastro', async (t) => {
  const { db, sell } = await fixture(t);
  const sale = await sell('transfer');
  assert.throws(
    () => db.raw.prepare("UPDATE pos_sales SET payment_method='cash' WHERE id=?").run(sale.id),
    /POS_METHOD_TRAIL/,
  );
  assert.equal(
    db.raw.prepare('SELECT payment_method FROM pos_sales WHERE id=?').get(sale.id)!.payment_method,
    'transfer',
  );
});

test('con el plan ya en uso se puede anular, pero solo pidiendolo expresamente', async (t) => {
  const { db, pos, sell, person } = await fixture(t);
  const sale = await sell('cash');
  db.raw
    .prepare(
      `INSERT INTO events(request_key,payload_hash,person_id,person_name,zone_id,zone_name,direction,method,
       allowed,reason,actor,occurred_at,local_date)
       VALUES(?,'hash',?,'Ana Pérez','general','General','entry','qr',1,'ok','admin@example.test',?,?)`,
    )
    .run(randomUUID(), person.id, Date.now(), '2026-12-01');
  // Sin la confirmación sigue prohibido, y el mensaje dice cómo seguir.
  await assert.rejects(pos.voidSale(sale.id, { reason: 'Socio equivocado' }), /confirma que quieres anular un plan en uso/);
  assert.equal(db.raw.prepare('SELECT status FROM pos_sales WHERE id=?').get(sale.id)!.status, 'paid');
  // Con la confirmación se anula: el plan deja de valer y la entrada sigue en el historial.
  const voided = await pos.voidSale(sale.id, { reason: 'Socio equivocado', void_started: true });
  assert.equal(voided.status, 'void');
  assert.equal(voided.void_started, 1);
  assert.deepEqual([...new Set(voided.memberships.map((m) => m.status))], ['void']);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM pos_membership_uses').get()!.n, 1);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM events').get()!.n, 1);
});

test('el plazo de dos dias sigue en pie aunque se confirme el plan en uso', async (t) => {
  const { pos, sell } = await fixture(t);
  const sale = await sell('cash');
  t.mock.timers.tick(3 * day);
  await assert.rejects(
    pos.voidSale(sale.id, { reason: 'Tarde', void_started: true }),
    /dentro de los 2 días/,
  );
});
