import { useEffect, useState } from 'react';
import { api } from './api';
import { Empty, Field, Form } from './ui';
import HoldButton from './HoldButton';
import { DoorOpen, Monitor, RefreshCw, ShieldCheck, Smartphone } from './icons';
import './styles/platform-accounts.css';

type Policy = { hours: number; rememberDays: number };
type Session = {
  id: string;
  user_name: string;
  user_email: string;
  global_role: 'superadmin' | 'user';
  kind: 'web' | 'mobile' | 'kiosk' | 'support';
  gym_name: string;
  support_reason: string;
  created_at: number | null;
  expires_at: number;
  current: boolean;
};

const kinds = {
  web: { label: 'Panel', icon: Monitor, hint: 'Sesión del navegador, en el panel o dentro de un gimnasio.' },
  mobile: { label: 'Celular', icon: Smartphone, hint: 'Copia instalada en un teléfono.' },
  kiosk: { label: 'Lector', icon: DoorOpen, hint: 'Pantalla de acceso en modo recepción.' },
  support: { label: 'Soporte', icon: ShieldCheck, hint: 'Alguien de la central entró a un gimnasio.' },
} as const;

const relative = (at: number) => {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.round(hours / 24)} días`;
};

/** Quién está dentro ahora mismo, y la salida para cerrar una sesión que quedó abierta. */
export default function PlatformSessions() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [filter, setFilter] = useState<'all' | Session['kind']>('all');
  const [policy, setPolicy] = useState<Policy | null>(null);

  const refresh = async () => {
    const [result, current] = await Promise.all([
      api<{ sessions: Session[] }>('platform/sessions'),
      api<Policy>('platform/session-policy'),
    ]);
    setSessions(result.sessions);
    setPolicy(current);
  };

  useEffect(() => {
    refresh().catch((cause) => setError((cause as Error).message));
  }, []);

  const cerrar = async (session: Session) => {
    setError('');
    setNotice('');
    setBusy(session.id);
    try {
      await api('platform/sessions/' + encodeURIComponent(session.id), 'DELETE');
      await refresh();
      setNotice(`La sesión de ${session.user_name} quedó cerrada.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  };

  const shown = (sessions ?? []).filter((session) => filter === 'all' || session.kind === filter);
  const counts = (sessions ?? []).reduce<Record<string, number>>((totals, session) => {
    totals[session.kind] = (totals[session.kind] ?? 0) + 1;
    return totals;
  }, {});

  return (
    <section className="panel padded platform-accounts">
      <header className="accounts-heading">
        <div>
          <h2>Sesiones abiertas</h2>
          <p className="helper">
            Cada equipo que está dentro ahora mismo. Cerrar una sesión deja fuera a ese equipo al instante; el soporte
            abierto sobre un gimnasio también termina.
          </p>
        </div>
        <button className="btn secondary" disabled={!!busy} onClick={() => void refresh().catch((cause) => setError((cause as Error).message))}>
          <RefreshCw size={16} aria-hidden="true" /> Actualizar
        </button>
      </header>

      {error && <p role="alert" className="error-message">{error}</p>}
      {notice && <p role="status" className="platform-notice">{notice}</p>}

      {policy && (
        <section className="session-policy">
          <div>
            <h3>Cuánto dura una sesión</h3>
            <p className="helper">
              Pasado ese tiempo hay que volver a entrar. Lo que vence se cierra solo en el mantenimiento, así que
              deja de figurar aquí sin que nadie lo cierre a mano. Afecta a las sesiones nuevas, no a las abiertas.
            </p>
          </div>
          <Form
            label="Guardar"
            onSubmit={async (form) => {
              setNotice('');
              const next = await api<Policy>('platform/session-policy', 'PATCH', {
                hours: Number(form.get('hours')),
                remember_days: Number(form.get('remember_days')),
              });
              setPolicy(next);
              setNotice('Las sesiones nuevas durarán lo que acabas de indicar.');
            }}
          >
            <Field label="Sesión normal (horas)" hint="Entre 1 y 720.">
              <input name="hours" type="number" min={1} max={720} required defaultValue={policy.hours} />
            </Field>
            <Field label="Con «mantener sesión» (días)" hint="Entre 1 y 365.">
              <input
                name="remember_days"
                type="number"
                min={1}
                max={365}
                required
                defaultValue={policy.rememberDays}
              />
            </Field>
          </Form>
        </section>
      )}

      <div className="platform-billing-filters">
        <Field label="Mostrar">
          <select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
            <option value="all">Todas ({(sessions ?? []).length})</option>
            {(Object.keys(kinds) as (keyof typeof kinds)[]).map((kind) => (
              <option key={kind} value={kind}>
                {kinds[kind].label} ({counts[kind] ?? 0})
              </option>
            ))}
          </select>
        </Field>
      </div>

      {!sessions ? (
        <p className="helper">Cargando…</p>
      ) : !shown.length ? (
        <Empty
          title={filter === 'all' ? 'Sin sesiones abiertas' : 'Sin sesiones de ese tipo'}
          text={filter === 'all' ? 'Nadie está dentro en este momento.' : 'Prueba con otro tipo de sesión.'}
        />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Cuenta</th>
                <th>Tipo</th>
                <th>Gimnasio</th>
                <th>Desde</th>
                <th>Vence</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((session) => {
                const kind = kinds[session.kind];
                const Icon = kind.icon;
                return (
                  <tr key={session.id}>
                    <td data-label="Cuenta">
                      <strong>{session.user_name}</strong>
                      {session.global_role === 'superadmin' && <span className="account-chip superadmin">Central</span>}
                      <br />
                      <span className="helper">{session.user_email}</span>
                    </td>
                    <td data-label="Tipo" title={kind.hint}>
                      <span className="session-kind">
                        <Icon size={16} aria-hidden="true" /> {kind.label}
                      </span>
                      {session.support_reason && <br />}
                      {session.support_reason && <span className="helper">{session.support_reason}</span>}
                    </td>
                    <td data-label="Gimnasio">{session.gym_name || <span className="helper">Panel central</span>}</td>
                    <td data-label="Desde">{session.created_at ? relative(session.created_at) : <span className="helper">No registrado</span>}</td>
                    <td data-label="Vence">{new Date(session.expires_at).toLocaleString('es-BO')}</td>
                    <td>
                      {session.current ? (
                        <span className="helper">Esta sesión</span>
                      ) : (
                        <HoldButton
                          className="secondary danger"
                          warning={`${session.user_name} quedará fuera de ${session.gym_name || 'la plataforma'} al instante y tendrá que volver a iniciar sesión.`}
                          disabled={busy === session.id}
                          onConfirm={() => void cerrar(session)}
                        >
                          {busy === session.id ? 'Cerrando…' : 'Cerrar'}
                        </HoldButton>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="helper accounts-note">
        Una sesión del panel dura lo que dure su cookie; la del celular y la del lector se renuevan mientras el equipo
        siga trabajando. Las vencidas desaparecen solas de esta lista.
      </p>
    </section>
  );
}
