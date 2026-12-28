import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDatabase } from '../server/database.ts';
import { Service } from '../lib/service.ts';
import { PosService } from '../lib/pos.ts';
import { accessDaysLabel, planDurationLabel } from '../lib/pos-types.ts';
import { accessPresentation } from '../lib/access-feedback.ts';
import { legacyPlanDaysTable, upgradeManagementSnapshot, type SyncSnapshot, type SyncTable } from '../lib/replication.ts';
import { planMembersCsv } from '../src/pos-report-export.ts';
import { componentHarness, componentStubs, findElement, elementText } from './component-harness.ts';

const actor = { id: 'admin', email: 'admin@example.test', name: 'Admin', role: 'admin' as const };
function fixture(t: TestContext) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  db.raw.exec("INSERT INTO settings(id,owner,name,timezone) VALUES(1,'admin','Gym','America/La_Paz')");
  const service = new Service(db, actor);
  const pos = new PosService(service);
  let n = 0;
  const member = (name: string) =>
    service.savePerson({ name, document: 'DOC-' + ++n, kind: 'member', status: 'active', phone: '59171234567' });
  const sell = (person_id: string, id: string, extra = {}) =>
    pos.checkout({
      request_id: crypto.randomUUID(), person_id, payment_method: 'cash', start_date: '2026-01-01',
      lines: [{ kind: 'plan', id, quantity: 1 }], ...extra,
    });
  const scan = (person_id: string, at: string, direction = 'entry') =>
    service.access(
      { person_id, direction, reason: 'Prueba de días', request_id: crypto.randomUUID() }, undefined, new Date(at),
    ) as Promise<any>;
  return { db, service, pos, member, sell, scan };
}
const yearly = { name: 'Lun Mié Vie', unit: 'months', duration: 120, price_cents: 1000 };

test('un plan de lunes, miércoles y viernes solo abre esos días y siempre deja salir', async (t) => {
  const { pos, member, sell, scan } = fixture(t);
  const plan = await pos.savePlan({ ...yearly, access_days: '531' });
  assert.equal(plan.access_days, '135');
  const person = await member('Ana');
  assert.equal((await sell(person.id, plan.id)).memberships[0].access_days, '135');
  // 2026-11-02 es lunes. El día es el del gimnasio (UTC-4), no el de UTC.
  assert.equal((await scan(person.id, '2026-11-02T14:00:00Z')).allowed, 1);
  assert.equal((await scan(person.id, '2026-11-03T03:30:00Z', 'exit')).allowed, 1);
  const denied = await scan(person.id, '2026-11-03T14:00:00Z');
  assert.deepEqual([denied.allowed, denied.reason, denied.membership.access_days], [0, 'PLAN_DAY', '135']);
  assert.match(accessPresentation(denied).detail, /no incluye el día de hoy/);
  assert.match(accessPresentation(denied).membership, /Lun, Mié y Vie/);
  assert.equal((await scan(person.id, '2026-11-04T14:00:00Z')).allowed, 1);
});

test('el rechazo por día no gasta sesiones y un plan sin días sigue abriendo siempre', async (t) => {
  const { db, pos, member, sell, scan } = fixture(t);
  const sessions = await pos.savePlan({ name: 'Doce', unit: 'sessions', duration: 12, price_cents: 1, access_days: '124' });
  const free = await pos.savePlan({ ...yearly, name: 'Libre' });
  const a = await member('Ana'), b = await member('Beto');
  await sell(a.id, sessions.id, { sessions_until: '2099-12-31' });
  await sell(b.id, free.id);
  assert.equal((await scan(a.id, '2026-11-06T14:00:00Z')).reason, 'PLAN_DAY');
  assert.equal(db.raw.prepare('SELECT sessions_remaining n FROM pos_memberships WHERE person_id=?').get(a.id)!.n, 12);
  assert.equal((await scan(a.id, '2026-11-05T14:00:00Z')).allowed, 1);
  assert.equal(db.raw.prepare('SELECT sessions_remaining n FROM pos_memberships WHERE person_id=?').get(a.id)!.n, 11);
  assert.equal((await scan(b.id, '2026-11-08T14:00:00Z')).allowed, 1);
});

test('los días se validan, se conservan si no se envían y no alteran lo ya vendido', async (t) => {
  const { pos, member, sell } = fixture(t);
  for (const access_days of ['', '7', 'lunes']) await assert.rejects(pos.savePlan({ ...yearly, access_days }));
  assert.equal((await pos.savePlan({ ...yearly, access_days: '6543210' })).access_days, null);
  const plan = await pos.savePlan({ ...yearly, access_days: '135' });
  assert.equal((await pos.savePlan({ ...yearly, price_cents: 2000 }, plan.id)).access_days, '135');
  const person = await member('Ana');
  await sell(person.id, plan.id);
  await pos.savePlan({ ...yearly, access_days: '246' }, plan.id);
  assert.equal((await pos.memberships(person.id)).memberships[0].access_days, '135');
  const other = await member('Beto');
  const line = (access_days: string | null) => ({
    lines: [{ kind: 'plan', id: plan.id, quantity: 1, expected_plan: { unit: 'months', duration: 120, access_days } }],
  });
  await assert.rejects(sell(other.id, plan.id, line('135')), /El plan cambió/);
  await sell(other.id, plan.id, line('246'));
  assert.equal(accessDaysLabel('0135'), 'Lun, Mié, Vie y Dom');
  assert.equal(planDurationLabel({ unit: 'months', duration: 1, access_days: '124' }), '1 mes(es) · Lun, Mar y Jue');
});

test('el reporte cuenta los socios vigentes de cada plan', async (t) => {
  const { db, service, pos, member, sell } = fixture(t);
  const a = await pos.savePlan({ ...yearly, name: 'A', access_days: '135' });
  const b = await pos.savePlan({ name: 'B', unit: 'sessions', duration: 5, price_cents: 1 });
  await pos.savePlan({ ...yearly, name: 'Retirado', active: 0 });
  const people = [];
  for (const name of ['Ana', 'Beto', 'Caro', 'Dani', 'Eva', 'Fede']) people.push(await member(name));
  const today = await pos.today();
  await sell(people[0].id, a.id);
  await sell(people[1].id, a.id);
  await sell(people[2].id, a.id, { start_date: '2099-01-01' });
  const until = { start_date: today, sessions_until: '2099-12-31' };
  await sell(people[3].id, b.id, until);
  await sell(people[4].id, b.id, until);
  await sell(people[5].id, a.id);
  db.raw.prepare('UPDATE pos_memberships SET sessions_remaining=0 WHERE person_id=?').run(people[4].id);
  db.raw.prepare("UPDATE people SET status='suspended' WHERE id=?").run(people[5].id);
  const report = await pos.planMembers();
  assert.equal(report.total, 3);
  assert.deepEqual(report.plans.map((p) => [p.name, p.members.map((m) => m.name)]), [['A', ['Ana', 'Beto']], ['B', ['Dani']]]);
  assert.equal(report.plans[1].members[0].valid_until, '2099-12-31');
  assert.match(planMembersCsv(report), /"A","Ana","DOC-1".*"Lun, Mié y Vie"/);
  await assert.rejects(new PosService(new Service(service.db, { ...actor, role: 'operator' })).planMembers());
});

test('una copia anterior viaja sin los días y se amplía al actualizar', (t) => {
  const { db } = fixture(t);
  const tables: SyncTable[] = ['pos_plans', 'pos_memberships'].map((name) => ({
    name, sql: String(db.raw.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name)!.sql),
    columns: (db.raw.prepare(`PRAGMA table_info(${name})`).all() as any[]).map((c) => ({ name: c.name, type: c.type, pk: c.pk })),
    rows: [{ id: 'x', access_days: '135' }],
  }));
  const legacy = tables.map(legacyPlanDaysTable);
  assert.ok(!JSON.stringify(legacy).includes('access_days'));
  const upgraded = upgradeManagementSnapshot({ tables: legacy, triggers: [] } as unknown as SyncSnapshot);
  for (const [i, table] of upgraded.tables.entries()) {
    assert.equal(table.columns.length, tables[i].columns.length);
    assert.equal(table.rows[0].access_days, null);
    assert.match(table.sql!, /access_days TEXT CHECK/);
  }
});

test('el editor marca los días del plan y exige al menos uno', async (t) => {
  const h = componentHarness(); t.after(() => h.cleanup());
  let saved: any;
  const { CatalogEditor } = h.load('../src/Pos.tsx', {
    'react-dom': { createPortal: (value: unknown) => value }, './icons': componentStubs,
    './api': { api: async (_path: string, _method: string, body: any) => { saved = body; return { id: 'plan' }; } },
    './usePeople': {}, './browser': {}, './PersonMemberships': { default: 'PersonMemberships' }, './PhoneField': { default: 'PhoneField' },
    './PosReports': { default: 'PosReports' }, './ShareCredentialButton': { default: 'ShareCredentialButton' }, './ui': componentStubs, './styles/pos.css': {},
    './ui/RecordList': { default: 'RecordList' }, '../lib/domain': {},
  });
  const item = { id: 'p', name: 'Plan', unit: 'months', duration: 1, price_cents: 100, active: 1, access_days: null };
  let tree: any = h.render(() => CatalogEditor({ kind: 'plan', item, onClose() {}, onSaved: async () => {} }));
  const form = new FormData();
  for (const [k, v] of Object.entries({ name: 'Plan', unit: 'months', duration: '1', price: '1', active: '1' })) form.set(k, v);
  const toggle = async (names: string[], checked: boolean) => {
    for (const name of names) {
      const label: any = findElement(tree, (e: any) => e.type === 'label' && elementText(e).includes(name));
      findElement(label, (e: any) => e.props.type === 'checkbox').props.onChange({ target: { checked } });
      tree = await h.settle();
    }
  };
  const submit = () => findElement(tree, (e: any) => e.type === 'Form').props.onSubmit(form);
  await submit();
  assert.equal(saved.access_days, null);
  await toggle(['Martes', 'Jueves', 'Sábado', 'Domingo'], false);
  await submit();
  assert.equal(saved.access_days, '135');
  await toggle(['Lunes', 'Miércoles', 'Viernes'], false);
  await assert.rejects(submit(), /al menos un día/);
});

test('la pantalla muestra el total por plan y despliega sus socios', async (t) => {
  const h = componentHarness(); t.after(() => h.cleanup());
  const members = [{ person_id: 'a', name: 'Ana', document: '1', start_date: '2026-01-01', valid_until: '2026-12-31', sessions_remaining: null, access_days: '135' }];
  const PlanMembers = h.load('../src/PlanMembers.tsx', {
    './icons': componentStubs, './ui': componentStubs, './pos-report-export': {},
    './api': { api: async () => ({ date: '2026-12-01', total: 1, plans: [{ id: 'p', name: 'Mensual', active: 1, access_days: '135', members }] }) },
  }).default;
  h.render(() => PlanMembers());
  let tree: any = await h.settle();
  assert.match(elementText(tree), /Lun, Mié y Vie/);
  assert.doesNotMatch(elementText(tree), /Ana/);
  findElement(tree, (e: any) => e.props.className === 'pos-report-toggle').props.onClick();
  tree = await h.settle();
  assert.match(elementText(tree), /Ana.*Hasta el 31\/12\/2026/);
});
