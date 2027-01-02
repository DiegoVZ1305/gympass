import assert from 'node:assert/strict';
import test from 'node:test';
import { componentHarness, componentStubs, elementText, findElement } from './component-harness.ts';

async function fixture(
  t: test.TestContext,
  options: {
    insecure?: boolean;
    failure?: 'network' | 'server' | 'auth401' | 'auth403';
    storage?: Map<string, string>;
    userId?: string;
    gymId?: string;
  } = {},
) {
  const requests: any[] = [],
    locks: boolean[] = [];
  let fail = options.failure;
  class NetworkError extends Error {}
  class HttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  const cryptoSource = options.insecure
    ? {
        getRandomValues: (bytes: Uint8Array) => {
          bytes.fill(17);
          return bytes;
        },
      }
    : { randomUUID: () => 'payment-request' };
  const storage = options.storage ?? new Map<string, string>();
  const h = componentHarness({
    crypto: cryptoSource,
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  t.after(() => h.cleanup());
  const browser = h.load('../src/browser.ts');
  const account = {
    config: null,
    gym: {
      name: 'Centro',
      created_at: Date.parse('2026-01-05T12:00:00Z'),
      contact_name: 'Cobros',
      contact_email: 'pay@test.com',
      contact_phone: '59171234567',
      editable: true,
    },
    next_due_on: '2026-11-28',
    balance_cents: 15000,
    charges: [
      {
        id: 'charge-one',
        month: '2026-11',
        amount_cents: 15000,
        paid_cents: 0,
        balance_cents: 15000,
        due_on: '2026-11-28',
        status: 'pending',
      },
    ],
    payments: [],
  };
  const { default: PlatformBilling } = h.load('../src/PlatformBilling.tsx', {
    './ui': componentStubs,
    './PhoneField': { default: 'PhoneField' },
    './browser': browser,
    './styles/platform-billing.css': {},
    './api': {
      NetworkError,
      HttpError,
      api: async (_path: string, method: string, body: any) => {
        if (method !== 'POST') return account;
        requests.push(body);
        if (fail)
          throw fail === 'network'
            ? new NetworkError('Sin respuesta')
            : new HttpError(fail === 'auth401' ? 401 : fail === 'auth403' ? 403 : 503, 'Respuesta incompleta');
        return { payment: { id: 'paid', ...body } };
      },
    },
  });
  let tree: any;
  h.render(() => {
    const parent = PlatformBilling({
      gymId: options.gymId ?? 'gym-one',
      userId: options.userId ?? 'owner-one',
      gymName: 'Centro',
      onPendingChange: (pending: boolean) => locks.push(pending),
    });
    let child;
    try {
      child = findElement(
        parent,
        (el) => typeof el.type === 'function' && (el.type as Function).name === 'PaymentForm',
      );
    } catch {
      return parent;
    }
    return (child.type as Function)(child.props);
  });
  tree = await h.settle();
  let reopened = false;
  try {
    findElement(tree, (el) => el.type === 'Modal');
    reopened = true;
  } catch {}
  if (!reopened) {
    findElement(tree, (el) => el.type === 'button' && elementText(el).includes('Registrar pago')).props.onClick();
    tree = await h.settle();
  }
  const form = () => {
    const values = new FormData();
    values.set('amount', '50.00');
    values.set('paid_on', '2026-11-02');
    values.set('method', 'cash');
    values.set('reference', 'Caja');
    return values;
  };
  return {
    requests,
    locks,
    storage,
    reopened,
    dispose: () => h.cleanup(),
    get tree() {
      return tree;
    },
    async submit(changed = false) {
      const values = form();
      if (changed) values.set('amount', '30.00');
      try {
        await findElement(tree, (el) => el.type === 'Form').props.onSubmit(values);
      } finally {
        tree = await h.settle();
      }
    },
    async close() {
      findElement(tree, (el) => el.type === 'Modal').props.onClose();
      tree = await h.settle();
    },
    succeed() {
      fail = undefined;
    },
  };
}

test('billing payments work over LAN HTTP without crypto.randomUUID', async (t) => {
  const view = await fixture(t, { insecure: true });
  await view.submit();
  assert.match(view.requests[0].request_id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
});

for (const failure of ['network', 'auth401', 'auth403'] as const)
  test(`billing restores the exact pending ${failure} payment after remount and clears it only after confirmation`, async (t) => {
    const storage = new Map<string, string>();
    const first = await fixture(t, { failure, storage });
    await assert.rejects(first.submit(), /Sin respuesta|Respuesta incompleta/);
    assert.equal(first.locks.at(-1), true);
    assert.equal(storage.size, 1);
    assert.equal([...storage.values()][0], JSON.stringify(first.requests[0]));
    first.dispose();
    const restored = await fixture(t, { storage });
    assert.equal(restored.reopened, true);
    assert.match(elementText(restored.tree), /Reintenta el mismo pago/);
    await restored.submit(true);
    assert.equal(JSON.stringify(restored.requests[0]), JSON.stringify(first.requests[0]));
    assert.equal(storage.size, 0);
  });

test('pending billing requests are isolated by central user and gym', async (t) => {
  const storage = new Map<string, string>();
  const first = await fixture(t, { failure: 'network', storage });
  await assert.rejects(first.submit());
  const otherUser = await fixture(t, { storage, userId: 'other-owner' });
  assert.equal(otherUser.reopened, false);
  const otherGym = await fixture(t, { storage, gymId: 'gym-other' });
  assert.equal(otherGym.reopened, false);
  assert.equal(storage.size, 1);
});

for (const failure of ['network', 'server'] as const)
  test(`billing preserves an uncertain ${failure} payment, blocks close and retries the identical payload`, async (t) => {
    const view = await fixture(t, { failure });
    await assert.rejects(view.submit(), /Sin respuesta|Respuesta incompleta/);
    assert.equal(view.locks.at(-1), true);
    assert.equal(
      findElement(view.tree, (el) => el.type === 'fieldset' && el.props.className === 'billing-payment-fields').props
        .disabled,
      true,
    );
    await view.close();
    assert.ok(findElement(view.tree, (el) => el.type === 'Modal'));
    assert.match(elementText(view.tree), /Reintenta el mismo pago/);
    view.succeed();
    await view.submit(true);
    assert.equal(view.requests.length, 2);
    assert.deepEqual(view.requests[1], view.requests[0]);
    assert.equal(view.locks.at(-1), false);
  });

test('the platform account dialog cannot unmount a pending payment', async (t) => {
  let alerts = 0;
  const h = componentHarness({
    alert: () => alerts++,
    location: { hash: '', origin: 'http://gym.test', pathname: '/', search: '' },
  });
  t.after(() => h.cleanup());
  const { default: Platform } = h.load('../src/Platform.tsx', {
    'lucide-react': componentStubs,
    './HoldButton': componentStubs,
    './icons': componentStubs,
    './ui': componentStubs,
    './App': { default: 'App' },
    './CloudSync': { default: 'CloudSync' },
    './PlatformBackups': { default: 'PlatformBackups' },    
    './PlatformDevices': { default: 'PlatformDevices' },
    './PlatformAnnouncements': { default: 'PlatformAnnouncements' },
    './PlatformKiosk': { default: 'PlatformKiosk' },
    './AppDownloads': { default: 'AppDownloads' },
    './BrandLogo': { default: 'BrandLogo' },
    './PhoneField': { default: 'PhoneField' },
    './Appearance': { default: 'Appearance' },
    './PlatformAccounts': { default: 'PlatformAccounts' },
    './PlatformSessions': { default: 'PlatformSessions' },
    './PlatformActivity': { default: 'PlatformActivity' },
    './PlatformHealth': { default: 'PlatformHealth' },
    './PlatformInstallers': { default: 'PlatformInstallers' },
    './PlatformSounds': { default: 'PlatformSounds' },
    './PlatformOverview': { default: 'PlatformOverview' },
    './PlatformGymBackups': { default: 'PlatformGymBackups' },
    './PlatformMemberCharts': { default: 'PlatformMemberCharts' },
    './PlatformCalendar': { default: 'PlatformCalendar' },
    './PlatformSecurity': { default: 'PlatformSecurity' },
    './PlatformTerms': { default: 'PlatformTerms' },
    './PlatformMembers': { default: 'Members' },
    './PlatformBilling': { default: 'PlatformBilling', PlatformBillingSummary: 'Summary' },
    './styles/platform.css': {},
    './platform-context': { setPlatformContext() {} },
    './api': {
      api: async () => ({
        mode: 'platform',
        protocol: 1,
        user: { id: 'owner', name: 'Dueño', global_role: 'superadmin' },
        gyms: [{ id: 'gym-one', name: 'Centro', slug: 'centro', status: 'active' }],
      }),
    },
  });
  h.render(() => Platform());
  let tree = await h.settle();
  findElement(tree, (el) => el.type === 'button' && elementText(el).includes('Cuenta GymPASS')).props.onClick();
  tree = await h.settle();
  const billing = findElement(tree, (el) => el.type === 'PlatformBilling');
  assert.equal(typeof billing.props.onPendingChange, 'function');
  billing.props.onPendingChange(true);
  tree = await h.settle();
  findElement(tree, (el) => el.type === 'Modal').props.onClose();
  tree = await h.settle();
  assert.ok(findElement(tree, (el) => el.type === 'PlatformBilling'));
  assert.equal(alerts, 1);
  findElement(tree, (el) => el.type === 'PlatformBilling').props.onPendingChange(false);
  tree = await h.settle();
  findElement(tree, (el) => el.type === 'Modal').props.onClose();
  tree = await h.settle();
  assert.throws(() => findElement(tree, (el) => el.type === 'PlatformBilling'));
});
