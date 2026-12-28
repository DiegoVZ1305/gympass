import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '../server/database.ts';
import { posRequest } from '../server/pos-api.ts';
import { offlineManagement } from '../lib/offline-management.ts';
import { Service } from '../lib/service.ts';
import { PosService } from '../lib/pos.ts';
import { componentHarness, componentStubs, findElement, elementText } from './component-harness.ts';

async function fixture(t: test.TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T16:00:00Z') });
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  db.raw.exec("INSERT INTO settings(id,owner,name,timezone) VALUES(1,'owner','Gym','America/La_Paz')");
  const admin = new Service(db, { id: 'owner', email: 'admin@example.test', name: 'Admin', role: 'admin' });
  const cashier = new Service(db, { id: 'caja', email: 'caja@example.test', name: 'Caja', role: 'operator' });
  const pos = new PosService(admin);
  const person = await admin.savePerson({ name: 'Ana Pérez', document: 'CI-15', kind: 'member', status: 'active', phone: '59171234567' });
  const monthly = await pos.savePlan({ name: 'Mensual', unit: 'months', duration: 1, price_cents: 19000 });
  const sessions = await pos.savePlan({ name: 'Diez', unit: 'sessions', duration: 10, price_cents: 9000 });
  const sell = async (plan = monthly, extra = {}) =>
    (await pos.checkout({
      request_id: randomUUID(), person_id: person.id, payment_method: 'cash',
      lines: [{ kind: 'plan', id: plan.id, quantity: 1 }], ...extra,
    })).memberships[0];
  const enter = (local_date: string) =>
    db.raw.prepare(
      `INSERT INTO events(request_key,payload_hash,person_id,person_name,zone_id,zone_name,direction,method,allowed,reason,actor,occurred_at,local_date)
       VALUES(?,'hash',?,'Ana Pérez','general','General','entry','qr',1,'ok','a',?,?)`,
    ).run(randomUUID(), person.id, Date.parse(local_date + 'T16:00:00Z'), local_date);
  return { db, admin, cashier, pos, person, monthly, sessions, sell, enter };
}
const move = (start_date: string, expected_start = '2026-12-20', extra = {}) => ({ start_date, expected_start, ...extra });

test('corregir el inicio recalcula el final, conserva el cobro y deja rastro', async (t) => {
  const { db, pos, sell } = await fixture(t);
  const plan = await sell();
  const before = db.raw.prepare('SELECT * FROM pos_sales').get();
  const result = await pos.fixMembershipStart(plan.id, move('2026-12-15'));
  assert.deepEqual([result.memberships[0].start_date, result.memberships[0].end_date], ['2026-12-15', '2027-01-15']);
  assert.equal(result.valid_until, '2027-01-14');
  assert.deepEqual(db.raw.prepare('SELECT * FROM pos_sales').get(), before);
  const trail = db.raw.prepare("SELECT actor,entity_id FROM audit WHERE action='pos.plan.start_fixed'").all();
  assert.deepEqual(trail.map((row) => ({ ...row })), [{ actor: 'admin@example.test', entity_id: plan.id }]);
});

test('solo el administrador, y también por la web y por la copia local', async (t) => {
  const { admin, cashier, sell } = await fixture(t);
  const plan = await sell();
  await assert.rejects(new PosService(cashier).fixMembershipStart(plan.id, move('2026-12-15')), { status: 403 });
  const web = await posRequest(admin, 'PATCH', ['pos', 'memberships', plan.id], move('2026-12-15'), new URLSearchParams());
  assert.equal(web.status, 200);
  const local: any = await offlineManagement(admin, 'pos/memberships/' + plan.id, 'PATCH', move('2026-12-10', '2026-12-15'));
  assert.equal(local.data.memberships[0].start_date, '2026-12-10');
  await assert.rejects(offlineManagement(cashier, 'pos/memberships/' + plan.id, 'PATCH', move('2026-12-01', '2026-12-10')), { status: 403 });
});

test('las sesiones mueven su plazo los mismos días o usan el que se indique', async (t) => {
  const { pos, sessions, sell } = await fixture(t);
  const plan = await sell(sessions, { sessions_until: '2027-02-10' });
  let fixed = (await pos.fixMembershipStart(plan.id, move('2026-12-15'))).memberships[0];
  assert.deepEqual([fixed.end_date, fixed.sessions_remaining], ['2027-02-06', 10]);
  fixed = (await pos.fixMembershipStart(plan.id, move('2026-12-15', '2026-12-15', { sessions_until: '2027-03-01' }))).memberships[0];
  assert.equal(fixed.end_date, '2027-03-02');
  await assert.rejects(pos.fixMembershipStart(plan.id, move('2026-12-15', '2026-12-15', { sessions_until: '2026-12-01' })), { status: 400 });
});

test('no se cruza con otro plan ni deja fuera una entrada ya registrada', async (t) => {
  const { db, pos, sell, enter } = await fixture(t);
  const first = await sell();
  const renewal = await sell();
  assert.equal(renewal.start_date, '2027-01-20');
  await assert.rejects(pos.fixMembershipStart(renewal.id, move('2027-01-10', '2027-01-20')), /se cruza con «Mensual»/);
  await assert.rejects(pos.fixMembershipStart(first.id, move('2026-12-25')), /se cruza con/);
  await pos.fixMembershipStart(first.id, move('2026-12-15'));
  await pos.fixMembershipStart(renewal.id, move('2027-01-15', '2027-01-20'));
  enter('2026-12-20');
  await pos.fixMembershipStart(renewal.id, move('2027-02-15', '2027-01-15'));
  await assert.rejects(pos.fixMembershipStart(first.id, move('2026-12-21', '2026-12-15')), /ya entró con este plan el 2026-12-20/);
  assert.equal(db.raw.prepare('SELECT start_date FROM pos_memberships WHERE id=?').get(first.id)!.start_date, '2026-12-15');
});

test('rechaza un año mal escrito, un plan anulado y una ficha desactualizada', async (t) => {
  const { db, pos, sell } = await fixture(t);
  const plan = await sell();
  await assert.rejects(pos.fixMembershipStart(plan.id, move('2016-12-15')), /Revisa el año/);
  await assert.rejects(pos.fixMembershipStart(plan.id, move('2026-12-20')), /ya tiene esa fecha/);
  await assert.rejects(pos.fixMembershipStart(plan.id, move('2026-12-15', '2026-12-18')), /otro equipo/);
  await assert.rejects(pos.fixMembershipStart('nadie', move('2026-12-15')), { status: 404 });
  await pos.voidSale(plan.sale_id, { reason: 'Duplicada', void_started: true });
  await assert.rejects(pos.fixMembershipStart(plan.id, move('2026-12-15')), /anulado/);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM audit WHERE action='pos.plan.start_fixed'").get()!.n, 0);
});

test('la ficha muestra el botón solo al administrador y avisa si quedaría vencido', async (t) => {
  const requests: any[] = [];
  const membership = {
    id: 'one', name: 'Mensual', status: 'active', unit: 'months', duration: 1, start_date: '2026-12-20',
    end_date: '2027-01-20', price_cents: 15000, sale_id: 'sale',
  };
  const h = componentHarness();
  t.after(() => h.cleanup());
  const module = h.load('../src/PersonMemberships.tsx', {
    './icons': componentStubs, './browser': { newRequestId: () => 'id' }, './ui': componentStubs, './styles/pos.css': {},
    '../lib/pos-types': h.load('../lib/pos-types.ts'), '../lib/domain': h.load('../lib/domain.ts'),
    './SessionDeadline': { default: 'SessionDeadline' },
    './api': { api: async (path: string, method: string, body: unknown) => {
      requests.push({ path, method, body });
      return { legacy: false, valid: true, sessions_remaining: 0, memberships: [membership] };
    } },
  });
  let admin = false;
  const view = () => module.default({ personId: 'ana', today: '2026-12-28', canFixStart: admin });
  h.render(view);
  assert.doesNotMatch(elementText(await h.settle()), /Corregir fecha/);
  admin = true;
  assert.match(elementText(h.render(view)), /Corregir fecha/);

  const f = componentHarness();
  t.after(() => f.cleanup());
  const { FixStart } = f.load('../src/PersonMemberships.tsx', {
    './icons': componentStubs, './browser': {}, './ui': componentStubs, './styles/pos.css': {},
    '../lib/pos-types': f.load('../lib/pos-types.ts'), '../lib/domain': f.load('../lib/domain.ts'),
    './SessionDeadline': { default: 'SessionDeadline' },
    './api': { api: async (path: string, method: string, body: unknown) => { requests.push({ path, method, body }); return {}; } },
  });
  let done = 0;
  let tree = f.render(() => FixStart({ membership, today: '2026-12-28', onCancel() {}, onDone() { done++; } }));
  const input = () => findElement(tree, (node: any) => node.type === 'input' && node.props.type === 'date');
  assert.equal(findElement(tree, (node: any) => node.type === 'Form').props.submitDisabled, true);
  input().props.onChange({ target: { value: '2026-11-20' } });
  tree = await f.settle();
  assert.match(elementText(tree), /ya estaría vencido/);
  input().props.onChange({ target: { value: '2026-12-15' } });
  tree = await f.settle();
  assert.match(elementText(tree), /al 14 ene de 2027/);
  assert.doesNotMatch(elementText(tree), /ya estaría vencido/);
  await findElement(tree, (node: any) => node.type === 'Form').props.onSubmit(new FormData());
  assert.deepEqual(JSON.parse(JSON.stringify(requests.at(-1))), {
    path: 'pos/memberships/one', method: 'PATCH', body: { start_date: '2026-12-15', expected_start: '2026-12-20' },
  });
  assert.equal(done, 1);
});
