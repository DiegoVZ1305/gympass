import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startPlatform } from '../server/platform.ts';
import { pairReplica } from '../server/replication.ts';
import { mappedSyncPatch } from '../lib/replication.ts';

/**
 * Dos equipos que trabajan sin verse acaban chocando: el mismo socio dado de alta en los dos, o el
 * mismo dato editado en los dos. Antes cualquiera de esas dos cosas paraba el lote entero y lo
 * dejaba esperando a que el administrador entrara a Conexión. Aquí se comprueba que se resuelven
 * solas: en las altas gana la que ocurrió primero según `created_at`, y en las ediciones gana la
 * que ya estaba en la nube, que es la que llegó primero.
 */
function limpiar(root: string) {
  const hijo = relative(tmpdir(), root);
  assert.ok(hijo.startsWith('gympass-auto-') && !hijo.includes(sep));
  rmSync(root, { recursive: true, force: true });
}

async function montar(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'gympass-auto-'));
  const app = await startPlatform({ dataDirectory: root, port: 0, allowHttp: true });
  t.after(async () => {
    await app.close();
    limpiar(root);
  });
  const owner = await app.store.bootstrap({ name: 'Owner', email: 'owner@example.test', password: 'Prueba123456' });
  const gym = app.store.createGym(owner, { name: 'Prueba', slug: 'prueba' });
  app.tenants.provision(gym);
  app.store.markGymProvisioned(gym.id);
  await app.store.createMember(owner, gym.id, {
    name: 'Ana Admin',
    email: 'ana@example.test',
    password: 'Prueba123456',
    role: 'admin',
  });
  const login = await app.store.login({ email: 'ana@example.test', password: 'Prueba123456' });
  const auth = app.store.authorizeSync(login.token, gym.id);
  // Dos equipos distintos vinculados al mismo gimnasio, como un mostrador y un teléfono.
  const emparejar = async (name: string) =>
    app.tenants.withTenant(gym, async (ctx) =>
      pairReplica(ctx, auth, { name, kind: 'desktop' }, app.store.linkedCredentialRevision(auth.user.id)),
    );
  const cabeceras = (token: string) => ({
    Authorization: 'Bearer ' + token,
    'X-GymPASS-Session-Plans': '1',
    'X-GymPASS-Renewal-Contacts': '1',
    'X-GymPASS-Product-Costs': '1',
    'X-Requested-With': 'GymPASS',
    'Content-Type': 'application/json',
  });
  const uno = await emparejar('Mostrador');
  const dos = await emparejar('Teléfono');
  const copia = async (token: string) =>
    (await fetch(app.url + `/api/gyms/${gym.id}/sync/snapshot`, { headers: cabeceras(token) })).json();
  const empujar = async (token: string, base: any, changes: any[]) => {
    const respuesta = await fetch(app.url + `/api/gyms/${gym.id}/sync/push`, {
      method: 'POST',
      headers: cabeceras(token),
      body: JSON.stringify({
        id: randomUUID(),
        gym_id: gym.id,
        installation_id: base.installation_id,
        base_revision: base.revision,
        issued_at: base.issued_at,
        expires_at: base.expires_at,
        changes,
        assets: {},
      }),
    });
    return { http: respuesta.status, ...(await respuesta.json()) };
  };
  const personas = () =>
    app.tenants.withTenant(gym, async (ctx) =>
      ctx.db.raw.prepare('SELECT id,name,document,phone,created_at FROM people ORDER BY created_at').all(),
    );
  return { app, gym, uno, dos, copia, empujar, personas };
}

/** Una fila de `people` completa, con las columnas que no se usan en null. */
function socio(base: any, extra: Record<string, unknown>) {
  const people = base.tables.find((table: any) => table.name === 'people');
  const fila: Record<string, unknown> = Object.fromEntries(people.columns.map((c: any) => [c.name, null]));
  return {
    ...fila,
    id: randomUUID(),
    name: 'Socio Nuevo',
    document: '12345678',
    email: '',
    department: '',
    kind: 'employee',
    status: 'active',
    notes: '',
    phone: '',
    legacy_access: 0,
    ...extra,
  };
}

const sieteEnPunto = Date.UTC(2026, 11, 15, 11, 0, 0);
const sieteYCinco = Date.UTC(2026, 11, 15, 11, 5, 0);

test('el mismo socio dado de alta en dos equipos queda una sola vez y con la hora del primero', async (t) => {
  const f = await montar(t);
  const base = await f.copia(f.uno.token);

  // 7:00 en el mostrador.
  const primero = socio(base, { name: 'Socio Mañana', created_at: sieteEnPunto });
  const subidaUno = await f.empujar(f.uno.token, base, [{ table: 'people', before: null, after: primero }]);
  assert.equal(subidaUno.http, 200, JSON.stringify(subidaUno));
  assert.equal(subidaUno.status, 'applied', subidaUno.conflict || '');

  // 7:05 en el teléfono, que no había visto el alta anterior: mismo documento, otro id.
  const baseDos = await f.copia(f.dos.token);
  const segundo = socio(baseDos, { name: 'Socio Tarde', created_at: sieteYCinco });
  const subidaDos = await f.empujar(f.dos.token, baseDos, [{ table: 'people', before: null, after: segundo }]);
  assert.equal(subidaDos.http, 200, JSON.stringify(subidaDos));
  // Antes esto reventaba contra UNIQUE(document) y volvía como conflicto para revisión manual.
  assert.equal(subidaDos.status, 'applied', subidaDos.conflict || '');

  const filas = await f.personas();
  assert.equal(filas.length, 1, 'el socio tiene que quedar una sola vez');
  assert.equal(filas[0].id, primero.id, 'sobrevive el alta de las 7:00');
  assert.equal(filas[0].name, 'Socio Mañana');
  assert.equal(Number(filas[0].created_at), sieteEnPunto);

  // Y al teléfono se le devuelve a qué id corresponde el alta que descartamos.
  assert.deepEqual(subidaDos.person_ids, { [segundo.id]: primero.id });
});

test('si el alta que llega tarde es la más antigua, se conserva su hora', async (t) => {
  const f = await montar(t);
  const base = await f.copia(f.uno.token);
  // El mostrador sube primero un alta de las 7:05.
  const tarde = socio(base, { name: 'Subido Primero', created_at: sieteYCinco });
  assert.equal((await f.empujar(f.uno.token, base, [{ table: 'people', before: null, after: tarde }])).status, 'applied');
  // El teléfono, que estuvo sin red, sube después la de las 7:00.
  const baseDos = await f.copia(f.dos.token);
  const temprano = socio(baseDos, { name: 'Ocurrió Primero', created_at: sieteEnPunto });
  const subida = await f.empujar(f.dos.token, baseDos, [{ table: 'people', before: null, after: temprano }]);
  assert.equal(subida.status, 'applied', subida.conflict || '');
  const filas = await f.personas();
  assert.equal(filas.length, 1);
  // El id que sobrevive es el de la nube, porque reescribirlo dejaría huérfano lo que apunta a él,
  // pero la hora del alta pasa a ser la que de verdad ocurrió primero.
  assert.equal(filas[0].id, tarde.id);
  assert.equal(Number(filas[0].created_at), sieteEnPunto);
});

test('el mismo campo editado en dos equipos se queda con el valor que llegó primero, sin parar el lote', async (t) => {
  const f = await montar(t);
  const base = await f.copia(f.uno.token);
  const original = socio(base, { name: 'Socio Base', phone: '', created_at: sieteEnPunto });
  assert.equal(
    (await f.empujar(f.uno.token, base, [{ table: 'people', before: null, after: original }])).status,
    'applied',
  );

  // Los dos equipos parten del mismo estado y cambian el teléfono a valores distintos.
  const partida = await f.copia(f.uno.token);
  const enNube = { ...original, phone: '700-PRIMERO' };
  assert.equal(
    (await f.empujar(f.uno.token, partida, [{ table: 'people', before: original, after: enNube }])).status,
    'applied',
  );

  const partidaDos = await f.copia(f.dos.token);
  const otroSocio = socio(partidaDos, { document: '87654321', name: 'Otro Socio', created_at: sieteYCinco });
  const subida = await f.empujar(f.dos.token, partidaDos, [
    // El campo en disputa...
    { table: 'people', before: original, after: { ...original, phone: '700-SEGUNDO' } },
    // ...y algo que no tiene nada que ver y no debe perderse por culpa del anterior.
    { table: 'people', before: null, after: otroSocio },
  ]);
  assert.equal(subida.http, 200, JSON.stringify(subida));
  assert.equal(subida.status, 'applied', subida.conflict || '');

  const filas = await f.personas();
  const editado = filas.find((row: any) => row.document === '12345678') as any;
  assert.ok(editado, 'el socio editado sigue estando');
  assert.equal(editado.phone, '700-PRIMERO', 'gana el valor que ya estaba en la nube');
  assert.ok(
    filas.find((row: any) => row.document === '87654321'),
    'el resto del lote se aplica igual: el otro socio no se pierde',
  );
});

test('el remapeo de altas duplicadas viaja al siguiente envío del equipo que perdió', async () => {
  const patch = {
    id: 'lote',
    gym_id: 'gym',
    installation_id: 'inst',
    base_revision: 'rev',
    issued_at: 1,
    expires_at: 2,
    changes: [
      { table: 'people', before: null, after: { id: 'descartado', document: '1' } },
      { table: 'credentials', before: null, after: { id: 'cred-vieja', person_id: 'descartado', hash: 'h' } },
      { table: 'events', before: null, after: { id: 7, person_id: 'descartado', credential_id: 'cred-vieja' } },
      { table: 'pos_sales', before: null, after: { id: 'venta', person_id: 'descartado' } },
    ],
  } as any;
  const mapped = await mappedSyncPatch(patch, {}, async (value) => value, {
    person_ids: { descartado: 'sobrevive' },
    credential_ids: { 'cred-vieja': 'cred-buena' },
  });
  const after = (table: string) => mapped.changes.find((change) => change.table === table)!.after as any;
  assert.equal(after('people').id, 'sobrevive', 'el propio socio pasa a ser el que sobrevivió');
  assert.equal(after('credentials').id, 'cred-buena');
  assert.equal(after('credentials').person_id, 'sobrevive');
  assert.equal(after('events').person_id, 'sobrevive');
  assert.equal(after('events').credential_id, 'cred-buena');
  assert.equal(after('pos_sales').person_id, 'sobrevive');
  // El original no se toca: `mappedSyncPatch` trabaja sobre una copia.
  assert.equal((patch.changes[0].after as any).id, 'descartado');
});
