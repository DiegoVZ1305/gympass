import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '../server/database.ts';
import { Service } from '../lib/service.ts';
import { PosService } from '../lib/pos.ts';
import { voidDeadline, voidWindowDays } from '../lib/pos-types.ts';

const day = 86400_000;

async function fixture(t: test.TestContext) {
  // Mediodía local: adelantar días completos no cambia de fecha por el huso.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T16:00:00Z') });
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  db.raw.exec("INSERT INTO settings(id,owner,name,timezone) VALUES(1,'owner','Gym','America/La_Paz')");
  const service = new Service(db, { id: 'owner', email: 'admin@example.test', name: 'Admin', role: 'admin' });
  const pos = new PosService(service);
  const person = await service.savePerson({
    name: 'Ana Pérez',
    document: 'CI-15',
    kind: 'member',
    status: 'active',
    phone: '59171234567',
  });
  const plan = await pos.savePlan({ name: 'Mensual', unit: 'months', duration: 1, price_cents: 19000 });
  const product = await pos.saveProduct({ name: 'Agua', price_cents: 500, stock: 50 });
  // El plan empieza más adelante: así lo único que puede frenar la anulación es el plazo.
  const sellPlan = () =>
    pos.checkout({
      request_id: randomUUID(),
      person_id: person.id,
      payment_method: 'cash',
      start_date: '2027-06-01',
      lines: [{ kind: 'plan', id: plan.id, quantity: 1 }],
    });
  const sellProduct = () =>
    pos.checkout({
      request_id: randomUUID(),
      payment_method: 'cash',
      lines: [{ kind: 'product', id: product.id, quantity: 1 }],
    });
  return { db, pos, sellPlan, sellProduct };
}

test('plazo de anulación: el último día admitido son dos días después de la venta', () => {
  assert.equal(voidWindowDays, 2);
  assert.equal(voidDeadline('2026-12-01'), '2026-12-03');
  assert.equal(voidDeadline('2026-12-30'), '2027-01-01');
  assert.equal(voidDeadline('2027-02-27'), '2027-03-01');
});

test('una venta con plan se anula el mismo día y hasta dos días después', async (t) => {
  const { pos, sellPlan } = await fixture(t);
  assert.equal((await pos.voidSale((await sellPlan()).id, { reason: 'Cobro duplicado' })).status, 'void');
  const segunda = await sellPlan();
  t.mock.timers.tick(2 * day);
  assert.equal((await pos.voidSale(segunda.id, { reason: 'Se arrepintió' })).status, 'void');
});

test('pasados los dos días la venta de un plan ya no se anula y la caja queda intacta', async (t) => {
  const { db, pos, sellPlan } = await fixture(t);
  const sale = await sellPlan();
  t.mock.timers.tick(3 * day);
  await assert.rejects(pos.voidSale(sale.id, { reason: 'Tarde' }), /dentro de los 2 días/);
  assert.equal(db.raw.prepare('SELECT status FROM pos_sales WHERE id=?').get(sale.id)!.status, 'paid');
  assert.equal(db.raw.prepare('SELECT status FROM pos_memberships WHERE sale_id=?').get(sale.id)!.status, 'active');
});

test('la venta de solo productos sigue sin plazo para anularse', async (t) => {
  const { pos, sellProduct } = await fixture(t);
  const sale = await sellProduct();
  t.mock.timers.tick(40 * day);
  assert.equal((await pos.voidSale(sale.id, { reason: 'Devolución' })).status, 'void');
});
