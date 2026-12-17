import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../lib/service.ts';
import type { PlatformStore, PlatformUser } from './platform-store.ts';

type Row = Record<string, any>;
/** Lo que cabe en la agenda del superadministrador: visitas, instalaciones, reuniones y cobros. */
export type CalendarKind = 'installation' | 'meeting' | 'visit' | 'payment' | 'other';
export type CalendarEvent = {
  id: string;
  title: string;
  kind: CalendarKind;
  starts_at: number;
  ends_at: number;
  location: string;
  notes: string;
  gym_id: string | null;
  gym_name: string | null;
  /** Minutos de antelación del aviso por correo. Nulo cuando no se quiere recordatorio. */
  remind_minutes: number | null;
  reminded_at: number | null;
  done_at: number | null;
  created_by: string;
  author: string;
  created_at: number;
  updated_at: number;
  /** Un vencimiento de cobro: lo pone la cuenta del gimnasio, no se edita desde la agenda. */
  readonly?: boolean;
};
export type CalendarEventInput = {
  title: string;
  kind: CalendarKind;
  starts_at: number;
  ends_at?: number | null;
  location?: string;
  notes?: string;
  gym_id?: string | null;
  remind_minutes?: number | null;
  done?: boolean;
};
const kinds: CalendarKind[] = ['installation', 'meeting', 'visit', 'payment', 'other'];
const hour = 3600_000;
/** Un aviso con demasiada antelación no es un aviso: el tope es un mes. */
const maxRemindMinutes = 43200;

function text(value: unknown, label: string, max: number, min = 1): string {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max)
    throw new ApiError(400, `${label} inválido.`);
  return value.trim();
}
function moment(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < Date.parse('2000-01-01') || Number(value) > Date.parse('2200-01-01'))
    throw new ApiError(400, `${label} inválida.`);
  return Number(value);
}

export function initializeCalendar(raw: DatabaseSync) {
  raw.exec(`CREATE TABLE IF NOT EXISTS platform_events(id TEXT PRIMARY KEY,title TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('installation','meeting','visit','payment','other')),starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL,location TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL DEFAULT '',gym_id TEXT REFERENCES gyms(id),remind_minutes INTEGER,reminded_at INTEGER,done_at INTEGER,created_by TEXT NOT NULL REFERENCES platform_users(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS platform_events_start ON platform_events(starts_at);
    CREATE TABLE IF NOT EXISTS platform_calendar_feeds(user_id TEXT PRIMARY KEY REFERENCES platform_users(id),token_hash TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);`);
}

/** Fecha en el formato del archivo .ics, siempre en UTC. */
function icsMoment(value: number) {
  return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
function icsText(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
/** Las líneas de un .ics no pasan de 75 octetos: se parten con un espacio al principio. */
function icsFold(line: string) {
  const parts: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest, 'utf8') > 73) {
    let cut = 73;
    while (cut > 1 && Buffer.byteLength(rest.slice(0, cut), 'utf8') > 73) cut--;
    parts.push(rest.slice(0, cut));
    rest = ' ' + rest.slice(cut);
  }
  parts.push(rest);
  return parts.join('\r\n');
}

/**
 * La agenda en el formato que entienden Google Calendar, Outlook y el calendario del teléfono.
 * Se publica como suscripción: el calendario la relee solo y refleja los cambios.
 */
export function calendarIcs(events: CalendarEvent[], name = 'GymPASS'): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//GymPASS//Agenda//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:' + icsText(name),
    'X-WR-TIMEZONE:America/La_Paz',
  ];
  for (const event of events) {
    const description = [event.notes, event.gym_name ? 'Gimnasio: ' + event.gym_name : '']
      .filter(Boolean)
      .join('\n');
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + event.id + '@gympass',
      'DTSTAMP:' + icsMoment(event.updated_at),
      'DTSTART:' + icsMoment(event.starts_at),
      'DTEND:' + icsMoment(event.ends_at),
      'SUMMARY:' + icsText((event.done_at ? '✔ ' : '') + event.title),
      ...(description ? ['DESCRIPTION:' + icsText(description)] : []),
      ...(event.location ? ['LOCATION:' + icsText(event.location)] : []),
      'STATUS:' + (event.done_at ? 'CONFIRMED' : 'TENTATIVE'),
    );
    if (event.remind_minutes !== null && !event.done_at)
      lines.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:' + icsText(event.title),
        'TRIGGER:-PT' + event.remind_minutes + 'M',
        'END:VALARM',
      );
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

export class PlatformCalendar {
  private store: PlatformStore;
  private raw: DatabaseSync;
  constructor(store: PlatformStore) {
    this.store = store;
    this.raw = store.raw;
  }

  private authorize(user: PlatformUser) {
    const current = this.raw.prepare('SELECT global_role,active FROM platform_users WHERE id=?').get(user.id) as
      | Row
      | undefined;
    if (!current?.active) throw new ApiError(401, 'Inicia sesión de nuevo.');
    if (current.global_role !== 'superadmin') throw new ApiError(403, 'La agenda es del superadministrador.');
    return current;
  }

  private select(where: string, parameters: unknown[]): CalendarEvent[] {
    return (
      this.raw
        .prepare(
          `SELECT e.*,g.name AS gym_name,u.name AS author FROM platform_events e
             LEFT JOIN gyms g ON g.id=e.gym_id JOIN platform_users u ON u.id=e.created_by
           ${where} ORDER BY e.starts_at,e.id`,
        )
        .all(...(parameters as any[])) as Row[]
    ).map((row) => ({
      id: row.id,
      title: row.title,
      kind: row.kind,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      location: row.location,
      notes: row.notes,
      gym_id: row.gym_id,
      gym_name: row.gym_name ?? null,
      remind_minutes: row.remind_minutes,
      reminded_at: row.reminded_at,
      done_at: row.done_at,
      created_by: row.created_by,
      author: row.author,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  }

  /**
   * Los cobros pendientes como eventos de la agenda. No se guardan: salen de la cuenta de cada
   * gimnasio, así que cambian solos cuando alguien paga o cuando se mueve el plan.
   */
  private billingEvents(from: number, to: number): CalendarEvent[] {
    const date = (value: number) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(value);
    return this.store.billing.dueDates(date(from), date(to)).map((due) => {
      // A las nueve de la mañana en Bolivia: una hora a la que se puede llamar.
      const starts = Date.parse(due.due_on + 'T09:00:00-04:00');
      return {
        id: 'cobro:' + due.gym_id + ':' + due.month,
        title: `Cobrar ${(due.balance_cents / 100).toFixed(2)} BOB a ${due.gym_name}`,
        kind: 'payment' as const,
        starts_at: starts,
        ends_at: starts + hour / 2,
        location: '',
        notes: `Mensualidad de ${due.month} sin saldar.`,
        gym_id: due.gym_id,
        gym_name: due.gym_name,
        remind_minutes: null,
        reminded_at: null,
        done_at: null,
        created_by: '',
        author: 'GymPASS',
        created_at: starts,
        updated_at: starts,
        readonly: true,
      };
    });
  }

  /** Lo que hay entre dos momentos. Sin rango, desde hace una semana y hasta dentro de un año. */
  list(user: PlatformUser, from?: unknown, to?: unknown): CalendarEvent[] {
    this.authorize(user);
    const start = from === undefined || from === null || from === '' ? Date.now() - 7 * 24 * hour : moment(Number(from), 'La fecha inicial');
    const end = to === undefined || to === null || to === '' ? Date.now() + 365 * 24 * hour : moment(Number(to), 'La fecha final');
    if (end < start) throw new ApiError(400, 'El rango de fechas está al revés.');
    return [...this.select('WHERE e.starts_at<=? AND e.ends_at>=?', [end, start]), ...this.billingEvents(start, end)]
      .sort((left, right) => left.starts_at - right.starts_at);
  }

  private normalize(input: CalendarEventInput) {
    const starts = moment(input.starts_at, 'La fecha de inicio');
    const ends = input.ends_at === undefined || input.ends_at === null ? starts + hour : moment(input.ends_at, 'La fecha de fin');
    if (ends < starts) throw new ApiError(400, 'El evento no puede terminar antes de empezar.');
    if (ends - starts > 30 * 24 * hour) throw new ApiError(400, 'Un evento dura como mucho treinta días.');
    if (!kinds.includes(input.kind)) throw new ApiError(400, 'Tipo de evento inválido.');
    const remind =
      input.remind_minutes === undefined || input.remind_minutes === null ? null : Number(input.remind_minutes);
    if (remind !== null && (!Number.isInteger(remind) || remind < 0 || remind > maxRemindMinutes))
      throw new ApiError(400, 'El aviso debe ser de entre 0 minutos y treinta días antes.');
    let gymId: string | null = null;
    if (input.gym_id) {
      const gym = this.store.getGym(String(input.gym_id));
      if (!gym || gym.deleted) throw new ApiError(404, 'Gimnasio no encontrado.');
      gymId = gym.id;
    }
    return {
      title: text(input.title, 'El título', 160),
      kind: input.kind,
      starts_at: starts,
      ends_at: ends,
      location: input.location === undefined ? '' : text(input.location, 'El lugar', 200, 0),
      notes: input.notes === undefined ? '' : text(input.notes, 'La nota', 2000, 0),
      gym_id: gymId,
      remind_minutes: remind,
    };
  }

  create(user: PlatformUser, input: CalendarEventInput): CalendarEvent {
    const actor = this.authorize(user);
    const event = this.normalize(input);
    const id = randomUUID(),
      now = Date.now();
    this.raw
      .prepare(
        'INSERT INTO platform_events(id,title,kind,starts_at,ends_at,location,notes,gym_id,remind_minutes,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        event.title,
        event.kind,
        event.starts_at,
        event.ends_at,
        event.location,
        event.notes,
        event.gym_id,
        event.remind_minutes,
        user.id,
        now,
        now,
      );
    this.store.audit(user.id, 'agenda.created', event.gym_id ?? undefined, id);
    void actor;
    return this.select('WHERE e.id=?', [id])[0];
  }

  update(user: PlatformUser, id: string, input: CalendarEventInput): CalendarEvent {
    this.authorize(user);
    const existing = this.raw.prepare('SELECT * FROM platform_events WHERE id=?').get(id) as Row | undefined;
    if (!existing) throw new ApiError(404, 'Evento no encontrado.');
    const event = this.normalize(input);
    const done = input.done === undefined ? existing.done_at : input.done ? (existing.done_at ?? Date.now()) : null;
    // Cambiar la fecha o el aviso vuelve a armar el recordatorio: el anterior ya no vale.
    const reminded =
      existing.starts_at === event.starts_at && existing.remind_minutes === event.remind_minutes
        ? existing.reminded_at
        : null;
    this.raw
      .prepare(
        'UPDATE platform_events SET title=?,kind=?,starts_at=?,ends_at=?,location=?,notes=?,gym_id=?,remind_minutes=?,reminded_at=?,done_at=?,updated_at=? WHERE id=?',
      )
      .run(
        event.title,
        event.kind,
        event.starts_at,
        event.ends_at,
        event.location,
        event.notes,
        event.gym_id,
        event.remind_minutes,
        reminded,
        done,
        Date.now(),
        id,
      );
    this.store.audit(user.id, 'agenda.updated', event.gym_id ?? undefined, id);
    return this.select('WHERE e.id=?', [id])[0];
  }

  remove(user: PlatformUser, id: string) {
    this.authorize(user);
    const existing = this.raw.prepare('SELECT gym_id FROM platform_events WHERE id=?').get(id) as Row | undefined;
    if (!existing) throw new ApiError(404, 'Evento no encontrado.');
    this.raw.prepare('DELETE FROM platform_events WHERE id=?').run(id);
    this.store.audit(user.id, 'agenda.deleted', existing.gym_id ?? undefined, id);
  }

  /**
   * El enlace de suscripción de esta cuenta. Se guarda cifrado igual que una sesión: el texto
   * solo existe al crearlo, y volver a pedirlo cambia el enlace y deja ciego al anterior.
   */
  feedToken(user: PlatformUser): string {
    this.authorize(user);
    const token = randomBytes(24).toString('hex');
    this.raw
      .prepare(
        'INSERT INTO platform_calendar_feeds(user_id,token_hash,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=excluded.created_at',
      )
      .run(user.id, createHash('sha256').update(token).digest('hex'), Date.now());
    this.store.audit(user.id, 'agenda.feed_linked');
    return token;
  }

  revokeFeed(user: PlatformUser) {
    this.authorize(user);
    this.raw.prepare('DELETE FROM platform_calendar_feeds WHERE user_id=?').run(user.id);
    this.store.audit(user.id, 'agenda.feed_revoked');
  }

  hasFeed(user: PlatformUser): boolean {
    this.authorize(user);
    return Boolean(this.raw.prepare('SELECT 1 FROM platform_calendar_feeds WHERE user_id=?').get(user.id));
  }

  /** La agenda que ve quien tiene el enlace. Sin cuenta activa detrás, el enlace no sirve. */
  feed(token: string): CalendarEvent[] | null {
    if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) return null;
    const row = this.raw
      .prepare(
        'SELECT f.user_id FROM platform_calendar_feeds f JOIN platform_users u ON u.id=f.user_id WHERE f.token_hash=? AND u.active=1 AND u.global_role=?',
      )
      .get(createHash('sha256').update(token).digest('hex'), 'superadmin') as Row | undefined;
    if (!row) return null;
    // Un año hacia atrás basta para el historial del calendario suscrito.
    const from = Date.now() - 365 * 24 * hour;
    return [...this.select('WHERE e.ends_at>=?', [from]), ...this.billingEvents(from, Date.now() + 365 * 24 * hour)]
      .sort((left, right) => left.starts_at - right.starts_at);
  }

  /** Eventos cuyo aviso ya toca y que todavía no se han avisado. */
  pendingReminders(at = Date.now()): CalendarEvent[] {
    return this.select(
      'WHERE e.remind_minutes IS NOT NULL AND e.reminded_at IS NULL AND e.done_at IS NULL AND e.starts_at>=? AND (e.starts_at - e.remind_minutes*60000)<=?',
      [at - 24 * hour, at],
    );
  }

  markReminded(id: string, at = Date.now()) {
    this.raw.prepare('UPDATE platform_events SET reminded_at=? WHERE id=?').run(at, id);
  }
}
