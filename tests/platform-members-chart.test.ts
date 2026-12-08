import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness, componentStubs, elementText, findElement } from './component-harness.ts';

function load() {
  const h = componentHarness();
  const module = h.load('../src/PlatformMemberCharts.tsx', {
    'lucide-react': componentStubs,
    './ui': { Skeleton: 'Skeleton' },
  });
  return { h, ...(module as typeof import('../src/PlatformMemberCharts.tsx')) };
}

test('el resumen ordena de mayor a menor, reparte el porcentaje y pliega la cola en otras sedes', () => {
  const { memberTotals } = load();
  const gyms = [
    { id: 'a', name: 'Centro', member_count: 40 },
    { id: 'b', name: 'Norte', member_count: 60 },
    { id: 'c', name: 'Sur', member_count: 50 },
    { id: 'd', name: 'Este', member_count: 30 },
  ];
  const totals = memberTotals(gyms, 2);
  assert.equal(totals.total, 180);
  assert.equal(totals.counted, 4);
  assert.equal(totals.unavailable, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(totals.rows.map((row) => [row.name, row.count]))), [
    ['Norte', 60],
    ['Sur', 50],
    ['Otras 2 sedes', 70],
  ]);
  assert.equal(totals.rows[2].id, 'others');
  assert.equal(totals.rows[2].gyms, 2);
  assert.equal(Math.round(totals.rows[0].share * 100), 33);
});

test('una sede sin base no suma ni ocupa una barra, pero se cuenta aparte', () => {
  const { memberTotals } = load();
  const totals = memberTotals([
    { id: 'a', name: 'Centro', member_count: 12 },
    { id: 'b', name: 'Sin base', member_count: null },
    { id: 'c', name: 'Todavía contando' },
  ]);
  assert.equal(totals.total, 12);
  assert.equal(totals.counted, 1);
  assert.equal(totals.unavailable, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(totals.rows.map((row) => row.name))), ['Centro']);
});

test('mientras no llega ningún conteo se muestra el esqueleto, no un total en cero', async (t) => {
  const { h, default: PlatformMemberCharts } = load();
  t.after(() => h.cleanup());
  const tree = h.render(() => PlatformMemberCharts({ gyms: [{ id: 'a', name: 'Centro' }] }));
  findElement(tree, (e) => e.type === 'Skeleton');
  assert.doesNotMatch(elementText(tree), /Activos, inactivos/);
});

test('con los conteos cargados la barra más larga es la del gimnasio con más socios y cada fila lleva su cifra', async (t) => {
  const { h, default: PlatformMemberCharts } = load();
  t.after(() => h.cleanup());
  const tree = h.render(() =>
    PlatformMemberCharts({
      gyms: [
        { id: 'a', name: 'Centro', member_count: 25 },
        { id: 'b', name: 'Norte', member_count: 75 },
        { id: 'c', name: 'Sin base', member_count: null },
      ],
    }),
  );
  const text = elementText(tree);
  assert.match(text, /100/);
  assert.match(text, /1 sede no pudo leerse/);
  const rows = findElement(tree, (e) => e.type === 'ol').props.children as { props: Record<string, any> }[];
  assert.equal(rows.length, 2);
  assert.equal(elementText(rows[0]).startsWith('Norte'), true);
  const bar = (row: unknown) => findElement(row, (e) => e.props.className === 'platform-members-bar');
  // Sin espacio: "100 %" no es una medida valida y el navegador la descartaria.
  assert.equal(bar(rows[0]).props.style.inlineSize, '100%');
  assert.equal(bar(rows[1]).props.style.inlineSize, '33%');
  // La barra es decorativa: el nombre, la cifra y el porcentaje van escritos.
  assert.equal(
    String(findElement(rows[0], (e) => e.props.className === 'platform-members-track').props['aria-hidden']),
    'true',
  );
  assert.match(elementText(rows[0]), /75/);
  assert.match(elementText(rows[0]), /75 %/);
});

test('sin socios todavía no se dibuja ninguna barra', async (t) => {
  const { h, default: PlatformMemberCharts } = load();
  t.after(() => h.cleanup());
  const tree = h.render(() => PlatformMemberCharts({ gyms: [{ id: 'a', name: 'Centro', member_count: 0 }] }));
  assert.match(elementText(tree), /Todavía no hay socios registrados/);
  assert.throws(() => findElement(tree, (e) => e.type === 'ol'));
});
