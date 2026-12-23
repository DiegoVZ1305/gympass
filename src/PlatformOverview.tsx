import { useEffect, useState } from 'react';
import { api } from './api';
import { Empty } from './ui';
import { Building2, Download, HardDrive, Megaphone, RefreshCw, Users, Volume2, Wallet } from './icons';
import './styles/platform-overview.css';

type Overview = {
  generated_at: string;
  version: string;
  gyms: {
    total: number;
    active: number;
    suspended: number;
    provisioning: number;
    archived: number;
    deleted: number;
    terms_pending: number;
    locked: number;
  };
  members: { total: number; unavailable: number };
  activity: { quiet_days: number; quiet: { id: string; name: string; last_access: number | null }[]; week_access: number };
  billing: {
    month: string;
    currency: string;
    amount_cents: number;
    paid_cents: number;
    balance_cents: number;
    unconfigured: number;
    owing: number;
  };
  central: {
    accounts: number;
    superadmins: number;
    inactive_accounts: number;
    sessions: number;
    kiosks: number;
    support: number;
    announcements: number;
    pending_invitations: number;
    local_locks: number;
  };
  sounds: { voices: number; replaced: number; default_voice: string };
  installers: { android: { version: string } | null; windows: { version: string } | null };
  backups: { copies: number; last_copy: string | null };
};

const money = (cents: number, currency: string) =>
  (cents / 100).toLocaleString('es-BO', { style: 'currency', currency, maximumFractionDigits: 2 });
const number = (value: number) => value.toLocaleString('es-BO');
const days = (at: number) => Math.floor((Date.now() - at) / 86400000);

/** Una cifra con su explicación: el panel se lee de un vistazo, sin abrir cada sección. */
function Tile({
  label,
  value,
  detail,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: 'neutral' | 'warning';
}) {
  return (
    <div className={'overview-tile ' + tone}>
      <p className="overview-label">{label}</p>
      <p className="overview-value">{value}</p>
      {detail && <p className="helper">{detail}</p>}
    </div>
  );
}

export default function PlatformOverview({ onSection }: { onSection: (section: string) => void }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setBusy(true);
    setError('');
    try {
      setOverview(await api<Overview>('platform/overview'));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  if (error && !overview)
    return (
      <section className="panel padded">
        <p role="alert" className="error-message">{error}</p>
        <button className="btn secondary" onClick={() => void refresh()}>
          <RefreshCw size={16} aria-hidden="true" /> Reintentar
        </button>
      </section>
    );
  if (!overview)
    return (
      <section className="panel padded">
        <p className="helper">Reuniendo las cifras de todos los gimnasios…</p>
      </section>
    );

  const { gyms, members, activity, billing, central, sounds, installers, backups } = overview;
  const atencion = [
    gyms.terms_pending > 0 && {
      text: `${number(gyms.terms_pending)} ${gyms.terms_pending === 1 ? 'gimnasio no ha aceptado' : 'gimnasios no han aceptado'} los términos.`,
      section: 'gimnasios',
    },
    gyms.provisioning > 0 && { text: `${number(gyms.provisioning)} en preparación desde hace rato.`, section: 'gimnasios' },
    gyms.locked > 0 && {
      text: `${number(gyms.locked)} ${gyms.locked === 1 ? 'gimnasio está' : 'gimnasios están'} en uso exclusivo por un equipo aislado.`,
      section: 'gimnasios',
    },
    billing.owing > 0 && { text: `${number(billing.owing)} con mensualidades pendientes.`, section: 'mensualidades' },
    billing.unconfigured > 0 && { text: `${number(billing.unconfigured)} sin mensualidad fijada.`, section: 'mensualidades' },
    members.unavailable > 0 && {
      text: `${number(members.unavailable)} ${members.unavailable === 1 ? 'base no se pudo leer' : 'bases no se pudieron leer'}: su total de socios no entra en la suma.`,
      section: 'mantenimiento',
    },
    activity.quiet.length > 0 && {
      text: `${number(activity.quiet.length)} sin accesos en ${activity.quiet_days} días.`,
      section: 'gimnasios',
    },
    !installers.android && { text: 'La página no ofrece instalador de Android.', section: 'instaladores' },
    !installers.windows && { text: 'La página no ofrece instalador de Windows.', section: 'instaladores' },
    !backups.last_copy && { text: 'Todavía no hay ninguna copia de todo GymPASS.', section: 'respaldos' },
    // El servidor guarda una copia completa al día: si la última lleva más de dos, el programa diario no corrió.
    !!backups.last_copy &&
      Date.now() - new Date(backups.last_copy).getTime() > 2 * 86400000 && {
        text: `La última copia de todo GymPASS es del ${new Date(backups.last_copy).toLocaleDateString('es-BO')}.`,
        section: 'respaldos',
      },
    central.support > 0 && { text: `${number(central.support)} sesión de soporte abierta ahora mismo.`, section: 'sesiones' },
  ].filter(Boolean) as { text: string; section: string }[];

  return (
    <section className="platform-overview">
      <div className="overview-actions">
        <p className="helper">
          Al {new Date(overview.generated_at).toLocaleString('es-BO')} · versión {overview.version}
        </p>
        <button className="btn secondary" disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={16} aria-hidden="true" /> {busy ? 'Actualizando…' : 'Actualizar'}
        </button>
      </div>
      {error && <p role="alert" className="error-message">{error}</p>}

      <div className="overview-grid">
        <Tile
          label="Gimnasios en servicio"
          value={number(gyms.active)}
          detail={`${number(gyms.suspended)} suspendidos · ${number(gyms.archived)} archivados · ${number(gyms.deleted)} dados de baja`}
        />
        <Tile
          label="Socios registrados"
          value={number(members.total)}
          detail={members.unavailable ? `${number(members.unavailable)} gimnasios no respondieron` : 'Suma de todos los gimnasios'}
          tone={members.unavailable ? 'warning' : 'neutral'}
        />
        <Tile label="Accesos de la semana" value={number(activity.week_access)} detail="Entradas y salidas de los últimos 7 días" />
        <Tile
          label={'Cobrado en ' + billing.month}
          value={money(billing.paid_cents, billing.currency)}
          detail={`De ${money(billing.amount_cents, billing.currency)} facturados · ${money(billing.balance_cents, billing.currency)} pendiente`}
          tone={billing.balance_cents > 0 ? 'warning' : 'neutral'}
        />
        <Tile
          label="Sesiones abiertas"
          value={number(central.sessions)}
          detail={`${number(central.kiosks)} en modo recepción · ${number(central.support)} de soporte`}
        />
        <Tile
          label="Cuentas centrales"
          value={number(central.accounts)}
          detail={`${number(central.superadmins)} superadministradores · ${number(central.pending_invitations)} invitaciones sin usar`}
        />
      </div>

      <div className="overview-columns">
        <section className="panel padded">
          <h3>Lo que pide atención</h3>
          {!atencion.length ? (
            <Empty title="Todo en orden" text="Ningún gimnasio tiene pendientes ni avisos sin resolver." />
          ) : (
            <ul className="overview-attention">
              {atencion.map((item) => (
                <li key={item.text}>
                  <span>{item.text}</span>
                  <button type="button" className="btn secondary" onClick={() => onSection(item.section)}>
                    Ver
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel padded">
          <h3>Gimnasios sin movimiento</h3>
          <p className="helper">
            En servicio pero sin registrar un acceso en {activity.quiet_days} días. Suele ser un lector apagado o un
            gimnasio que dejó de usar GymPASS.
          </p>
          {!activity.quiet.length ? (
            <Empty title="Todos registran accesos" text="Ningún gimnasio activo lleva tanto tiempo parado." />
          ) : (
            <ul className="overview-quiet">
              {activity.quiet.map((gym) => (
                <li key={gym.id}>
                  <strong>{gym.name}</strong>
                  <span className="helper">
                    {gym.last_access === null
                      ? 'Nunca registró un acceso'
                      : `Último acceso hace ${number(days(gym.last_access))} días`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel padded">
        <h3>Lo que la plataforma publica</h3>
        <ul className="overview-links">
          <li>
            <Download size={18} aria-hidden="true" />
            <span>
              Instaladores: Android {installers.android ? 'v' + installers.android.version : 'sin publicar'} · Windows{' '}
              {installers.windows ? 'v' + installers.windows.version : 'sin publicar'}
            </span>
            <button type="button" className="btn secondary" onClick={() => onSection('instaladores')}>Abrir</button>
          </li>
          <li>
            <Volume2 size={18} aria-hidden="true" />
            <span>
              {sounds.voices
                ? `${number(sounds.voices)} ${sounds.voices === 1 ? 'voz subida' : 'voces subidas'}`
                : 'Sin voces subidas'}
              {sounds.replaced ? ` · ${number(sounds.replaced)} audios reemplazados` : ''}
              {sounds.default_voice ? ' · hay una voz predeterminada' : ''}
            </span>
            <button type="button" className="btn secondary" onClick={() => onSection('sonidos')}>Abrir</button>
          </li>
          <li>
            <Megaphone size={18} aria-hidden="true" />
            <span>
              {central.announcements
                ? `${number(central.announcements)} ${central.announcements === 1 ? 'aviso vigente' : 'avisos vigentes'}`
                : 'Sin avisos vigentes'}
            </span>
            <button type="button" className="btn secondary" onClick={() => onSection('avisos')}>Abrir</button>
          </li>
          <li>
            <HardDrive size={18} aria-hidden="true" />
            <span>
              {backups.last_copy
                ? `Última copia de la plataforma: ${new Date(backups.last_copy).toLocaleString('es-BO')} (${number(backups.copies)} guardadas)`
                : 'Sin copias de la plataforma'}
            </span>
            <button type="button" className="btn secondary" onClick={() => onSection('mantenimiento')}>Abrir</button>
          </li>
          <li>
            <Building2 size={18} aria-hidden="true" />
            <span>{number(gyms.total)} gimnasios en el panel</span>
            <button type="button" className="btn secondary" onClick={() => onSection('gimnasios')}>Abrir</button>
          </li>
          <li>
            <Users size={18} aria-hidden="true" />
            <span>
              {central.inactive_accounts
                ? `${number(central.inactive_accounts)} cuentas centrales desactivadas`
                : 'Ninguna cuenta central desactivada'}
            </span>
            <button type="button" className="btn secondary" onClick={() => onSection('cuentas')}>Abrir</button>
          </li>
          <li>
            <Wallet size={18} aria-hidden="true" />
            <span>
              {billing.owing
                ? `${number(billing.owing)} gimnasios con saldo pendiente`
                : 'Nadie debe mensualidades'}
            </span>
            <button type="button" className="btn secondary" onClick={() => onSection('mensualidades')}>Abrir</button>
          </li>
        </ul>
      </section>
    </section>
  );
}
