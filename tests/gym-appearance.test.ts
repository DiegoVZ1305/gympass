import test from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDatabase } from '../server/database.ts';
import { Service } from '../lib/service.ts';
import { gymAppearance, defaultGymAppearance } from '../lib/gym-appearance.ts';
import { componentHarness } from './component-harness.ts';

test('la apariencia se guarda por gimnasio, se valida y respeta los permisos de configuración', async t => {
  const a = new SqliteDatabase(':memory:'), b = new SqliteDatabase(':memory:');
  t.after(() => { a.close(); b.close(); });
  for (const db of [a, b]) db.raw.exec("INSERT INTO settings(id,owner,name) VALUES(1,'admin','Gym')");
  const actor = { id: 'admin', email: 'admin@example.test', name: 'Admin', role: 'admin' as const };
  const service = new Service(a, actor);
  await service.updateSettings({ ui_theme: 'dark', ui_accent: '#2455A4', ui_density: 'compact' });
  assert.deepEqual(gymAppearance(a.raw.prepare('SELECT * FROM settings').get()!), { theme: 'dark', accent: '#2455a4', density: 'compact' });
  assert.deepEqual(gymAppearance(b.raw.prepare('SELECT * FROM settings').get()!), defaultGymAppearance);
  for (const patch of [{ ui_theme: 'system' }, { ui_accent: 'red' }, { ui_density: 'wide' }]) await assert.rejects(service.updateSettings(patch));
  await assert.rejects(new Service(a, { ...actor, role: 'operator' }).updateSettings({ ui_theme: 'light' }), /permiso|administrador|rol/i);
  assert.equal(a.raw.prepare('SELECT COUNT(*) n FROM audit').get()!.n, 1);
});

test('cada cuenta elige su apariencia y la del gimnasio solo vale mientras no elija', async t => {
  const stored = new Map<string, string>();
  const h = componentHarness({ Event, window: { addEventListener() {}, dispatchEvent() {} }, localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } }, document: { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } }, querySelector: () => null } });
  t.after(() => h.cleanup());
  const p = h.load('../src/preferences.ts');
  const seen = () => { const { theme, accent, density } = h.render(p.usePreferences) as any; return [theme, accent, density].join(); };
  const gym = { ui_theme: 'light', ui_accent: '#2455a4', ui_density: 'compact' };
  p.setPreferencesUser('admin@gym.test');
  p.setGymAppearance(gym);
  assert.equal(seen(), 'light,#2455a4,compact');
  await p.saveAppearance({ theme: 'dark' });
  assert.equal(seen(), 'dark,#2455a4,compact');
  // Otra cuenta en el mismo equipo sigue viendo la del gimnasio y puede elegir la suya.
  p.setPreferencesUser('cajero@gym.test');
  assert.equal(seen(), 'light,#2455a4,compact');
  await p.saveAppearance({ accent: '#75516f', density: 'comfortable' });
  assert.equal(seen(), 'light,#75516f,comfortable');
  p.setPreferencesUser('admin@gym.test');
  assert.equal(seen(), 'dark,#2455a4,compact');
  // Recargar los datos del gimnasio no pisa lo que la cuenta eligió.
  p.setGymAppearance({ ...gym, ui_accent: '#356653' });
  assert.equal(seen(), 'dark,#356653,compact');
});

test('la apariencia guardada en la cuenta sigue a otro equipo y lo que no se pudo enviar se reintenta', async t => {
  const device = () => {
    const stored = new Map<string, string>();
    const h = componentHarness({ Event, window: { addEventListener() {}, dispatchEvent() {} }, localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } }, document: { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } }, querySelector: () => null } });
    t.after(() => h.cleanup());
    const p = h.load('../src/preferences.ts');
    p.setPreferencesUser('cajero@gym.test');
    return { p, seen: () => (h.render(p.usePreferences) as any).theme };
  };
  const gym = { ui_theme: 'light' };
  let account: object | null = null;
  let online = true;
  const save = async (value: object) => {
    if (!online) throw Error('sin conexión');
    account = JSON.parse(JSON.stringify(value));
  };
  const first = device();
  first.p.setGymAppearance(gym, account, save);
  assert.equal(await first.p.saveAppearance({ theme: 'dark' }), true);
  const second = device();
  second.p.setGymAppearance(gym, account, save);
  assert.equal(second.seen(), 'dark');
  online = false;
  assert.equal(await second.p.saveAppearance({ theme: 'light' }), false);
  // Al volver a abrir con conexión, lo pendiente gana a lo que había en la cuenta y se envía.
  online = true;
  second.p.setGymAppearance(gym, account, save);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.seen(), 'light');
  assert.deepEqual(account, { theme: 'light' });
  first.p.setGymAppearance(gym, account, save);
  assert.equal(first.seen(), 'light');
});
