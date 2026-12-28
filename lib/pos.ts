import { z } from 'zod';
import { ApiError, hash, personalQrIdSql, personSchema, type Service } from './service.ts';
import { localParts, nextDate } from './domain.ts';
import {
  planEndDate,
  movedPlanEnd,
  defaultSessionUntil,
  type PosCatalog,
  type PosProduct,
  type PosPlan,
  type PosSaleDetail,
  type PosSales,
  type PaymentMethod,
  type PosReport,
  type PosReportMethod,
  type PosReportPeriod,
  type PlanGate,
  type MembershipSummary,
  type PosMembership,
  type PlanMember,
  type PlanMembersReport,
} from './pos-types.ts';
export { planEndDate } from './pos-types.ts';

const reportLimit: Record<PosReportPeriod, number> = { day: 366, week: 160, month: 120, year: 50 };
const reportUnit: Record<PosReportPeriod, string> = { day: 'día', week: 'semana', month: 'mes', year: 'año' };
/** Claves de cada grupo del rango, incluidos los vacíos: la semana se identifica por su lunes. */
export function reportBuckets(period: PosReportPeriod, from: string, to: string) {
  const keys: string[] = [];
  if (period === 'day') {
    for (let day = from; day <= to && keys.length <= 400; day = nextDate(day, 1)) keys.push(day);
    return keys;
  }
  if (period === 'week') {
    const weekday = (new Date(from + 'T00:00:00Z').getUTCDay() + 6) % 7;
    for (let day = nextDate(from, -weekday); day <= to && keys.length <= 400; day = nextDate(day, 7)) keys.push(day);
    return keys;
  }
  const size = period === 'month' ? 7 : 4;
  let year = Number(from.slice(0, 4)),
    month = Number(from.slice(5, 7));
  for (;;) {
    const key = period === 'month' ? `${year}-${String(month).padStart(2, '0')}` : String(year);
    if (key > to.slice(0, size) || keys.length > 400) return keys;
    keys.push(key);
    if (period === 'year') year++;
    else if (++month > 12) ((month = 1), year++);
  }
}
const text = z.string().trim().min(1).max(120);
const cents = z.number().int().min(0).max(1000000000);
const flag = z.union([z.boolean(), z.number().int().min(0).max(1)]).transform(Number);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v, 'Fecha inválida');
const productSchema = z.object({
  name: text,
  sku: z.string().trim().max(80).optional(),
  category: z.string().trim().max(100).default(''),
  price_cents: cents,
  cost_cents: cents.nullable().optional(),
  stock: z.number().int().min(0).max(1000000000).optional(),
  track_stock: flag.default(1),
  active: flag.default(1),
});
/** Días en cualquier orden; se guardan ordenados y sin repetir, y los siete equivalen a no limitar. */
const accessDays = z
  .string()
  .regex(/^[0-6]{1,7}$/, 'Elige al menos un día de ingreso.')
  .transform((value) => [...new Set(value)].sort().join(''))
  .transform((value) => (value.length === 7 ? null : value))
  .nullable();
const planSchema = z.object({
  name: text,
  price_cents: cents,
  unit: z.enum(['days', 'months', 'sessions']),
  duration: z.number().int().positive().max(3660),
  session_period_unit: z.enum(['days', 'months']).optional(),
  session_period: z.number().int().positive().max(3660).optional(),
  access_days: accessDays.optional(),
  active: flag.default(1),
});
const checkoutSchema = z.object({
  expected_total_cents: z.number().int().min(0).max(100000000000).optional(),
  request_id: z.string().uuid(),
  person_id: text.optional(),
  // El alta con cobro vale tanto para un socio como para alguien del personal.
  new_member: personSchema
    .extend({ kind: z.enum(['member', 'employee']), status: z.literal('active'), expires: z.null().default(null) })
    .optional(),
  start_date: date.optional(),
  sessions_until: date.optional(),
  // Solo el administrador: da de baja el plan en curso del socio para vender uno nuevo.
  replace_active: z.object({ reason: z.string().trim().min(3).max(300) }).optional(),
  payment_method: z.enum(['cash', 'transfer', 'card']),
  lines: z
    .array(
      z.object({
        kind: z.enum(['product', 'plan']),
        id: text,
        quantity: z.number().int().positive().max(1000),
        expected_plan: z
          .object({ unit: z.enum(['days', 'months', 'sessions']), duration: z.number().int().positive().max(3660),
            session_period_unit: z.enum(['days', 'months']).optional(), session_period: z.number().int().positive().max(3660).optional(),
            access_days: accessDays.optional() })
          .optional(),
      }),
    )
    .min(1)
    .max(100),
});
export class PosService {
  service: Service;
  constructor(service: Service) {
    this.service = service;
  }
  async today() {
    const settings = await this.service.one('SELECT timezone FROM settings WHERE id=1');
    return localParts(new Date(), settings!.timezone).date;
  }
  async atomic(statements: Parameters<Service['db']['batch']>[0]) {
    try {
      await this.service.db.batch(statements);
    } catch (error) {
      const message = String(error);
      if (/POS_STOCK|CHECK constraint failed: stock/.test(message))
        throw new ApiError(409, 'Existencias insuficientes.');
      if (message.includes('POS_ACTIVE_PLAN'))
        throw new ApiError(409, 'Este socio ya tiene un plan en curso. Actualiza su ficha e inténtalo de nuevo.');
      if (message.includes('POS_STARTED'))
        throw new ApiError(
          409,
          'El plan ya comenzó o se consumió una sesión. Para anularla igualmente, confirma que quieres anular un plan en uso.',
        );
      if (message.includes('POS_VOID_WINDOW'))
        throw new ApiError(
          409,
          'Una venta con plan solo puede anularse dentro de los 2 días siguientes a su fecha. Registra la devolución como otro movimiento de caja.',
        );
      if (message.includes('POS_METHOD_VOIDED'))
        throw new ApiError(409, 'Una venta anulada ya no cambia de forma de cobro.');
      if (message.includes('POS_METHOD_TRAIL'))
        throw new ApiError(409, 'La forma de cobro solo se corrige dejando el motivo y quién lo hizo.');
      if (message.includes('POS_MEMBER_REQUIRED'))
        throw new ApiError(
          409,
          'Selecciona un socio o alguien del personal, activo y sin dar de baja, para vender un plan.',
        );
      if (message.includes('POS_CATALOG_CHANGED'))
        throw new ApiError(409, 'El catálogo cambió. Revisa la venta e inténtalo de nuevo.');
      if (message.includes('pos_products.sku')) throw new ApiError(409, 'Ya existe un producto con ese código.');
      throw error;
    }
  }
  async catalog(): Promise<PosCatalog> {
    const [products, plans] = await Promise.all([
      this.service.all('SELECT * FROM pos_products ORDER BY name,id'),
      this.service.all('SELECT * FROM pos_plans ORDER BY name,id'),
    ]);
    return { products: products as PosProduct[], plans: plans as PosPlan[] };
  }
  async saveProduct(body: unknown, id?: string): Promise<PosProduct> {
    this.service.require('admin');
    const p = productSchema.parse(body),
      key = id || crypto.randomUUID();
    if (id) await this.service.exists('pos_products', id);
    if (id && p.stock !== undefined) {
      const existing = await this.service.one('SELECT stock FROM pos_products WHERE id=?', id);
      if (existing!.stock !== p.stock)
        throw new ApiError(400, 'Usa un ajuste con motivo para cambiar las existencias.');
    }
    await this.atomic([
      id
        ? this.service.stmt(
            'UPDATE pos_products SET name=?,sku=CASE WHEN ? THEN ? ELSE sku END,category=?,price_cents=?,cost_cents=CASE WHEN ? THEN ? ELSE cost_cents END,track_stock=?,active=? WHERE id=?',
            p.name,
            p.sku !== undefined ? 1 : 0,
            p.sku ?? '',
            p.category,
            p.price_cents,
            p.cost_cents !== undefined ? 1 : 0,
            p.cost_cents ?? null,
            p.track_stock,
            p.active,
            key,
          )
        : this.service.stmt(
            'INSERT INTO pos_products(id,name,sku,category,price_cents,cost_cents,stock,track_stock,active) VALUES(?,?,?,?,?,?,?,?,?)',
            key,
            p.name,
            p.sku ?? '',
            p.category,
            p.price_cents,
            p.cost_cents ?? null,
            p.stock || 0,
            p.track_stock,
            p.active,
          ),
      ...(!id && p.stock
        ? [
            this.service.stmt(
              'INSERT INTO pos_stock_movements(id,product_id,quantity,reason,actor,created_at) VALUES(?,?,?,?,?,?)',
              crypto.randomUUID(),
              key,
              p.stock,
              'Existencia inicial',
              this.service.actor.email,
              Date.now(),
            ),
          ]
        : []),
      this.service.audit(id ? 'pos.product.updated' : 'pos.product.created', key),
    ]);
    return (await this.service.one('SELECT * FROM pos_products WHERE id=?', key)) as PosProduct;
  }
  async adjustStock(id: string, body: unknown): Promise<PosProduct> {
    this.service.require('admin');
    const p = z
      .object({
        quantity: z
          .number()
          .int()
          .min(-1000000000)
          .max(1000000000)
          .refine((v) => v !== 0),
        reason: z.string().trim().min(3).max(300),
      })
      .parse(body);
    await this.service.exists('pos_products', id);
    await this.atomic([
      this.service.stmt('UPDATE pos_products SET stock=stock+? WHERE id=?', p.quantity, id),
      this.service.stmt(
        'INSERT INTO pos_stock_movements(id,product_id,quantity,reason,actor,created_at) VALUES(?,?,?,?,?,?)',
        crypto.randomUUID(),
        id,
        p.quantity,
        p.reason,
        this.service.actor.email,
        Date.now(),
      ),
      this.service.audit('pos.stock.adjusted', id),
    ]);
    return (await this.service.one('SELECT * FROM pos_products WHERE id=?', id)) as PosProduct;
  }
  async savePlan(body: unknown, id?: string): Promise<PosPlan> {
    this.service.require('admin');
    const p = planSchema.parse(body),
      key = id || crypto.randomUUID();
    if (p.unit === 'months' && p.duration > 120) throw new ApiError(400, 'La duración máxima es de 120 meses.');
    if (id) await this.service.exists('pos_plans', id);
    const previous = id ? await this.service.one('SELECT session_period_unit,session_period,access_days FROM pos_plans WHERE id=?', id) : null;
    const periodUnit = p.session_period_unit ?? previous?.session_period_unit ?? 'months';
    const period = p.session_period ?? previous?.session_period ?? 1;
    // Una versión anterior de la interfaz no envía los días: editar el precio no debe borrarlos.
    const days = p.access_days === undefined ? (previous?.access_days ?? null) : p.access_days;
    if (periodUnit === 'months' && period > 120) throw new ApiError(400, 'El plazo máximo es de 120 meses.');
    await this.atomic([
      id
        ? this.service.stmt(
            'UPDATE pos_plans SET name=?,unit=?,duration=?,price_cents=?,active=?,session_period_unit=?,session_period=?,access_days=? WHERE id=?',
            p.name,
            p.unit,
            p.duration,
            p.price_cents,
            p.active,
            periodUnit,
            period,
            days,
            key,
          )
        : this.service.stmt(
            'INSERT INTO pos_plans(id,name,unit,duration,price_cents,active,session_period_unit,session_period,access_days) VALUES(?,?,?,?,?,?,?,?,?)',
            key,
            p.name,
            p.unit,
            p.duration,
            p.price_cents,
            p.active,
            periodUnit,
            period,
            days,
          ),
      this.service.audit(id ? 'pos.plan.updated' : 'pos.plan.created', key),
    ]);
    return (await this.service.one('SELECT * FROM pos_plans WHERE id=?', key)) as PosPlan;
  }
  async checkout(body: unknown): Promise<PosSaleDetail> {
    this.service.require('operator');
    const p = checkoutSchema.parse(body);
    const today = await this.today();
    let start = p.new_member ? today : p.start_date || today;
    if (p.new_member) {
      if (p.person_id || p.start_date || !p.lines.some((line) => line.kind === 'plan'))
        throw new ApiError(400, 'El alta requiere un socio nuevo y un plan que comience hoy.');
    }
    const normalized = {
      expected_total_cents: p.expected_total_cents ?? null,
      person_id: p.person_id || null,
      start_date: p.start_date || null,
      ...(p.sessions_until ? { sessions_until: p.sessions_until } : {}),
      ...(p.replace_active ? { replace_active: p.replace_active.reason } : {}),
      payment_method: p.payment_method,
      lines: p.lines,
      ...(p.new_member ? { new_member: p.new_member } : {}),
    };
    const payloadHash = await hash(JSON.stringify(normalized));
    const retry = async () => {
      const previous = await this.service.one('SELECT * FROM pos_sales WHERE request_id=?', p.request_id);
      if (!previous) return null;
      if (previous.payload_hash !== payloadHash)
        throw new ApiError(409, 'El identificador de solicitud ya se utilizó con otros datos.');
      return this.sale(previous.id);
    };
    const previous = await retry();
    if (previous) return previous;
    const registration = p.new_member ? await this.service.prepareNewMember(p.new_member) : null;
    const personId = registration?.id || p.person_id;
    const person =
      registration?.person || (personId ? await this.service.one('SELECT * FROM people WHERE id=?', personId) : null);
    if (p.person_id && !person) throw new ApiError(404, 'Socio no encontrado.');
    // Los planes se venden a socios y al personal del gimnasio; un visitante entra por invitación.
    if (p.lines.some((l) => l.kind === 'plan')) {
      if (!person || !['member', 'employee'].includes(String(person.kind)) || person.status !== 'active')
        throw new ApiError(400, 'Selecciona un socio o alguien del personal, activo, para vender un plan.');
      // Una ficha recién registrada nunca está de baja; solo hay que mirar las que vienen de la base.
      if ('deleted_at' in person && person.deleted_at)
        throw new ApiError(409, 'Esta ficha está dada de baja. Restáurala antes de venderle un plan.');
      if (person.kind === 'member' && !/^[1-9]\d{8,14}$/.test(String(person.phone || '')))
        throw new ApiError(400, 'Registra el WhatsApp del socio antes de cobrar su plan.');
    }
    const planLines = p.lines.filter((line) => line.kind === 'plan');
    if (planLines.length > 1 || planLines.some((line) => line.quantity > 1))
      throw new ApiError(400, 'Un socio solo puede tener un plan: vende uno a la vez.');
    let replacing = false;
    if (planLines.length && !registration) {
      const gate = await this.planGate(personId!, today);
      if (p.replace_active) {
        this.service.require('admin');
        replacing = gate.state !== 'free';
      } else if (gate.state === 'blocked') throw new ApiError(409, gate.message);
      else if (gate.state === 'renewal' && start < gate.start_date) start = gate.start_date;
    }
    const items = await Promise.all(
      p.lines.map(async (line) => {
        const item = await this.service.one(
          `SELECT * FROM ${line.kind === 'product' ? 'pos_products' : 'pos_plans'} WHERE id=?`,
          line.id,
        );
        if (!item || !item.active) throw new ApiError(409, 'El producto o plan ya no está disponible.');
        if (line.kind === 'plan' && item.unit === 'sessions' && p.sessions_until && p.sessions_until < start)
          throw new ApiError(400, 'Indica la fecha límite para completar las sesiones, igual o posterior al inicio del plan.');
        if (
          line.kind === 'plan' &&
          line.expected_plan &&
          (item.unit !== line.expected_plan.unit || item.duration !== line.expected_plan.duration ||
            line.expected_plan.session_period_unit !== undefined && item.session_period_unit !== line.expected_plan.session_period_unit ||
            line.expected_plan.session_period !== undefined && item.session_period !== line.expected_plan.session_period ||
            line.expected_plan.access_days !== undefined && (item.access_days ?? null) !== line.expected_plan.access_days)
        )
          throw new ApiError(409, 'El plan cambió. Actualiza el catálogo y revisa la vigencia y los días antes de confirmar.');
        return { ...line, item, lineId: crypto.randomUUID() };
      }),
    );
    const total = items.reduce((sum, line) => sum + line.item.price_cents * line.quantity, 0);
    if (p.expected_total_cents !== undefined && total !== p.expected_total_cents)
      throw new ApiError(409, 'El precio cambió. Actualiza el catálogo y revisa el total antes de confirmar.');
    if (!Number.isSafeInteger(total) || total > 100000000000)
      throw new ApiError(400, 'El importe de venta es demasiado alto.');
    const qr = planLines.length ? await this.service.preparePersonalQr(personId!) : null;
    const id = crypto.randomUUID(),
      now = Date.now();
    const statements = [
      ...(registration?.statements || []),
      ...(qr?.statements || []),
      this.service.stmt(
        `INSERT INTO pos_sales(id,request_id,payload_hash,person_id,person_name,actor,created_at,local_date,start_date,payment_method,total_cents,replace_reason,credential_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?=1 THEN (${personalQrIdSql}) END)`,
        id,
        p.request_id,
        payloadHash,
        personId || null,
        person?.name || null,
        this.service.actor.email,
        now,
        today,
        start,
        p.payment_method,
        total,
        replacing ? p.replace_active!.reason : null,
        qr ? 1 : 0,
        personId || null,
      ),
      ...(replacing
        ? [
            this.service.stmt(
              `UPDATE pos_memberships SET status='void' WHERE person_id=? AND status='active'
               AND ((unit<>'sessions' AND end_date>?) OR (unit='sessions' AND sessions_remaining>0))`,
              personId,
              today,
            ),
            this.service.audit('pos.plan.replaced', id),
          ]
        : []),
    ];
    for (const line of items) {
      const item = line.item;
      statements.push(
        this.service.stmt(
          `INSERT INTO pos_sale_lines(id,sale_id,kind,item_id,name,quantity,price_cents,total_cents,track_stock,unit,duration,cost_cents)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='product' THEN (SELECT cost_cents FROM pos_products WHERE id=?) END)`,
          line.lineId,
          id,
          line.kind,
          line.id,
          item.name,
          line.quantity,
          item.price_cents,
          item.price_cents * line.quantity,
          line.kind === 'product' ? item.track_stock : 0,
          item.unit || null,
          item.duration || null,
          line.kind,
          line.id,
        ),
      );
      if (line.kind === 'plan')
        for (let n = 0; n < line.quantity; n++)
          statements.push(
            this.service.stmt(
              'INSERT INTO pos_memberships(id,sale_id,line_id,person_id,name,unit,duration,price_cents,start_date,end_date,sessions_total,sessions_remaining,access_days,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
              crypto.randomUUID(),
              id,
              line.lineId,
              personId,
              item.name,
              item.unit,
              item.duration,
              item.price_cents,
              start,
              item.unit === 'sessions' ? nextDate(p.sessions_until || defaultSessionUntil(start, item), 1) : planEndDate(start, item.unit, item.duration),
              item.unit === 'sessions' ? item.duration : null,
              item.unit === 'sessions' ? item.duration : null,
              item.access_days ?? null,
              now,
            ),
          );
    }
    statements.push(this.service.audit('pos.sale.created', id));
    try {
      await this.atomic(statements);
    } catch (error) {
      const repeated = await retry();
      if (repeated) return repeated;
      throw error;
    }
    return this.sale(id);
  }
  async sale(id: string): Promise<PosSaleDetail> {
    const sale = await this.service.one('SELECT * FROM pos_sales WHERE id=?', id);
    if (!sale) throw new ApiError(404, 'Venta no encontrada.');
    const lines = await this.service.all('SELECT * FROM pos_sale_lines WHERE sale_id=? ORDER BY rowid', id);
    const memberships = await this.service.all('SELECT * FROM pos_memberships WHERE sale_id=? ORDER BY rowid', id);
    const warnings: string[] = [];
    for (const m of memberships.filter((m) => m.unit !== 'sessions' && m.status === 'active')) {
      const overlaps = await this.service.one(
        "SELECT id FROM pos_memberships WHERE person_id=? AND id<>? AND status='active' AND unit<>'sessions' AND start_date<? AND end_date>? LIMIT 1",
        m.person_id,
        m.id,
        m.end_date,
        m.start_date,
      );
      if (overlaps) {
        warnings.push('Hay planes temporales que se solapan para este socio.');
        break;
      }
    }
    const credential = sale.credential_id
      ? await this.service.one(
          'SELECT c.id,c.active,p.phone FROM credentials c JOIN people p ON p.id=c.person_id WHERE c.id=?',
          sale.credential_id,
        )
      : null;
    return { ...sale, lines, memberships, warnings, credential } as PosSaleDetail;
  }
  async sales(params: URLSearchParams): Promise<PosSales> {
    const conditions: string[] = [],
      args: unknown[] = [];
    for (const [key, column] of [
      ['from', 'local_date>=?'],
      ['to', 'local_date<=?'],
      ['person', 'person_id=?'],
      ['payment_method', 'payment_method=?'],
      ['status', 'status=?'],
    ] as const) {
      const value = params.get(key);
      if (!value) continue;
      if (key === 'from' || key === 'to') date.parse(value);
      if (key === 'payment_method') z.enum(['cash', 'transfer', 'card']).parse(value);
      if (key === 'status') z.enum(['paid', 'void']).parse(value);
      conditions.push(column);
      args.push(value);
    }
    if (params.get('from') && params.get('to') && params.get('from')! > params.get('to')!)
      throw new ApiError(400, 'La fecha inicial debe ser anterior a la final.');
    const q = params.get('q')?.trim().slice(0, 120);
    if (q) {
      conditions.push('(person_name LIKE ? OR id LIKE ?)');
      args.push('%' + q + '%', '%' + q + '%');
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const page = Math.max(1, Math.min(100000, Math.floor(Number(params.get('page')) || 1)));
    const [rows, count, by_method] = await Promise.all([
      this.service.all(
        `SELECT * FROM pos_sales ${where} ORDER BY created_at DESC,rowid DESC LIMIT 50 OFFSET ?`,
        ...args,
        (page - 1) * 50,
      ),
      this.service.one(
        `SELECT COUNT(*) total,COALESCE(SUM(CASE WHEN status='paid' THEN total_cents ELSE 0 END),0) total_cents FROM pos_sales ${where}`,
        ...args,
      ),
      this.service.all(
        `SELECT payment_method,SUM(total_cents) total_cents,COUNT(*) count FROM pos_sales ${where}${where ? ' AND' : ' WHERE'} status='paid' GROUP BY payment_method`,
        ...args,
      ),
    ]);
    // Una sola consulta para el detalle de las ventas de la página.
    const lines = rows.length
      ? await this.service.all(
          `SELECT sale_id,name,quantity FROM pos_sale_lines WHERE sale_id IN (${rows.map(() => '?').join(',')}) ORDER BY rowid`,
          ...rows.map((row) => row.id),
        )
      : [];
    for (const row of rows)
      row.items = lines.filter((line) => line.sale_id === row.id).map(({ name, quantity }) => ({ name, quantity }));
    return { rows, total: count!.total, page, total_cents: count!.total_cents, by_method } as PosSales;
  }
  /** Ingresos pagados del rango agrupados por día, semana (lunes), mes o año, con rankings y desgloses. */
  async report(params: URLSearchParams): Promise<PosReport> {
    this.service.require('admin');
    const period = z.enum(['day', 'week', 'month', 'year']).parse(params.get('period') || 'day') as PosReportPeriod;
    const from = date.parse(params.get('from')),
      to = date.parse(params.get('to'));
    if (from > to) throw new ApiError(400, 'La fecha inicial debe ser anterior a la final.');
    const keys = reportBuckets(period, from, to);
    if (keys.length > reportLimit[period])
      throw new ApiError(400, 'El rango es demasiado largo para agrupar por ' + reportUnit[period] + '. Acórtalo.');
    const bucket = {
      day: 's.local_date',
      week: "date(s.local_date,'weekday 0','-6 days')",
      month: 'substr(s.local_date,1,7)',
      year: 'substr(s.local_date,1,4)',
    }[period];
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    const previous = { from: nextDate(from, -days), to: nextDate(from, -1) };
    const paid = "s.status='paid' AND s.local_date BETWEEN ? AND ?";
    const marginFields = `COALESCE(SUM(l.quantity),0) quantity,COALESCE(SUM(l.total_cents),0) revenue_cents,
      COALESCE(SUM(l.cost_cents*l.quantity),0) cost_cents,
      COALESCE(SUM(CASE WHEN l.cost_cents IS NOT NULL THEN l.total_cents-l.cost_cents*l.quantity ELSE 0 END),0) profit_cents,
      COALESCE(SUM(CASE WHEN l.cost_cents IS NULL THEN l.quantity ELSE 0 END),0) missing_cost_quantity`;
    const item = (kind: 'plan' | 'product') =>
      this.service.all(
        `SELECT l.item_id,MAX(l.name) name,SUM(l.total_cents) total_cents,${kind === 'product' ? marginFields : 'SUM(l.quantity) quantity'}
         FROM pos_sale_lines l JOIN pos_sales s ON s.id=l.sale_id
         WHERE ${paid} AND l.kind=? GROUP BY l.item_id ORDER BY total_cents DESC,quantity DESC,name LIMIT 20`,
        from,
        to,
        kind,
      );
    const [
      totals,
      voided,
      before,
      rows,
      lineRows,
      methodRows,
      plans,
      products,
      by_method,
      by_cashier,
      productMargin,
    ] = await Promise.all([
      this.service.one(
        `SELECT COUNT(*) count,COALESCE(SUM(total_cents),0) total_cents FROM pos_sales s WHERE ${paid}`,
        from,
        to,
      ),
      this.service.one(
        `SELECT COUNT(*) count,COALESCE(SUM(total_cents),0) total_cents FROM pos_sales s WHERE s.status='void' AND s.local_date BETWEEN ? AND ?`,
        from,
        to,
      ),
      this.service.one(
        `SELECT COUNT(*) count,COALESCE(SUM(total_cents),0) total_cents FROM pos_sales s WHERE ${paid}`,
        previous.from,
        previous.to,
      ),
      this.service.all(
        `SELECT ${bucket} bucket,COUNT(*) count,SUM(total_cents) total_cents FROM pos_sales s WHERE ${paid} GROUP BY bucket`,
        from,
        to,
      ),
      // El desglose de cada grupo: cuánto vino de planes y cuánto de productos.
      this.service.all(
        `SELECT ${bucket} bucket,l.kind kind,SUM(l.quantity) quantity,SUM(l.total_cents) total_cents
         FROM pos_sale_lines l JOIN pos_sales s ON s.id=l.sale_id WHERE ${paid} GROUP BY bucket,l.kind`,
        from,
        to,
      ),
      // Y con qué se pagó en cada grupo.
      this.service.all(
        `SELECT ${bucket} bucket,s.payment_method,SUM(s.total_cents) total_cents,COUNT(*) count
         FROM pos_sales s WHERE ${paid} GROUP BY bucket,s.payment_method ORDER BY total_cents DESC`,
        from,
        to,
      ),
      item('plan'),
      item('product'),
      this.service.all(
        `SELECT payment_method,SUM(total_cents) total_cents,COUNT(*) count FROM pos_sales s WHERE ${paid} GROUP BY payment_method ORDER BY total_cents DESC`,
        from,
        to,
      ),
      this.service.all(
        `SELECT s.actor,COALESCE(m.name,s.actor) name,SUM(s.total_cents) total_cents,COUNT(*) count
         FROM pos_sales s LEFT JOIN members m ON m.email=s.actor WHERE ${paid} GROUP BY s.actor ORDER BY total_cents DESC`,
        from,
        to,
      ),
      this.service.one(
        `SELECT ${marginFields} FROM pos_sale_lines l JOIN pos_sales s ON s.id=l.sale_id WHERE ${paid} AND l.kind='product'`,
        from,
        to,
      ),
    ]);
    const found = new Map(rows.map((row) => [String(row.bucket), row]));
    const lineTotals = new Map<string, { quantity: number; total_cents: number }>();
    for (const row of lineRows)
      lineTotals.set(`${row.bucket}:${row.kind}`, {
        quantity: Number(row.quantity ?? 0),
        total_cents: Number(row.total_cents ?? 0),
      });
    const methodsByBucket = new Map<string, PosReportMethod[]>();
    for (const row of methodRows)
      methodsByBucket.set(String(row.bucket), [
        ...(methodsByBucket.get(String(row.bucket)) || []),
        {
          payment_method: row.payment_method as PaymentMethod,
          total_cents: Number(row.total_cents ?? 0),
          count: Number(row.count ?? 0),
        },
      ]);
    const empty = { quantity: 0, total_cents: 0 };
    return {
      period,
      from,
      to,
      summary: {
        count: totals!.count,
        total_cents: totals!.total_cents,
        average_cents: totals!.count ? Math.round(totals!.total_cents / totals!.count) : 0,
        void_count: voided!.count,
        void_cents: voided!.total_cents,
        previous: { ...previous, count: before!.count, total_cents: before!.total_cents },
        product_margin: productMargin,
      },
      series: keys.map((key) => ({
        bucket: key,
        count: Number(found.get(key)?.count ?? 0),
        total_cents: Number(found.get(key)?.total_cents ?? 0),
        plans: lineTotals.get(key + ':plan') || empty,
        products: lineTotals.get(key + ':product') || empty,
        by_method: methodsByBucket.get(key) || [],
      })),
      plans,
      products: products.map((row) => ({ item_id: row.item_id, name: row.name, quantity: row.quantity, total_cents: row.total_cents,
        margin: { quantity: row.quantity, revenue_cents: row.revenue_cents, cost_cents: row.cost_cents, profit_cents: row.profit_cents, missing_cost_quantity: row.missing_cost_quantity } })),
      by_method,
      by_cashier,
    } as PosReport;
  }
  /** Socios con cada plan en curso hoy, con la misma regla de vigencia que abre la puerta. */
  async planMembers(): Promise<PlanMembersReport> {
    this.service.require('admin');
    const today = await this.today();
    const [plans, rows] = await Promise.all([
      this.service.all('SELECT id,name,active,access_days FROM pos_plans'),
      this.service.all(
        `SELECT l.item_id plan_id,m.name plan_name,p.id person_id,p.name,p.document,m.start_date,
           date(m.end_date,'-1 day') valid_until,m.sessions_remaining,m.access_days
         FROM pos_memberships m JOIN people p ON p.id=m.person_id JOIN pos_sale_lines l ON l.id=m.line_id
         WHERE p.kind='member' AND p.status='active' AND p.deleted_at IS NULL
           AND m.status='active' AND m.start_date<=? AND (m.end_date IS NULL OR m.end_date>?)
           AND (m.unit<>'sessions' OR m.sessions_remaining>0)
         ORDER BY p.name,p.id`,
        today,
        today,
      ),
    ]);
    const groups = new Map<string, PlanMembersReport['plans'][number]>();
    for (const plan of plans)
      groups.set(String(plan.id), {
        id: String(plan.id),
        name: String(plan.name),
        active: Number(plan.active),
        access_days: (plan.access_days as string | null) ?? null,
        members: [],
      });
    for (const { plan_id, plan_name, ...member } of rows) {
      const id = String(plan_id);
      if (!groups.has(id)) groups.set(id, { id, name: String(plan_name), active: 0, access_days: null, members: [] });
      groups.get(id)!.members.push(member as PlanMember);
    }
    return {
      date: today,
      total: new Set(rows.map((row) => row.person_id)).size,
      // Un plan retirado solo interesa mientras alguien lo siga usando.
      plans: [...groups.values()]
        .filter((plan) => plan.active || plan.members.length)
        .sort((a, b) => b.members.length - a.members.length || a.name.localeCompare(b.name, 'es')),
    };
  }
  /**
   * `void_started` es la confirmación de que se anula un plan que el socio ya empezó a usar: sin
   * ella la base lo impide. No borra las entradas que ya registró, que son historia; el plan pasa
   * a anulado y deja de abrir la puerta. El plazo de dos días sigue valiendo para todos.
   */
  async voidSale(id: string, body: unknown): Promise<PosSaleDetail> {
    this.service.require('admin');
    const p = z
      .object({ reason: z.string().trim().min(3).max(300), void_started: z.boolean().optional() })
      .parse(body);
    await this.service.exists('pos_sales', id);
    const now = Date.now(),
      today = await this.today();
    await this.atomic([
      this.service.stmt(
        `UPDATE pos_sales SET status='void',void_reason=?,void_by=?,void_at=?,void_local_date=?,void_started=?
         WHERE id=? AND status='paid'`,
        p.reason,
        this.service.actor.email,
        now,
        today,
        p.void_started ? 1 : 0,
        id,
      ),
      this.service.stmt(
        "INSERT INTO audit(actor,action,entity_id,occurred_at) SELECT ?,'pos.sale.voided',?,? WHERE changes()>0",
        this.service.actor.email,
        id,
        now,
      ),
    ]);
    return this.sale(id);
  }
  /**
   * Corrige la forma de cobro de una venta pagada: el importe y las sesiones no se tocan, la venta
   * solo cambia de columna en el arqueo y queda el rastro de quién lo corrigió y por qué.
   *
   * No hay plazo ni condición sobre el plan, a diferencia de anular: marcar QR cuando se cobró en
   * efectivo es un error de registro, no una devolución, y se nota justamente al cuadrar la caja,
   * cuando el socio ya entró y la venta ya no se puede anular.
   */
  async fixSaleMethod(id: string, body: unknown): Promise<PosSaleDetail> {
    this.service.require('admin');
    const p = z
      .object({ payment_method: z.enum(['cash', 'transfer', 'card']), reason: z.string().trim().min(3).max(300) })
      .parse(body);
    const sale = await this.service.one('SELECT status,payment_method FROM pos_sales WHERE id=?', id);
    if (!sale) throw new ApiError(404, 'Venta no encontrada.');
    if (sale.status !== 'paid') throw new ApiError(409, 'Una venta anulada ya no cambia de forma de cobro.');
    if (sale.payment_method === p.payment_method)
      throw new ApiError(409, 'La venta ya está registrada con esa forma de cobro.');
    const now = Date.now();
    await this.atomic([
      // SQLite evalúa la derecha de cada asignación sobre la fila original, así que
      // `method_fixed_from` guarda el método anterior aunque se asigne en el mismo UPDATE.
      this.service.stmt(
        `UPDATE pos_sales SET payment_method=?,method_fixed_from=payment_method,method_fixed_reason=?,
         method_fixed_by=?,method_fixed_at=? WHERE id=? AND status='paid'`,
        p.payment_method,
        p.reason,
        this.service.actor.email,
        now,
        id,
      ),
      this.service.stmt(
        "INSERT INTO audit(actor,action,entity_id,occurred_at) SELECT ?,'pos.sale.method_fixed',?,? WHERE changes()>0",
        this.service.actor.email,
        id,
        now,
      ),
    ]);
    return this.sale(id);
  }
  /**
   * Corrige desde cuándo cuenta un plan ya vendido: el socio empezó antes y se anotó tarde, o al revés.
   * El cobro no se toca, sigue en el día en que entró a caja, y `pos_sales.start_date` conserva el inicio
   * con el que se vendió. `expected_start` evita pisar una corrección hecha desde otro equipo.
   */
  async fixMembershipStart(id: string, body: unknown): Promise<MembershipSummary> {
    this.service.require('admin');
    const p = z.object({ start_date: date, expected_start: date, sessions_until: date.optional() }).parse(body);
    const plan = (await this.service.one(
      `SELECT m.*,s.local_date sold_on FROM pos_memberships m JOIN pos_sales s ON s.id=m.sale_id WHERE m.id=?`,
      id,
    )) as (PosMembership & { sold_on: string }) | null;
    if (!plan) throw new ApiError(404, 'Plan no encontrado.');
    if (plan.status !== 'active') throw new ApiError(409, 'Un plan anulado ya no cambia de fecha.');
    const stale = 'La fecha de este plan cambió en otro equipo. Actualiza la ficha y revísala.';
    if (plan.start_date !== p.expected_start) throw new ApiError(409, stale);
    // Un año mal tecleado dejaría al socio sin acceso o con un plan que no termina nunca.
    if (Math.abs(Date.parse(p.start_date) - Date.parse(plan.sold_on)) > 366 * 86400000)
      throw new ApiError(400, 'El inicio debe estar a menos de un año del día del cobro. Revisa el año.');
    if (p.sessions_until && p.sessions_until < p.start_date)
      throw new ApiError(400, 'La fecha límite de las sesiones debe ser igual o posterior al inicio del plan.');
    const end = plan.unit === 'sessions' && p.sessions_until ? nextDate(p.sessions_until, 1) : movedPlanEnd(plan, p.start_date);
    if (p.start_date === plan.start_date && end === plan.end_date)
      throw new ApiError(409, 'El plan ya tiene esa fecha.');
    const used = await this.service.one(
      'SELECT MIN(e.local_date) first FROM pos_membership_uses u JOIN events e ON e.id=u.event_id WHERE u.membership_id=?',
      id,
    );
    if (used?.first && p.start_date > plan.start_date && String(used.first) < p.start_date)
      throw new ApiError(409, `El socio ya entró con este plan el ${used.first}. El inicio no puede ser posterior.`);
    // Unas sesiones agotadas ya no ocupan el calendario, igual que al vender.
    const spent = plan.unit === 'sessions' && !plan.sessions_remaining;
    const overlapSql = `SELECT 1 FROM pos_memberships o WHERE o.person_id=? AND o.id<>? AND o.status='active'
      AND (o.unit<>'sessions' OR o.sessions_remaining>0) AND o.start_date<? AND COALESCE(o.end_date,'9999-12-31')>?`;
    const overlapArgs = [plan.person_id, id, end || '9999-12-31', p.start_date];
    if (!spent) {
      const other = await this.service.one(
        overlapSql.replace('SELECT 1', 'SELECT o.name,o.start_date,o.end_date') + ' ORDER BY o.start_date LIMIT 1',
        ...overlapArgs,
      );
      if (other)
        throw new ApiError(
          409,
          `Con esa fecha se cruza con «${other.name}», que va del ${other.start_date}${other.end_date ? ` al ${nextDate(String(other.end_date), -1)}` : ' en adelante'}. Corrige primero ese plan o elige otra fecha.`,
        );
    }
    await this.atomic([
      this.service.stmt(
        `UPDATE pos_memberships SET start_date=?,end_date=? WHERE id=? AND status='active' AND start_date=? AND end_date IS ?
         ${spent ? '' : `AND NOT EXISTS(${overlapSql})`}`,
        p.start_date,
        end,
        id,
        plan.start_date,
        plan.end_date,
        ...(spent ? [] : overlapArgs),
      ),
      this.service.stmt(
        "INSERT INTO audit(actor,action,entity_id,occurred_at) SELECT ?,'pos.plan.start_fixed',?,? WHERE changes()>0",
        this.service.actor.email,
        id,
        Date.now(),
      ),
    ]);
    const saved = await this.service.one('SELECT start_date,end_date FROM pos_memberships WHERE id=?', id);
    if (saved?.start_date !== p.start_date || saved?.end_date !== end) throw new ApiError(409, stale);
    return this.memberships(plan.person_id);
  }
  /**
   * Un socio solo puede tener un plan en curso. Si el actual vence, el siguiente puede comprarse por
   * adelantado y empieza el día en que termina; con sesiones disponibles o una renovación ya comprada, no.
   */
  async planGate(personId: string, today: string): Promise<PlanGate> {
    const rows = (await this.service.all(
      `SELECT name,unit,start_date,end_date,sessions_remaining FROM pos_memberships
       WHERE person_id=? AND status='active' AND ((unit<>'sessions' AND end_date>?) OR (unit='sessions' AND sessions_remaining>0 AND (end_date IS NULL OR end_date>?)))
       ORDER BY start_date,created_at,rowid`,
      personId,
      today,
      today,
    )) as {
      name: string;
      unit: string;
      start_date: string;
      end_date: string | null;
      sessions_remaining: number | null;
    }[];
    if (!rows.length) {
      const legacy = await this.service.one(
        `SELECT p.expires FROM people p WHERE p.id=? AND p.legacy_access=1 AND p.expires>=?
         AND NOT EXISTS(SELECT 1 FROM pos_memberships m WHERE m.person_id=p.id AND m.start_date<=?)`,
        personId,
        today,
        today,
      );
      if (legacy?.expires)
        return {
          state: 'renewal',
          start_date: nextDate(String(legacy.expires), 1),
          message: `Su acceso actual sigue vigente hasta el ${legacy.expires}. El pago anticipado comenzará el ${nextDate(String(legacy.expires), 1)}, sin perder los días restantes.`,
        };
      return { state: 'free' };
    }
    const sessions = rows.find((row) => row.unit === 'sessions');
    if (sessions)
      return {
        state: 'blocked',
        message: `Ya tiene «${sessions.name}» con ${sessions.sessions_remaining} sesión(es) disponibles${sessions.end_date ? ` hasta el ${nextDate(sessions.end_date, -1)}` : ''}. Podrá comprar otro plan cuando las agote o venza el plazo.`,
      };
    const queued = rows.find((row) => row.start_date > today);
    if (queued)
      return {
        state: 'blocked',
        message: `Ya tiene «${queued.name}» por comenzar el ${queued.start_date}. Podrá comprar otro plan cuando termine.`,
      };
    // Con membresías antiguas solapadas manda la que termina más tarde: el nuevo plan empieza después de todas.
    const current = rows.reduce((last, row) => (row.end_date! > last.end_date! ? row : last));
    return {
      state: 'renewal',
      start_date: current.end_date!,
      message: `Mantiene «${current.name}» hasta el ${nextDate(current.end_date!, -1)}. El pago anticipado comenzará el ${current.end_date}, sin perder los días restantes.`,
    };
  }
  async memberships(id: string): Promise<MembershipSummary> {
    const person = await this.service.one('SELECT * FROM people WHERE id=?', id);
    if (!person) throw new ApiError(404, 'Persona no encontrada.');
    const today = await this.today();
    const memberships = (await this.service.all(
      'SELECT * FROM pos_memberships WHERE person_id=? ORDER BY created_at DESC,rowid DESC',
      id,
    )) as PosMembership[];
    const active = memberships.filter((m) => m.status === 'active' && m.start_date <= today && (!m.end_date || m.end_date > today));
    const temporal = active.filter((m) => m.end_date && (m.unit !== 'sessions' || (m.sessions_remaining || 0) > 0));
    const sessions = active.reduce((sum, m) => sum + (m.sessions_remaining || 0), 0);
    const legacyValid = person.legacy_access === 1 && person.expires && person.expires >= today && !memberships.some((m) => m.start_date <= today);
    const managed = (person.legacy_access !== 1 || memberships.length > 0) && !legacyValid;
    return {
      plan_gate: await this.planGate(id, today),
      managed,
      legacy: !managed,
      legacy_expires: person.expires,
      valid:
        person.status === 'active' &&
        (managed ? temporal.length > 0 || sessions > 0 : !person.expires || person.expires >= today),
      valid_until:
        temporal
          .map((m) => nextDate(m.end_date!, -1))
          .sort()
          .at(-1) || null,
      sessions_remaining: sessions,
      memberships,
    };
  }
}
