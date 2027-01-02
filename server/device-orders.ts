import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../lib/service.ts';
import type { PlatformStore, PlatformUser } from './platform-store.ts';
import type { TenantContext } from './tenant-manager.ts';
import { initializeReplication, type Device } from './replication.ts';

/**
 * Órdenes de modo de trabajo. El superadministrador decide desde su panel qué equipo trabaja en
 * «Local independiente»; el equipo la recoge con la clave de su propia vinculación, así que nadie
 * escribe en él la contraseña del superadministrador.
 *
 * La orden es solo una petición hasta que el equipo la aplica. Ahí, en una transacción, se toma o se
 * suelta el uso exclusivo del gimnasio (`gym_local_locks`).
 */
export type WorkMode = 'isolated' | 'server';
export type DeviceOrder = {
  id: string;
  mode: WorkMode;
  status: 'pending' | 'applied';
  /** Por qué el equipo todavía no pudo aplicarla. Vacío si no hay impedimento. */
  detail: string;
  created_at: number;
  updated_at: number;
};
type Row = Record<string, any>;
type Base = { revision?: unknown; issued_at?: unknown };

const week = 7 * 86400000;

const columns = 'id,mode,status,detail,created_at,updated_at';
const readOrder = (store: PlatformStore, gymId: string, deviceId: string) =>
  store.raw.prepare(`SELECT ${columns} FROM gym_device_orders WHERE gym_id=? AND device_id=?`).get(gymId, deviceId) as
    | DeviceOrder
    | undefined;

function readDevice(raw: DatabaseSync, deviceId: string) {
  const device = raw.prepare('SELECT * FROM sync_devices WHERE id=? AND revoked_at IS NULL').get(deviceId) as Row | undefined;
  if (!device) throw new ApiError(404, 'No se encontró el equipo o su vinculación fue revocada.');
  return device;
}

/** El candado es de este equipo. Los tomados antes de 6.5.0 no guardaban cuál era: vale el tipo. */
const holdsLock = (lock: Row | null, device: { id: string; kind: string }) =>
  !!lock && (lock.device_id ? lock.device_id === device.id : lock.device_kind === device.kind);

const manageable = (device: Row) => device.kind === 'desktop' || !!device.management;

export function listDevices(store: PlatformStore, ctx: TenantContext) {
  initializeReplication(ctx.db.raw);
  const lock = store.gymLocalLock(ctx.id);
  const orders = new Map(
    (store.raw.prepare(`SELECT device_id,${columns} FROM gym_device_orders WHERE gym_id=?`).all(ctx.id) as Row[]).map(
      ({ device_id, ...order }) => [device_id, order as DeviceOrder],
    ),
  );
  const devices = ctx.db.raw
    .prepare(
      'SELECT id,name,kind,management,user_id,created_at,last_sync_at,expires_at,work_mode,work_seen_at,app_version FROM sync_devices WHERE revoked_at IS NULL ORDER BY COALESCE(work_seen_at,last_sync_at,created_at) DESC',
    )
    .all() as Row[];
  return {
    lock,
    devices: devices
      .filter((device) => device.expires_at > Date.now() || lock?.device_id === device.id || device.work_mode === 'isolated')
      .map((device) => ({
        id: device.id,
        name: device.name,
        kind: device.kind,
        user_name: (store.raw.prepare('SELECT name FROM platform_users WHERE id=?').get(device.user_id)?.name as string) ?? '',
        created_at: device.created_at,
        last_sync_at: device.last_sync_at,
        last_seen_at: Math.max(Number(device.work_seen_at || 0), Number(device.last_sync_at || 0)) || null,
        version: device.app_version,
        /** Solo las copias de gestión cambian de modo; el lector de accesos no. */
        manageable: manageable(device),
        /** Un equipo anterior a 6.5.0 nunca pregunta por sus órdenes. */
        supported: !!device.work_seen_at,
        isolated: lock?.device_id ? lock.device_id === device.id : device.work_mode === 'isolated',
        /** Candado antiguo sin equipo anotado: no se sabe cuál de los de su tipo lo tiene. */
        maybe_isolated: !!lock && !lock.device_id && holdsLock(lock, device as any),
        order: orders.get(device.id) ?? null,
      })),
  };
}

export function createOrder(store: PlatformStore, user: PlatformUser, ctx: TenantContext, deviceId: string, mode: unknown) {
  if (mode !== 'isolated' && mode !== 'server') throw new ApiError(400, 'Elige el modo de trabajo del equipo.');
  initializeReplication(ctx.db.raw);
  const device = readDevice(ctx.db.raw, deviceId);
  if (!manageable(device)) throw new ApiError(409, 'Este equipo solo registra accesos y no tiene modo local independiente.');
  return store.transaction(() => {
    const lock = store.gymLocalLock(ctx.id);
    if (mode === 'isolated') {
      if (lock)
        throw new ApiError(
          409,
          `«${lock.device_name}» ya tiene este gimnasio en uso exclusivo. Devuélvelo al servidor antes de aislar otro equipo.`,
        );
      const other = store.raw
        .prepare("SELECT 1 FROM gym_device_orders WHERE gym_id=? AND device_id<>? AND mode='isolated' AND status='pending'")
        .get(ctx.id, deviceId);
      if (other) throw new ApiError(409, 'Otro equipo ya tiene una orden pendiente para quedarse el gimnasio. Cancélala primero.');
    } else if (!holdsLock(lock, device as any) && device.work_mode !== 'isolated')
      throw new ApiError(409, 'Este equipo ya trabaja con el servidor.');
    const now = Date.now();
    store.raw
      .prepare(
        "INSERT INTO gym_device_orders(gym_id,device_id,id,mode,status,detail,created_by,created_at,updated_at) VALUES(?,?,?,?,'pending','',?,?,?)" +
          " ON CONFLICT(gym_id,device_id) DO UPDATE SET id=excluded.id,mode=excluded.mode,status='pending',detail='',created_by=excluded.created_by,created_at=excluded.created_at,updated_at=excluded.updated_at",
      )
      .run(ctx.id, deviceId, randomUUID(), mode, user.id, now, now);
    store.audit(user.id, mode === 'isolated' ? 'device.order.isolated' : 'device.order.server', ctx.id, deviceId);
    return readOrder(store, ctx.id, deviceId)!;
  });
}

export function cancelOrder(store: PlatformStore, user: PlatformUser, gymId: string, deviceId: string) {
  return store.transaction(() => {
    const order = readOrder(store, gymId, deviceId);
    if (order?.status === 'applied') throw new ApiError(409, 'El equipo ya aplicó la orden. Pídele el otro modo si quieres deshacerla.');
    if (order) {
      store.raw.prepare('DELETE FROM gym_device_orders WHERE gym_id=? AND device_id=?').run(gymId, deviceId);
      store.audit(user.id, 'device.order.cancelled', gymId, deviceId);
    }
    return { ok: true };
  });
}

/**
 * Lo que este equipo tiene que hacer según el modo en que dice estar. `confirmed` es una orden que la
 * plataforma ya dio por aplicada y que el equipo no llegó a guardar (se apagó en medio): se termina sin
 * volver a esperar, para que el candado y el equipo nunca se contradigan.
 */
export function currentOrder(store: PlatformStore, gymId: string, device: Device, reported: WorkMode) {
  const order = readOrder(store, gymId, device.id);
  if (order?.status === 'pending') return { id: order.id, mode: order.mode, confirmed: false };
  const mine = store.gymLocalLock(gymId)?.device_id === device.id;
  if (order?.mode === 'isolated' && mine && reported === 'server') return { id: order.id, mode: order.mode, confirmed: true };
  if (order?.mode === 'server' && !mine && reported === 'isolated') return { id: order.id, mode: order.mode, confirmed: true };
  return null;
}

export function recordDevice(ctx: TenantContext, device: Device, reported: WorkMode, version: string | null) {
  const now = Date.now();
  if (device.work_mode === reported && device.app_version === version && now - Number(device.work_seen_at || 0) < 60000) return;
  ctx.db.raw
    .prepare('UPDATE sync_devices SET work_mode=?,work_seen_at=?,app_version=? WHERE id=?')
    .run(reported, now, version, device.id);
}

export function blockOrder(store: PlatformStore, gymId: string, device: Device, id: unknown, detail: unknown) {
  const text = typeof detail === 'string' ? detail.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  store.raw
    .prepare("UPDATE gym_device_orders SET detail=?,updated_at=? WHERE gym_id=? AND device_id=? AND id=? AND status='pending'")
    .run(text, Date.now(), gymId, device.id, String(id ?? ''));
  return { ok: true };
}

export function applyOrder(store: PlatformStore, ctx: TenantContext, device: Device, id: unknown, mode: unknown, base: Base) {
  store.transaction(() => {
    const order = store.raw
      .prepare('SELECT id,mode,status,created_by FROM gym_device_orders WHERE gym_id=? AND device_id=? AND id=?')
      .get(ctx.id, device.id, String(id ?? '')) as Row | undefined;
    if (!order || order.mode !== mode) throw new ApiError(409, 'El superadministrador canceló o cambió esta orden.');
    if (order.status === 'applied') return;
    const now = Date.now();
    const lock = store.gymLocalLock(ctx.id);
    if (order.mode === 'isolated') {
      if (lock && !holdsLock(lock, device))
        throw new ApiError(409, `«${lock.device_name}» ya tiene este gimnasio en uso exclusivo.`);
      store.raw
        .prepare(
          'INSERT INTO gym_local_locks(gym_id,device_kind,device_name,claimed_by,claimed_at,device_id) VALUES(?,?,?,?,?,?)' +
            ' ON CONFLICT(gym_id) DO UPDATE SET device_kind=excluded.device_kind,device_name=excluded.device_name,claimed_by=excluded.claimed_by,claimed_at=excluded.claimed_at,device_id=excluded.device_id',
        )
        .run(ctx.id, device.kind, device.name, order.created_by, now, device.id);
      store.audit(order.created_by, 'gym.local_lock.claimed', ctx.id, device.id);
    } else if (holdsLock(lock, device)) {
      store.raw.prepare('DELETE FROM gym_local_locks WHERE gym_id=?').run(ctx.id);
      store.audit(order.created_by, 'gym.local_lock.released', ctx.id, device.id);
    }
    store.raw
      .prepare("UPDATE gym_device_orders SET status='applied',detail='',updated_at=? WHERE gym_id=? AND device_id=?")
      .run(now, ctx.id, device.id);
  });
  if (mode !== 'server') return { ok: true };
  // La copia pudo pasar semanas aislada. Su vinculación y el plazo de su copia base se renuevan
  // aquí: sin esto, todo lo que trae se rechazaría como una copia vencida.
  const now = Date.now();
  ctx.db.raw.prepare('UPDATE sync_devices SET expires_at=? WHERE id=?').run(now + 90 * 86400000, device.id);
  const revision = String(base.revision ?? ''),
    issued = Number(base.issued_at);
  if (!/^[\w:.-]{1,200}$/.test(revision) || !Number.isSafeInteger(issued) || issued <= 0 || issued > now + 300000) return { ok: true };
  // Se conserva el inicio original: las lecturas del aislamiento tienen que caer dentro del periodo.
  ctx.db.raw.prepare('INSERT OR REPLACE INTO sync_leases VALUES(?,?,?,?)').run(device.id, revision, issued, now + week);
  return { ok: true, issued_at: issued, expires_at: now + week };
}
