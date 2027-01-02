import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness, componentStubs, elementText, findElement } from './component-harness.ts';

const base = { kind: 'desktop', user_name: 'Ana', last_seen_at: null, version: '6.5.0', manageable: true, supported: true, isolated: false, maybe_isolated: false, order: null };
async function montar(t: test.TestContext, devices: any[], lock: any = null) {
  const requests: { path: string; method?: string; body?: any }[] = [];
  const h = componentHarness({ setInterval: () => 1, clearInterval() {} });
  t.after(() => h.cleanup());
  const { default: Devices } = h.load('../src/PlatformDevices.tsx', {
    './icons': componentStubs,
    './ui': componentStubs,
    './HoldButton': { default: 'HoldButton' },
    './api': {
      api: async (path: string, method?: string, body?: any) => {
        if (method) requests.push({ path, method, body: body && { ...body } });
        return { devices, lock };
      },
    },
  });
  h.render(() => Devices({ gymId: 'gym', operable: true }));
  return { tree: await h.settle(), requests, h };
}

test('Equipos: aislar se mantiene presionado y envía la orden de ese equipo', async (t) => {
  const { tree, requests, h } = await montar(t, [{ ...base, id: 'pc', name: 'Mostrador' }]);
  const hold = findElement(tree, (el) => el.type === 'HoldButton');
  assert.match(hold.props.warning, /Mostrador.*nadie más podrá entrar/);
  await hold.props.onConfirm();
  await h.settle();
  assert.deepEqual(requests, [{ path: 'platform/gyms/gym/devices/pc/order', method: 'POST', body: { mode: 'isolated' } }]);
});

test('Equipos: el aislado ofrece volver y los demás no pueden quedarse el gimnasio', async (t) => {
  const { tree } = await montar(t, [{ ...base, id: 'a', name: 'Uno', isolated: true }, { ...base, id: 'b', name: 'Dos' }], { device_name: 'Uno', device_id: 'a' });
  assert.ok(findElement(tree, (el) => el.type === 'button' && /Volver al servidor/.test(elementText(el))));
  assert.equal(findElement(tree, (el) => el.type === 'HoldButton').props.disabled, true);
});

test('Equipos: una orden pendiente dice qué falta y se puede cancelar', async (t) => {
  const pendiente = (detail: string) => ({ mode: 'isolated', status: 'pending', detail });
  const { tree } = await montar(t, [{ ...base, id: 'a', name: 'Uno', order: pendiente('Quedan 3 cambios por enviar al servidor.') }]);
  assert.match(elementText(tree), /Quedan 3 cambios por enviar/);
  assert.ok(findElement(tree, (el) => el.type === 'button' && /Cancelar orden/.test(elementText(el))));
  const antiguo = await montar(t, [{ ...base, id: 'a', name: 'Uno', supported: false, order: pendiente('') }]);
  assert.match(elementText(antiguo.tree), /necesita GymPASS 6\.5\.0/);
});
