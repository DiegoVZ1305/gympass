import type { GymAppearance } from '../lib/gym-appearance.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../lib/service.ts';
import { passwordHash, verifyPassword, sessionSeconds } from './auth.ts';
import { initializeAccessSounds } from './access-sounds.ts';
import { initializeBilling, PlatformBilling, recordBillingActivity } from './platform-billing.ts';
import { PlatformCalendar, initializeCalendar } from './platform-calendar.ts';
import { otpauthUri, recoveryCodes, totpSecret, verifyTotp } from './platform-totp.ts';
import { initializeAlerts } from './platform-alerts.ts';

/** La contraseña fue correcta, pero falta el código del segundo factor. */
export class TotpRequired extends ApiError {
  readonly challenge: string;
  readonly name: string;
  constructor(challenge: string, name: string) {
    super(401, 'Escribe el código de tu aplicación de códigos.');
    this.challenge = challenge;
    this.name = name;
  }
}

export type PlatformUser = {
  id: string;
  email: string;
  name: string;
  global_role: 'superadmin' | 'user';
  active: boolean;
};
export type Gym = {
  id: string;
  name: string;
  slug: string;
  status: 'provisioning' | 'active' | 'suspended';
  /** Cuándo se dio de alta la cuenta: de aquí sale el recordatorio de cobro de cada gimnasio. */
  created_at: number;
  archived: boolean;
  archived_at: number | null;
  /** Baja lógica: el gimnasio desaparece del panel y nadie puede operarlo, pero sus datos siguen. */
  deleted: boolean;
  deleted_at: number | null;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  /** Ticket de términos: cuándo los aceptó el gimnasio y a nombre de quién. Nulo mientras siga pendiente. */
  terms_accepted_at: number | null;
  terms_accepted_name: string;
  role?: 'admin' | 'operator' | 'viewer';
  /** Presente mientras un dispositivo tenga el gimnasio en uso exclusivo. */
  local_lock?: GymLocalLock | null;
  /** Qué versión de GymPASS usa cada clase de equipo de este gimnasio. */
  clients?: GymClient[];
};
/** Lo último que se supo de un equipo de un gimnasio: qué es, qué versión trae y cuándo habló. */
export type GymClient = { kind: 'web' | 'desktop' | 'mobile'; version: string; last_seen_at: number };
/**
 * Uso exclusivo de un gimnasio. Lo toma el dispositivo que pasa a «Local independiente», en el
 * único momento en que ese cambio habla con el servidor, y mientras exista nadie más entra a ese
 * gimnasio: ni la web ni otra copia. Se suelta cuando ese dispositivo vuelve al modo con servidor
 * o cuando el superadministrador lo libera a mano, que es la salida si el equipo se perdió.
 */
export type GymLocalLock = {
  gym_id: string;
  device_kind: 'desktop' | 'mobile';
  device_name: string;
  claimed_at: number;
  /** Vinculación que lo tiene. Nula si lo tomó una versión anterior a 6.5.0, que no lo decía. */
  device_id: string | null;
};
/** El ticket de términos que se abre al crear un gimnasio y que su administrador firma una vez. */
export type GymTerms = {
  gym_id: string;
  gym_name: string;
  version: string;
  body: string;
  created_at: number;
  accepted_at: number | null;
  accepted_name: string;
  accepted_email: string;
};
/** Texto vigente del ticket. Cambiar la versión reabre el ticket en todos los gimnasios. */
export const termsVersion = 'beta-2026-12';
export const termsBody =
  'GymPASS está en fase beta. Al entrar aceptas los términos de uso y la política de privacidad, que explican qué hacemos con los datos y en qué casos el servicio puede cerrarse.';
/** Qué subconjunto del panel se está mirando. `archived` y `deleted` son solo para superadministradores. */
export type GymScope = 'active' | 'archived' | 'deleted';
export type PlatformSession = { id: string; user: PlatformUser; mobileGymId?: string; kioskGymId?: string };
/** Solo en la campana, en una ventana emergente, o en una ventana que además ofrece la descarga. */
export type AnnouncementDisplay = 'bell' | 'popup' | 'download';
/** Un aviso del superadministrador: llega al centro de alertas de cada gimnasio elegido. */
export type Announcement = {
  id: string;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'danger';
  display: AnnouncementDisplay;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  author: string;
  /** Vacío significa que el aviso va a todos los gimnasios, incluidos los que se creen después. */
  gym_ids: string[];
};
export type GymAuthorization = {
  user: PlatformUser;
  gym: Gym;
  actor: { id: string; email: string; name: string; role: 'admin' | 'operator' | 'viewer' };
  support: boolean;
  readOnly: boolean;
};
type MembershipRole = 'admin' | 'operator' | 'viewer';
type Row = Record<string, any>;
type InvitationInput = { email: string; name: string; role: MembershipRole };
type LoginInput = { email: string; password: string; remember?: boolean };
/** Todo listado de gimnasios arrastra el estado de su ticket de términos. */
const gymSelect = 'SELECT g.*,t.accepted_at AS terms_accepted_at,t.accepted_name AS terms_accepted_name',
  gymFrom = ' FROM gyms g LEFT JOIN gym_terms t ON t.gym_id=g.id';
const secretHash = (secret: string) => createHash('sha256').update(secret).digest('hex');
const token = () => randomBytes(32).toString('hex');
const day = 86400_000;
let decoy: Promise<string> | undefined;
const decoyHash = () => (decoy ??= passwordHash(randomBytes(16).toString('hex')));
/** Vigencia del permiso con el que el superadministrador habilita un cambio de modo de conexión. */
const connectionAuthorizationMs = 10 * 60_000;
function email(value: string) {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))
    throw new ApiError(400, 'Introduce un correo válido.');
  return value.trim().toLowerCase();
}
function name(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120)
    throw new ApiError(400, 'El nombre es obligatorio y admite hasta 120 caracteres.');
  return value.trim();
}
function role(value: string): MembershipRole {
  if (!['admin', 'operator', 'viewer'].includes(value)) throw new ApiError(400, 'Rol de gimnasio inválido.');
  return value as MembershipRole;
}
function memberPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 6 || value.length > 200)
    throw new ApiError(400, 'La contraseña debe tener entre 6 y 200 caracteres.');
  return value;
}
function publicUser(row: Row): PlatformUser {
  return { id: row.id, email: row.email, name: row.name, global_role: row.global_role, active: Boolean(row.active) };
}
function publicGym(row: Row): Gym {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    created_at: row.created_at,
    archived: row.archived_at !== null,
    archived_at: row.archived_at,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    contact_name: row.contact_name,
    contact_email: row.contact_email,
    contact_phone: row.contact_phone,
    terms_accepted_at: row.terms_accepted_at ?? null,
    terms_accepted_name: row.terms_accepted_name ?? '',
    ...(row.role ? { role: row.role } : {}),
  };
}

export class PlatformStore {
  readonly root: string;
  readonly raw: DatabaseSync;
  readonly billing: PlatformBilling;
  readonly calendar: PlatformCalendar;
  /** Última versión anotada de cada equipo, para no escribirla en cada sincronización. */
  private clientsSeen = new Map<string, { version: string; at: number }>();

  constructor(rootDirectory: string) {
    this.root = resolve(rootDirectory);
    mkdirSync(this.root, { recursive: true });
    this.raw = new DatabaseSync(resolve(this.root, 'platform.sqlite'));
    this.raw.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS platform_users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password_hash TEXT NOT NULL,global_role TEXT NOT NULL CHECK(global_role IN ('superadmin','user')),active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS gyms(id TEXT PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,status TEXT NOT NULL CHECK(status IN ('provisioning','active','suspended')),provisioned INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS gym_memberships(user_id TEXT NOT NULL REFERENCES platform_users(id),gym_id TEXT NOT NULL REFERENCES gyms(id),role TEXT NOT NULL CHECK(role IN ('admin','operator','viewer')),active INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(user_id,gym_id));
      CREATE TABLE IF NOT EXISTS platform_sessions(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL REFERENCES platform_users(id),kind TEXT NOT NULL CHECK(kind IN ('web','mobile')),gym_id TEXT REFERENCES gyms(id),expires_at INTEGER NOT NULL,revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS invitations(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,gym_id TEXT NOT NULL REFERENCES gyms(id),email TEXT NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','operator','viewer')),created_by TEXT NOT NULL REFERENCES platform_users(id),expires_at INTEGER NOT NULL,consumed_at INTEGER);
      CREATE TABLE IF NOT EXISTS password_resets(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL REFERENCES platform_users(id),expires_at INTEGER NOT NULL,consumed_at INTEGER);
      CREATE TABLE IF NOT EXISTS connection_authorizations(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL REFERENCES platform_users(id),gym_id TEXT REFERENCES gyms(id),created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,consumed_at INTEGER);
      CREATE TABLE IF NOT EXISTS support_sessions(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL REFERENCES platform_users(id),session_id TEXT NOT NULL REFERENCES platform_sessions(id),gym_id TEXT NOT NULL REFERENCES gyms(id),reason TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS platform_audit(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES platform_users(id),gym_id TEXT REFERENCES gyms(id),action TEXT NOT NULL,entity_id TEXT,created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS platform_sessions_user ON platform_sessions(user_id);
      CREATE INDEX IF NOT EXISTS gym_memberships_gym ON gym_memberships(gym_id);
      CREATE TABLE IF NOT EXISTS announcements(id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,severity TEXT NOT NULL CHECK(severity IN ('info','warning','danger')),created_by TEXT NOT NULL REFERENCES platform_users(id),created_at INTEGER NOT NULL,expires_at INTEGER,revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS announcement_targets(announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,gym_id TEXT NOT NULL REFERENCES gyms(id),PRIMARY KEY(announcement_id,gym_id));
      CREATE INDEX IF NOT EXISTS announcements_live ON announcements(revoked_at,expires_at);
      CREATE INDEX IF NOT EXISTS platform_audit_date ON platform_audit(created_at);
      CREATE TABLE IF NOT EXISTS gym_terms(gym_id TEXT PRIMARY KEY REFERENCES gyms(id),version TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL,accepted_at INTEGER,accepted_by TEXT REFERENCES platform_users(id),accepted_name TEXT NOT NULL DEFAULT '',accepted_email TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS gym_local_locks(gym_id TEXT PRIMARY KEY REFERENCES gyms(id),device_kind TEXT NOT NULL CHECK(device_kind IN ('desktop','mobile')),device_name TEXT NOT NULL,claimed_by TEXT NOT NULL REFERENCES platform_users(id),claimed_at INTEGER NOT NULL);`);
    const gymColumns = new Set(
      (this.raw.prepare('PRAGMA table_info(gyms)').all() as Row[]).map((column) => column.name),
    );
    for (const [column, definition] of [
      ['archived_at', 'INTEGER'],
      ['deleted_at', 'INTEGER'],
      ['deleted_by', 'TEXT'],
      ['contact_name', "TEXT NOT NULL DEFAULT ''"],
      ['contact_email', "TEXT NOT NULL DEFAULT ''"],
      ['contact_phone', "TEXT NOT NULL DEFAULT ''"],
    ])
      if (!gymColumns.has(column)) this.raw.exec(`ALTER TABLE gyms ADD COLUMN ${column} ${definition}`);
    initializeBilling(this.raw);
    initializeCalendar(this.raw);
    initializeAlerts(this.raw);
    this.raw.exec(
      "CREATE TABLE IF NOT EXISTS gym_clients(gym_id TEXT NOT NULL REFERENCES gyms(id),kind TEXT NOT NULL CHECK(kind IN ('web','desktop','mobile')),version TEXT NOT NULL,last_seen_at INTEGER NOT NULL,PRIMARY KEY(gym_id,kind));",
    );
    this.raw.exec(`CREATE TABLE IF NOT EXISTS platform_user_totp(user_id TEXT PRIMARY KEY REFERENCES platform_users(id),secret TEXT NOT NULL,confirmed_at INTEGER,created_at INTEGER NOT NULL,last_code TEXT);
      CREATE TABLE IF NOT EXISTS platform_totp_recovery(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES platform_users(id),code_hash TEXT NOT NULL UNIQUE,used_at INTEGER);
      CREATE INDEX IF NOT EXISTS platform_totp_recovery_user ON platform_totp_recovery(user_id);
      CREATE TABLE IF NOT EXISTS platform_login_challenges(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL REFERENCES platform_users(id),remember INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,expires_at INTEGER NOT NULL);`);
    initializeAccessSounds(this.raw);
    // Órdenes de modo de trabajo del panel: ver device-orders.ts. Una por equipo, la última.
    this.raw.exec(`CREATE TABLE IF NOT EXISTS gym_device_orders(gym_id TEXT NOT NULL REFERENCES gyms(id),device_id TEXT NOT NULL,id TEXT NOT NULL UNIQUE,mode TEXT NOT NULL CHECK(mode IN ('isolated','server')),status TEXT NOT NULL CHECK(status IN ('pending','applied')),detail TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL REFERENCES platform_users(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(gym_id,device_id));`);
    for (const table of ['gym_local_locks', 'connection_authorizations'])
      if (!(this.raw.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((column) => column.name === 'device_id'))
        this.raw.exec(`ALTER TABLE ${table} ADD COLUMN device_id TEXT`);
    if (!(this.raw.prepare('PRAGMA table_info(platform_sessions)').all() as Row[]).some(c => c.name === 'kiosk_gym_id'))
      this.raw.exec('ALTER TABLE platform_sessions ADD COLUMN kiosk_gym_id TEXT REFERENCES gyms(id)');
    // Sin esto el panel de sesiones no puede decir desde cuándo está abierta cada una.
    if (!(this.raw.prepare('PRAGMA table_info(platform_sessions)').all() as Row[]).some(c => c.name === 'created_at'))
      this.raw.exec('ALTER TABLE platform_sessions ADD COLUMN created_at INTEGER');
    // Apariencia que cada cuenta eligió. Nula mientras no elija: ve la del gimnasio.
    if (!(this.raw.prepare('PRAGMA table_info(platform_users)').all() as Row[]).some(c => c.name === 'appearance'))
      this.raw.exec('ALTER TABLE platform_users ADD COLUMN appearance TEXT');
    // Los avisos anteriores se enviaron solo a la campana y ahí se quedan.
    if (!(this.raw.prepare('PRAGMA table_info(announcements)').all() as Row[]).some(c => c.name === 'display'))
      this.raw.exec("ALTER TABLE announcements ADD COLUMN display TEXT NOT NULL DEFAULT 'bell'");
    this.billing = new PlatformBilling(this);
    this.calendar = new PlatformCalendar(this);
  }

  /**
   * Cuanto dura una sesion del panel. Se guarda en los ajustes de la plataforma para poder
   * acortarla sin tocar el codigo; fuera de rango vale lo de siempre.
   */
  sessionPolicy(): { hours: number; rememberDays: number } {
    const read = (key: string, fallback: number, min: number, max: number) => {
      const row = this.raw.prepare('SELECT value FROM platform_settings WHERE key=?').get(key) as Row | undefined;
      const value = Number(row?.value);
      return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
    };
    return { hours: read('session_hours', 12, 1, 720), rememberDays: read('session_remember_days', 30, 1, 365) };
  }

  setSessionPolicy(user: PlatformUser, input: { hours?: unknown; remember_days?: unknown }) {
    const actor = this.superadmin(user);
    const hours = Number(input.hours),
      rememberDays = Number(input.remember_days);
    if (!Number.isInteger(hours) || hours < 1 || hours > 720)
      throw new ApiError(400, 'La sesión debe durar entre 1 y 720 horas.');
    if (!Number.isInteger(rememberDays) || rememberDays < 1 || rememberDays > 365)
      throw new ApiError(400, 'El recuérdame debe durar entre 1 y 365 días.');
    const now = Date.now();
    for (const [key, value] of [
      ['session_hours', hours],
      ['session_remember_days', rememberDays],
    ] as const)
      this.raw
        .prepare(
          'INSERT INTO platform_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
        )
        .run(key, String(value), now);
    this.audit(actor.id, 'session.policy_changed', undefined, hours + 'h');
    return this.sessionPolicy();
  }

  /**
   * Cierra lo que ya vencio y se lleva del registro lo cerrado hace mas de treinta dias. Corre
   * en el mantenimiento: antes una sesion caducada seguia figurando como abierta en el panel
   * hasta que alguien la cerraba a mano.
   */
  closeStaleSessions(at = Date.now()) {
    const closed = this.raw
      .prepare('UPDATE platform_sessions SET revoked_at=? WHERE revoked_at IS NULL AND expires_at<=?')
      .run(at, at);
    this.raw
      .prepare('UPDATE support_sessions SET revoked_at=? WHERE revoked_at IS NULL AND expires_at<=?')
      .run(at, at);
    this.raw.prepare('DELETE FROM platform_sessions WHERE revoked_at IS NOT NULL AND revoked_at<?').run(at - 30 * day);
    this.raw.prepare('DELETE FROM platform_login_challenges WHERE expires_at<?').run(at);
    return Number(closed.changes ?? 0);
  }

  appearance(userId: string): Partial<GymAppearance> | null {
    const row = this.raw.prepare('SELECT appearance FROM platform_users WHERE id=?').get(userId) as Row | undefined;
    return row?.appearance ? JSON.parse(String(row.appearance)) : null;
  }

  /** Mezcla el cambio con lo ya elegido. No deja constancia en el registro: es una preferencia visual. */
  saveAppearance(userId: string, change: Partial<GymAppearance>) {
    const next = { ...this.appearance(userId), ...change };
    this.raw.prepare('UPDATE platform_users SET appearance=? WHERE id=?').run(JSON.stringify(next), userId);
    return next;
  }

  transaction<T>(operation: () => T): T {
    const savepoint = this.raw.isTransaction ? 'platform_' + randomUUID().replaceAll('-', '') : null;
    this.raw.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.raw.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
      return result;
    } catch (error) {
      this.raw.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
      throw error;
    }
  }

  private currentUser(user: PlatformUser): PlatformUser {
    const row = this.raw.prepare('SELECT * FROM platform_users WHERE id=? AND active=1').get(user.id) as
      Row | undefined;
    if (!row) throw new ApiError(401, 'Inicia sesión de nuevo.');
    return publicUser(row);
  }

  /**
   * Anota qué versión trae el equipo que acaba de hablar. Se guarda una fila por gimnasio y
   * clase de equipo: lo que importa es qué versión corre cada uno, no cuántas veces llamó.
   */
  noteGymClient(gymId: string, kind: string, version: unknown) {
    const value = String(version ?? '').trim();
    if (!['web', 'desktop', 'mobile'].includes(kind) || !/^\d{1,3}(?:\.\d{1,4}){0,3}$/.test(value)) return;
    // Una copia sincroniza muchas veces por minuto y la versión no cambia entre llamadas:
    // escribir en cada una solo añadiría peleas por la base. Basta con una cada cinco minutos.
    const seen = this.clientsSeen.get(gymId + ':' + kind);
    if (seen?.version === value && Date.now() - seen.at < 5 * 60_000) return;
    this.clientsSeen.set(gymId + ':' + kind, { version: value, at: Date.now() });
    this.raw
      .prepare(
        'INSERT INTO gym_clients(gym_id,kind,version,last_seen_at) VALUES(?,?,?,?) ON CONFLICT(gym_id,kind) DO UPDATE SET version=excluded.version,last_seen_at=excluded.last_seen_at',
      )
      .run(gymId, kind, value, Date.now());
  }

  /** Comprueba que quien actúa sigue siendo superadministrador. Lo usan los módulos vecinos. */
  superadminActor(user: PlatformUser) {
    return this.superadmin(user);
  }

  private superadmin(user: PlatformUser) {
    const current = this.currentUser(user);
    if (current.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
    return current;
  }

  private gymAdmin(user: PlatformUser, gymId: string) {
    const current = this.currentUser(user);
    const gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (current.global_role === 'superadmin') return current;
    const member = this.raw
      .prepare("SELECT 1 FROM gym_memberships WHERE user_id=? AND gym_id=? AND role='admin' AND active=1")
      .get(current.id, gymId);
    if (!member || gym.deleted || gym.archived || gym.status !== 'active')
      throw new ApiError(403, 'No tienes permiso para administrar este gimnasio.');
    return current;
  }

  async bootstrap(input: { name: string; email: string; password: string }): Promise<PlatformUser> {
    const normalized = email(input.email),
      displayName = name(input.name),
      hashed = await passwordHash(input.password);
    return this.transaction(() => {
      if (this.raw.prepare("SELECT 1 FROM platform_users WHERE global_role='superadmin'").get())
        throw new ApiError(409, 'La plataforma ya tiene propietario.');
      const id = randomUUID();
      this.raw
        .prepare('INSERT INTO platform_users(id,email,name,password_hash,global_role,created_at) VALUES(?,?,?,?,?,?)')
        .run(id, normalized, displayName, hashed, 'superadmin', Date.now());
      this.audit(id, 'platform.bootstrap');
      return this.currentUser({ id } as PlatformUser);
    });
  }

  private async credentials(input: LoginInput) {
    const normalized = email(input.email);
    if (typeof input.password !== 'string' || input.password.length > 200)
      throw new ApiError(401, 'Correo o contraseña incorrectos.');
    const before = this.raw.prepare('SELECT * FROM platform_users WHERE email=? AND active=1').get(normalized) as
      Row | undefined;
    // Sin usuario también se calcula scrypt: la respuesta tarda igual y no revela qué correos existen.
    if (!before) {
      await verifyPassword(input.password, await decoyHash());
      throw new ApiError(401, 'Correo o contraseña incorrectos.');
    }
    if (!(await verifyPassword(input.password, before.password_hash)))
      throw new ApiError(401, 'Correo o contraseña incorrectos.');
    const current = this.raw
      .prepare('SELECT * FROM platform_users WHERE id=? AND active=1 AND password_hash=?')
      .get(before.id, before.password_hash) as Row | undefined;
    if (!current) throw new ApiError(401, 'Las credenciales han cambiado. Inicia sesión de nuevo.');
    return publicUser(current);
  }

  private newSession(user: PlatformUser, remember = false, gymId?: string) {
    const value = (gymId ? 'm_' : '') + token(),
      id = randomUUID();
    const policy = this.sessionPolicy();
    // El telefono guarda su sesion como siempre; la del panel sigue la politica configurada.
    const seconds = gymId
      ? sessionSeconds(remember)
      : remember
        ? policy.rememberDays * 86400
        : policy.hours * 3600;
    this.raw
      .prepare('INSERT INTO platform_sessions(id,token_hash,user_id,kind,gym_id,expires_at,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(
        id,
        secretHash(value),
        user.id,
        gymId ? 'mobile' : 'web',
        gymId ?? null,
        Date.now() + seconds * 1000,
        Date.now(),
      );
    this.audit(user.id, gymId ? 'session.mobile_login' : 'session.login', gymId);
    return { token: value, session: { id, user, ...(gymId ? { mobileGymId: gymId } : {}) } as PlatformSession };
  }

  /** Si la cuenta tiene segundo factor confirmado, el usuario y la contraseña no bastan. */
  private totpOf(userId: string): Row | undefined {
    return this.raw.prepare('SELECT * FROM platform_user_totp WHERE user_id=?').get(userId) as Row | undefined;
  }

  /**
   * Con segundo factor, la contraseña abre solo la puerta de en medio: se devuelve un desafío
   * de cinco minutos y la sesión nace en `verifyLogin`. Se avisa con una excepción para que el
   * resto del programa siga recibiendo de `login` lo mismo de siempre.
   */
  async login(input: LoginInput) {
    const user = await this.credentials(input);
    const totp = this.totpOf(user.id);
    if (!totp?.confirmed_at) return this.newSession(user, Boolean(input.remember));
    const value = token(),
      id = randomUUID();
    this.raw.prepare('DELETE FROM platform_login_challenges WHERE user_id=? OR expires_at<?').run(user.id, Date.now());
    this.raw
      .prepare('INSERT INTO platform_login_challenges(id,token_hash,user_id,remember,expires_at) VALUES(?,?,?,?,?)')
      .run(id, secretHash(value), user.id, input.remember ? 1 : 0, Date.now() + 5 * 60_000);
    throw new TotpRequired(value, user.name);
  }

  /**
   * Segundo paso del acceso: el código de seis cifras de la aplicación, o uno de los códigos de
   * recuperación. Cinco intentos y el desafío se quema: hay que volver a poner la contraseña.
   */
  async verifyLogin(challenge: unknown, code: unknown) {
    const given = typeof challenge === 'string' ? challenge : '';
    const row = this.raw
      .prepare('SELECT * FROM platform_login_challenges WHERE token_hash=? AND expires_at>?')
      .get(secretHash(given), Date.now()) as Row | undefined;
    if (!row) throw new ApiError(401, 'El acceso caducó. Vuelve a escribir tu correo y tu contraseña.');
    if (row.attempts >= 5) {
      this.raw.prepare('DELETE FROM platform_login_challenges WHERE id=?').run(row.id);
      throw new ApiError(429, 'Demasiados códigos fallidos. Vuelve a empezar.');
    }
    const totp = this.totpOf(String(row.user_id));
    const current = this.raw
      .prepare('SELECT * FROM platform_users WHERE id=? AND active=1')
      .get(row.user_id) as Row | undefined;
    if (!totp?.confirmed_at || !current) {
      this.raw.prepare('DELETE FROM platform_login_challenges WHERE id=?').run(row.id);
      throw new ApiError(401, 'Inicia sesión de nuevo.');
    }
    const normalized = String(code ?? '').trim();
    const recovery = this.raw
      .prepare('SELECT id FROM platform_totp_recovery WHERE user_id=? AND code_hash=? AND used_at IS NULL')
      .get(row.user_id, secretHash(normalized.toUpperCase())) as Row | undefined;
    // Un código ya usado no vale aunque siga dentro de su ventana: así no se puede repetir.
    const repeated = totp.last_code === normalized;
    if (!recovery && (repeated || !verifyTotp(String(totp.secret), normalized))) {
      this.raw.prepare('UPDATE platform_login_challenges SET attempts=attempts+1 WHERE id=?').run(row.id);
      throw new ApiError(401, 'Ese código no es válido.');
    }
    return this.transaction(() => {
      if (recovery)
        this.raw.prepare('UPDATE platform_totp_recovery SET used_at=? WHERE id=?').run(Date.now(), recovery.id);
      else this.raw.prepare('UPDATE platform_user_totp SET last_code=? WHERE user_id=?').run(normalized, row.user_id);
      this.raw.prepare('DELETE FROM platform_login_challenges WHERE id=?').run(row.id);
      const login = this.newSession(publicUser(current), Boolean(row.remember));
      if (recovery) this.audit(String(row.user_id), 'account.totp_recovery_used');
      return login;
    });
  }

  /** Cómo está el segundo factor de una cuenta, para su propia pantalla y para la lista. */
  totpStatus(user: PlatformUser) {
    const totp = this.totpOf(user.id);
    const recovery = this.raw
      .prepare('SELECT COUNT(*) n FROM platform_totp_recovery WHERE user_id=? AND used_at IS NULL')
      .get(user.id) as Row;
    return {
      enabled: Boolean(totp?.confirmed_at),
      pending: Boolean(totp && !totp.confirmed_at),
      recovery_left: Number(recovery?.n ?? 0),
    };
  }

  /** Primer paso del alta: un secreto sin confirmar y el enlace que lee el teléfono. */
  startTotp(user: PlatformUser) {
    const current = this.currentUser(user);
    if (this.totpOf(current.id)?.confirmed_at)
      throw new ApiError(409, 'Esta cuenta ya tiene segundo factor. Quítalo antes de volver a darlo de alta.');
    const secret = totpSecret();
    this.raw
      .prepare(
        'INSERT INTO platform_user_totp(user_id,secret,created_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET secret=excluded.secret,created_at=excluded.created_at,confirmed_at=NULL,last_code=NULL',
      )
      .run(current.id, secret, Date.now());
    return { secret, uri: otpauthUri(secret, current.email) };
  }

  /** Segundo paso: el código confirma que la aplicación quedó bien configurada. */
  confirmTotp(user: PlatformUser, code: unknown) {
    const current = this.currentUser(user);
    const totp = this.totpOf(current.id);
    if (!totp) throw new ApiError(409, 'Empieza el alta del segundo factor antes de confirmarlo.');
    if (totp.confirmed_at) throw new ApiError(409, 'El segundo factor ya estaba activo.');
    if (!verifyTotp(String(totp.secret), code)) throw new ApiError(400, 'Ese código no es válido. Prueba con el siguiente.');
    const codes = recoveryCodes();
    return this.transaction(() => {
      this.raw.prepare('UPDATE platform_user_totp SET confirmed_at=?,last_code=? WHERE user_id=?')
        .run(Date.now(), String(code ?? '').trim(), current.id);
      this.raw.prepare('DELETE FROM platform_totp_recovery WHERE user_id=?').run(current.id);
      for (const value of codes)
        this.raw
          .prepare('INSERT INTO platform_totp_recovery(id,user_id,code_hash) VALUES(?,?,?)')
          .run(randomUUID(), current.id, secretHash(value));
      this.audit(current.id, 'account.totp_enabled');
      return { codes, ...this.totpStatus(current) };
    });
  }

  /** Quitarlo exige la contraseña: con la sesión robada no basta para desarmar el segundo factor. */
  async disableTotp(user: PlatformUser, password: unknown) {
    const current = this.currentUser(user);
    const row = this.raw.prepare('SELECT password_hash FROM platform_users WHERE id=?').get(current.id) as Row;
    if (typeof password !== 'string' || !(await verifyPassword(password, String(row.password_hash))))
      throw new ApiError(403, 'Confirma tu contraseña.');
    return this.transaction(() => {
      this.raw.prepare('DELETE FROM platform_totp_recovery WHERE user_id=?').run(current.id);
      this.raw.prepare('DELETE FROM platform_user_totp WHERE user_id=?').run(current.id);
      this.audit(current.id, 'account.totp_disabled');
      return this.totpStatus(current);
    });
  }

  /** Códigos de recuperación nuevos: los viejos dejan de servir. */
  renewRecoveryCodes(user: PlatformUser) {
    const current = this.currentUser(user);
    if (!this.totpOf(current.id)?.confirmed_at) throw new ApiError(409, 'Esta cuenta no tiene segundo factor.');
    const codes = recoveryCodes();
    return this.transaction(() => {
      this.raw.prepare('DELETE FROM platform_totp_recovery WHERE user_id=?').run(current.id);
      for (const value of codes)
        this.raw
          .prepare('INSERT INTO platform_totp_recovery(id,user_id,code_hash) VALUES(?,?,?)')
          .run(randomUUID(), current.id, secretHash(value));
      this.audit(current.id, 'account.totp_recovery_renewed');
      return { codes, ...this.totpStatus(current) };
    });
  }

  async mobileLogin(input: LoginInput & { gymId?: string }) {
    const user = await this.credentials(input);
    const gyms = this.listGyms(user).filter(
      (gym) => gym.status === 'active' && ['admin', 'operator'].includes(gym.role ?? ''),
    );
    if (!input.gymId && gyms.length > 1) return { gyms };
    const gym = input.gymId ? gyms.find((entry) => entry.id === input.gymId) : gyms[0];
    if (!gym) throw new ApiError(403, 'No tienes acceso a un gimnasio activo.');
    // Mejor decirlo al iniciar sesión que dejar entrar y fallar en la primera pantalla.
    this.requireUnlockedGym(gym.id, user);
    const login = this.newSession(user, true, gym.id);
    return {
      token: login.token,
      user: { ...user, role: gym.role as 'admin' | 'operator' },
      installation_id: secretHash(gym.id),
      gym_id: gym.id,
      server_mode: 'platform' as const,
      protocol: 1 as const,
    };
  }

  async authenticate(value: string): Promise<PlatformSession | null> {
    return this.authenticateSync(value);
  }

  authenticateSync(value: string): PlatformSession | null {
    if (typeof value !== 'string' || !/^(?:m_)?[a-f0-9]{64}$/.test(value)) return null;
    const row = this.raw
      .prepare(
        'SELECT s.id AS session_id,s.kind,s.gym_id,s.kiosk_gym_id,u.* FROM platform_sessions s JOIN platform_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND s.revoked_at IS NULL AND u.active=1',
      )
      .get(secretHash(value), Date.now()) as Row | undefined;
    return row
      ? { id: row.session_id, user: publicUser(row), ...(row.kind === 'mobile' ? { mobileGymId: row.gym_id } : {}), ...(row.kiosk_gym_id ? { kioskGymId: row.kiosk_gym_id } : {}) }
      : null;
  }

  async requireWebSession(value: string) {
    const session = await this.authenticate(value);
    if (!session || session.mobileGymId || session.kioskGymId) throw new ApiError(401, 'Inicia sesión en la plataforma.');
    return session;
  }

  async logout(value: string) {
    const session = await this.authenticate(value);
    if (!session) return;
    this.raw.prepare('UPDATE platform_sessions SET revoked_at=? WHERE id=?').run(Date.now(), session.id);
    this.raw
      .prepare('UPDATE support_sessions SET revoked_at=? WHERE session_id=? AND revoked_at IS NULL')
      .run(Date.now(), session.id);
    this.audit(session.user.id, 'session.logout', session.mobileGymId);
  }

  /**
   * Permiso para cambiar el modo de conexión de un equipo (copia local o servidor). Lo pide el
   * cliente con el correo y la contraseña del superadministrador y se gasta en un solo cambio, así
   * que la contraseña nunca queda guardada en la computadora ni en el teléfono.
   */
  async authorizeConnection(input: LoginInput & { gymId?: unknown; deviceId?: unknown }) {
    const user = await this.credentials(input);
    if (user.global_role !== 'superadmin')
      throw new ApiError(403, 'Solo el superadministrador puede cambiar el modo de conexión.');
    const value = token(),
      now = Date.now(),
      gymId = typeof input.gymId === 'string' && this.getGym(input.gymId) ? input.gymId : null,
      deviceId = gymId && typeof input.deviceId === 'string' && /^[a-f\d-]{36}$/.test(input.deviceId) ? input.deviceId : null;
    return this.transaction(() => {
      this.raw.prepare('DELETE FROM connection_authorizations WHERE expires_at<=? OR consumed_at IS NOT NULL').run(now);
      this.raw
        .prepare(
          'INSERT INTO connection_authorizations(id,token_hash,user_id,gym_id,created_at,expires_at,device_id) VALUES(?,?,?,?,?,?,?)',
        )
        .run(randomUUID(), secretHash(value), user.id, gymId, now, now + connectionAuthorizationMs, deviceId);
      this.audit(user.id, 'connection.authorized', gymId ?? undefined);
      return { token: value, expires_at: now + connectionAuthorizationMs };
    });
  }

  /**
   * Lo gasta el equipo justo antes de reiniciarse con el modo nuevo. Un permiso, un cambio.
   *
   * Es también el único instante en que un dispositivo que se va a aislar habla con el servidor,
   * así que aquí se toma y se suelta el uso exclusivo del gimnasio: `work: 'isolated'` lo toma y
   * cualquier otro modo lo libera. El gimnasio sale de la autorización, que el cliente pidió con
   * el suyo, para que un permiso no pueda bloquear un gimnasio ajeno.
   */
  consumeConnectionAuthorization(value: unknown, input: Record<string, unknown> = {}) {
    const invalid = new ApiError(403, 'La autorización del superadministrador no es válida o venció.');
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw invalid;
    const work = typeof input.work === 'string' ? input.work : '';
    const deviceKind = input.device_kind === 'mobile' ? 'mobile' : 'desktop';
    // El nombre solo se muestra, así que se recorta en vez de rechazarse: un nombre largo no debe
    // tumbar un cambio de modo.
    const deviceName =
      (typeof input.device_name === 'string' ? input.device_name.replace(/\s+/g, ' ').trim().slice(0, 80) : '') ||
      (deviceKind === 'mobile' ? 'un teléfono o tablet' : 'una computadora');
    return this.transaction(() => {
      const row = this.raw
        .prepare(
          'SELECT id,user_id,gym_id,device_id FROM connection_authorizations WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?',
        )
        .get(secretHash(value), Date.now()) as Row | undefined;
      if (!row) throw invalid;
      const gymId = row.gym_id as string | null;
      if (gymId && work === 'isolated') {
        const current = this.gymLocalLock(gymId);
        if (current && (!row.device_id || current.device_id !== row.device_id) && current.device_name !== deviceName)
          throw new ApiError(
            409,
            `«${current.device_name}» ya tiene este gimnasio en uso exclusivo. Devuélvelo al modo con servidor o libéralo desde la plataforma antes de aislar otro dispositivo.`,
          );
        this.raw
          .prepare(
            'INSERT INTO gym_local_locks(gym_id,device_kind,device_name,claimed_by,claimed_at,device_id) VALUES(?,?,?,?,?,?)' +
              ' ON CONFLICT(gym_id) DO UPDATE SET device_kind=excluded.device_kind,device_name=excluded.device_name,claimed_by=excluded.claimed_by,claimed_at=excluded.claimed_at,device_id=excluded.device_id',
          )
          .run(gymId, deviceKind, deviceName, row.user_id, Date.now(), row.device_id);
        this.audit(row.user_id, 'gym.local_lock.claimed', gymId);
      } else if (gymId && work) {
        if (this.raw.prepare('DELETE FROM gym_local_locks WHERE gym_id=?').run(gymId).changes)
          this.audit(row.user_id, 'gym.local_lock.released', gymId);
      }
      // El cambio hecho en el propio equipo es el último: una orden anterior del panel ya no cuenta.
      if (gymId && row.device_id)
        this.raw.prepare('DELETE FROM gym_device_orders WHERE gym_id=? AND device_id=?').run(gymId, row.device_id);
      this.raw.prepare('UPDATE connection_authorizations SET consumed_at=? WHERE id=?').run(Date.now(), row.id);
      this.audit(row.user_id, 'connection.applied', gymId ?? undefined);
      return { ok: true };
    });
  }

  /** El dispositivo que tiene el gimnasio en uso exclusivo, si hay alguno. */
  gymLocalLock(gymId: string): GymLocalLock | null {
    const row = this.raw.prepare('SELECT * FROM gym_local_locks WHERE gym_id=?').get(gymId) as Row | undefined;
    return row
      ? { gym_id: row.gym_id, device_kind: row.device_kind, device_name: row.device_name, claimed_at: row.claimed_at, device_id: row.device_id }
      : null;
  }

  /**
   * La salida cuando el dispositivo aislado se perdió, se rompió o se reinstaló y ya no va a
   * devolver el gimnasio por su cuenta. Solo el superadministrador, que es quien autoriza los
   * cambios de modo. Lo que ese dispositivo guardó mientras estuvo aislado sigue en él.
   */
  releaseGymLocalLock(user: PlatformUser, gymId: string) {
    const actor = this.superadmin(user);
    if (!this.getGym(gymId)) throw new ApiError(404, 'Gimnasio no encontrado.');
    return this.transaction(() => {
      const released = this.raw.prepare('DELETE FROM gym_local_locks WHERE gym_id=?').run(gymId).changes;
      if (released) this.audit(actor.id, 'gym.local_lock.released', gymId);
      return { ok: true, released: !!released };
    });
  }

  /**
   * Nadie más trabaja en un gimnasio que un dispositivo tiene en uso exclusivo. El superadmin
   * queda fuera a propósito: es quien tiene que poder mirarlo y liberarlo.
   */
  private requireUnlockedGym(gymId: string, user: PlatformUser) {
    if (user.global_role === 'superadmin') return;
    const lock = this.gymLocalLock(gymId);
    if (!lock) return;
    throw new ApiError(
      423,
      `Este gimnasio está en uso exclusivo por «${lock.device_name}», que trabaja en modo local independiente. ` +
        'Devuelve ese dispositivo al modo con servidor para volver a entrar desde aquí, o pide al superadministrador que libere el gimnasio.',
    );
  }

  async authorize(value: string, gymId: string, supportToken?: string, write = false, kiosk = false): Promise<GymAuthorization> {
    return this.authorizeSync(value, gymId, supportToken, write, kiosk);
  }

  authorizeSync(value: string, gymId: string, supportToken?: string, write = false, kiosk = false): GymAuthorization {
    const session = this.authenticateSync(value);
    if (!session) throw new ApiError(401, 'Inicia sesión de nuevo.');
    if (session.kioskGymId && (!kiosk || session.kioskGymId !== gymId))
      throw new ApiError(403, 'La sesión de acceso automático solo permite leer credenciales. Inicia sesión para volver al panel.');
    if (session.mobileGymId && session.mobileGymId !== gymId)
      throw new ApiError(403, 'El lector está vinculado a otro gimnasio.');
    const gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    let memberRole: MembershipRole,
      support = false;
    if (supportToken) {
      const grant = this.raw
        .prepare(
          'SELECT 1 FROM support_sessions WHERE token_hash=? AND user_id=? AND session_id=? AND gym_id=? AND expires_at>? AND revoked_at IS NULL',
        )
        .get(secretHash(supportToken), session.user.id, session.id, gymId, Date.now());
      if (!grant || session.user.global_role !== 'superadmin' || session.mobileGymId)
        throw new ApiError(403, 'La autorización de soporte ha terminado.');
      support = true;
      memberRole = 'admin';
    } else {
      const member = this.raw
        .prepare('SELECT role FROM gym_memberships WHERE user_id=? AND gym_id=? AND active=1')
        .get(session.user.id, gymId) as Row | undefined;
      if (!member) throw new ApiError(403, 'No tienes acceso a este gimnasio.');
      memberRole = member.role;
    }
    if (gym.deleted) throw new ApiError(403, 'Este gimnasio está dado de baja.');
    if (gym.archived || gym.status === 'provisioning' || (gym.status === 'suspended' && !support))
      throw new ApiError(403, 'El gimnasio no está activo.');
    this.requireUnlockedGym(gymId, session.user);
    const readOnly = gym.status === 'suspended' || memberRole === 'viewer';
    if (write && readOnly) throw new ApiError(403, 'Este acceso es de solo lectura.');
    return {
      user: session.user,
      gym,
      actor: { id: session.user.id, email: session.user.email, name: session.user.name, role: memberRole },
      support,
      readOnly,
    };
  }

  requireOperationalGym(id: string): Gym {
    const gym = this.getGym(id);
    if (!gym || gym.status !== 'active' || gym.archived || gym.deleted)
      throw new ApiError(403, 'Gimnasio no disponible.');
    return gym;
  }
  /** `exclusive`: el equipo que tiene el candado pregunta por su orden; a él no lo deja fuera. */
  authorizeLinkedUser(userId: string, gymId: string, exclusive = false): GymAuthorization {
    const user = this.currentUser({ id: userId } as PlatformUser);
    const gym = this.requireOperationalGym(gymId);
    const member = this.raw.prepare('SELECT role FROM gym_memberships WHERE user_id=? AND gym_id=? AND active=1').get(userId, gymId) as Row | undefined;
    if (!member) throw new ApiError(403, 'La cuenta ya no pertenece a este gimnasio.');
    // Por aquí pasan las copias vinculadas: mientras otro dispositivo tenga el gimnasio en uso
    // exclusivo, ninguna sincroniza. El aislado no llega aquí porque no consulta al servidor.
    if (!exclusive) this.requireUnlockedGym(gymId, user);
    return { user, gym, actor: { id: user.id, name: user.name, email: user.email, role: member.role }, support: false, readOnly: member.role === 'viewer' };
  }
  linkedCredentialRevision(userId: string): string {
    const row = this.raw.prepare('SELECT password_hash FROM platform_users WHERE id=? AND active=1').get(userId);
    if (!row) throw new ApiError(401, 'La cuenta fue desactivada.');
    return secretHash(String(row.password_hash));
  }

  startKiosk(value: string, gymId: string, supportToken?: string) {
    const auth = this.authorizeSync(value, gymId, supportToken, true, true);
    const session = this.authenticateSync(value)!;
    if (session.mobileGymId || auth.actor.role === 'viewer' || auth.support)
      throw new ApiError(403, 'Abre el lector con una cuenta de recepción o administración del gimnasio.');
    this.raw.prepare('UPDATE platform_sessions SET kiosk_gym_id=? WHERE id=?').run(gymId, session.id);
    this.raw.prepare('UPDATE support_sessions SET revoked_at=? WHERE session_id=? AND revoked_at IS NULL').run(Date.now(), session.id);
    this.audit(auth.user.id, 'session.kiosk', gymId);
  }

  /** Vuelve del acceso automático al panel. Exige la contraseña: el lector queda a la vista del público. */
  async stopKiosk(value: string, password: string) {
    const session = this.authenticateSync(value);
    if (!session?.kioskGymId) throw new ApiError(401, 'Inicia sesión en la plataforma.');
    const row = this.raw.prepare('SELECT password_hash FROM platform_users WHERE id=? AND active=1').get(session.user.id) as
      | Row
      | undefined;
    if (!row || password.length > 200 || !(await verifyPassword(password, String(row.password_hash))))
      throw new ApiError(403, 'La contraseña no coincide.');
    const updated = this.raw
      .prepare('UPDATE platform_sessions SET kiosk_gym_id=NULL WHERE id=? AND kiosk_gym_id=?')
      .run(session.id, session.kioskGymId);
    if (!updated.changes) throw new ApiError(401, 'Inicia sesión en la plataforma.');
    this.audit(session.user.id, 'session.kiosk_ended', session.kioskGymId);
  }

  getGym(id: string): Gym | null {
    const row = this.raw.prepare(gymSelect + gymFrom + ' WHERE g.id=?').get(id) as Row | undefined;
    return row ? publicGym(row) : null;
  }

  listAllGyms(): Gym[] {
    return (this.raw.prepare(gymSelect + gymFrom + ' ORDER BY g.created_at,g.id').all() as Row[]).map(publicGym);
  }

  listGyms(user: PlatformUser, scope: GymScope = 'active'): Gym[] {
    const current = this.currentUser(user);
    const rows =
      current.global_role === 'superadmin'
        ? this.raw
            .prepare(
              gymSelect +
                ',m.role' +
                gymFrom +
                ' LEFT JOIN gym_memberships m ON m.gym_id=g.id AND m.user_id=? AND m.active=1 ORDER BY g.name,g.id',
            )
            .all(current.id)
        : this.raw
            .prepare(
              gymSelect +
                ',m.role' +
                gymFrom +
                ' JOIN gym_memberships m ON m.gym_id=g.id WHERE m.user_id=? AND m.active=1 ORDER BY g.name,g.id',
            )
            .all(current.id);
    const superadmin = current.global_role === 'superadmin';
    // El uso exclusivo viaja en el listado para que la ficha pueda decir qué dispositivo lo tiene
    // en vez de limitarse a fallar cuando alguien intente entrar.
    const locks = new Map(
      (this.raw.prepare('SELECT * FROM gym_local_locks').all() as Row[]).map((row) => [
        row.gym_id as string,
        { gym_id: row.gym_id, device_kind: row.device_kind, device_name: row.device_name, claimed_at: row.claimed_at, device_id: row.device_id } as GymLocalLock,
      ]),
    );
    // Qué versión corre cada equipo del gimnasio: es lo primero que se pregunta al dar soporte.
    const clients = new Map<string, GymClient[]>();
    for (const row of this.raw
      .prepare('SELECT gym_id,kind,version,last_seen_at FROM gym_clients ORDER BY last_seen_at DESC')
      .all() as Row[])
      clients.set(row.gym_id, [
        ...(clients.get(row.gym_id) ?? []),
        { kind: row.kind, version: row.version, last_seen_at: row.last_seen_at },
      ]);
    return (rows as Row[])
      .map((row) => ({
        ...publicGym(row),
        local_lock: locks.get(row.id as string) ?? null,
        clients: clients.get(row.id as string) ?? [],
      }))
      .filter((gym) => {
        if (scope === 'deleted') return superadmin && gym.deleted;
        if (gym.deleted) return false;
        return scope === 'archived' ? superadmin && gym.archived : !gym.archived;
      });
  }

  /**
   * Baja lógica de un gimnasio: sale del panel, deja de poder operarse y de generar
   * cargos, pero su base de datos y su historial de cobros se conservan intactos.
   */
  deleteGym(user: PlatformUser, gymId: string): Gym {
    const actor = this.superadmin(user),
      gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (gym.deleted) return gym;
    return this.transaction(() => {
      recordBillingActivity(
        this.raw,
        gymId,
        !gym.archived && gym.status === 'active',
        false,
        gym.status === 'provisioning',
      );
      this.raw
        .prepare('UPDATE gyms SET deleted_at=?,deleted_by=?,updated_at=? WHERE id=?')
        .run(Date.now(), actor.id, Date.now(), gymId);
      this.raw
        .prepare('UPDATE platform_sessions SET revoked_at=? WHERE gym_id=? AND revoked_at IS NULL')
        .run(Date.now(), gymId);
      this.raw
        .prepare('UPDATE support_sessions SET revoked_at=? WHERE gym_id=? AND revoked_at IS NULL')
        .run(Date.now(), gymId);
      this.audit(actor.id, 'gym.deleted', gymId, gymId);
      return this.getGym(gymId)!;
    });
  }

  /** Devuelve un gimnasio dado de baja al panel. Vuelve suspendido para revisarlo antes de reactivarlo. */
  restoreGym(user: PlatformUser, gymId: string): Gym {
    const actor = this.superadmin(user),
      gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (!gym.deleted) return gym;
    return this.transaction(() => {
      const status = gym.status === 'active' ? 'suspended' : gym.status;
      this.raw
        .prepare('UPDATE gyms SET deleted_at=NULL,deleted_by=NULL,status=?,updated_at=? WHERE id=?')
        .run(status, Date.now(), gymId);
      this.audit(actor.id, 'gym.restored_from_delete', gymId, gymId);
      return this.getGym(gymId)!;
    });
  }

  /** Comprueba que este gimnasio se puede borrar para siempre y devuelve su ficha. */
  purgeable(user: PlatformUser, gymId: string): Gym {
    this.superadmin(user);
    const gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (!gym.deleted)
      throw new ApiError(409, 'Da de baja el gimnasio antes de eliminarlo definitivamente.');
    return gym;
  }

  /**
   * Eliminacion definitiva de un gimnasio ya dado de baja: se va del registro con sus cuentas
   * de acceso, sus invitaciones, su ticket de terminos, su cuenta de cobros y su historial.
   * Los archivos y la base del gimnasio los borra el gestor de gimnasios antes de llegar aqui.
   *
   * Las copias de plataforma anteriores siguen conteniendo sus datos hasta que se borren o
   * roten: eso es lo que permite recuperarlo si alguien se arrepiente.
   */
  purgeGym(user: PlatformUser, gymId: string): { id: string; name: string; slug: string } {
    const actor = this.superadmin(user),
      gym = this.purgeable(user, gymId);
    return this.transaction(() => {
      // Un aviso dirigido solo a este gimnasio se borra entero: sin destinatarios, el centro
      // de alertas lo entenderia como un aviso para todos los gimnasios.
      this.raw
        .prepare(
          `DELETE FROM announcements WHERE id IN (SELECT t.announcement_id FROM announcement_targets t
             WHERE t.gym_id=? AND NOT EXISTS(SELECT 1 FROM announcement_targets o
               WHERE o.announcement_id=t.announcement_id AND o.gym_id<>?))`,
        )
        .run(gymId, gymId);
      for (const statement of [
        'DELETE FROM announcement_targets WHERE gym_id=?',
        'DELETE FROM platform_billing_payments WHERE gym_id=?',
        'DELETE FROM platform_billing_charges WHERE gym_id=?',
        'DELETE FROM platform_billing_intervals WHERE gym_id=?',
        'DELETE FROM platform_billing_config WHERE gym_id=?',
        'DELETE FROM gym_terms WHERE gym_id=?',
        'DELETE FROM gym_local_locks WHERE gym_id=?',
        'DELETE FROM gym_device_orders WHERE gym_id=?',
        'DELETE FROM gym_memberships WHERE gym_id=?',
        'DELETE FROM invitations WHERE gym_id=?',
        'DELETE FROM support_sessions WHERE gym_id=?',
        'DELETE FROM connection_authorizations WHERE gym_id=?',
        'DELETE FROM gym_clients WHERE gym_id=?',
        'DELETE FROM platform_events WHERE gym_id=?',
        'DELETE FROM platform_audit WHERE gym_id=?',
      ])
        this.raw.prepare(statement).run(gymId);
      this.raw.prepare('DELETE FROM platform_sessions WHERE gym_id=? OR kiosk_gym_id=?').run(gymId, gymId);
      this.raw.prepare('DELETE FROM gyms WHERE id=?').run(gymId);
      // El registro conserva quien lo borro y de que gimnasio se trataba, ya sin referencia.
      this.audit(actor.id, 'gym.purged', undefined, gym.slug);
      return { id: gym.id, name: gym.name, slug: gym.slug };
    });
  }

  createGym(user: PlatformUser, input: { name: string; slug: string }): Gym {
    const actor = this.superadmin(user),
      displayName = name(input.name);
    if (typeof input.slug !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(input.slug))
      throw new ApiError(400, 'Identificador inválido: usa letras minúsculas, números y guiones.');
    const existing = this.raw.prepare('SELECT * FROM gyms WHERE slug=?').get(input.slug) as Row | undefined;
    if (existing) {
      if (existing.status === 'provisioning' && existing.name === displayName && existing.deleted_at === null)
        return publicGym(existing);
      throw new ApiError(
        409,
        existing.deleted_at === null
          ? 'Ese identificador ya existe.'
          : 'Ese identificador pertenece a un gimnasio dado de baja. Restáuralo o elige otro.',
      );
    }
    const id = randomUUID(),
      now = Date.now();
    this.raw
      .prepare("INSERT INTO gyms(id,name,slug,status,created_at,updated_at) VALUES(?,?,?,'provisioning',?,?)")
      .run(id, displayName, input.slug, now, now);
    this.openTerms(id);
    this.audit(actor.id, 'gym.created', id, id);
    return this.getGym(id)!;
  }

  markGymProvisioned(gymId: string) {
    if (!this.getGym(gymId)) throw new ApiError(404, 'Gimnasio no encontrado.');
    this.raw.prepare('UPDATE gyms SET provisioned=1,updated_at=? WHERE id=?').run(Date.now(), gymId);
  }

  updateGym(
    user: PlatformUser,
    gymId: string,
    patch: {
      name?: string;
      status?: 'active' | 'suspended';
      archived?: boolean;
      contact_name?: string;
      contact_email?: string;
      contact_phone?: string;
    },
  ): Gym {
    const actor = this.superadmin(user),
      gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (gym.deleted) throw new ApiError(409, 'Restaura el gimnasio antes de editarlo.');
    if (patch.status !== undefined && !['active', 'suspended'].includes(patch.status))
      throw new ApiError(400, 'Estado inválido.');
    if (patch.archived !== undefined && typeof patch.archived !== 'boolean')
      throw new ApiError(400, 'Estado de archivo inválido.');
    const contacts: Record<string, string> = {};
    for (const field of ['contact_name', 'contact_email', 'contact_phone'] as const) {
      const value = patch[field] ?? gym[field];
      if (typeof value !== 'string' || value.trim().length > (field === 'contact_email' ? 254 : 120))
        throw new ApiError(400, 'Datos de contacto inválidos.');
      contacts[field] = field === 'contact_email' && value.trim() ? email(value) : value.trim();
    }
    if (patch.status === 'active') {
      const ready = this.raw
        .prepare(
          "SELECT 1 FROM gyms g WHERE g.id=? AND g.provisioned=1 AND EXISTS(SELECT 1 FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id WHERE m.gym_id=g.id AND m.role='admin' AND m.active=1 AND u.active=1)",
        )
        .get(gymId);
      if (!ready) throw new ApiError(409, 'El gimnasio requiere provisión y un administrador activo.');
    }
    const displayName = patch.name === undefined ? gym.name : name(patch.name);
    return this.transaction(() => {
      const archived = patch.archived ?? gym.archived,
        status = patch.status ?? gym.status;
      recordBillingActivity(
        this.raw,
        gymId,
        !gym.archived && gym.status === 'active',
        !archived && status === 'active',
        gym.status === 'provisioning',
      );
      this.raw
        .prepare(
          'UPDATE gyms SET name=?,status=?,archived_at=?,contact_name=?,contact_email=?,contact_phone=?,updated_at=? WHERE id=?',
        )
        .run(
          displayName,
          status,
          archived ? (gym.archived_at ?? Date.now()) : null,
          contacts.contact_name,
          contacts.contact_email,
          contacts.contact_phone,
          Date.now(),
          gymId,
        );
      this.audit(
        actor.id,
        patch.archived === undefined ? 'gym.updated' : archived ? 'gym.archived' : 'gym.restored',
        gymId,
        gymId,
      );
      return this.getGym(gymId)!;
    });
  }

  invite(user: PlatformUser, gymId: string, input: InvitationInput) {
    const actor = this.gymAdmin(user, gymId),
      normalized = email(input.email),
      displayName = name(input.name),
      memberRole = role(input.role);
    if (this.getGym(gymId)!.status === 'provisioning' && memberRole !== 'admin')
      throw new ApiError(409, 'El primer usuario debe ser administrador.');
    if (
      this.raw
        .prepare(
          'SELECT 1 FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id WHERE m.gym_id=? AND u.email=? AND m.active=1',
        )
        .get(gymId, normalized)
    )
      throw new ApiError(409, 'La cuenta ya pertenece al gimnasio.');
    const value = token(),
      expiresAt = Date.now() + day;
    this.raw
      .prepare('UPDATE invitations SET consumed_at=? WHERE gym_id=? AND email=? AND consumed_at IS NULL')
      .run(Date.now(), gymId, normalized);
    this.raw
      .prepare(
        'INSERT INTO invitations(id,token_hash,gym_id,email,name,role,created_by,expires_at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(randomUUID(), secretHash(value), gymId, normalized, displayName, memberRole, actor.id, expiresAt);
    this.audit(actor.id, 'invitation.created', gymId, normalized);
    return { token: value, email: normalized, expires_at: expiresAt };
  }

  async acceptInvitation(
    input: { token: string; name?: string; password?: string },
    currentToken?: string,
  ): Promise<PlatformUser> {
    const getInvite = () =>
      this.raw
        .prepare('SELECT * FROM invitations WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?')
        .get(secretHash(input.token), Date.now()) as Row | undefined;
    const invite = getInvite();
    if (!invite) throw new ApiError(400, 'La invitación venció o ya fue utilizada.');
    const existing = this.raw.prepare('SELECT * FROM platform_users WHERE email=?').get(invite.email) as
      Row | undefined;
    const session = existing && currentToken ? await this.requireWebSession(currentToken) : null;
    if (existing && (!session || session.user.id !== existing.id))
      throw new ApiError(401, 'Inicia sesión con el correo invitado.');
    const hashed = existing ? null : await passwordHash(input.password ?? '');
    const freshSession = session ? await this.requireWebSession(currentToken!) : null;
    return this.transaction(() => {
      const fresh = getInvite();
      if (!fresh) throw new ApiError(400, 'La invitación venció o ya fue utilizada.');
      const gymRow = this.raw.prepare('SELECT * FROM gyms WHERE id=?').get(fresh.gym_id) as Row;
      if (!gymRow.provisioned) throw new ApiError(409, 'La preparación del gimnasio aún no ha terminado.');
      if (gymRow.status === 'suspended') throw new ApiError(403, 'El gimnasio está suspendido.');
      this.gymAdmin({ id: fresh.created_by } as PlatformUser, fresh.gym_id);
      const nowExisting = this.raw.prepare('SELECT * FROM platform_users WHERE email=?').get(fresh.email) as
        Row | undefined;
      if (nowExisting && (!freshSession || freshSession.user.id !== nowExisting.id || !nowExisting.active))
        throw new ApiError(401, 'Inicia sesión con el correo invitado.');
      const userId = nowExisting?.id ?? randomUUID();
      if (!nowExisting)
        this.raw
          .prepare(
            "INSERT INTO platform_users(id,email,name,password_hash,global_role,created_at) VALUES(?,?,?,?,'user',?)",
          )
          .run(userId, fresh.email, input.name === undefined ? fresh.name : name(input.name), hashed!, Date.now());
      const membership = this.raw
        .prepare('SELECT active FROM gym_memberships WHERE user_id=? AND gym_id=?')
        .get(userId, fresh.gym_id) as Row | undefined;
      if (membership?.active) throw new ApiError(409, 'La cuenta ya pertenece al gimnasio.');
      this.raw
        .prepare(
          'INSERT INTO gym_memberships(user_id,gym_id,role,active) VALUES(?,?,?,1) ON CONFLICT(user_id,gym_id) DO UPDATE SET role=excluded.role,active=1',
        )
        .run(userId, fresh.gym_id, fresh.role);
      this.raw.prepare('UPDATE invitations SET consumed_at=? WHERE id=?').run(Date.now(), fresh.id);
      if (gymRow.status === 'provisioning' && fresh.role === 'admin') {
        this.raw.prepare("UPDATE gyms SET status='active',updated_at=? WHERE id=?").run(Date.now(), fresh.gym_id);
        recordBillingActivity(this.raw, fresh.gym_id, false, gymRow.archived_at === null, true);
      }
      this.audit(userId, 'invitation.accepted', fresh.gym_id, fresh.id);
      return this.currentUser({ id: userId } as PlatformUser);
    });
  }

  private memberCreationActor(user: PlatformUser, gymId: string, memberRole: MembershipRole) {
    const actor = this.gymAdmin(user, gymId);
    const gym = this.raw.prepare('SELECT * FROM gyms WHERE id=?').get(gymId) as Row;
    if (gym.deleted_at !== null || gym.archived_at !== null || gym.status === 'suspended')
      throw new ApiError(403, 'El gimnasio no está disponible para crear personal.');
    if (!gym.provisioned) throw new ApiError(409, 'La preparación del gimnasio aún no ha terminado.');
    if (gym.status === 'provisioning' && memberRole !== 'admin')
      throw new ApiError(409, 'El primer usuario debe ser administrador.');
    return { actor, gym };
  }

  private requireMemberSession(user: PlatformUser, currentToken?: string) {
    if (currentToken === undefined) return;
    const session = this.authenticateSync(currentToken);
    if (!session || session.mobileGymId || session.kioskGymId || session.user.id !== user.id)
      throw new ApiError(401, 'Inicia sesión en la plataforma.');
  }

  async createMember(
    user: PlatformUser,
    gymId: string,
    input: InvitationInput & { password: string },
    currentToken?: string,
  ) {
    this.requireMemberSession(user, currentToken);
    this.gymAdmin(user, gymId);
    const normalized = email(input.email),
      displayName = name(input.name),
      memberRole = role(input.role),
      password = memberPassword(input.password);
    this.memberCreationActor(user, gymId, memberRole);
    const ensureNewIdentity = () => {
      if (this.raw.prepare('SELECT 1 FROM platform_users WHERE email=?').get(normalized))
        throw new ApiError(409, 'Ese correo ya tiene una cuenta. Usa otro correo para crear personal.');
    };
    ensureNewIdentity();
    const hashed = await passwordHash(password);
    this.requireMemberSession(user, currentToken);
    this.memberCreationActor(user, gymId, memberRole);
    return this.transaction(() => {
      this.requireMemberSession(user, currentToken);
      const { actor, gym } = this.memberCreationActor(user, gymId, memberRole);
      ensureNewIdentity();
      const id = randomUUID();
      this.raw
        .prepare(
          "INSERT INTO platform_users(id,email,name,password_hash,global_role,created_at) VALUES(?,?,?,?,'user',?)",
        )
        .run(id, normalized, displayName, hashed, Date.now());
      this.raw
        .prepare('INSERT INTO gym_memberships(user_id,gym_id,role,active) VALUES(?,?,?,1)')
        .run(id, gymId, memberRole);
      if (gym.status === 'provisioning') {
        this.raw.prepare("UPDATE gyms SET status='active',updated_at=? WHERE id=?").run(Date.now(), gymId);
        recordBillingActivity(this.raw, gymId, false, true, true);
      }
      this.audit(actor.id, 'member.created', gymId, id);
      return { id, name: displayName, email: normalized, role: memberRole, active: true };
    });
  }

  private canResetMemberPassword(actor: PlatformUser, gymId: string, member: Row) {
    return (
      member.global_role === 'user' &&
      Boolean(member.user_active) &&
      (actor.global_role === 'superadmin' ||
        !this.raw.prepare('SELECT 1 FROM gym_memberships WHERE user_id=? AND gym_id<>? LIMIT 1').get(member.id, gymId))
    );
  }

  private memberPasswordTarget(user: PlatformUser, gymId: string, userId: string) {
    const actor = this.gymAdmin(user, gymId);
    const member = this.raw
      .prepare(
        'SELECT u.id,u.global_role,u.active AS user_active FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id WHERE m.gym_id=? AND u.id=?',
      )
      .get(gymId, userId) as Row | undefined;
    if (!member) throw new ApiError(404, 'Usuario no encontrado en este gimnasio.');
    if (!this.canResetMemberPassword(actor, gymId, member))
      throw new ApiError(403, 'No tienes permiso para cambiar la contraseña de esta cuenta.');
    return actor;
  }

  async setMemberPassword(user: PlatformUser, gymId: string, userId: string, password: string, currentToken?: string) {
    this.requireMemberSession(user, currentToken);
    this.memberPasswordTarget(user, gymId, userId);
    const hashed = await passwordHash(memberPassword(password));
    this.requireMemberSession(user, currentToken);
    this.memberPasswordTarget(user, gymId, userId);
    this.transaction(() => {
      this.requireMemberSession(user, currentToken);
      const actor = this.memberPasswordTarget(user, gymId, userId);
      this.raw.prepare('UPDATE platform_users SET password_hash=? WHERE id=?').run(hashed, userId);
      this.revokeUserSessions(userId);
      this.raw
        .prepare('UPDATE password_resets SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
        .run(Date.now(), userId);
      this.audit(actor.id, 'member.password_changed', gymId, userId);
    });
  }

  /**
   * Aplica en la plataforma el personal que una copia creo o edito sin pasar por la web. La copia
   * ya valido el rol de quien lo hizo contra su propia tabla; aqui se vuelve a comprobar contra la
   * plataforma, que es la dueña de las identidades, y se rechaza lo que la web tampoco permitiria.
   * Devuelve un motivo cuando algo no se puede aplicar, para que el lote quede en conflicto en vez
   * de perderse en silencio.
   */
  applyReplicaStaff(
    gymId: string,
    actorUserId: string,
    entries: { user_id: string; email: string; name: string; role: string; active: number; password_hash: string }[],
  ): string | null {
    const actor = this.raw
      .prepare(
        "SELECT u.global_role,m.role,m.active FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id" +
          " WHERE m.gym_id=? AND m.user_id=? AND m.active=1 AND u.active=1",
      )
      .get(gymId, actorUserId) as Row | undefined;
    if (!actor || (actor.role !== 'admin' && actor.global_role !== 'superadmin'))
      return 'Solo un administrador del gimnasio puede cambiar el personal desde una copia.';
    const gym = this.raw.prepare('SELECT * FROM gyms WHERE id=?').get(gymId) as Row | undefined;
    if (!gym || gym.deleted_at !== null || gym.archived_at !== null || gym.status === 'suspended')
      return 'El gimnasio no está disponible para cambiar su personal.';
    for (const entry of entries) {
      if (!['admin', 'operator', 'viewer'].includes(entry.role)) return 'Rol de personal no válido: ' + entry.role;
      const porId = this.raw.prepare('SELECT * FROM platform_users WHERE id=?').get(entry.user_id) as Row | undefined;
      const porCorreo = this.raw.prepare('SELECT * FROM platform_users WHERE email=?').get(entry.email) as Row | undefined;
      if (porCorreo && porCorreo.id !== entry.user_id)
        return 'El correo ' + entry.email + ' ya tiene una cuenta en la plataforma. Usa otro para ese personal.';
      if ((porId && porId.global_role !== 'user') || (porCorreo && porCorreo.global_role !== 'user'))
        return 'Una cuenta de la plataforma no se administra desde una copia.';
      if (porId && this.raw.prepare('SELECT 1 FROM gym_memberships WHERE user_id=? AND gym_id<>? LIMIT 1').get(entry.user_id, gymId))
        return 'Esa cuenta pertenece a mas de un gimnasio y se administra desde la plataforma.';
      if (!porId) {
        this.raw
          .prepare("INSERT INTO platform_users(id,email,name,password_hash,global_role,created_at) VALUES(?,?,?,?,'user',?)")
          .run(entry.user_id, entry.email, entry.name, entry.password_hash, Date.now());
      } else {
        this.raw
          .prepare('UPDATE platform_users SET email=?,name=?,password_hash=? WHERE id=?')
          .run(entry.email, entry.name, entry.password_hash, entry.user_id);
      }
      this.raw
        .prepare(
          'INSERT INTO gym_memberships(user_id,gym_id,role,active) VALUES(?,?,?,?)' +
            ' ON CONFLICT(user_id,gym_id) DO UPDATE SET role=excluded.role,active=excluded.active',
        )
        .run(entry.user_id, gymId, entry.role, entry.active ? 1 : 0);
      this.audit(actorUserId, porId ? 'member.updated' : 'member.created', gymId, entry.user_id);
    }
    if (
      !this.raw
        .prepare(
          "SELECT 1 FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id" +
            " WHERE m.gym_id=? AND m.role='admin' AND m.active=1 AND u.active=1 LIMIT 1",
        )
        .get(gymId)
    )
      return 'El gimnasio debe conservar al menos un administrador activo.';
    return null;
  }
  /**
   * El personal tal y como debe quedar en la base del gimnasio. En la nube las cuentas viven
   * en `platform_users` y `gym_memberships`, pero las copias (escritorio y móvil) leen la tabla
   * `members` del propio gimnasio, así que hay que proyectarlas ahí para que las vean completas.
   * Lleva la contraseña porque una copia tiene que poder dar entrada sin Internet.
   */
  gymStaff(gymId: string) {
    return this.raw
      .prepare(
        'SELECT u.id,u.email,u.name,u.password_hash,m.role,m.active AS membership_active,u.active AS user_active' +
          ' FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id' +
          " WHERE m.gym_id=? AND u.global_role='user' ORDER BY u.name,u.id",
      )
      .all(gymId)
      .map((row: any) => ({
        user_id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        password_hash: String(row.password_hash),
        role: String(row.role) as MembershipRole,
        active: row.membership_active && row.user_active ? 1 : 0,
      }));
  }
  listMembers(user: PlatformUser, gymId: string) {
    const actor = this.gymAdmin(user, gymId);
    return (
      this.raw
        .prepare(
          'SELECT u.id,u.email,u.name,u.global_role,u.active AS user_active,m.role,m.active FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id WHERE m.gym_id=? ORDER BY u.name,u.id',
        )
        .all(gymId) as Row[]
    ).map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role as MembershipRole,
      active: Boolean(row.active),
      can_reset_password: this.canResetMemberPassword(actor, gymId, row),
    }));
  }

  updateMembership(
    user: PlatformUser,
    gymId: string,
    userId: string,
    patch: { role?: MembershipRole; active?: boolean },
  ) {
    return this.transaction(() => {
      const actor = this.gymAdmin(user, gymId);
      const member = this.raw
        .prepare('SELECT * FROM gym_memberships WHERE user_id=? AND gym_id=?')
        .get(userId, gymId) as Row | undefined;
      if (!member) throw new ApiError(404, 'Usuario no encontrado en este gimnasio.');
      if (patch.active !== undefined && typeof patch.active !== 'boolean')
        throw new ApiError(400, 'Estado de usuario inválido.');
      const nextRole = patch.role === undefined ? member.role : role(patch.role),
        active = patch.active === undefined ? Boolean(member.active) : patch.active;
      if (member.role === 'admin' && member.active && (nextRole !== 'admin' || !active)) {
        const other = this.raw
          .prepare(
            "SELECT 1 FROM gym_memberships m JOIN platform_users u ON u.id=m.user_id WHERE m.gym_id=? AND m.user_id<>? AND m.role='admin' AND m.active=1 AND u.active=1 LIMIT 1",
          )
          .get(gymId, userId);
        if (!other) throw new ApiError(409, 'El gimnasio debe conservar al menos un administrador activo.');
      }
      this.raw
        .prepare('UPDATE gym_memberships SET role=?,active=? WHERE user_id=? AND gym_id=?')
        .run(nextRole, active ? 1 : 0, userId, gymId);
      this.audit(actor.id, 'membership.updated', gymId, userId);
      const identity = this.raw.prepare('SELECT id,email,name FROM platform_users WHERE id=?').get(userId) as {
        id: string;
        email: string;
        name: string;
      };
      return { ...identity, role: nextRole as MembershipRole, active };
    });
  }

  async createSupport(value: string, gymId: string, reason: string) {
    const session = await this.requireWebSession(value);
    this.superadmin(session.user);
    const target = this.getGym(gymId);
    if (!target) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (target.deleted) throw new ApiError(409, 'Restaura el gimnasio antes de iniciar soporte.');
    if (target.archived) throw new ApiError(409, 'Restaura el gimnasio antes de iniciar soporte.');
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 1000)
      throw new ApiError(400, 'Indica un motivo de soporte de 3 a 1000 caracteres.');
    const secret = token(),
      expiresAt = Date.now() + 30 * 60_000;
    this.raw
      .prepare(
        'INSERT INTO support_sessions(id,token_hash,user_id,session_id,gym_id,reason,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(randomUUID(), secretHash(secret), session.user.id, session.id, gymId, reason.trim(), Date.now(), expiresAt);
    this.audit(session.user.id, 'support.started', gymId);
    return { support_token: secret, expires_at: expiresAt };
  }

  async revokeSupport(value: string, supportToken: string) {
    const session = await this.requireWebSession(value);
    this.superadmin(session.user);
    const grant = this.raw
      .prepare('SELECT * FROM support_sessions WHERE token_hash=? AND session_id=? AND user_id=?')
      .get(secretHash(supportToken), session.id, session.user.id) as Row | undefined;
    if (!grant) throw new ApiError(404, 'Soporte no encontrado.');
    this.raw.prepare('UPDATE support_sessions SET revoked_at=? WHERE id=?').run(Date.now(), grant.id);
    this.audit(session.user.id, 'support.ended', grant.gym_id, grant.id);
  }

  private revokeUserSessions(userId: string) {
    this.raw
      .prepare('UPDATE platform_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL')
      .run(Date.now(), userId);
    this.raw
      .prepare('UPDATE support_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL')
      .run(Date.now(), userId);
  }

  async changePassword(value: string, current: string, password: string) {
    const session = await this.requireWebSession(value);
    const row = this.raw.prepare('SELECT * FROM platform_users WHERE id=?').get(session.user.id) as Row;
    if (typeof current !== 'string' || current.length > 200 || !(await verifyPassword(current, row.password_hash)))
      throw new ApiError(403, 'La contraseña actual no coincide.');
    const hashed = await passwordHash(password);
    await this.requireWebSession(value);
    this.transaction(() => {
      const updated = this.raw
        .prepare('UPDATE platform_users SET password_hash=? WHERE id=? AND password_hash=? AND active=1')
        .run(hashed, session.user.id, row.password_hash);
      if (!updated.changes) throw new ApiError(409, 'La contraseña ya cambió.');
      this.revokeUserSessions(session.user.id);
      this.raw
        .prepare('UPDATE password_resets SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
        .run(Date.now(), session.user.id);
      this.audit(session.user.id, 'password.changed');
    });
  }

  createRecovery(user: PlatformUser, userId: string) {
    const actor = this.superadmin(user);
    if (!this.raw.prepare('SELECT 1 FROM platform_users WHERE id=? AND active=1').get(userId))
      throw new ApiError(404, 'Usuario no encontrado.');
    const secret = token(),
      expiresAt = Date.now() + day;
    this.raw
      .prepare('UPDATE password_resets SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
      .run(Date.now(), userId);
    this.raw
      .prepare('INSERT INTO password_resets(id,token_hash,user_id,expires_at) VALUES(?,?,?,?)')
      .run(randomUUID(), secretHash(secret), userId, expiresAt);
    this.audit(actor.id, 'recovery.created', undefined, userId);
    return { token: secret, expires_at: expiresAt };
  }

  /**
   * El mismo enlace, pedido desde el inicio de sesión en vez de generado por el superadministrador.
   * No hay actor que lo pida, así que sólo se crea para una cuenta activa y quien llama responde
   * igual exista o no: de otro modo la pantalla diría qué correos tienen cuenta.
   */
  requestRecovery(rawEmail: string) {
    const normalized = email(rawEmail);
    const row = this.raw
      .prepare('SELECT id,name,email FROM platform_users WHERE email=? AND active=1')
      .get(normalized) as Row | undefined;
    if (!row) return null;
    const secret = token(),
      expiresAt = Date.now() + day;
    this.transaction(() => {
      this.raw
        .prepare('UPDATE password_resets SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
        .run(Date.now(), row.id);
      this.raw
        .prepare('INSERT INTO password_resets(id,token_hash,user_id,expires_at) VALUES(?,?,?,?)')
        .run(randomUUID(), secretHash(secret), row.id, expiresAt);
      this.audit(row.id as string, 'recovery.requested');
    });
    return { token: secret, expires_at: expiresAt, name: row.name as string, email: row.email as string };
  }

  async acceptRecovery(secret: string, password: string) {
    const hashed = await passwordHash(password);
    this.transaction(() => {
      const reset = this.raw
        .prepare('SELECT * FROM password_resets WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?')
        .get(secretHash(secret), Date.now()) as Row | undefined;
      if (!reset) throw new ApiError(400, 'El enlace venció o ya fue utilizado.');
      const result = this.raw
        .prepare('UPDATE platform_users SET password_hash=? WHERE id=? AND active=1')
        .run(hashed, reset.user_id);
      if (!result.changes) throw new ApiError(400, 'El enlace no está disponible.');
      this.raw
        .prepare('UPDATE password_resets SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
        .run(Date.now(), reset.user_id);
      this.revokeUserSessions(reset.user_id);
      this.audit(reset.user_id, 'recovery.accepted');
    });
  }

  async administrativeRecovery(input: { email: string; password: string }) {
    const normalized = email(input.email),
      hashed = await passwordHash(input.password);
    this.transaction(() => {
      const row = this.raw
        .prepare("SELECT * FROM platform_users WHERE email=? AND global_role='superadmin' AND active=1")
        .get(normalized) as Row | undefined;
      if (!row) throw new ApiError(404, 'Propietario no encontrado.');
      this.raw.prepare('UPDATE platform_users SET password_hash=? WHERE id=?').run(hashed, row.id);
      this.revokeUserSessions(row.id);
      this.raw
        .prepare('UPDATE password_resets SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
        .run(Date.now(), row.id);
      this.audit(row.id, 'recovery.administrative');
    });
  }

  // ---- Avisos a los gimnasios ----------------------------------------------

  /**
   * Los avisos viven en el registro central y se mezclan con las alertas que cada gimnasio calcula
   * de su propio estado, así que no hay nada que copiar a las bases de los gimnasios.
   */
  createAnnouncement(
    user: PlatformUser,
    input: { title: string; body: string; severity: string; display?: unknown; gym_ids?: unknown; days?: unknown },
  ): Announcement {
    const actor = this.superadmin(user);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > 120) throw new ApiError(400, 'El título es obligatorio y admite hasta 120 caracteres.');
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    if (!body || body.length > 2000) throw new ApiError(400, 'El mensaje es obligatorio y admite hasta 2000 caracteres.');
    if (!['info', 'warning', 'danger'].includes(input.severity)) throw new ApiError(400, 'Importancia inválida.');
    const display = input.display === undefined ? 'bell' : input.display;
    if (display !== 'bell' && display !== 'popup' && display !== 'download')
      throw new ApiError(400, 'Forma de mostrar el aviso inválida.');
    const days = input.days === undefined || input.days === null || input.days === '' ? 7 : Number(input.days);
    if (!Number.isFinite(days) || days < 1 || days > 90) throw new ApiError(400, 'La vigencia debe estar entre 1 y 90 días.');
    const targets = Array.isArray(input.gym_ids) ? [...new Set(input.gym_ids.map(String))] : [];
    if (targets.length > 500) throw new ApiError(400, 'Demasiados gimnasios seleccionados.');
    const id = randomUUID(),
      now = Date.now();
    return this.transaction(() => {
      this.raw
        .prepare('INSERT INTO announcements(id,title,body,severity,display,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, title, body, input.severity, display, actor.id, now, now + days * day);
      for (const gymId of targets) {
        if (!this.raw.prepare('SELECT 1 FROM gyms WHERE id=? AND deleted_at IS NULL').get(gymId))
          throw new ApiError(404, 'Uno de los gimnasios elegidos no existe.');
        this.raw.prepare('INSERT INTO announcement_targets(announcement_id,gym_id) VALUES(?,?)').run(id, gymId);
      }
      this.audit(actor.id, 'announcement.sent', targets.length === 1 ? targets[0] : undefined, id);
      return this.getAnnouncement(id);
    });
  }

  private getAnnouncement(id: string): Announcement {
    const row = this.raw
      .prepare('SELECT a.*,u.name AS author FROM announcements a JOIN platform_users u ON u.id=a.created_by WHERE a.id=?')
      .get(id) as Row | undefined;
    if (!row) throw new ApiError(404, 'Aviso no encontrado.');
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      severity: row.severity,
      display: row.display,
      created_at: row.created_at,
      expires_at: row.expires_at,
      revoked_at: row.revoked_at,
      author: row.author,
      gym_ids: (this.raw.prepare('SELECT gym_id FROM announcement_targets WHERE announcement_id=?').all(id) as Row[]).map(
        (target) => target.gym_id,
      ),
    };
  }

  listAnnouncements(user: PlatformUser, limit = 50): Announcement[] {
    this.superadmin(user);
    return (
      this.raw.prepare('SELECT id FROM announcements ORDER BY created_at DESC LIMIT ?').all(
        Math.max(1, Math.min(200, limit)),
      ) as Row[]
    ).map((row) => this.getAnnouncement(row.id));
  }

  /** Retirar un aviso lo quita de inmediato del centro de alertas, sin borrar el registro. */
  revokeAnnouncement(user: PlatformUser, id: string): Announcement {
    const actor = this.superadmin(user);
    const result = this.raw.prepare('UPDATE announcements SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(Date.now(), id);
    if (!result.changes) throw new ApiError(404, 'El aviso no está activo.');
    this.audit(actor.id, 'announcement.revoked', undefined, id);
    return this.getAnnouncement(id);
  }

  /** Avisos vigentes para un gimnasio, ya con la forma de alerta que espera su centro de alertas. */
  gymAnnouncements(gymId: string, at = Date.now()) {
    return (
      this.raw
        .prepare(
          `SELECT a.id,a.title,a.body,a.severity,a.display,a.created_at,u.name AS author FROM announcements a
           JOIN platform_users u ON u.id=a.created_by
           WHERE a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>?)
             AND (NOT EXISTS(SELECT 1 FROM announcement_targets t WHERE t.announcement_id=a.id)
                  OR EXISTS(SELECT 1 FROM announcement_targets t WHERE t.announcement_id=a.id AND t.gym_id=?))
           ORDER BY a.created_at DESC LIMIT 20`,
        )
        .all(at, gymId) as Row[]
    ).map((row) => ({
      key: 'announcement:' + row.id,
      kind: 'announcement',
      severity: row.severity as 'info' | 'warning' | 'danger',
      display: row.display as AnnouncementDisplay,
      title: row.title as string,
      detail: row.body + '\n\n— ' + row.author + ', equipo GymPASS.',
      at: row.created_at as number,
    }));
  }

  /** Gimnasios que pueden recibir un aviso en este momento, para refrescar sus pantallas. */
  announcementGymIds(id?: string): string[] {
    const rows = (
      id
        ? this.raw.prepare('SELECT gym_id FROM announcement_targets WHERE announcement_id=?').all(id)
        : []
    ) as Row[];
    if (rows.length) return rows.map((row) => row.gym_id);
    return (this.raw.prepare('SELECT id FROM gyms WHERE deleted_at IS NULL AND archived_at IS NULL').all() as Row[]).map(
      (row) => row.id,
    );
  }

  /**
   * Abre el ticket de términos de un gimnasio si todavía no lo tiene, o lo reabre cuando
   * cambia la versión del texto. Es idempotente: se puede llamar en cada lectura.
   */
  private openTerms(gymId: string): void {
    const current = this.raw.prepare('SELECT version FROM gym_terms WHERE gym_id=?').get(gymId) as Row | undefined;
    if (!current)
      this.raw
        .prepare('INSERT INTO gym_terms(gym_id,version,body,created_at) VALUES(?,?,?,?)')
        .run(gymId, termsVersion, termsBody, Date.now());
    else if (current.version !== termsVersion)
      this.raw
        .prepare(
          "UPDATE gym_terms SET version=?,body=?,created_at=?,accepted_at=NULL,accepted_by=NULL,accepted_name='',accepted_email='' WHERE gym_id=?",
        )
        .run(termsVersion, termsBody, Date.now(), gymId);
  }

  /**
   * Si el ticket sigue abierto: nunca se abrio, lo reabrio una version nueva del texto o nadie lo firmo.
   * Se consulta en cada arranque de sesion, asi que no escribe nada.
   */
  termsPending(gymId: string): boolean {
    const row = this.raw.prepare('SELECT version,accepted_at FROM gym_terms WHERE gym_id=?').get(gymId) as
      | Row
      | undefined;
    return !row || row.version !== termsVersion || row.accepted_at === null;
  }

  /** El ticket de un gimnasio. Lo ven el superadministrador y quien tenga acceso al gimnasio. */
  gymTerms(user: PlatformUser, gymId: string): GymTerms {
    const current = this.currentUser(user),
      gym = this.getGym(gymId);
    if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
    if (
      current.global_role !== 'superadmin' &&
      !this.raw.prepare('SELECT 1 FROM gym_memberships WHERE user_id=? AND gym_id=? AND active=1').get(current.id, gymId)
    )
      throw new ApiError(403, 'No tienes acceso a este gimnasio.');
    this.openTerms(gymId);
    const row = this.raw.prepare('SELECT * FROM gym_terms WHERE gym_id=?').get(gymId) as Row;
    return {
      gym_id: gymId,
      gym_name: gym.name,
      version: row.version,
      body: row.body,
      created_at: row.created_at,
      accepted_at: row.accepted_at ?? null,
      accepted_name: row.accepted_name ?? '',
      accepted_email: row.accepted_email ?? '',
    };
  }

  /** Firma el ticket a nombre de quien administra el gimnasio. Repetirlo no cambia la firma original. */
  acceptTerms(user: PlatformUser, gymId: string): GymTerms {
    const actor = this.gymAdmin(user, gymId);
    return this.transaction(() => {
      this.openTerms(gymId);
      const row = this.raw.prepare('SELECT accepted_at FROM gym_terms WHERE gym_id=?').get(gymId) as Row;
      if (row.accepted_at === null) {
        this.raw
          .prepare('UPDATE gym_terms SET accepted_at=?,accepted_by=?,accepted_name=?,accepted_email=? WHERE gym_id=?')
          .run(Date.now(), actor.id, actor.name, actor.email, gymId);
        this.audit(actor.id, 'gym.terms.accepted', gymId, termsVersion);
      }
      return this.gymTerms(actor, gymId);
    });
  }

  /**
   * Las cuentas centrales, con los gimnasios a los que entra cada una. Es la vista que faltaba:
   * hasta ahora los usuarios solo se veian gimnasio por gimnasio, y una cuenta con acceso a
   * varios no se distinguia de una recien invitada.
   */
  listAccounts(user: PlatformUser) {
    this.superadmin(user);
    const gyms = this.raw
      .prepare(
        'SELECT m.user_id,m.role,m.active,g.id,g.name FROM gym_memberships m JOIN gyms g ON g.id=m.gym_id ORDER BY g.name',
      )
      .all() as Row[];
    const sessions = this.raw
      .prepare('SELECT user_id,COUNT(*) n FROM platform_sessions WHERE expires_at>? AND revoked_at IS NULL GROUP BY user_id')
      .all(Date.now()) as Row[];
    const open = new Map(sessions.map((row) => [String(row.user_id), Number(row.n)]));
    return (this.raw.prepare('SELECT * FROM platform_users ORDER BY name,email').all() as Row[]).map((row) => ({
      id: row.id as string,
      email: row.email as string,
      name: row.name as string,
      global_role: row.global_role as 'superadmin' | 'user',
      active: Boolean(row.active),
      created_at: Number(row.created_at),
      open_sessions: open.get(String(row.id)) ?? 0,
      gyms: gyms
        .filter((entry) => entry.user_id === row.id)
        .map((entry) => ({ id: entry.id as string, name: entry.name as string, role: entry.role as string, active: Boolean(entry.active) })),
    }));
  }

  /** Cuantos superadministradores activos quedarian si se tocara esta cuenta. */
  private remainingSuperadmins(exceptUserId: string) {
    return Number(
      (
        this.raw
          .prepare("SELECT COUNT(*) n FROM platform_users WHERE global_role='superadmin' AND active=1 AND id<>?")
          .get(exceptUserId) as Row
      ).n,
    );
  }

  async createAccount(user: PlatformUser, input: { name: string; email: string; password: string; superadmin?: boolean }) {
    const actor = this.superadmin(user);
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 120) throw new ApiError(400, 'El nombre es obligatorio y admite hasta 120 caracteres.');
    const email = String(input.email ?? '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 160) throw new ApiError(400, 'El correo no es válido.');
    memberPassword(input.password);
    if (this.raw.prepare('SELECT 1 FROM platform_users WHERE email=?').get(email))
      throw new ApiError(409, 'Ya hay una cuenta con ese correo.');
    const hashed = await passwordHash(input.password);
    const id = randomUUID();
    this.raw
      .prepare('INSERT INTO platform_users(id,email,name,password_hash,global_role,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, email, name, hashed, input.superadmin ? 'superadmin' : 'user', Date.now());
    this.audit(actor.id, 'account.created', undefined, email);
    return this.listAccounts(actor).find((account) => account.id === id)!;
  }

  /**
   * Activa, desactiva o cambia el rol global de una cuenta. Nadie se desactiva ni se degrada a si
   * mismo, y la plataforma nunca se queda sin un superadministrador activo que pueda entrar.
   */
  updateAccount(user: PlatformUser, userId: string, input: { name?: unknown; active?: unknown; superadmin?: unknown }) {
    const actor = this.superadmin(user);
    const row = this.raw.prepare('SELECT * FROM platform_users WHERE id=?').get(userId) as Row | undefined;
    if (!row) throw new ApiError(404, 'Esa cuenta no existe.');
    const name = typeof input.name === 'string' ? input.name.trim() : String(row.name);
    if (!name || name.length > 120) throw new ApiError(400, 'El nombre es obligatorio y admite hasta 120 caracteres.');
    const active = typeof input.active === 'boolean' ? input.active : Boolean(row.active);
    const superadmin = typeof input.superadmin === 'boolean' ? input.superadmin : row.global_role === 'superadmin';
    if (userId === actor.id && (!active || !superadmin))
      throw new ApiError(409, 'No puedes quitarte a ti mismo el superadministrador ni desactivar tu cuenta. Pídeselo a otra cuenta central.');
    if (row.global_role === 'superadmin' && Boolean(row.active) && (!active || !superadmin) && !this.remainingSuperadmins(userId))
      throw new ApiError(409, 'Es el único superadministrador activo. Nombra a otro antes de cambiar esta cuenta.');
    return this.transaction(() => {
      this.raw
        .prepare('UPDATE platform_users SET name=?,active=?,global_role=? WHERE id=?')
        .run(name, active ? 1 : 0, superadmin ? 'superadmin' : 'user', userId);
      // Una cuenta desactivada no debe seguir dentro con la sesion que ya tenia abierta.
      if (!active) this.raw.prepare('UPDATE platform_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(Date.now(), userId);
      this.audit(actor.id, 'account.updated', undefined, String(row.email));
      return this.listAccounts(actor).find((account) => account.id === userId)!;
    });
  }

  async setAccountPassword(user: PlatformUser, userId: string, password: string, currentToken?: string) {
    const actor = this.superadmin(user);
    const row = this.raw.prepare('SELECT * FROM platform_users WHERE id=?').get(userId) as Row | undefined;
    if (!row) throw new ApiError(404, 'Esa cuenta no existe.');
    memberPassword(password);
    const hashed = await passwordHash(password);
    this.raw.prepare('UPDATE platform_users SET password_hash=? WHERE id=?').run(hashed, userId);
    // Las sesiones abiertas con la contrasena vieja se cierran, menos la de quien hace el cambio.
    const current = currentToken ? this.authenticateSync(currentToken) : null;
    this.raw
      .prepare('UPDATE platform_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND id<>?')
      .run(Date.now(), userId, current?.id ?? '');
    this.audit(actor.id, 'account.password_changed', undefined, String(row.email));
  }

  /**
   * Las sesiones abiertas: panel, celular, lector en modo recepcion y soporte. Sirve para ver
   * quien esta dentro ahora mismo y para cerrar una sesion que quedo abierta en un equipo ajeno.
   */
  listSessions(user: PlatformUser, currentToken?: string) {
    this.superadmin(user);
    const now = Date.now();
    const current = currentToken ? this.authenticateSync(currentToken) : null;
    const support = new Map(
      (
        this.raw
          .prepare('SELECT session_id,reason,gym_id,created_at,expires_at FROM support_sessions WHERE revoked_at IS NULL AND expires_at>?')
          .all(now) as Row[]
      ).map((row) => [String(row.session_id), row]),
    );
    return (
      this.raw
        .prepare(
          'SELECT s.*,u.name AS user_name,u.email AS user_email,u.global_role,g.name AS gym_name,k.name AS kiosk_gym_name' +
            ' FROM platform_sessions s JOIN platform_users u ON u.id=s.user_id' +
            ' LEFT JOIN gyms g ON g.id=s.gym_id LEFT JOIN gyms k ON k.id=s.kiosk_gym_id' +
            ' WHERE s.expires_at>? AND s.revoked_at IS NULL ORDER BY s.created_at DESC,s.id DESC LIMIT 500',
        )
        .all(now) as Row[]
    ).map((row) => {
      const grant = support.get(String(row.id));
      return {
        id: row.id as string,
        user_name: row.user_name as string,
        user_email: row.user_email as string,
        global_role: row.global_role as 'superadmin' | 'user',
        kind: row.kiosk_gym_id ? ('kiosk' as const) : grant ? ('support' as const) : (row.kind as 'web' | 'mobile'),
        gym_name: String(row.kiosk_gym_name ?? row.gym_name ?? (grant ? this.getGym(String(grant.gym_id))?.name ?? '' : '')),
        support_reason: grant ? String(grant.reason) : '',
        created_at: row.created_at === null || row.created_at === undefined ? null : Number(row.created_at),
        expires_at: Number(row.expires_at),
        current: current?.id === row.id,
      };
    });
  }

  /** Cierra una sesión desde el panel. La propia no: para eso está «Cerrar sesión». */
  revokeSession(user: PlatformUser, sessionId: string, currentToken?: string) {
    const actor = this.superadmin(user);
    const current = currentToken ? this.authenticateSync(currentToken) : null;
    if (current?.id === sessionId) throw new ApiError(409, 'Esta es tu propia sesión: ciérrala con «Cerrar sesión».');
    const row = this.raw.prepare('SELECT user_id FROM platform_sessions WHERE id=? AND revoked_at IS NULL').get(sessionId) as Row | undefined;
    if (!row) throw new ApiError(404, 'Esa sesión ya no está abierta.');
    return this.transaction(() => {
      this.raw.prepare('UPDATE platform_sessions SET revoked_at=? WHERE id=?').run(Date.now(), sessionId);
      this.raw.prepare('UPDATE support_sessions SET revoked_at=? WHERE session_id=? AND revoked_at IS NULL').run(Date.now(), sessionId);
      this.audit(actor.id, 'session.revoked', undefined, String(row.user_id));
      return { ok: true };
    });
  }

  /** Lo que el resumen necesita de la base central: cuentas, sesiones y avisos vigentes. */
  centralCounts(at = Date.now()) {
    const one = (sql: string, ...parameters: unknown[]) =>
      Number((this.raw.prepare(sql).get(...(parameters as any[])) as Row).n);
    return {
      accounts: one('SELECT COUNT(*) n FROM platform_users WHERE active=1'),
      superadmins: one("SELECT COUNT(*) n FROM platform_users WHERE active=1 AND global_role='superadmin'"),
      inactive_accounts: one('SELECT COUNT(*) n FROM platform_users WHERE active=0'),
      sessions: one('SELECT COUNT(*) n FROM platform_sessions WHERE expires_at>? AND revoked_at IS NULL', at),
      kiosks: one('SELECT COUNT(*) n FROM platform_sessions WHERE expires_at>? AND revoked_at IS NULL AND kiosk_gym_id IS NOT NULL', at),
      support: one('SELECT COUNT(*) n FROM support_sessions WHERE revoked_at IS NULL AND expires_at>?', at),
      announcements: one('SELECT COUNT(*) n FROM announcements WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)', at),
      pending_invitations: one('SELECT COUNT(*) n FROM invitations WHERE consumed_at IS NULL AND expires_at>?', at),
      local_locks: one('SELECT COUNT(*) n FROM gym_local_locks'),
    };
  }

  /** Los correos a los que va un recordatorio de la agenda: toda cuenta superadministradora viva. */
  superadminEmails(): { id: string; name: string; email: string }[] {
    return (
      this.raw
        .prepare("SELECT id,name,email FROM platform_users WHERE global_role='superadmin' AND active=1 ORDER BY name")
        .all() as Row[]
    ).map((row) => ({ id: row.id, name: row.name, email: row.email }));
  }

  audit(userId: string, action: string, gymId?: string, entityId?: string): void {
    this.raw
      .prepare('INSERT INTO platform_audit(id,user_id,gym_id,action,entity_id,created_at) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), userId, gymId ?? null, action, entityId ?? null, Date.now());
  }

  /**
   * El registro central. Sin filtros son las ultimas operaciones, como siempre; con ellos se puede
   * buscar por gimnasio, cuenta, tipo de accion y fechas, que es lo que hace falta para responder
   * «quien toco esto y cuando» sin leer doscientas lineas seguidas.
   */
  listAudit(
    user: PlatformUser,
    filters: { gym_id?: string; user_id?: string; group?: string; from?: number; to?: number; limit?: number } = {},
  ) {
    this.superadmin(user);
    const where = ["a.action<>'sync.applied'"];
    const values: unknown[] = [];
    if (filters.gym_id) {
      where.push('a.gym_id=?');
      values.push(filters.gym_id);
    }
    if (filters.user_id) {
      where.push('a.user_id=?');
      values.push(filters.user_id);
    }
    // El grupo es la primera parte de la accion («gym», «backup», «sound»): es como se busca.
    if (filters.group) {
      where.push('a.action LIKE ?');
      values.push(filters.group.replace(/[%_]/g, '') + '.%');
    }
    if (Number.isFinite(filters.from)) {
      where.push('a.created_at>=?');
      values.push(filters.from);
    }
    if (Number.isFinite(filters.to)) {
      where.push('a.created_at<=?');
      values.push(filters.to);
    }
    const limit = Math.max(1, Math.min(5000, filters.limit ?? 200));
    return this.raw
      .prepare(
        'SELECT a.*,u.name AS actor_name,u.email AS actor_email FROM platform_audit a JOIN platform_users u ON u.id=a.user_id WHERE ' +
          where.join(' AND ') +
          ' ORDER BY a.created_at DESC,a.id DESC LIMIT ?',
      )
      .all(...(values as any[]), limit);
  }

  /** Los grupos de accion que existen hoy en el registro, para llenar el filtro sin inventarlos. */
  auditGroups(user: PlatformUser): string[] {
    this.superadmin(user);
    return (
      this.raw
        .prepare(
          "SELECT DISTINCT substr(action,1,instr(action,'.')-1) AS grupo FROM platform_audit WHERE instr(action,'.')>0 AND action<>'sync.applied' ORDER BY grupo",
        )
        .all() as Row[]
    ).map((row) => String(row.grupo));
  }

  close(): void {
    this.raw.close();
  }
}
