import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Mail } from '../server/mailer.ts';
import { startPlatform } from '../server/platform.ts';

function cleanup(root: string) {
  const child = relative(tmpdir(), root);
  assert.ok(child.startsWith('gympass-agenda-') && !child.includes(sep));
  rmSync(root, { recursive: true, force: true });
}

async function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'gympass-agenda-'));
  const sent: Mail[] = [];
  const app = await startPlatform({
    dataDirectory: root,
    port: 0,
    allowHttp: true,
    sendMail: async (mail) => {
      sent.push(mail);
    },
  });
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
  const request = (path: string, method = 'GET', body?: unknown, token = ownerLogin.token) =>
    fetch(app.url + '/api/platform' + path, {
      method,
      headers: {
        Cookie: 'gympass_platform=' + token,
        'X-Requested-With': 'GymPASS',
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { root, app, owner, gym, ownerLogin, adminLogin, request, sent };
}

const hour = 3600_000;

test('la agenda es solo del superadministrador y guarda sus eventos con su gimnasio', async (t) => {
  const { app, owner, gym, adminLogin, request } = await fixture(t);
  assert.equal((await request('/calendar')).status, 200);
  assert.equal((await request('/calendar', 'GET', undefined, adminLogin.token)).status, 403);
  assert.equal(
    (
      await request(
        '/calendar',
        'POST',
        { title: 'Intento', kind: 'meeting', starts_at: Date.now() + hour },
        adminLogin.token,
      )
    ).status,
    403,
  );

  const created = await request('/calendar', 'POST', {
    title: 'Instalación del lector',
    kind: 'installation',
    starts_at: Date.now() + 24 * hour,
    ends_at: Date.now() + 26 * hour,
    location: 'Av. Banzer',
    notes: 'Llevar cable largo',
    gym_id: gym.id,
    remind_minutes: 60,
  });
  assert.equal(created.status, 201);
  const event = (await created.json()).event;
  assert.equal(event.gym_name, 'Centro');
  assert.equal(event.remind_minutes, 60);
  assert.equal(event.done_at, null);

  // Fechas al revés, tipo inventado y aviso imposible se rechazan.
  for (const patch of [
    { ends_at: Date.now() },
    { kind: 'fiesta' },
    { remind_minutes: 99999 },
    { title: '' },
  ])
    assert.equal(
      (
        await request('/calendar', 'POST', {
          title: 'Otro',
          kind: 'meeting',
          starts_at: Date.now() + 24 * hour,
          ends_at: Date.now() + 25 * hour,
          ...patch,
        })
      ).status,
      400,
      JSON.stringify(patch),
    );

  const updated = await request('/calendar/' + event.id, 'PATCH', {
    title: 'Instalación del lector',
    kind: 'installation',
    starts_at: event.starts_at,
    ends_at: event.ends_at,
    gym_id: gym.id,
    remind_minutes: 60,
    done: true,
  });
  assert.equal(updated.status, 200);
  assert.ok((await updated.json()).event.done_at);

  assert.equal((await request('/calendar/' + event.id, 'DELETE', undefined, adminLogin.token)).status, 403);
  assert.equal((await request('/calendar/' + event.id, 'DELETE')).status, 200);
  assert.equal(app.store.calendar.list(owner).length, 0);
});

test('el recordatorio llega una sola vez al correo de cada superadministrador', async (t) => {
  const { app, owner, sent } = await fixture(t);
  const second = await app.store.createAccount(owner, {
    name: 'Socia',
    email: 'socia@example.test',
    password: 'Prueba123456',
    superadmin: true,
  });
  assert.equal(second.global_role, 'superadmin');
  const event = app.store.calendar.create(owner, {
    title: 'Reunión con Holiday Gym',
    kind: 'meeting',
    // Empieza dentro de media hora y avisa con una hora: el aviso ya toca.
    starts_at: Date.now() + 30 * 60000,
    remind_minutes: 60,
  });
  assert.deepEqual(
    app.store.calendar.pendingReminders().map((pending) => pending.id),
    [event.id],
  );
  await app.maintain();
  const mails = sent.filter((mail) => mail.subject.startsWith('Agenda GymPASS'));
  assert.deepEqual(mails.map((mail) => mail.to).sort(), ['owner@example.test', 'socia@example.test']);
  assert.match(mails[0].text, /Reunión con Holiday Gym/);
  assert.equal(app.store.calendar.pendingReminders().length, 0, 'no se repite');
  await app.maintain();
  assert.equal(sent.filter((mail) => mail.subject.startsWith('Agenda GymPASS')).length, 2);

  // Mover la fecha vuelve a armar el aviso.
  app.store.calendar.update(owner, event.id, {
    title: event.title,
    kind: event.kind,
    starts_at: Date.now() + 20 * 60000,
    remind_minutes: 60,
  });
  assert.equal(app.store.calendar.pendingReminders().length, 1);
});

test('el enlace de agenda publica un .ics válido y deja de servir al rehacerlo', async (t) => {
  const { app, owner, gym, request } = await fixture(t);
  app.store.calendar.create(owner, {
    title: 'Visita; con coma, y punto y coma',
    kind: 'visit',
    starts_at: Date.now() + 2 * hour,
    gym_id: gym.id,
    remind_minutes: 30,
  });
  const linked = await request('/calendar/feed', 'POST');
  assert.equal(linked.status, 200);
  const token = (await linked.json()).token;
  const feed = await fetch(app.url + '/api/platform/calendar.ics?token=' + token);
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get('content-type') ?? '', /text\/calendar/);
  const body = await feed.text();
  assert.match(body, /^BEGIN:VCALENDAR\r\n/);
  assert.match(body, /SUMMARY:Visita\\; con coma\\, y punto y coma/);
  assert.match(body, /TRIGGER:-PT30M/);
  assert.match(body, /END:VCALENDAR\r\n$/);
  assert.equal((await request('/calendar')).status, 200);
  assert.equal((await (await request('/calendar')).json()).feed, true);

  // Rehacer el enlace invalida el anterior, y anularlo deja la agenda sin suscripción.
  const second = (await (await request('/calendar/feed', 'POST')).json()).token;
  assert.notEqual(second, token);
  assert.equal((await fetch(app.url + '/api/platform/calendar.ics?token=' + token)).status, 404);
  assert.equal((await fetch(app.url + '/api/platform/calendar.ics?token=' + second)).status, 200);
  assert.equal((await request('/calendar/feed', 'DELETE')).status, 200);
  assert.equal((await fetch(app.url + '/api/platform/calendar.ics?token=' + second)).status, 404);
  assert.equal((await fetch(app.url + '/api/platform/calendar.ics')).status, 404);
});

test('los vencimientos de las mensualidades salen solos en la agenda y no se editan', async (t) => {
  const { app, owner, gym, request } = await fixture(t);
  app.store.updateGym(owner, gym.id, { status: 'active' });
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit' })
    .format(Date.now());
  app.store.billing.configure(owner, gym.id, {
    monthly_fee_cents: 19000,
    start_month: month,
    due_day: 28,
    plan: 'monthly',
  });
  const events = (await (await request('/calendar')).json()).events as any[];
  const cobro = events.find((event) => event.id.startsWith('cobro:'));
  assert.ok(cobro, 'el vencimiento tiene que aparecer sin agendarlo');
  assert.equal(cobro.readonly, true);
  assert.equal(cobro.kind, 'payment');
  assert.equal(cobro.gym_name, 'Centro');
  assert.match(cobro.title, /190\.00 BOB a Centro/);
  // Nace de la cuenta, asi que no se puede tocar desde la agenda.
  assert.equal((await request('/calendar/' + cobro.id, 'DELETE')).status, 404);

  // Pagado el cargo, el vencimiento desaparece de la agenda sin tocar nada mas.
  const charge = app.store.billing.account(owner, gym.id).charges[0];
  app.store.billing.pay(owner, gym.id, {
    request_id: 'saldar',
    charge_id: charge.id,
    amount_cents: charge.balance_cents,
    paid_on: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(Date.now()),
    method: 'cash',
  });
  const left = (await (await request('/calendar')).json()).events as any[];
  assert.equal(left.some((event) => event.id.startsWith('cobro:')), false);
});
