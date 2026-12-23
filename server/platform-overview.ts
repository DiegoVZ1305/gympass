import { readdir, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { PlatformStore, PlatformUser } from './platform-store.ts';
import type { GymSnapshots } from './gym-member-counts.ts';
import { platformCopies, copyCheck } from './platform-backup-export.ts';
import { publishedDownloads } from './installer-downloads.ts';
import { soundCatalog } from './access-sounds.ts';
import { applicationVersion } from './backups.ts';

/**
 * El resumen y el informe de salud del superadministrador. Las cifras ya estaban repartidas por
 * cinco secciones: aqui se juntan en una sola lectura, sin abrir la base de ningun gimnasio en
 * modo escritura ni tocar nada.
 */

/** Un gimnasio que lleva mas de esto sin registrar un acceso merece una mirada. */
export const quietDays = 14;

const month = (at: number) => new Date(at).toISOString().slice(0, 7);

/** Suma recursiva del tamano de un directorio, o `null` si todavia no existe. */
/**
 * Lo que ocupa una carpeta. `depth` limita cuanto se baja; con `Infinity` se recorre entera,
 * que es lo que necesitan las copias, donde las fotos viven cuatro niveles adentro y antes no
 * se contaban: el panel decia menos de lo que habia en disco.
 */
export async function directoryBytes(directory: string, depth = 3): Promise<number | null> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  let total = 0;
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (depth <= 0) continue;
      total += (await directoryBytes(path, depth - 1)) ?? 0;
    } else if (entry.isFile()) {
      const info = await stat(path).catch(() => null);
      total += info?.size ?? 0;
    }
  }
  return total;
}

export async function platformOverview(
  store: PlatformStore,
  user: PlatformUser,
  snapshots: GymSnapshots,
  downloadsDirectory: string,
  at = Date.now(),
) {
  const gyms = store.listAllGyms();
  const counted = gyms.filter((gym) => !gym.deleted);
  const known = (id: string) => snapshots[id];
  const members = counted.reduce((sum, gym) => sum + (known(gym.id)?.members ?? 0), 0);
  const unavailable = counted.filter((gym) => known(gym.id) && known(gym.id).members === null).length;
  // Un gimnasio archivado o suspendido esta parado a proposito: no cuenta como descuidado.
  const working = counted.filter((gym) => !gym.archived && gym.status === 'active');
  const quiet = working
    .map((gym) => ({ id: gym.id, name: gym.name, last_access: known(gym.id)?.last_access ?? null }))
    .filter((gym) => gym.last_access === null || at - gym.last_access > quietDays * 86400000)
    .sort((left, right) => (left.last_access ?? 0) - (right.last_access ?? 0))
    .slice(0, 12);
  const billing = store.billing.summary(user, month(at));
  const copies = platformCopies(store.root);
  const installers = await publishedDownloads(downloadsDirectory);
  const catalog = soundCatalog(store.raw);
  const central = store.centralCounts(at);
  return {
    generated_at: new Date(at).toISOString(),
    version: applicationVersion,
    gyms: {
      total: counted.length,
      active: counted.filter((gym) => gym.status === 'active' && !gym.archived).length,
      suspended: counted.filter((gym) => gym.status === 'suspended').length,
      provisioning: counted.filter((gym) => gym.status === 'provisioning').length,
      archived: counted.filter((gym) => gym.archived).length,
      deleted: gyms.filter((gym) => gym.deleted).length,
      terms_pending: counted.filter((gym) => !gym.terms_accepted_at).length,
      locked: central.local_locks,
    },
    members: { total: members, unavailable },
    activity: {
      quiet_days: quietDays,
      quiet,
      // Accesos de los ultimos siete dias en toda la plataforma: el pulso de un vistazo.
      week_access: counted.reduce((sum, gym) => sum + (known(gym.id)?.recent_access ?? 0), 0),
    },
    billing: {
      month: billing.month,
      currency: billing.currency,
      amount_cents: billing.amount_cents,
      paid_cents: billing.paid_cents,
      balance_cents: billing.balance_cents,
      unconfigured: billing.rows.filter((row) => !row.configured && !row.archived).length,
      owing: billing.rows.filter((row) => row.total_balance_cents > 0).length,
    },
    central,
    sounds: { voices: catalog.voices.length, replaced: catalog.replaced.length, default_voice: catalog.default_voice },
    installers: {
      android: installers.android ? { version: installers.android.version, modified: installers.android.modified } : null,
      windows: installers.windows ? { version: installers.windows.version, modified: installers.windows.modified } : null,
    },
    backups: {
      copies: copies.length,
      last_copy: copies[0] ? new Date(copies[0].created_at).toISOString() : null,
    },
  };
}

export type PlatformOverview = Awaited<ReturnType<typeof platformOverview>>;

export async function platformHealth(
  store: PlatformStore,
  snapshots: GymSnapshots,
  directories: { data: string; downloads: string; sounds: string },
  realtimeClients: number | null,
  at = Date.now(),
) {
  const gyms = store.listAllGyms().filter((gym) => !gym.deleted);
  const disk = await statfs(directories.data).catch(() => null);
  const platformDb = await stat(join(store.root, 'platform.sqlite')).catch(() => null);
  const [downloads, sounds, tenants, platformBackups] = await Promise.all([
    directoryBytes(directories.downloads, 1),
    directoryBytes(directories.sounds, 1),
    directoryBytes(join(store.root, 'tenants'), Infinity),
    directoryBytes(join(store.root, 'platform-backups'), Infinity),
  ]);
  const memory = process.memoryUsage();
  return {
    generated_at: new Date(at).toISOString(),
    version: applicationVersion,
    node: process.version,
    uptime_seconds: Math.round(process.uptime()),
    memory_bytes: { resident: memory.rss, heap: memory.heapUsed },
    realtime_clients: realtimeClients,
    disk: disk
      ? {
          free_bytes: disk.bavail * disk.bsize,
          total_bytes: disk.blocks * disk.bsize,
        }
      : null,
    storage: {
      platform_db_bytes: platformDb?.size ?? null,
      tenants_bytes: tenants,
      downloads_bytes: downloads,
      sounds_bytes: sounds,
      platform_backups_bytes: platformBackups,
      platform_backups_count: platformCopies(store.root).length,
      /** Como le fue a la ultima copia comprobada: `error` vacio significa que estaba sana. */
      backup_check: copyCheck(store.raw),
    },
    // De mayor a menor: la base que mas crece es la primera que hay que mirar.
    databases: gyms
      .map((gym) => ({ id: gym.id, name: gym.name, bytes: snapshots[gym.id]?.bytes ?? null }))
      .sort((left, right) => (right.bytes ?? -1) - (left.bytes ?? -1))
      .slice(0, 20),
  };
}

export type PlatformHealth = Awaited<ReturnType<typeof platformHealth>>;
