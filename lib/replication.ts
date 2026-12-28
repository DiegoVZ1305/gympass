import { appearanceColumns } from './gym-appearance.ts';
import { quickSessionColumns } from './quick-session.ts';
import { sessionDeadlineTriggers } from './session-deadlines.ts';
import { planDaySql, planDayTables, sessionPlanColumns } from './session-plans.ts';
import { productCostColumnSql, productCostTables } from './product-costs.ts';
export { productCostColumnSql, productCostTables };
export type SyncValue = string | number | null;
export type SyncRow = Record<string, SyncValue>;
export type SyncColumn = { name: string; type: string; pk: number };
export type SyncTable = {
  name: string;
  sql?: string;
  columns: SyncColumn[];
  rows: SyncRow[];
};
export type SyncSnapshot = {
  protocol: 1;
  gym_id: string;
  installation_id: string;
  revision: string;
  issued_at: number;
  expires_at: number;
  kind: "desktop" | "mobile";
  scope?: "management";
  user: { id: string; name: string; email: string; role: "admin" | "operator" };
  tables: SyncTable[];
  triggers: string[];
  assets?: Record<string, string>;
};
export type SyncUnchanged = Pick<
  SyncSnapshot,
  | "gym_id"
  | "installation_id"
  | "revision"
  | "issued_at"
  | "expires_at"
  | "user"
> & { unchanged: true };
const settingsColumns = [...appearanceColumns, ...quickSessionColumns];
/** Upgrade cached copies without creating edits or changing an in-flight batch. */
export function upgradeSettingsSnapshot(snapshot: SyncSnapshot): SyncSnapshot {
  return { ...snapshot, tables: snapshot.tables.map(table => {
    if (table.name !== 'settings') return table;
    const missing = settingsColumns.filter(field => !table.columns.some(column => column.name === field.name));
    if (!missing.length) return table;
    const sql = table.sql?.replace(/\)\s*$/, missing.map(field => ', ' + field.name + ' ' + field.sql).join('') + ')');
    return { ...table, columns: [...table.columns, ...missing.map(field => ({ name: field.name, type: 'TEXT', pk: 0 }))],
      rows: table.rows.map(row => ({ ...Object.fromEntries(missing.map(field => [field.name, field.value])), ...row })),
      ...(sql ? { sql } : {}) };
  }) };
}
const hasPlanDays = (table: SyncTable) => planDayTables.some(name => name === table.name);
/** Una copia anterior a los días por plan los recibe vacíos: todos los días, como hasta ahora. */
function withPlanDays(table: SyncTable): SyncTable {
  if (!hasPlanDays(table) || table.columns.some(column => column.name === 'access_days')) return table;
  const sql = table.sql?.replace(/\)\s*$/, ', access_days ' + planDaySql + ')');
  return { ...table, columns: [...table.columns, { name: 'access_days', type: 'TEXT', pk: 0 }],
    rows: table.rows.map(row => ({ access_days: null, ...row })), ...(sql ? { sql } : {}) };
}
/** Las versiones que no anuncian los días por plan rechazarían la columna: se les envía sin ella. */
export function legacyPlanDaysTable(table: SyncTable): SyncTable {
  if (!hasPlanDays(table)) return table;
  const sql = table.sql?.replace(', access_days ' + planDaySql, '');
  return { ...table, columns: table.columns.filter(column => column.name !== 'access_days'),
    rows: table.rows.map(({ access_days: _days, ...row }) => row), ...(sql ? { sql } : {}) };
}
/** Extend older cached copies without assigning a fabricated purchase cost. */
export function upgradeManagementSnapshot(snapshot: SyncSnapshot): SyncSnapshot {
  const upgraded = upgradeSettingsSnapshot(snapshot);
  return { ...upgraded, triggers: upgraded.triggers.map(sql => {
    const name = /CREATE TRIGGER (pos_one_plan|pos_access_use)\b/i.exec(sql)?.[1] as keyof typeof sessionDeadlineTriggers | undefined;
    return name ? sessionDeadlineTriggers[name] : sql;
  }), tables: upgraded.tables.map(withPlanDays).map(table => {
    if (table.name === 'pos_plans') {
      const missing = sessionPlanColumns.filter(field => !table.columns.some(column => column.name === field.name));
      if (!missing.length) return table;
      const sql = table.sql?.replace(/\)\s*$/, missing.map(field => ', ' + field.name + ' ' + field.sql).join('') + ')');
      return { ...table, columns: [...table.columns, ...missing.map(field => ({ name: field.name, type: field.type, pk: 0 }))],
        rows: table.rows.map(row => ({ ...Object.fromEntries(missing.map(field => [field.name, field.value])), ...row })), ...(sql ? { sql } : {}) };
    }
    if (!productCostTables.some(name => name === table.name) || table.columns.some(column => column.name === 'cost_cents')) return table;
    const sql = table.sql && !/\bcost_cents\b/.test(table.sql)
      ? table.sql.replace(/\)\s*$/, ', cost_cents ' + productCostColumnSql + ')') : table.sql;
    return { ...table, columns: [...table.columns, { name: 'cost_cents', type: 'INTEGER', pk: 0 }],
      rows: table.rows.map(row => ({ cost_cents: null, ...row })), ...(sql ? { sql } : {}) };
  }) };
}

export function legacySessionPlanTable(table: SyncTable): SyncTable {
  if (table.name !== 'pos_plans') return table;
  let sql = table.sql;
  for (const field of sessionPlanColumns) sql = sql?.replace(', ' + field.name + ' ' + field.sql, '');
  const names = new Set<string>(sessionPlanColumns.map(field => field.name));
  return { ...table, columns: table.columns.filter(column => !names.has(column.name)),
    rows: table.rows.map(row => Object.fromEntries(Object.entries(row).filter(([name]) => !names.has(name)))), ...(sql ? { sql } : {}) };
}

/** Desktop versions before 5.3 cannot install snapshots containing these columns. */
export function legacyProductCostTable(table: SyncTable): SyncTable {
  if (!productCostTables.some(name => name === table.name)) return table;
  const sql = table.sql?.replace(', cost_cents ' + productCostColumnSql, '');
  return { ...table, columns: table.columns.filter(column => column.name !== 'cost_cents'),
    rows: table.rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'cost_cents'))),
    ...(sql ? { sql } : {}) };
}
/**
 * Las versiones anteriores a 5.5.2 no conocen `renewal_contacts` y rechazan la copia entera
 * al encontrarla, asi que a quien no anuncia la capacidad se le envia sin esa tabla.
 */
export const renewalContactsTable = 'renewal_contacts';
export function withoutRenewalContacts(tables: SyncTable[]): SyncTable[] {
  return tables.filter((table) => table.name !== renewalContactsTable);
}
export function renewSyncSnapshot(
  base: SyncSnapshot,
  update: SyncUnchanged,
): SyncSnapshot {
  if (
    update.gym_id !== base.gym_id ||
    update.installation_id !== base.installation_id ||
    update.revision !== base.revision ||
    update.user.id !== base.user.id ||
    !Number.isFinite(update.issued_at) ||
    !Number.isFinite(update.expires_at) ||
    update.expires_at <= update.issued_at ||
    update.expires_at - update.issued_at > 7 * 86400000
  )
    throw Error("La renovación no corresponde a la copia de este gimnasio.");
  return {
    ...base,
    issued_at: update.issued_at,
    expires_at: update.expires_at,
    user: update.user,
  };
}
export type SyncChange = {
  table: string;
  before: SyncRow | null;
  after: SyncRow | null;
};
export type SyncPatch = {
  id: string;
  gym_id: string;
  installation_id: string;
  base_revision: string;
  issued_at: number;
  expires_at: number;
  changes: SyncChange[];
  assets?: Record<string, { before: string | null; after: string | null }>;
};
export const syncTables = [
  // El personal del gimnasio: la copia lo necesita entero para mostrarlo y para dar entrada
  // sin Internet. En la nube se proyecta desde la plataforma antes de armar el envio.
  "members",
  "settings",
  "zones",
  "schedules",
  "people",
  "person_zones",
  "credentials",
  "devices",
  "invitation_batches",
  "invitation_templates",
  "visits",
  "invitation_operations",
  "blocklist",
  "calendar_exceptions",
  "attendance_periods",
  "saved_reports",
  "alert_reads",
  "pos_products",
  "pos_plans",
  "pos_sales",
  "pos_sale_lines",
  "pos_memberships",
  "events",
  "pos_membership_uses",
  "pos_stock_movements",
  "renewal_contacts",
  "audit",
] as const;
export const mobileSyncTables = new Set<string>([
  "members",
  "settings",
  "zones",
  "schedules",
  "people",
  "person_zones",
  "credentials",
  "visits",
  "blocklist",
  "pos_memberships",
  "events",
  "pos_membership_uses",
]);
export const syncKey = (table: SyncTable, row: SyncRow) =>
  JSON.stringify(
    (table.name === "events"
      ? ["request_key"]
      : table.columns
          .filter((c) => c.pk)
          .sort((a, b) => a.pk - b.pk)
          .map((c) => c.name)
    ).map((key) => row[key]),
  );
export const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export function syncChanges(
  base: SyncSnapshot,
  tables: SyncTable[],
): SyncChange[] {
  const changes: SyncChange[] = [];
  for (const original of base.tables) {
    const current = tables.find((t) => t.name === original.name);
    if (!current)
      throw Error("Falta una tabla de la copia local: " + original.name);
    const before = new Map(
      original.rows.map((row) => [syncKey(original, row), row]),
    );
    for (const after of current.rows) {
      const key = syncKey(original, after),
        previous = before.get(key) || null;
      before.delete(key);
      if (
        !previous ||
        original.columns.some(
          (c) => !sameValue(previous[c.name], after[c.name]),
        )
      )
        changes.push({ table: original.name, before: previous, after });
    }
    for (const row of before.values())
      changes.push({ table: original.name, before: row, after: null });
  }
  return changes;
}
export function validSyncSnapshot(
  snapshot: SyncSnapshot,
  gym: string,
  user: string,
  installation?: string,
) {
  if (
    !snapshot ||
    snapshot.protocol !== 1 ||
    snapshot.gym_id !== gym ||
    snapshot.user?.id !== user ||
    (installation && snapshot.installation_id !== installation) ||
    !Array.isArray(snapshot.tables) ||
    !Number.isFinite(snapshot.expires_at) ||
    snapshot.expires_at <= snapshot.issued_at ||
    !/^[a-f0-9]{64}$/.test(snapshot.installation_id)
  )
    throw Error("La copia no pertenece a esta cuenta y gimnasio.");
  for (const table of snapshot.tables) {
    if (
      !syncTables.includes(table.name as (typeof syncTables)[number]) ||
      !Array.isArray(table.rows) ||
      !table.columns.every(
        (c) =>
          /^[a-z_][a-z0-9_]*$/.test(c.name) &&
          /^(TEXT|INTEGER|REAL|BLOB|NUMERIC)$/i.test(c.type),
      )
    )
      throw Error("La copia contiene una tabla no compatible.");
    if (table.sql && (!new RegExp('^CREATE TABLE(?: IF NOT EXISTS)? ["`]?'+table.name+'["`]?\\s*\\(', 'i').test(table.sql) || /;\s*\S/.test(table.sql)))
      throw Error("El esquema de la copia no es compatible.");
  }
}
/**
 * Equivalencias que devolvió la nube cuando un alta de este equipo resultó duplicada: su id local
 * ya no existe allí y hay que hablar del registro que sobrevivió.
 */
export type SyncRowIds = {
  person_ids?: Record<string, string>;
  credential_ids?: Record<string, string>;
};
export async function mappedSyncPatch(
  patch: SyncPatch,
  ids: Record<string, number>,
  hash: (value: string) => Promise<string>,
  rows: SyncRowIds = {},
): Promise<SyncPatch> {
  const copy: SyncPatch = JSON.parse(JSON.stringify(patch));
  const people = rows.person_ids || {},
    credentials = rows.credential_ids || {};
  for (const change of copy.changes) {
    for (const row of [change.before, change.after]) {
      if (!row) continue;
      // El propio registro duplicado y todo lo que cuelga de él: socio, credencial, lectura, cobro.
      if (change.table === "people" && people[String(row.id)] !== undefined) row.id = people[String(row.id)];
      if (change.table === "credentials" && credentials[String(row.id)] !== undefined)
        row.id = credentials[String(row.id)];
      if (row.person_id != null && people[String(row.person_id)] !== undefined)
        row.person_id = people[String(row.person_id)];
      if (row.credential_id != null && credentials[String(row.credential_id)] !== undefined)
        row.credential_id = credentials[String(row.credential_id)];
    }
    if (change.table === "pos_membership_uses")
      for (const row of [change.before, change.after])
        if (row && ids[String(row.event_id)] !== undefined)
          row.event_id = ids[String(row.event_id)];
    if (change.table === "events")
      for (const row of [change.before, change.after]) {
        if (!row || !String(row.request_key).startsWith("auto-close:"))
          continue;
        const entry = String(row.request_key).slice(11),
          id = ids[entry];
        if (id !== undefined) {
          row.request_key = "auto-close:" + id;
          row.payload_hash = await hash(
            JSON.stringify(["AUTO_CLOSE", id, row.occurred_at]),
          );
        }
      }
  }
  return copy;
}
