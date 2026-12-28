import type { ProductMargin } from './product-costs.ts';
export function defaultSessionUntil(start: string, plan?: { session_period_unit?: 'days' | 'months'; session_period?: number }) {
  const end = new Date(planEndDate(start, plan?.session_period_unit || 'months', plan?.session_period || 1)! + 'T12:00:00Z');
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}
/** Los días en el orden en que se leen; el número es el de `Date.getDay()`, con domingo en 0. */
export const weekDays = [
  { value: '1', short: 'Lun', name: 'Lunes' },
  { value: '2', short: 'Mar', name: 'Martes' },
  { value: '3', short: 'Mié', name: 'Miércoles' },
  { value: '4', short: 'Jue', name: 'Jueves' },
  { value: '5', short: 'Vie', name: 'Viernes' },
  { value: '6', short: 'Sáb', name: 'Sábado' },
  { value: '0', short: 'Dom', name: 'Domingo' },
] as const;
/** «135» → «Lun, Mié y Vie». Sin días guardados, el plan entra todos los días. */
export function accessDaysLabel(days?: string | null) {
  if (!days) return 'Todos los días';
  const names = weekDays.filter((day) => days.includes(day.value)).map((day) => day.short);
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' y ' + names.at(-1) : names.join('');
}
export type PlanUnit = 'days' | 'months' | 'sessions';
export function planEndDate(start: string, unit: PlanUnit, duration: number): string | null {
  if (unit === 'sessions') return null;
  const value = new Date(start + 'T12:00:00Z');
  if (unit === 'days') value.setUTCDate(value.getUTCDate() + duration);
  else {
    const day = value.getUTCDate();
    value.setUTCDate(1);
    value.setUTCMonth(value.getUTCMonth() + duration);
    const last = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).getUTCDate();
    value.setUTCDate(Math.min(day, last));
  }
  return value.toISOString().slice(0, 10);
}
/**
 * `end_date` (excluida) de un plan ya vendido cuando se corrige su inicio. Los planes por tiempo vuelven a
 * contar su duración; el plazo de las sesiones se eligió al cobrar, así que se mueve los mismos días.
 */
export function movedPlanEnd(
  plan: { unit: PlanUnit; duration: number; start_date: string; end_date: string | null },
  start: string,
): string | null {
  if (plan.unit !== 'sessions') return planEndDate(start, plan.unit, plan.duration);
  if (!plan.end_date) return null;
  const end = new Date(plan.end_date + 'T12:00:00Z');
  end.setUTCDate(end.getUTCDate() + Math.round((Date.parse(start) - Date.parse(plan.start_date)) / 86400000));
  return end.toISOString().slice(0, 10);
}
/** Días que una venta con plan admite anulación, contados desde su fecha. Pasado el plazo se corrige con otro movimiento. */
export const voidWindowDays = 2;
/** El último día en que todavía se puede anular la venta de un plan hecha el día `saleDate`. */
export function voidDeadline(saleDate: string): string {
  const value = new Date(saleDate + 'T12:00:00Z');
  value.setUTCDate(value.getUTCDate() + voidWindowDays);
  return value.toISOString().slice(0, 10);
}
export type PaymentMethod = 'cash' | 'transfer' | 'card';
export type PosProduct = {
  id: string;
  name: string;
  sku: string;
  category: string;
  price_cents: number;
  cost_cents: number | null;
  stock: number;
  track_stock: number;
  active: number;
};
export type PosPlan = {
  id: string;
  name: string;
  unit: PlanUnit;
  duration: number;
  price_cents: number;
  active: number;
  session_period_unit?: 'days' | 'months';
  session_period?: number;
  /** Dígitos de los días en que deja entrar; nulo son todos. */
  access_days?: string | null;
};
export function planDurationLabel(
  plan: Pick<PosPlan, 'unit' | 'duration' | 'session_period_unit' | 'session_period' | 'access_days'>,
) {
  const days = plan.access_days ? ' · ' + accessDaysLabel(plan.access_days) : '';
  if (plan.unit !== 'sessions') return `${plan.duration} ${plan.unit === 'days' ? 'día(s)' : 'mes(es)'}${days}`;
  const count = plan.session_period || 1;
  const period = plan.session_period_unit === 'days' ? (count === 1 ? 'día' : 'días') : (count === 1 ? 'mes' : 'meses');
  return `${plan.duration} sesiones · completar en ${count} ${period}${days}`;
}
export type PosLineInput = {
  kind: 'product' | 'plan';
  id: string;
  quantity: number;
  expected_plan?: { unit: PlanUnit; duration: number; session_period_unit?: 'days' | 'months'; session_period?: number; access_days?: string | null };
};
export type PosCheckout = {
  expected_total_cents?: number;
  request_id: string;
  person_id?: string;
  new_member?: {
    name: string;
    document: string;
    kind: 'member' | 'employee';
    status: 'active';
    email?: string;
    phone?: string;
    department?: string;
    notes?: string;
  };
  start_date?: string;
  /** Último día incluido para completar un plan por sesiones. */
  sessions_until?: string;
  replace_active?: { reason: string };
  payment_method: PaymentMethod;
  lines: PosLineInput[];
};
export type PosSaleLine = {
  id: string;
  sale_id: string;
  kind: 'product' | 'plan';
  item_id: string;
  name: string;
  quantity: number;
  price_cents: number;
  total_cents: number;
  track_stock: number;
  cost_cents: number | null;
  unit: PlanUnit | null;
  duration: number | null;
};
export type PosSale = {
  id: string;
  request_id: string;
  person_id: string | null;
  person_name: string | null;
  actor: string;
  created_at: number;
  local_date: string;
  start_date: string;
  payment_method: PaymentMethod;
  currency: 'BOB';
  total_cents: number;
  status: 'paid' | 'void';
  void_reason: string | null;
  replace_reason: string | null;
  void_at: number | null;
  void_by: string | null;
  method_fixed_from: PaymentMethod | null;
  method_fixed_reason: string | null;
  method_fixed_by: string | null;
  method_fixed_at: number | null;
  void_started: number;
};
export type PosSaleListRow = PosSale & { items: { name: string; quantity: number }[] };
export type PosSaleDetail = PosSale & {
  lines: PosSaleLine[];
  memberships: PosMembership[];
  warnings: string[];
  credential?: { id: string; active: number; phone: string } | null;
};
export type PosMembership = {
  id: string;
  sale_id: string;
  line_id: string;
  person_id: string;
  name: string;
  unit: PlanUnit;
  duration: number;
  price_cents: number;
  start_date: string;
  end_date: string | null;
  sessions_total: number | null;
  sessions_remaining: number | null;
  access_days?: string | null;
  status: 'active' | 'void';
  created_at: number;
};
/** Qué puede comprar un socio ahora: libre, renovación que empieza al vencer el plan actual, o bloqueado. */
export type PlanGate =
  { state: 'free' } | { state: 'renewal'; start_date: string; message: string } | { state: 'blocked'; message: string };
export type MembershipSummary = {
  plan_gate: PlanGate;
  managed: boolean;
  legacy: boolean;
  legacy_expires: string | null;
  valid: boolean;
  valid_until: string | null;
  sessions_remaining: number;
  memberships: PosMembership[];
};
export type PosCatalog = { products: PosProduct[]; plans: PosPlan[] };
export type PosSales = {
  rows: PosSaleListRow[];
  total: number;
  page: number;
  total_cents: number;
  by_method: { payment_method: PaymentMethod; total_cents: number; count: number }[];
};
/** Quién tiene hoy cada plan en curso. Una renovación pagada por adelantado cuenta cuando empieza. */
export type PlanMember = {
  person_id: string;
  name: string;
  document: string;
  start_date: string;
  /** Último día incluido; nulo en paquetes antiguos sin plazo. */
  valid_until: string | null;
  sessions_remaining: number | null;
  access_days: string | null;
};
export type PlanMembersReport = {
  date: string;
  /** Socios distintos: quien conserva dos planes antiguos solapados se cuenta una vez. */
  total: number;
  plans: { id: string; name: string; active: number; access_days: string | null; members: PlanMember[] }[];
};
export type PosReportPeriod = 'day' | 'week' | 'month' | 'year';
export type PosReportTotals = { total_cents: number; count: number };
export type PosReportItem = { item_id: string; name: string; quantity: number; total_cents: number; margin?: ProductMargin };
export type PosReportMethod = { payment_method: PaymentMethod; total_cents: number; count: number };
/** Una fila de la evolución con su desglose: cuánto fue de planes, cuánto de productos y cómo se pagó. */
export type PosReportBucket = {
  bucket: string;
  plans: { quantity: number; total_cents: number };
  products: { quantity: number; total_cents: number };
  by_method: PosReportMethod[];
} & PosReportTotals;
export type PosReport = {
  period: PosReportPeriod;
  from: string;
  to: string;
  summary: PosReportTotals & {
    average_cents: number;
    void_count: number;
    void_cents: number;
    previous: PosReportTotals & { from: string; to: string };
    product_margin?: ProductMargin;
  };
  series: PosReportBucket[];
  plans: PosReportItem[];
  products: PosReportItem[];
  by_method: PosReportMethod[];
  by_cashier: { actor: string; name: string; total_cents: number; count: number }[];
};
