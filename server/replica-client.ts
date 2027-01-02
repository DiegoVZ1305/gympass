import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname, sep } from "node:path";
import type { SqliteDatabase } from "./database.ts";
import { applicationVersion, Backups } from "./backups.ts";
import { ApiError, hash, type PlatformAnnouncement } from "../lib/service.ts";
import {
  upgradeManagementSnapshot,
  syncChanges,
  validSyncSnapshot,
  mappedSyncPatch,
  renewSyncSnapshot,
  type SyncUnchanged,
  type SyncSnapshot,
  type SyncPatch,
  type SyncTable,
} from "../lib/replication.ts";
import { replicaTables, replicaAssets } from "./replication.ts";
import { passwordHash } from "./auth.ts";

type Configuration = {
  server: string;
  gym_id: string;
  user_id: string;
  token: string;
  device_id: string;
};
type State = {
  base: SyncSnapshot;
  pending: SyncPatch | null;
  pending_tables?: SyncTable[];
  pending_assets?: Record<string, string>;
  event_ids?: Record<string, number>;
  /** Equivalencias de altas que la nube resolvió como duplicadas. Ver `SyncRowIds`. */
  person_ids?: Record<string, string>;
  credential_ids?: Record<string, string>;
  conflict: string | null;
  revoked: boolean;
  last_success: number;
  last_error: string;
  last_clock: number;
};
type WorkMode = "isolated" | "server";
/** Orden de modo de trabajo del superadministrador que este equipo está atendiendo. */
type WorkOrder = {
  id: string;
  mode: WorkMode;
  confirmed: boolean;
  /** Cuándo se aplica. Nulo mientras algo lo impida: el motivo va en `detail`. */
  applies_at: number | null;
  detail: string;
};
/** Cada cuánto se pregunta por órdenes, y cuánto se avisa antes de reiniciar el equipo. */
const WORK_INTERVAL = 30000;
const WORK_NOTICE = 60000;
/** Lo único que un equipo en local independiente puede pedir: volver. No lleva datos del gimnasio. */
const isolatedPaths = /^(?:platform\/connection-authorize|gyms\/[a-f\d-]{36}\/sync\/work-mode(?:\/(?:apply|blocked)|\?.*)?)$/;
export class ReplicaClient {
  /** Lo pone GymPASS de escritorio: guarda el modo nuevo y reinicia. Sin él no se aplican órdenes. */
  onWorkMode?: (mode: WorkMode) => void;
  private work: WorkOrder | null = null;
  private workTimer?: ReturnType<typeof setInterval>;
  private workNotice?: ReturnType<typeof setTimeout>;
  private checkingWork: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private configuration: Configuration | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private online = false;
  private stopped = false;
  private syncAbort = new AbortController();
  /**
   * Local independiente: GymPASS de escritorio arranca su servidor con esta variable cuando el
   * superadministrador elige ese modo. La copia sigue abierta, pero no se consulta ni se sube nada.
   */
  private readonly isolated = process.env.GYMPASS_SYNC_DISABLED === '1';
  private syncDone: Promise<void> | null = null;
  /**
   * `status()` lo consultan dos componentes cada 15 s, y contar lo pendiente obliga a volcar todas
   * las tablas del gimnasio con `replicaTables`. En un gimnasio grande ese volcado por consulta se
   * notaba. `total_changes()` cuenta las filas que esta conexión ha tocado y `data_version` cambia
   * si escribe otra: mientras los dos sigan igual, no hay nada que recontar.
   */
  private pendingCount: { stamp: string; pending: number } | null = null;
  readonly db: SqliteDatabase;
  readonly root: string;
  readonly backups: Backups;
  readonly onInstalled: () => void;
  constructor(
    db: SqliteDatabase,
    root: string,
    backups: Backups,
    onInstalled: () => void,
  ) {
    this.db = db;
    this.root = root;
    this.backups = backups;
    this.onInstalled = onInstalled;
    db.raw.exec(
      "CREATE TABLE IF NOT EXISTS replica_state(id INTEGER PRIMARY KEY CHECK(id=1),state TEXT NOT NULL)",
    );
    try {
      this.configuration = JSON.parse(
        readFileSync(join(root, "cloud-sync.json"), "utf8"),
      );
    } catch {}
  }
  /** Avisos de GymPASS vigentes según la última consulta: la copia no los guarda. */
  announcements: PlatformAnnouncement[] = [];
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.queue.catch(() => {}).then(operation);
    this.queue = work;
    return work;
  }
  private state(): State | null {
    const row = this.db.raw
      .prepare("SELECT state FROM replica_state WHERE id=1")
      .get();
    if (!row) return null;
    const state = JSON.parse(String(row.state)) as State;
    state.base = upgradeManagementSnapshot(state.base);
    return state;
  }
  private save(state: State) {
    this.db.raw
      .prepare(
        "INSERT INTO replica_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state",
      )
      .run(JSON.stringify(state));
  }
  get linked() {
    return !!this.configuration;
  }
  get required() {
    const firstRun =
      process.env.GYMPASS_STANDALONE !== "1" &&
      !this.db.raw.prepare("SELECT id FROM settings WHERE id=1").get();
    return !this.linked && (!!process.env.GYMPASS_SYNC_SERVER || firstRun);
  }
  private countPending(state: State) {
    const counters = this.db.raw
      .prepare(
        "SELECT total_changes() AS changes,(SELECT data_version FROM pragma_data_version()) AS version",
      )
      .get() as { changes: number; version: number };
    const stamp = `${counters.changes}:${counters.version}`;
    if (this.pendingCount?.stamp === stamp) return this.pendingCount.pending;
    const pending =
      state.pending?.changes.length ||
      syncChanges(state.base, replicaTables(this.db.raw, "desktop")).length;
    this.pendingCount = { stamp, pending };
    return pending;
  }
  status() {
    const state = this.state();
    let pending = 0;
    if (state && !this.isolated) pending = this.countPending(state);
    return {
      linked: this.linked,
      required: this.required,
      isolated: this.isolated,
      server:
        this.configuration?.server ||
        process.env.GYMPASS_SYNC_SERVER ||
        "https://gympass.site",
      gym_id: this.configuration?.gym_id,
      gym_name: state?.base.tables.find((t) => t.name === "settings")?.rows[0]
        ?.name,
      pending,
      syncing: this.running,
      online: this.isolated ? false : this.online,
      last_success: state?.last_success,
      ...(this.isolated ? {} : { expires_at: state?.base.expires_at, conflict: state?.conflict, error: state?.last_error }),
      revoked: state?.revoked,
      work_order: this.work && { mode: this.work.mode, applies_at: this.work.applies_at, detail: this.work.detail },
    };
  }
  requireWritable() {
    if (!this.linked) return;
    const state = this.state();
    if (!state || state.revoked)
      throw new ApiError(
        403,
        "La vinculación fue suspendida. Vuelve a vincular con un administrador autorizado.",
      );
    if (Date.now() < state.last_clock - 300000)
      throw new ApiError(
        409,
        "Corrige la hora de esta computadora para seguir registrando. Los datos guardados se conservaron.",
      );
    // El plazo obliga a volver al servidor; una copia independiente no vuelve a propósito.
    if (!this.isolated && state.base.expires_at < Date.now())
      throw new ApiError(
        409,
        "Reconecta para renovar la autorización sin conexión o corrige la hora de esta computadora. Los pendientes se conservaron.",
      );
    // Sin sincronización no hay con quién conciliar: un conflicto antiguo no debe bloquear el trabajo.
    if (state.conflict && !this.isolated)
      throw new ApiError(
        409,
        "Hay un conflicto de sincronización pendiente. Revisa la sección Conexión antes de seguir registrando cambios.",
      );
    state.last_clock = Date.now();
    this.save(state);
  }
  private async remote(
    server: string,
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    // Local independiente: ninguna operación del gimnasio puede llegar al servidor central.
    if (this.isolated && !isolatedPaths.test(path))
      throw new ApiError(
        403,
        "Este equipo trabaja en modo local independiente y no se conecta al servidor.",
      );
    if (
      !/^https:\/\/[^/?#@\\]+$/.test(server) &&
      !(
        process.env.GYMPASS_SYNC_TEST === "1" &&
        /^http:\/\/127\.0\.0\.1:\d+$/.test(server)
      )
    )
      throw new ApiError(400, "Usa el origen HTTPS del servidor central.");
    let response: Response;
    const connectionAbort = new AbortController();
    const connectionDeadline = setTimeout(() => connectionAbort.abort(), 8000);
    try {
      response = await fetch(server + "/api/" + path, {
        method,
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(120000),
          this.syncAbort.signal,
          connectionAbort.signal,
        ]),
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "GymPASS",
          // Para que el panel central sepa qué versión corre cada gimnasio sin preguntar.
          "X-GymPASS-Client": "desktop",
          "X-GymPASS-Version": applicationVersion,
          "X-GymPASS-Product-Costs": "1",
          'X-GymPASS-Session-Plans': '1',
          'X-GymPASS-Renewal-Contacts': '1',
          'X-GymPASS-Plan-Days': '1',
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      this.online = false;
      throw new ApiError(
        503,
        "Sin Internet. La copia local sigue disponible; se reintentará automáticamente.",
      );
    } finally { clearTimeout(connectionDeadline); }
    this.online = true;
    const data = await response.json().catch(() => null);
    if (!response.ok || !data)
      throw new ApiError(
        response.status || 503,
        data?.error || "La respuesta del servidor quedó incompleta.",
      );
    return { data, response };
  }
  async link(input: Record<string, any>, canReplace = false) {
    const server = String(
      input.server || process.env.GYMPASS_SYNC_SERVER || "https://gympass.site",
    )
      .trim()
      .replace(/\/$/, "");
    const login = await this.remote(server, "platform/login", "POST", {
      email: input.email,
      password: input.password,
    });
    const gyms = login.data.gyms.filter(
      (gym: any) =>
        gym.role === "admin" &&
        gym.status === "active" &&
        !gym.archived &&
        !gym.deleted,
    );
    if (!input.gym_id && gyms.length !== 1) return { gyms };
    const gym = gyms.find(
      (gym: any) => gym.id === (input.gym_id || gyms[0]?.id),
    );
    if (!gym) throw new ApiError(403, "Elige un gimnasio que administres.");
    if (
      this.configuration &&
      (this.configuration.gym_id !== gym.id ||
        this.configuration.server !== server)
    )
      throw new ApiError(
        409,
        "Esta copia ya está vinculada a otro gimnasio. Usa otra carpeta de datos para conservarla.",
      );
    const existing = Number(
      this.db.raw.prepare("SELECT COUNT(*) n FROM people").get()!.n,
    );
    if (existing && (!canReplace || input.confirm !== "REEMPLAZAR"))
      throw new ApiError(
        409,
        "Hay datos locales. Escribe REEMPLAZAR para guardar un respaldo previo y descargar el gimnasio central.",
      );
    if (existing || this.linked) this.backups.create("before-restore");
    const cookie = login.response.headers.get("set-cookie")?.split(";")[0];
    if (!cookie)
      throw new ApiError(
        502,
        "El servidor no entregó una sesión de vinculación.",
      );
    const paired = await this.remote(
      server,
      `gyms/${gym.id}/sync/pair`,
      "POST",
      {
        name: String(input.name || "Computadora del gimnasio"),
        kind: "desktop",
      },
      { Cookie: cookie },
    );
    const configuration: Configuration = {
      server,
      gym_id: gym.id,
      user_id: login.data.user.id,
      token: paired.data.token,
      device_id: paired.data.id,
    };
    const snapshot = (
      await this.remote(
        server,
        `gyms/${gym.id}/sync/snapshot`,
        "GET",
        undefined,
        { Authorization: "Bearer " + configuration.token },
      )
    ).data as SyncSnapshot;
    validSyncSnapshot(snapshot, gym.id, configuration.user_id);
    const hashed = await passwordHash(String(input.password));
    this.install(snapshot, {
      base: snapshot,
      pending: null,
      conflict: null,
      revoked: false,
      last_success: Date.now(),
      last_error: "",
      last_clock: Date.now(),
    });
    // Desde 5.9.5 el personal viene en la copia con su propia contraseña. Volver a escribir la
    // fila con un hash generado aquí la dejaría distinta de la copia base (scrypt usa una sal
    // nueva cada vez) y la sincronización la subiría como un cambio que nadie pidió. El hash del
    // servidor corresponde a esta misma contraseña, así que entrar sin Internet sigue funcionando.
    // Solo se escribe cuando el servidor no mandó al usuario, que es el caso de una copia anterior.
    this.db.raw
      .prepare(
        "INSERT INTO members(email,user_id,name,role,active,password_hash) SELECT ?,?,?,?,1,?" +
          " WHERE NOT EXISTS(SELECT 1 FROM members WHERE user_id=? OR email=?)",
      )
      .run(
        snapshot.user.email,
        snapshot.user.id,
        snapshot.user.name,
        "admin",
        hashed,
        snapshot.user.id,
        snapshot.user.email,
      );
    mkdirSync(this.root, { recursive: true });
    writeFileSync(
      join(this.root, "cloud-sync.json"),
      JSON.stringify(configuration),
      { mode: 0o600 },
    );
    this.configuration = configuration;
    // The temporary web login is only needed to establish the device grant.
    await this.remote(
      server,
      "platform/logout",
      "POST",
      {},
      { Cookie: cookie },
    ).catch(() => {});
    return { linked: true, user: snapshot.user };
  }
  private install(snapshot: SyncSnapshot, state: State) {
    snapshot = upgradeManagementSnapshot(snapshot);
    state = { ...state, base: upgradeManagementSnapshot(state.base) };
    validSyncSnapshot(snapshot, snapshot.gym_id, snapshot.user.id);
    const raw = this.db.raw;
    const triggers = raw
      .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'")
      .all() as any[];
    raw.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON");
    try {
      for (const trigger of triggers)
        raw.exec(`DROP TRIGGER "${trigger.name}"`);
      for (const table of [...snapshot.tables].reverse())
        raw.exec(`DELETE FROM "${table.name}"`);
      for (const table of snapshot.tables) {
        const names = table.columns.map((c) => c.name);
        const statement = raw.prepare(
          `INSERT INTO "${table.name}"(${names.map((n) => `"${n}"`).join(",")}) VALUES(${names.map(() => "?").join(",")})`,
        );
        for (const row of table.rows)
          statement.run(...names.map((n) => row[n]));
      }
      for (const trigger of triggers) raw.exec(trigger.sql);
      // `sessions` apunta a `members` por clave foránea y el personal se reemplaza entero. Quien ya
      // no figura en el gimnasio pierde su sesión aquí; si no, la copia no podría ni cerrar la
      // transacción. Pasa, por ejemplo, con un superadministrador que vinculó el equipo sin ser
      // parte del personal.
      raw.exec("DELETE FROM sessions WHERE user_id NOT IN(SELECT user_id FROM members)");
      this.save(state);
      raw.exec("COMMIT");
    } catch (error) {
      raw.exec("ROLLBACK");
      throw error;
    }
    for (const [name, bytes] of Object.entries(snapshot.assets || {})) {
      if (
        !/^(credentials\.key|(photos|branding|backgrounds)\/[a-zA-Z0-9_.-]+)$/.test(
          name,
        )
      )
        throw new ApiError(409, "Recurso de sincronización inválido.");
      const target = resolve(this.root, name);
      if (!target.startsWith(resolve(this.root) + sep))
        throw new ApiError(409, "Ruta de recurso inválida.");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(bytes, "base64"), { mode: 0o600 });
    }
    this.onInstalled();
  }
  private localChanges(state: State) {
    const tables = replicaTables(this.db.raw, "desktop");
    const currentAssets = replicaAssets(this.root);
    const assets: NonNullable<SyncPatch["assets"]> = {};
    for (const [name, after] of Object.entries(currentAssets))
      if (name !== "credentials.key" && state.base.assets?.[name] !== after)
        assets[name] = { before: state.base.assets?.[name] || null, after };
    return {
      tables,
      currentAssets,
      changes: syncChanges(state.base, tables),
      assets,
    };
  }

  private preparePending(state: State, configuration: Configuration) {
    if (state.pending) return;
    const local = this.localChanges(state);
    if (!local.changes.length && !Object.keys(local.assets).length) return;
    state.pending = {
      id: crypto.randomUUID(),
      gym_id: configuration.gym_id,
      installation_id: state.base.installation_id,
      base_revision: state.base.revision,
      issued_at: state.base.issued_at,
      expires_at: state.base.expires_at,
      changes: local.changes,
      assets: local.assets,
    };
    state.pending_tables = local.tables;
    state.pending_assets = local.currentAssets;
    this.save(state);
  }

  async synchronize() {
    if (this.isolated || !this.configuration || this.running || this.stopped)
      return this.status();
    const configuration = this.configuration;
    this.running = true;
    let finish!: () => void;
    this.syncDone = new Promise<void>((done) => {
      finish = done;
    });
    try {
      while (!this.stopped && this.configuration === configuration) {
        // Only capture/install local state under the lock. Internet must never hold it.
        const outgoing = await this.exclusive(async () => {
          if (this.stopped || this.configuration !== configuration) return null;
          const state = this.state();
          if (!state) return null;
          this.preparePending(state, configuration);
          if (!state.pending)
            return { kind: "pull" as const, revision: state.base.revision };
          return {
            kind: "push" as const,
            batch: state.pending.id,
            body: await mappedSyncPatch(
              state.pending,
              state.event_ids || {},
              hash,
              { person_ids: state.person_ids, credential_ids: state.credential_ids },
            ),
          };
        });
        if (!outgoing) break;
        const { data } = await this.remote(
          configuration.server,
          `gyms/${configuration.gym_id}/sync/` +
            (outgoing.kind === "push"
              ? "push"
              : "snapshot?revision=" + encodeURIComponent(outgoing.revision)),
          outgoing.kind === "push" ? "POST" : "GET",
          outgoing.kind === "push" ? outgoing.body : undefined,
          { Authorization: "Bearer " + configuration.token },
        );
        const again = await this.exclusive(async () => {
          if (this.stopped || this.configuration !== configuration)
            return false;
          const state = this.state();
          if (!state) return false;
          if (outgoing.kind === "pull") {
            if (state.pending || state.base.revision !== outgoing.revision)
              return true;
            // An edit/cobro may have completed while the snapshot was downloading.
            // Push it against its original base instead of replacing it with the response.
            this.preparePending(state, configuration);
            if (state.pending) return true;
            if ("unchanged" in data) {
              state.base = renewSyncSnapshot(state.base, data as SyncUnchanged);
              state.last_success = Date.now();
              state.last_error = "";
              state.revoked = false;
              state.last_clock = Math.max(state.last_clock, Date.now());
              this.save(state);
            } else {
              const snapshot = data as SyncSnapshot;
              validSyncSnapshot(
                snapshot,
                configuration.gym_id,
                configuration.user_id,
                state.base.installation_id,
              );
              this.install(snapshot, {
                base: snapshot,
                pending: null,
                conflict: null,
                revoked: false,
                last_success: Date.now(),
                last_error: "",
                last_clock: Date.now(),
              });
            }
            return false;
          }
          if (state.pending?.id !== outgoing.batch) return false;
          state.revoked = false;
          if (data.status === "conflict") {
            state.conflict = data.conflict;
            state.last_error = "";
            this.save(state);
            return false;
          }
          if (!["applied", "archived"].includes(data.status))
            throw new ApiError(
              502,
              "No se confirmó el lote de sincronización.",
            );
          const tables = replicaTables(this.db.raw, "desktop"),
            currentAssets = replicaAssets(this.root);
          const additional = syncChanges(
            { ...state.base, tables: state.pending_tables! },
            tables,
          );
          const assets: NonNullable<SyncPatch["assets"]> = {};
          for (const [name, after] of Object.entries(currentAssets))
            if (
              name !== "credentials.key" &&
              state.pending_assets?.[name] !== after
            )
              assets[name] = {
                before: state.pending_assets?.[name] || null,
                after,
              };
          const changed =
            additional.length > 0 || Object.keys(assets).length > 0;
          if (data.status === "archived" && changed) {
            state.conflict =
              "Hay cambios locales posteriores al lote revisado. Descarga un respaldo y revisa estos datos antes de reemplazarlos.";
            this.save(state);
            return false;
          }
          if (changed) {
            state.event_ids = { ...state.event_ids, ...data.event_ids };
            state.person_ids = { ...state.person_ids, ...data.person_ids };
            state.credential_ids = { ...state.credential_ids, ...data.credential_ids };
            state.base.tables = state.pending_tables!;
            state.base.assets = state.pending_assets;
            state.pending = {
              ...state.pending,
              id: crypto.randomUUID(),
              changes: additional,
              assets,
            };
            state.pending_tables = tables;
            state.pending_assets = currentAssets;
            this.save(state);
            return true;
          }
          const snapshot = data.snapshot as SyncSnapshot;
          validSyncSnapshot(
            snapshot,
            configuration.gym_id,
            configuration.user_id,
            state.base.installation_id,
          );
          if (data.status === "archived") this.backups.create("before-restore");
          this.install(snapshot, {
            base: snapshot,
            pending: null,
            conflict: null,
            revoked: false,
            last_success: Date.now(),
            last_error: "",
            last_clock: Date.now(),
          });
          return false;
        });
        if (!again) break;
      }
    } catch (error) {
      await this.exclusive(async () => {
        if (this.stopped || this.configuration !== configuration) return;
        const state = this.state();
        if (!state) return;
        state.last_error = (error as Error).message;
        if (error instanceof ApiError && [401, 403].includes(error.status))
          state.revoked = true;
        this.save(state);
      });
    } finally {
      this.running = false;
      this.syncDone = null;
      finish();
    }
    return this.status();
  }

  /**
   * Pregunta si el superadministrador pidió cambiar el modo de este equipo y, si es así, lo cambia
   * después de avisar un minuto. También corre en local independiente: es su única salida sin clave.
   */
  checkWork(): Promise<void> {
    if (!this.configuration || this.stopped) return Promise.resolve();
    this.checkingWork ??= this.runWork()
      // Sin Internet, o con un servidor anterior a 6.5.0, no hay órdenes que atender.
      .catch(() => {})
      .finally(() => {
        this.checkingWork = null;
      });
    return this.checkingWork;
  }
  private async runWork() {
    const configuration = this.configuration!,
      current: WorkMode = this.isolated ? "isolated" : "server";
    const ask = async (action: string, body?: unknown) =>
      (
        await this.remote(
          configuration.server,
          `gyms/${configuration.gym_id}/sync/work-mode${action}`,
          body === undefined ? "GET" : "POST",
          body,
          { Authorization: "Bearer " + configuration.token },
        )
      ).data;
    const { order, announcements } = await ask(`?mode=${current}&version=${applicationVersion}`);
    if (this.stopped) return;
    this.announcements = Array.isArray(announcements) ? announcements : [];
    if (!order) {
      this.forgetWork();
      return;
    }
    if (this.work?.id !== order.id || this.work?.mode !== order.mode) {
      this.forgetWork();
      this.work = { id: order.id, mode: order.mode, confirmed: !!order.confirmed, applies_at: null, detail: "" };
    }
    const work = this.work!;
    work.confirmed = !!order.confirmed;
    const detail = await this.workBlocked(work, current);
    if (this.stopped || this.work !== work) return;
    if (detail !== work.detail) {
      work.detail = detail;
      await ask("/blocked", { id: work.id, detail });
    }
    if (detail) {
      if (this.workNotice) clearTimeout(this.workNotice);
      work.applies_at = null;
      return;
    }
    if (!work.confirmed && work.mode !== current) {
      if (!work.applies_at) {
        work.applies_at = Date.now() + WORK_NOTICE;
        this.workNotice = setTimeout(() => void this.checkWork(), WORK_NOTICE + 50);
        this.workNotice.unref();
      }
      if (Date.now() < work.applies_at) return;
    }
    const base = this.state()?.base;
    const applied = await ask("/apply", {
      id: work.id,
      mode: work.mode,
      revision: base?.revision,
      issued_at: base?.issued_at,
    });
    if (work.mode === "server" && Number.isFinite(applied.expires_at))
      await this.exclusive(async () => {
        const state = this.state();
        if (!state || state.base.issued_at !== applied.issued_at) return;
        state.base.expires_at = applied.expires_at;
        this.save(state);
      });
    this.forgetWork();
    if (work.mode !== current) this.onWorkMode?.(work.mode);
  }
  private forgetWork() {
    if (this.workNotice) clearTimeout(this.workNotice);
    this.work = null;
  }
  /** Lo que impide aplicar la orden ahora mismo, contado para el superadministrador. */
  private async workBlocked(work: WorkOrder, current: WorkMode): Promise<string> {
    if (process.env.GYMPASS_SERVER_URL) return "La conexión de este equipo está fijada por GYMPASS_SERVER_URL.";
    if (!this.onWorkMode) return "Abre GymPASS desde su aplicación de Windows para cambiar de modo.";
    if (work.confirmed || work.mode === "server" || current === "isolated") return "";
    // Aislar una copia atrasada dejaría fuera del servidor cambios que nunca recibió.
    await this.syncDone;
    const status = await this.synchronize();
    if (status.revoked) return "La vinculación de este equipo está suspendida.";
    if (status.conflict) return "Hay un conflicto de sincronización por revisar: " + status.conflict;
    if (status.error) return "No se pudo actualizar la copia: " + status.error;
    if (status.pending) return `Quedan ${status.pending} cambios por enviar al servidor.`;
    return "";
  }

  start() {
    if (this.stopped) {
      this.stopped = false;
      this.syncAbort = new AbortController();
    }
    this.workTimer = setInterval(() => void this.checkWork(), WORK_INTERVAL);
    this.workTimer.unref();
    if (this.isolated) return;
    this.timer = setInterval(() => void this.synchronize(), 10000);
    this.timer.unref();
    if (this.linked) void this.synchronize();
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.workTimer) clearInterval(this.workTimer);
    this.forgetWork();
    this.syncAbort.abort();
    await this.checkingWork;
    await this.syncDone;
    await this.queue.catch(() => {});
  }
}
