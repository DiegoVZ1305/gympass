import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { startPlatform } from '../server/platform.ts';
import { platformCopies } from '../server/platform-backup-export.ts';
import { platformBackupsKept } from '../server/tenant-manager.ts';
import { directoryBytes } from '../server/platform-overview.ts';

function cleanup(root: string) {
  const child = relative(tmpdir(), root);
  assert.ok(child.startsWith('gympass-purge-') && !child.includes(sep));
  rmSync(root, { recursive: true, force: true });
}

/** Una plataforma con un gimnasio provisto, su administrador y una sesión de superadministrador. */
async function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'gympass-purge-'));
  const app = await startPlatform({ dataDirectory: root, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    cleanup(root);
  });
  const owner = await app.store.bootstrap({ name: 'Owner', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Centro', slug: 'centro' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  await app.store.createMember(owner, gym.id, {
    name: 'Admin',
    email: 'admin@example.test',
    password: 'Prueba123456',
    role: 'admin',
  });
  const ownerLogin = await app.store.login({ email: 'owner@example.test', password: 'Prueba123456' });
  const adminLogin = await app.store.login({ email: 'admin@example.test', password: 'Prueba123456' });
  const request = (path: string, method = 'GET', token = ownerLogin.token) =>
    fetch(app.url + '/api/platform' + path, {
      method,
      headers: { Cookie: 'gympass_platform=' + token, 'X-Requested-With': 'GymPASS' },
    });
  return { root, app, owner, gym, ownerLogin, adminLogin, request };
}

test('eliminar para siempre un gimnasio dado de baja borra sus datos, sus archivos y su cuenta', async (t) => {
  const { root, app, owner, gym, adminLogin, request } = await fixture(t);
  const store = app.store;
  store.updateGym(owner, gym.id, { status: 'active', contact_phone: '59171234567' });
  store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 15000,
    start_month: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit' })
      .format(Date.now()),
    due_day: 10,
    plan: 'monthly',
  });
  const charge = store.billing.account(owner, gym.id).charges[0];
  store.billing.pay(owner, gym.id, {
    request_id: 'pago-1',
    charge_id: charge.id,
    amount_cents: 5000,
    paid_on: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(Date.now()),
    method: 'cash',
  });
  const onlyThisGym = store.createAnnouncement(owner, {
    title: 'Solo para este',
    body: 'Mantenimiento',
    severity: 'info',
    gym_ids: [gym.id],
  });
  const everyone = store.createAnnouncement(owner, { title: 'Para todos', body: 'Aviso general', severity: 'info' });
  const photos = join(root, 'tenants', gym.id, 'photos');
  mkdirSync(photos, { recursive: true });
  writeFileSync(join(photos, 'socio.webp'), 'Foto');
  // Abrir el gimnasio deja su base abierta: borrar tiene que cerrarla antes.
  await app.tenants.withTenant(gym, async (ctx) => ctx.backups.create('manual'));
  assert.equal(existsSync(join(root, 'backups', gym.id)), true);

  // Sin darlo de baja no se borra, y nunca lo borra una cuenta que no sea superadministrador.
  assert.equal((await request(`/gyms/${gym.id}/purge`, 'DELETE')).status, 409);
  store.deleteGym(owner, gym.id);
  assert.equal((await request(`/gyms/${gym.id}/purge`, 'DELETE', adminLogin.token)).status, 403);
  assert.equal(existsSync(join(root, 'tenants', gym.id)), true);

  assert.equal((await request(`/gyms/${gym.id}/purge`, 'DELETE')).status, 200);

  assert.ok(!store.getGym(gym.id), 'ya no existe la ficha del gimnasio');
  assert.equal(store.listGyms(owner, 'deleted').length, 0);
  assert.equal(existsSync(join(root, 'tenants', gym.id)), false, 'se borra la base y las fotos');
  assert.equal(existsSync(join(root, 'backups', gym.id)), false, 'se borran sus respaldos');
  for (const table of [
    'platform_billing_payments',
    'platform_billing_charges',
    'platform_billing_config',
    'platform_billing_intervals',
    'gym_memberships',
    'gym_terms',
    'invitations',
    'announcement_targets',
  ])
    assert.equal(
      store.raw.prepare(`SELECT COUNT(*) n FROM ${table} WHERE gym_id=?`).get(gym.id)!.n,
      0,
      'quedan filas en ' + table,
    );
  // El aviso dirigido solo a él se va con él: sin destinatarios pasaría a ser un aviso para todos.
  const announcements = store.listAnnouncements(owner).map((entry) => entry.id);
  assert.equal(announcements.includes(onlyThisGym.id), false);
  assert.equal(announcements.includes(everyone.id), true);
  // El registro conserva quién lo borró, ya sin referencia al gimnasio.
  const audit = store.raw.prepare("SELECT entity_id FROM platform_audit WHERE action='gym.purged'").get();
  assert.equal(audit?.entity_id, 'centro');
  assert.equal(store.raw.prepare('SELECT COUNT(*) n FROM platform_audit WHERE gym_id=?').get(gym.id)!.n, 0);
  // La cuenta del administrador sobrevive: podía trabajar en otros gimnasios.
  assert.equal(store.listAccounts(owner).some((account) => account.email === 'admin@example.test'), true);
  // El identificador queda libre otra vez.
  assert.equal(store.createGym(owner, { name: 'Centro nuevo', slug: 'centro' }).slug, 'centro');
});

test('una copia de plataforma se puede borrar y las demás conservan sus archivos', async (t) => {
  const { root, app, gym, adminLogin, request } = await fixture(t);
  const photos = join(root, 'tenants', gym.id, 'photos');
  mkdirSync(photos, { recursive: true });
  writeFileSync(join(photos, 'socio.webp'), 'Foto compartida');
  const first = await app.tenants.snapshotPlatform(app.store.raw);
  await setTimeout(2);
  const second = await app.tenants.snapshotPlatform(app.store.raw);
  const copies = platformCopies(root);
  assert.ok(copies.some((copy) => copy.id === first.id) && copies.some((copy) => copy.id === second.id));
  assert.ok(copies[0].bytes > 0, 'cada copia informa lo que pesa');

  assert.equal((await request('/backups/' + first.id, 'DELETE', adminLogin.token)).status, 403);
  assert.equal((await request('/backups/platform-0000000000000-no-existe', 'DELETE')).status, 404);
  assert.equal((await request('/backups/' + first.id, 'DELETE')).status, 200);

  assert.equal(existsSync(join(root, 'platform-backups', first.id)), false);
  const left = platformCopies(root).map((copy) => copy.id);
  assert.equal(left.includes(first.id), false);
  assert.equal(left.includes(second.id), true);
  // La foto estaba enlazada entre las dos copias: la que queda la conserva entera.
  assert.equal(
    readFileSync(join(root, 'platform-backups', second.id, 'tenants', gym.id, 'photos', 'socio.webp'), 'utf8'),
    'Foto compartida',
  );
  assert.equal(
    app.store.raw.prepare("SELECT COUNT(*) n FROM platform_audit WHERE action='platform.backup_deleted'").get()!.n,
    1,
  );
});

test('la limpieza de copias corre aunque ese dia ya hubiera una copia manual', async (t) => {
  const { root, app } = await fixture(t);
  // Dieciséis copias seguidas, como las que deja un botón de «Copia de plataforma» usado a diario.
  for (let vuelta = 0; vuelta < 16; vuelta++) {
    await app.tenants.snapshotPlatform(app.store.raw);
    await setTimeout(2);
  }
  assert.ok(platformCopies(root).length > platformBackupsKept);
  // La copia automática de hoy no toca, y aun así la limpieza deja el tope.
  await app.tenants.automaticPlatformBackup(app.store.raw);
  const left = platformCopies(root);
  assert.equal(left.length, platformBackupsKept);
  // Se van las más viejas: las que quedan son las últimas por fecha.
  assert.deepEqual(
    [...left].sort((a, b) => b.created_at - a.created_at)[0].id,
    left[0].id,
  );
});

test('el tamaño de las copias cuenta también las fotos que hay dentro', async (t) => {
  const { root, app, gym } = await fixture(t);
  const photos = join(root, 'tenants', gym.id, 'photos');
  mkdirSync(photos, { recursive: true });
  // Una foto reconocible, cuatro niveles adentro de la copia.
  writeFileSync(join(photos, 'socio.webp'), 'x'.repeat(50000));
  await app.tenants.snapshotPlatform(app.store.raw);
  const full = (await directoryBytes(join(root, 'platform-backups'), Infinity)) ?? 0;
  const shallow = (await directoryBytes(join(root, 'platform-backups'))) ?? 0;
  assert.ok(full >= shallow + 50000, `completo ${full} contra tres niveles ${shallow}`);
});
