import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../lib/service.ts';
import type { PlatformStore, PlatformUser } from './platform-store.ts';

type Row = Record<string, any>;
/**
 * Avisos que el servidor manda por correo al superadministrador. El panel ya enseña todo
 * esto, pero hay que entrar a mirarlo: esto es lo que va a buscarte cuando algo se tuerce.
 */
export type Alert = { key: string; title: string; detail: string };
export type AlertSettings = {
  enabled: boolean;
  /** Porcentaje de disco ocupado a partir del cual avisa. */
  disk_percent: number;
  /** Días de retraso de una mensualidad antes de avisar. */
  overdue_days: number;
  /** Días sin ningún acceso en un gimnasio antes de avisar. */
  quiet_days: number;
  /** Días desde el alta con los términos sin firmar antes de avisar. */
  terms_days: number;
};
const defaults: AlertSettings = { enabled: true, disk_percent: 90, overdue_days: 5, quiet_days: 14, terms_days: 7 };
const day = 86400_000;
const dayKey = (at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(at);

export function initializeAlerts(raw: DatabaseSync) {
  raw.exec(
    'CREATE TABLE IF NOT EXISTS platform_alerts_sent(key TEXT PRIMARY KEY,sent_at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS platform_alerts_sent_date ON platform_alerts_sent(sent_at);',
  );
}

export function alertSettings(raw: DatabaseSync): AlertSettings {
  const read = (key: string, fallback: number) => {
    const row = raw.prepare('SELECT value FROM platform_settings WHERE key=?').get('alerts_' + key) as Row | undefined;
    const value = Number(row?.value);
    return Number.isFinite(value) ? value : fallback;
  };
  return {
    enabled: read('enabled', 1) === 1,
    disk_percent: read('disk_percent', defaults.disk_percent),
    overdue_days: read('overdue_days', defaults.overdue_days),
    quiet_days: read('quiet_days', defaults.quiet_days),
    terms_days: read('terms_days', defaults.terms_days),
  };
}

export function setAlertSettings(store: PlatformStore, user: PlatformUser, input: Record<string, unknown>) {
  const actor = store.superadminActor(user);
  const number = (value: unknown, label: string, min: number, max: number) => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max)
      throw new ApiError(400, `${label} debe estar entre ${min} y ${max}.`);
    return parsed;
  };
  const next: AlertSettings = {
    enabled: input.enabled !== false,
    disk_percent: number(input.disk_percent, 'El aviso de disco', 50, 99),
    overdue_days: number(input.overdue_days, 'El retraso de una mensualidad', 1, 180),
    quiet_days: number(input.quiet_days, 'El silencio de un gimnasio', 1, 180),
    terms_days: number(input.terms_days, 'La espera de los términos', 1, 180),
  };
  const now = Date.now();
  for (const [key, value] of [
    ['enabled', next.enabled ? 1 : 0],
    ['disk_percent', next.disk_percent],
    ['overdue_days', next.overdue_days],
    ['quiet_days', next.quiet_days],
    ['terms_days', next.terms_days],
  ] as const)
    store.raw
      .prepare(
        'INSERT INTO platform_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
      )
      .run('alerts_' + key, String(value), now);
  store.audit(actor.id, 'alerts.configured');
  return next;
}

/**
 * Lo que merece un correo ahora mismo. Cada aviso lleva una clave con su día o su mes dentro,
 * así que se repite cuando toca y no todos los minutos.
 */
export function collectAlerts(
  store: PlatformStore,
  context: {
    disk?: { free_bytes: number; total_bytes: number } | null;
    backupFailedAt?: number | null;
    /** Lo que dejo la ultima comprobacion de una copia completa: vacio si estaba bien. */
    copyCheck?: { at: number; id: string; error: string } | null;
    lastAccess?: Record<string, number | null>;
  },
  at = Date.now(),
): Alert[] {
  const settings = alertSettings(store.raw);
  if (!settings.enabled) return [];
  const alerts: Alert[] = [];
  const today = dayKey(at);
  const size = (bytes: number) => (bytes / 1024 ** 3).toFixed(1) + ' GB';

  if (context.disk && context.disk.total_bytes > 0) {
    const used = context.disk.total_bytes - context.disk.free_bytes;
    const percent = Math.round((used / context.disk.total_bytes) * 100);
    if (percent >= settings.disk_percent)
      alerts.push({
        key: `disk:${today}`,
        title: `Queda poco disco: ${percent} % ocupado`,
        detail: `Libres ${size(context.disk.free_bytes)} de ${size(context.disk.total_bytes)}. Borra copias de plataforma viejas o instaladores que ya no se ofrecen.`,
      });
  }
  if (context.backupFailedAt)
    alerts.push({
      key: `backup:${dayKey(context.backupFailedAt)}`,
      title: 'La copia automática de la plataforma falló',
      detail: 'Mientras tanto no hay copia nueva de hoy. Mira el espacio en disco en Mantenimiento y, si hace falta, crea la copia a mano en Respaldos.',
    });

  // Una copia que no pasa su propia comprobacion no sirve el dia que haga falta: se avisa
  // aunque todo lo demas este bien, porque por fuera la copia parece estar ahi.
  if (context.copyCheck?.error)
    alerts.push({
      key: `backup-damaged:${context.copyCheck.id}`,
      title: 'Una copia de la plataforma no pasó su comprobación',
      detail: `La copia ${context.copyCheck.id} está dañada: ${context.copyCheck.error} Descarga otra copia y crea una nueva en Respaldos.`,
    });

  const gyms = store.listAllGyms().filter((gym) => !gym.deleted && !gym.archived);
  for (const gym of gyms) {
    // Mensualidad vencida: el cargo mas viejo sin saldar, pasados los dias de cortesia.
    const overdue = store.raw
      .prepare(
        `SELECT c.month,c.due_on,c.amount_cents-COALESCE(SUM(CASE WHEN p.voided_at IS NULL THEN p.amount_cents ELSE 0 END),0) AS balance
           FROM platform_billing_charges c LEFT JOIN platform_billing_payments p ON p.charge_id=c.id
          WHERE c.gym_id=? GROUP BY c.id HAVING balance>0 ORDER BY c.month LIMIT 1`,
      )
      .get(gym.id) as Row | undefined;
    if (overdue) {
      const due = Date.parse(String(overdue.due_on) + 'T23:59:59Z');
      const late = Math.floor((at - due) / day);
      if (Number.isFinite(late) && late >= settings.overdue_days)
        alerts.push({
          key: `overdue:${gym.id}:${overdue.month}`,
          title: `${gym.name} debe la mensualidad de ${overdue.month}`,
          detail: `Saldo ${(Number(overdue.balance) / 100).toFixed(2)} BOB, vencida hace ${late} días${gym.contact_phone ? ' · ' + gym.contact_phone : ''}.`,
        });
    }
    // Terminos sin firmar pasado el plazo desde el alta.
    if (!gym.terms_accepted_at && at - gym.created_at >= settings.terms_days * day)
      alerts.push({
        key: `terms:${gym.id}`,
        title: `${gym.name} no ha firmado los términos`,
        detail: `Lleva ${Math.floor((at - gym.created_at) / day)} días desde el alta sin aceptarlos.`,
      });
    // Un gimnasio activo que lleva dias sin un solo acceso suele ser un problema tecnico.
    const access = context.lastAccess?.[gym.id];
    if (gym.status === 'active' && access !== undefined && (access === null || at - access >= settings.quiet_days * day))
      alerts.push({
        key: `quiet:${gym.id}:${today.slice(0, 7)}`,
        title: `${gym.name} lleva días sin registrar accesos`,
        detail: access
          ? `El último acceso fue el ${dayKey(access)}.`
          : 'No hay ningún acceso registrado todavía.',
      });
  }
  return alerts;
}

/** Los avisos que todavía no se mandaron. La clave ya lleva dentro su día o su mes. */
export function pendingAlerts(raw: DatabaseSync, alerts: Alert[]): Alert[] {
  return alerts.filter(
    (alert) => !raw.prepare('SELECT 1 FROM platform_alerts_sent WHERE key=?').get(alert.key),
  );
}

export function markAlertsSent(raw: DatabaseSync, alerts: Alert[], at = Date.now()) {
  for (const alert of alerts)
    raw.prepare('INSERT OR REPLACE INTO platform_alerts_sent(key,sent_at) VALUES(?,?)').run(alert.key, at);
  // Noventa dias de memoria bastan: las claves viejas ya no se repiten.
  raw.prepare('DELETE FROM platform_alerts_sent WHERE sent_at<?').run(at - 90 * day);
}

/** El cuerpo del correo: un aviso por bloque, sin adornos. */
export function alertsMessage(alerts: Alert[], origin?: string) {
  const lines = ['El servidor de GymPASS encontró esto:', ''];
  for (const alert of alerts) lines.push('• ' + alert.title, '  ' + alert.detail, '');
  lines.push(
    'Puedes cambiar estos avisos o apagarlos en Mantenimiento' + (origin ? ': ' + origin : '') + '.',
  );
  return lines.join('\n');
}
