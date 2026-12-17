import { useCallback, useEffect, useRef, useState } from 'react';
import { api, HttpError, NetworkError } from './api';
import { newRequestId } from './browser';
import { Empty, Field, Form, Modal, Skeleton } from './ui';
import PhoneField from './PhoneField';
import { whatsappDigits } from '../lib/phone-codes';
import type {
  BillingAccount,
  BillingCharge,
  BillingPayment,
  BillingPaymentInput,
  BillingPlan,
} from '../server/platform-billing';
import './styles/platform-billing.css';

const money = (cents: number) =>
  new Intl.NumberFormat('es-BO', { style: 'currency', currency: 'BOB' }).format(cents / 100);
const localDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(Date.now());
const states: Record<string, string> = {
  pending: 'Pendiente',
  partial: 'Pago parcial',
  paid: 'Pagado',
  overdue: 'Vencido',
  no_charge: 'Sin cargo este mes',
};
const methods: Record<string, string> = { cash: 'Efectivo', transfer: 'Transferencia / QR', card: 'Tarjeta' };
const plans: Record<BillingPlan, string> = {
  monthly: 'Plan mensual',
  annual: 'Plan anual',
  one_time: 'Pago único',
};
/** Cómo se lee el importe de cada plan junto a la cifra. */
const planPeriods: Record<BillingPlan, string> = {
  monthly: 'al mes',
  annual: 'al año',
  one_time: 'una sola vez',
};
/** Una fecha larga se lee de un vistazo; el año solo estorba cuando es el corriente. */
const longDate = (value: number | string) =>
  new Date(typeof value === 'number' ? value : value + 'T12:00:00').toLocaleDateString('es-BO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
const monthName = (value: string) =>
  new Date(value + '-01T12:00:00').toLocaleDateString('es-BO', { month: 'long', year: 'numeric' });
/** Enlace de WhatsApp con el recordatorio ya escrito, o null si ese número no abre chat. */
function reminderLink(phone: string, gymName: string, dueOn: string | null, balanceCents: number) {
  const digits = whatsappDigits(phone);
  if (!digits) return null;
  const text =
    `Hola ${gymName}, te escribimos de GymPASS. ` +
    (balanceCents > 0 ? `Tienes un saldo pendiente de ${money(balanceCents)}` : 'Tu cuenta está al día') +
    (dueOn ? ` y tu próximo cobro vence el ${longDate(dueOn)}.` : '.');
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
function cents(value: FormDataEntryValue | null) {
  const normalized = String(value ?? '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) throw Error('Introduce un importe válido con hasta dos decimales.');
  const [whole, decimal = ''] = normalized.split('.');
  const amount = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('El importe debe ser positivo.');
  return amount;
}

/** Cifra con su etiqueta encima: lo primero que se mira al abrir una cuenta. */
function Tile({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: 'deuda' | 'ok';
}) {
  return (
    <div className={'billing-tile' + (tone ? ' ' + tone : '')}>
      <p className="billing-tile-label">{label}</p>
      <p className="billing-tile-value">{value}</p>
      {note && <p className="billing-tile-note">{note}</p>}
    </div>
  );
}

/** Estado de un cargo con el color de su significado: pagado, parcial, pendiente o vencido. */
function StatusPill({ status }: { status: string }) {
  return <span className={'badge billing-pill billing-pill-' + status}>{states[status] ?? status}</span>;
}

/** Las cifras de un cargo o de un gimnasio, en pares etiqueta/valor que se reparten solos. */
function Figures({ items }: { items: [string, string][] }) {
  return (
    <dl className="billing-figures">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Una celda de CSV: comillas dobladas y el campo entero entrecomillado si lleva separadores. */
function csvCell(value: string | number) {
  const text = String(value ?? '');
  return /[";\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
/** Descarga un archivo hecho en el navegador, sin pasar por el servidor. */
function downloadText(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob(['\ufeff' + content], { type: type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
/**
 * Imprime el comprobante en un marco aparte. Abrir una ventana la bloquea el navegador cuando
 * no viene de un clic directo, y un modal se llevaría por delante el resto de la página.
 */
function printReceipt(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.append(frame);
  const target = frame.contentWindow;
  if (!target) {
    frame.remove();
    throw Error('Este navegador no pudo preparar el comprobante.');
  }
  target.document.open();
  target.document.write(html);
  target.document.close();
  const clean = () => setTimeout(() => frame.remove(), 1000);
  target.addEventListener('afterprint', clean);
  setTimeout(() => {
    target.focus();
    target.print();
    // Si el navegador no avisa de que terminó, el marco se va igual.
    setTimeout(clean, 60000);
  }, 120);
}
function receiptHtml(entry: BillingPayment, gymName: string, month: string | undefined) {
  const escape = (value: string) =>
    value.replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] ?? character);
  const rows: [string, string][] = [
    ['Comprobante', entry.receipt || 'sin número'],
    ['Gimnasio', gymName],
    ['Concepto', 'Mensualidad GymPASS' + (month ? ' · ' + month : '')],
    ['Fecha de pago', longDate(entry.paid_on)],
    ['Método', methods[entry.method] ?? entry.method],
    ...((entry.reference ? [['Referencia', entry.reference]] : []) as [string, string][]),
    ['Recibido por', entry.actor_name],
  ];
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Comprobante ${escape(
    entry.receipt || '',
  )}</title><style>
    body{font:14px system-ui,'Segoe UI',sans-serif;color:#1b2733;margin:32px;}
    h1{font-size:20px;margin:0 0 4px;}
    .marca{color:#636b2f;font-weight:700;letter-spacing:.04em;}
    table{border-collapse:collapse;margin:20px 0;width:100%;max-width:520px;}
    th{text-align:left;padding:7px 12px 7px 0;color:#566473;font-weight:600;vertical-align:top;}
    td{padding:7px 0;}
    .total{margin:16px 0;font-size:26px;font-weight:700;}
    footer{margin-top:28px;color:#566473;font-size:12px;max-width:520px;}
  </style></head><body>
    <p class="marca">GymPASS</p>
    <h1>Comprobante de pago</h1>
    <p class="total">${escape(money(entry.amount_cents))}</p>
    <table><tbody>${rows
      .map(([label, value]) => `<tr><th>${escape(label)}</th><td>${escape(value)}</td></tr>`)
      .join('')}</tbody></table>
    <footer>Documento generado por GymPASS el ${escape(
      new Date().toLocaleString('es-BO'),
    )}. Conserva este comprobante como respaldo del pago de la mensualidad del servicio.</footer>
  </body></html>`;
}

function recoverPayment(storageKey: string): BillingPaymentInput | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (
      !stored ||
      typeof stored.request_id !== 'string' ||
      typeof stored.charge_id !== 'string' ||
      !Number.isSafeInteger(stored.amount_cents) ||
      stored.amount_cents <= 0 ||
      typeof stored.paid_on !== 'string' ||
      !['cash', 'transfer', 'card'].includes(stored.method) ||
      typeof stored.reference !== 'string'
    )
      return null;
    return {
      request_id: stored.request_id,
      charge_id: stored.charge_id,
      amount_cents: stored.amount_cents,
      paid_on: stored.paid_on,
      method: stored.method,
      reference: stored.reference,
    };
  } catch {
    return null;
  }
}

export default function PlatformBilling({
  gymId,
  gymName,
  userId,
  onPendingChange,
}: {
  gymId: string;
  gymName: string;
  userId: string;
  onPendingChange?: (pending: boolean) => void;
}) {
  const storageKey = `gympass-billing-pending:${gymId}:${userId}`;
  const [recovered, setRecovered] = useState(() => recoverPayment(storageKey));
  const [account, setAccount] = useState<BillingAccount | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [configure, setConfigure] = useState(false);
  const [payment, setPayment] = useState<BillingCharge | null>(null);
  const [voiding, setVoiding] = useState<BillingPayment | null>(null);
  const [contact, setContact] = useState(false);
  const path = 'platform/gyms/' + encodeURIComponent(gymId) + '/billing';
  const refresh = useCallback(async () => {
    try {
      setAccount(await api<BillingAccount>(path));
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    onPendingChange?.(Boolean(recovered));
  }, [storageKey]);
  useEffect(() => {
    if (!recovered || !account) return;
    const charge = account.charges.find((entry) => entry.id === recovered.charge_id);
    if (charge) setPayment(charge);
    else setError('No encontramos el cargo del pago pendiente. Actualiza la cuenta para recuperar su confirmación.');
  }, [recovered, account]);
  if (!account)
    return error ? (
      <div role="alert">
        <p>{error}</p>
        <button className="btn secondary" onClick={() => void refresh()}>
          Reintentar
        </button>
      </div>
    ) : (
      <Skeleton rows={3} label="Consultando mensualidades" />
    );
  const config = account.config;
  const reminder = reminderLink(account.gym.contact_phone, gymName, account.next_due_on, account.balance_cents);
  return (
    <div className="platform-billing">
      <header className="billing-head">
        <div>
          <h3>Cuenta de {gymName}</h3>
          <p className="helper">
            La deuda no suspende el servicio: suspender o reactivar se hace desde la ficha del gimnasio.
          </p>
        </div>
        <div className="platform-actions">
          <button className="btn secondary" onClick={() => void refresh()}>
            Actualizar
          </button>
          <button className="btn primary" onClick={() => setConfigure(true)}>
            {config ? 'Editar plan' : 'Configurar plan'}
          </button>
        </div>
      </header>
      {notice && (
        <p role="status" className="platform-notice">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      <div className="billing-tiles">
        <Tile
          label="Saldo total"
          value={money(account.balance_cents)}
          note={account.balance_cents > 0 ? 'Pendiente de cobro' : 'Sin deuda'}
          tone={account.balance_cents > 0 ? 'deuda' : 'ok'}
        />
        <Tile
          label="Plan"
          value={config ? plans[config.plan] : 'Sin plan'}
          note={
            config
              ? money(config.monthly_fee_cents) + ' ' + planPeriods[config.plan]
              : 'Elige el plan acordado para generar cargos'
          }
        />
        <Tile
          label="Próximo cobro"
          value={
            account.next_due_on
              ? longDate(account.next_due_on)
              : config?.plan === 'one_time'
                ? 'Sin renovación'
                : '—'
          }
          note={config ? 'Vence el día ' + config.due_day + ' de cada período' : 'Sin plan configurado'}
        />
        <Tile
          label="Alta de la cuenta"
          value={longDate(account.gym.created_at)}
          note={config ? 'Se cobra desde ' + monthName(config.start_month) : 'Aún no se le cobra'}
        />
      </div>
      <section className="billing-contact">
        <div>
          <p className="billing-tile-label">Contacto de cobros</p>
          <p className="billing-contact-name">{account.gym.contact_name || 'Sin nombre'}</p>
          <p className="billing-contact-phone">{account.gym.contact_phone || 'Sin teléfono para recordarle'}</p>
        </div>
        <div className="platform-actions">
          {reminder && (
            <a className="btn whatsapp" href={reminder} target="_blank" rel="noreferrer">
              Recordar por WhatsApp
            </a>
          )}
          {account.gym.editable && (
            <button className="btn secondary" onClick={() => setContact(true)}>
              Editar contacto
            </button>
          )}
        </div>
      </section>
      <h4 className="billing-section-title">Cargos</h4>
      {!account.charges.length ? (
        <Empty
          title="Sin mensualidades"
          text="Los cargos aparecen desde el mes de inicio configurado, mientras el servicio esté activo."
        />
      ) : (
        <ul className="billing-charge-list">
          {account.charges.map((charge) => (
            <li key={charge.id} className="billing-charge">
              <div className="billing-charge-head">
                <strong>{monthName(charge.month)}</strong>
                <StatusPill status={charge.status} />
              </div>
              <Figures
                items={[
                  ['Cargo', money(charge.amount_cents)],
                  ['Pagado', money(charge.paid_cents)],
                  ['Saldo', money(charge.balance_cents)],
                  ['Vence', longDate(charge.due_on)],
                ]}
              />
              {charge.balance_cents > 0 && (
                <button className="btn secondary" onClick={() => setPayment(charge)}>
                  Registrar pago <span className="sr-only">de {monthName(charge.month)}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <h4 className="billing-section-title">Historial de pagos</h4>
      {!account.payments.length ? (
        <Empty text="Los pagos registrados y sus anulaciones aparecerán aquí." />
      ) : (
        <div className="platform-payment-list">
          {account.payments.map((entry) => {
            const charge = account.charges.find((c) => c.id === entry.charge_id);
            return (
              <article key={entry.id} className={'platform-payment' + (entry.voided_at ? ' anulado' : '')}>
                <div>
                  <strong>
                    {money(entry.amount_cents)}
                    {charge ? ' · ' + monthName(charge.month) : ''}
                  </strong>
                  <p>
                    {longDate(entry.paid_on)} · {methods[entry.method]} · {entry.actor_name}
                  </p>
                  {entry.reference && <p>Referencia: {entry.reference}</p>}
                  {entry.voided_at && (
                    <p>
                      Anulado: {entry.void_reason} · {new Date(entry.voided_at).toLocaleString('es-BO')}
                    </p>
                  )}
                </div>
                {!entry.voided_at && (
                  <div className="platform-actions">
                    <button
                      className="btn secondary"
                      onClick={() => {
                        try {
                          printReceipt(receiptHtml(entry, gymName, charge && monthName(charge.month)));
                        } catch (cause) {
                          setError((cause as Error).message);
                        }
                      }}
                    >
                      Comprobante{entry.receipt ? ' ' + entry.receipt : ''}
                    </button>
                    <button className="btn secondary" onClick={() => setVoiding(entry)}>
                      Anular pago
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {configure && (
        <Modal title="Configurar plan" onClose={() => setConfigure(false)}>
          <Form
            label="Guardar plan"
            onCancel={() => setConfigure(false)}
            onSubmit={async (form) => {
              const next = await api<BillingAccount>(path, 'PATCH', {
                monthly_fee_cents: cents(form.get('fee')),
                start_month: form.get('start_month'),
                due_day: Number(form.get('due_day')),
                plan: form.get('plan'),
              });
              setAccount(next);
              setConfigure(false);
              setNotice('Plan guardado. Los cargos existentes conservan su importe.');
            }}
          >
            <Field label="Plan que maneja" hint="El pago único genera un solo cargo y no se renueva.">
              <select name="plan" defaultValue={config?.plan ?? 'monthly'}>
                <option value="monthly">Plan mensual</option>
                <option value="annual">Plan anual</option>
                <option value="one_time">Pago único</option>
              </select>
            </Field>
            <Field label="Importe del plan (BOB)">
              <input
                name="fee"
                inputMode="decimal"
                required
                defaultValue={config ? (config.monthly_fee_cents / 100).toFixed(2) : ''}
              />
            </Field>
            <Field label="Mes de inicio">
              <input
                name="start_month"
                type="month"
                min="2000-01"
                max="2199-12"
                required
                defaultValue={config?.start_month ?? localDate().slice(0, 7)}
              />
            </Field>
            <Field label="Día de vencimiento">
              <input name="due_day" type="number" min={1} max={28} required defaultValue={config?.due_day ?? 1} />
            </Field>
            <p className="helper">
              El primer período se cobra completo. El plan mensual genera un cargo cada mes, el anual uno por
              aniversario del mes de inicio y el pago único solo el del mes de inicio. Suspender o archivar conserva
              el cargo del período actual y detiene los siguientes.
            </p>
          </Form>
        </Modal>
      )}
      {contact && (
        <Modal title="Contacto de cobros" onClose={() => setContact(false)}>
          <p>Con el nombre y el teléfono basta para recordarle el pago a {gymName}.</p>
          <Form
            label="Guardar contacto"
            onCancel={() => setContact(false)}
            onSubmit={async (form) => {
              await api('platform/gyms/' + encodeURIComponent(gymId), 'PATCH', {
                contact_name: form.get('contact_name'),
                contact_phone: form.get('contact_phone'),
              });
              setContact(false);
              setNotice('Contacto guardado.');
              await refresh();
            }}
          >
            <Field label="Nombre de contacto">
              <input name="contact_name" maxLength={120} defaultValue={account.gym.contact_name} />
            </Field>
            <PhoneField
              label="Teléfono de contacto"
              name="contact_phone"
              defaultValue={account.gym.contact_phone}
              hint="Elige el país y escribe el número sin el código. Con él se abre el recordatorio por WhatsApp."
            />
          </Form>
        </Modal>
      )}
      {payment && (
        <PaymentForm
          charge={payment}
          path={path}
          storageKey={storageKey}
          onClose={() => setPayment(null)}
          onPendingChange={onPendingChange}
          onRefresh={refresh}
          onSaved={async () => {
            setRecovered(null);
            setPayment(null);
            setNotice('Pago registrado.');
            await refresh();
          }}
        />
      )}
      {voiding && (
        <Modal title="Anular pago" onClose={() => setVoiding(null)}>
          <p>
            Se conservará el pago de {money(voiding.amount_cents)} en el historial y se reabrirá el saldo
            correspondiente.
          </p>
          <Form
            label="Anular pago"
            onCancel={() => setVoiding(null)}
            onSubmit={async (form) => {
              await api(path + '/payments/' + encodeURIComponent(voiding.id) + '/void', 'POST', {
                reason: form.get('reason'),
              });
              setVoiding(null);
              setNotice('Pago anulado.');
              await refresh();
            }}
          >
            <Field label="Motivo de anulación">
              <textarea name="reason" required minLength={3} maxLength={1000} rows={3} />
            </Field>
          </Form>
        </Modal>
      )}
    </div>
  );
}

function PaymentForm({
  charge,
  path,
  storageKey,
  onClose,
  onSaved,
  onPendingChange,
  onRefresh,
}: {
  charge: BillingCharge;
  path: string;
  storageKey: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onPendingChange?: (pending: boolean) => void;
  onRefresh: () => Promise<void>;
}) {
  const [recovered] = useState(() => recoverPayment(storageKey));
  const [requestId] = useState(() => recovered?.request_id ?? newRequestId());
  const pending = useRef<BillingPaymentInput | null>(recovered);
  const submittingRef = useRef(false);
  const [uncertain, setUncertain] = useState(Boolean(recovered));
  const [submitting, setSubmitting] = useState(false);
  const [closeNotice, setCloseNotice] = useState('');
  const locked = uncertain || submitting;
  const clearPending = () => {
    pending.current = null;
    try {
      sessionStorage.removeItem(storageKey);
    } catch {}
  };
  const close = () => {
    if (pending.current || submittingRef.current)
      setCloseNotice('Reintenta el mismo pago antes de cerrar para confirmar su resultado.');
    else onClose();
  };
  useEffect(() => {
    if (!locked) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [locked]);
  return (
    <Modal title={'Registrar pago · ' + charge.month} onClose={close} protectChanges={!locked}>
      <p>
        Saldo del cargo: <strong>{money(charge.balance_cents)}</strong>
      </p>
      <Form
        label={uncertain ? 'Reintentar el mismo pago' : 'Registrar pago'}
        onCancel={locked ? undefined : close}
        unsaved={locked || undefined}
        onSubmit={async (form) => {
          if (submittingRef.current) return;
          const alreadyPending = pending.current !== null;
          if (!pending.current)
            pending.current = {
              request_id: requestId,
              charge_id: charge.id,
              amount_cents: cents(form.get('amount')),
              paid_on: String(form.get('paid_on')),
              method: String(form.get('method')) as BillingPaymentInput['method'],
              reference: String(form.get('reference') ?? ''),
            };
          try {
            sessionStorage.setItem(storageKey, JSON.stringify(pending.current));
          } catch {
            if (!alreadyPending) pending.current = null;
            throw Error(
              'No se pudo guardar la confirmación pendiente en este navegador. Habilita el almacenamiento de sesión antes de registrar el pago.',
            );
          }
          submittingRef.current = true;
          setSubmitting(true);
          onPendingChange?.(true);
          try {
            await api(path + '/payments', 'POST', pending.current);
            clearPending();
            setUncertain(false);
            onPendingChange?.(false);
            await onSaved();
          } catch (cause) {
            if (
              cause instanceof NetworkError ||
              (cause instanceof HttpError && (cause.status >= 500 || [401, 403].includes(cause.status)))
            )
              setUncertain(true);
            else {
              clearPending();
              setUncertain(false);
              onPendingChange?.(false);
            }
            await onRefresh();
            throw cause;
          } finally {
            submittingRef.current = false;
            setSubmitting(false);
          }
        }}
      >
        {uncertain && (
          <p role="alert" className="platform-notice">
            No pudimos confirmar la respuesta. Reintenta el mismo pago; conserva su importe y su identificador para
            evitar duplicados.
          </p>
        )}
        {closeNotice && <p role="status">{closeNotice}</p>}
        <fieldset disabled={locked} className="billing-payment-fields">
          <Field label="Importe recibido (BOB)">
            <input
              name="amount"
              inputMode="decimal"
              required
              defaultValue={((recovered?.amount_cents ?? charge.balance_cents) / 100).toFixed(2)}
            />
          </Field>
          <Field label="Fecha de pago">
            <input
              name="paid_on"
              type="date"
              required
              max={localDate()}
              defaultValue={recovered?.paid_on ?? localDate()}
            />
          </Field>
          <Field label="Método">
            <select name="method" defaultValue={recovered?.method ?? 'cash'}>
              <option value="cash">Efectivo</option>
              <option value="transfer">Transferencia / QR</option>
              <option value="card">Tarjeta</option>
            </select>
          </Field>
          <Field label="Referencia (opcional)">
            <input name="reference" maxLength={300} defaultValue={recovered?.reference ?? ''} />
          </Field>
        </fieldset>
      </Form>
    </Modal>
  );
}

type SummaryRow = {
  gym_id: string;
  name: string;
  archived: boolean;
  configured: boolean;
  plan: BillingPlan | null;
  created_at: number;
  contact_phone: string;
  next_due_on: string | null;
  amount_cents: number;
  paid_cents: number;
  balance_cents: number;
  total_balance_cents: number;
  status: string;
};
type Summary = {
  month: string;
  amount_cents: number;
  paid_cents: number;
  balance_cents: number;
  rows: SummaryRow[];
};
export function PlatformBillingSummary({ onOpen }: { onOpen: (gym: { id: string; name: string }) => void }) {
  const [month, setMonth] = useState(() => localDate().slice(0, 7));
  const [filter, setFilter] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setSummary(null);
    setError('');
    void api<Summary>('platform/billing?month=' + encodeURIComponent(month))
      .then((next) => {
        if (!cancelled) setSummary(next);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause.message);
      });
    return () => {
      cancelled = true;
    };
  }, [month, refreshKey]);
  const [reminding, setReminding] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  const rows = summary?.rows.filter((row) => row.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) ?? [];
  const owing = rows.filter((row) => row.total_balance_cents > 0);
  const debtors = owing.length;
  const exportCsv = () => {
    if (!summary) return;
    const head = [
      'Gimnasio',
      'Plan',
      'Alta de la cuenta',
      'Próximo cobro',
      'Teléfono',
      'Cargo del mes',
      'Pagado',
      'Saldo del mes',
      'Estado',
      'Deuda total',
    ];
    const body = rows.map((row) => [
      row.name,
      row.plan ? plans[row.plan] : 'Sin plan',
      new Date(row.created_at).toLocaleDateString('es-BO'),
      row.next_due_on ?? '',
      row.contact_phone,
      (row.amount_cents / 100).toFixed(2),
      (row.paid_cents / 100).toFixed(2),
      (row.balance_cents / 100).toFixed(2),
      row.configured ? (states[row.status] ?? row.status) : 'Sin plan',
      (row.total_balance_cents / 100).toFixed(2),
    ]);
    // Punto y coma y coma decimal: es lo que abre Excel en español sin pedir nada.
    const csv = [head, ...body].map((line) => line.map(csvCell).join(';')).join('\r\n');
    downloadText(`mensualidades-${summary.month}.csv`, 'text/csv', csv.replace(/(\d)\.(\d{2})(?=;|$)/gm, '$1,$2'));
  };
  return (
    <section className="panel platform-billing-summary" aria-label="Resumen de mensualidades">
      <header className="billing-head">
        <div>
          <h2>Mensualidades de GymPASS</h2>
          <p className="helper">Lo que cada gimnasio paga por usar GymPASS, su plan y cuándo toca cobrarle.</p>
        </div>
        <div className="platform-actions">
          <button className="btn secondary" onClick={() => setRefreshKey((value) => value + 1)}>
            Actualizar
          </button>
          <button className="btn secondary" disabled={!summary} onClick={exportCsv}>
            Exportar CSV
          </button>
          <button className="btn secondary" disabled={!debtors} onClick={() => setReminding(true)}>
            Recordar a los que deben{debtors ? ' (' + debtors + ')' : ''}
          </button>
        </div>
      </header>
      <div className="platform-billing-filters">
        <Field label="Mes">
          <input
            type="month"
            value={month}
            min="2000-01"
            max="2199-12"
            required
            onChange={(event) => {
              if (event.target.value) setMonth(event.target.value);
            }}
          />
        </Field>
        <Field label="Buscar gimnasio">
          <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="error-message">
          {error}
        </p>
      ) : !summary ? (
        <Skeleton rows={2} label="Consultando resumen mensual" />
      ) : (
        <>
          <div className="billing-tiles">
            <Tile label="Cargos del mes" value={money(summary.amount_cents)} note={monthName(summary.month)} />
            <Tile label="Cobrado" value={money(summary.paid_cents)} note="Pagos registrados del mes" />
            <Tile
              label="Saldo del mes"
              value={money(summary.balance_cents)}
              note={summary.balance_cents > 0 ? 'Falta cobrar' : 'Mes al día'}
              tone={summary.balance_cents > 0 ? 'deuda' : 'ok'}
            />
            <Tile
              label="Gimnasios"
              value={String(rows.length)}
              note={debtors ? debtors + ' con deuda pendiente' : 'Todos al día'}
            />
          </div>
          {!rows.length ? (
            <Empty text="No hay gimnasios que coincidan con la búsqueda." />
          ) : (
            <ul className="billing-gym-list">
              {rows.map((row) => {
                const reminder = reminderLink(row.contact_phone, row.name, row.next_due_on, row.total_balance_cents);
                return (
                  <li key={row.gym_id} className="billing-gym">
                    <div className="billing-gym-head">
                      <div>
                        <h3>{row.name}</h3>
                        <p>
                          {row.plan ? plans[row.plan] : 'Sin plan'} · Alta {longDate(row.created_at)}
                          {row.archived ? ' · Archivado' : ''}
                        </p>
                      </div>
                      {row.configured ? (
                        <StatusPill status={row.status} />
                      ) : (
                        <span className="badge billing-pill billing-pill-sin_plan">Sin plan</span>
                      )}
                    </div>
                    <Figures
                      items={[
                        ['Cargo del mes', money(row.amount_cents)],
                        ['Pagado', money(row.paid_cents)],
                        ['Saldo del mes', money(row.balance_cents)],
                        ['Deuda total', money(row.total_balance_cents)],
                      ]}
                    />
                    <p className="billing-gym-next">
                      Próximo cobro:{' '}
                      <strong>
                        {row.next_due_on
                          ? longDate(row.next_due_on)
                          : row.plan === 'one_time'
                            ? 'pago único cubierto'
                            : 'sin plan'}
                      </strong>
                      <br />
                      Teléfono: <strong>{row.contact_phone || 'sin registrar'}</strong>
                    </p>
                    <div className="billing-gym-actions">
                      {reminder && (
                        <a className="btn whatsapp" href={reminder} target="_blank" rel="noreferrer">
                          Recordar
                        </a>
                      )}
                      <button className="btn secondary" onClick={() => onOpen({ id: row.gym_id, name: row.name })}>
                        Ver cuenta
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      {reminding && (
        <Modal title="Recordar a los que deben" onClose={() => setReminding(false)}>
          <p>
            {owing.length} {owing.length === 1 ? 'gimnasio debe' : 'gimnasios deben'} algo. El navegador no deja abrir
            tantos chats de golpe, así que van de uno en uno: cada botón abre su conversación con el mensaje escrito.
          </p>
          <ul className="billing-reminder-list">
            {owing.map((row) => {
              const link = reminderLink(row.contact_phone, row.name, row.next_due_on, row.total_balance_cents);
              return (
                <li key={row.gym_id}>
                  <div>
                    <strong>{row.name}</strong>
                    <p>
                      Debe {money(row.total_balance_cents)} ·{' '}
                      {row.contact_phone || 'sin teléfono para recordarle'}
                    </p>
                  </div>
                  {link ? (
                    <a
                      className={'btn ' + (sent.includes(row.gym_id) ? 'secondary' : 'whatsapp')}
                      href={link}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setSent((current) => [...new Set([...current, row.gym_id])])}
                    >
                      {sent.includes(row.gym_id) ? 'Abierto' : 'Recordar'}
                    </a>
                  ) : (
                    <span className="helper">Sin WhatsApp</span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="helper">
            «Abierto» solo dice que se abrió el chat desde aquí; el mensaje lo envías tú en WhatsApp.
          </p>
        </Modal>
      )}
    </section>
  );
}
