import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { Empty, Field, Form, Modal, Skeleton } from './ui';
import HoldButton from './HoldButton';
import { CalendarClock, Plus, RefreshCw, Trash2 } from './icons';
import type { CalendarEvent, CalendarKind } from '../server/platform-calendar';
import './styles/platform-calendar.css';

const kinds: Record<CalendarKind, string> = {
  installation: 'Instalación',
  meeting: 'Reunión',
  visit: 'Visita',
  payment: 'Cobro',
  other: 'Otro',
};
/** Opciones de aviso, en minutos. El valor vacío es «sin recordatorio». */
const reminders: [string, string][] = [
  ['', 'Sin recordatorio'],
  ['30', '30 minutos antes'],
  ['60', '1 hora antes'],
  ['180', '3 horas antes'],
  ['1440', 'Un día antes'],
  ['2880', 'Dos días antes'],
  ['10080', 'Una semana antes'],
];
const dayLabel = (value: number) =>
  new Date(value).toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const timeLabel = (value: number) =>
  new Date(value).toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' });
const dayKey = (value: number) => new Date(value).toLocaleDateString('en-CA');

/** El valor que entiende un <input type="datetime-local">, en la hora del equipo. */
function localInput(value: number) {
  const date = new Date(value - new Date(value).getTimezoneOffset() * 60000);
  return date.toISOString().slice(0, 16);
}
function parseLocal(value: FormDataEntryValue | null, label: string) {
  const parsed = Date.parse(String(value ?? ''));
  if (!Number.isFinite(parsed)) throw Error(label + ' no es una fecha válida.');
  return parsed;
}
/** Enlace de un clic para meter este evento en Google Calendar, sin configurar nada. */
function googleLink(event: CalendarEvent) {
  const stamp = (value: number) => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const details = [event.notes, event.gym_name ? 'Gimnasio: ' + event.gym_name : ''].filter(Boolean).join('\n');
  const parameters = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: stamp(event.starts_at) + '/' + stamp(event.ends_at),
    ...(details ? { details } : {}),
    ...(event.location ? { location: event.location } : {}),
  });
  return 'https://calendar.google.com/calendar/render?' + parameters.toString();
}

type Agenda = { events: CalendarEvent[]; feed: boolean };

export default function PlatformCalendar({ gyms }: { gyms: { id: string; name: string }[] }) {
  const [agenda, setAgenda] = useState<Agenda | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<CalendarEvent | 'new' | null>(null);
  const [removing, setRemoving] = useState<CalendarEvent | null>(null);
  const [feedLink, setFeedLink] = useState('');
  const [showPast, setShowPast] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setAgenda(await api<Agenda>('platform/calendar'));
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const now = Date.now();
  const visible = useMemo(
    () => (agenda?.events ?? []).filter((event) => showPast || event.ends_at >= now - 60000),
    [agenda, showPast, now],
  );
  const days = useMemo(() => {
    const grouped = new Map<string, CalendarEvent[]>();
    for (const event of visible) {
      const key = dayKey(event.starts_at);
      grouped.set(key, [...(grouped.get(key) ?? []), event]);
    }
    return [...grouped.entries()];
  }, [visible]);
  const save = async (form: FormData, event: CalendarEvent | null) => {
    const starts = parseLocal(form.get('starts_at'), 'El inicio');
    const ends = parseLocal(form.get('ends_at'), 'El fin');
    const body = {
      title: form.get('title'),
      kind: form.get('kind'),
      starts_at: starts,
      ends_at: ends,
      location: form.get('location') ?? '',
      notes: form.get('notes') ?? '',
      gym_id: form.get('gym_id') || null,
      remind_minutes: form.get('remind_minutes') ? Number(form.get('remind_minutes')) : null,
      ...(event ? { done: Boolean(event.done_at) } : {}),
    };
    if (event) await api('platform/calendar/' + encodeURIComponent(event.id), 'PATCH', body);
    else await api('platform/calendar', 'POST', body);
    setEditing(null);
    setNotice(event ? 'Evento actualizado.' : 'Evento agendado.');
    await refresh();
  };
  const toggleDone = async (event: CalendarEvent) => {
    await api('platform/calendar/' + encodeURIComponent(event.id), 'PATCH', {
      title: event.title,
      kind: event.kind,
      starts_at: event.starts_at,
      ends_at: event.ends_at,
      location: event.location,
      notes: event.notes,
      gym_id: event.gym_id,
      remind_minutes: event.remind_minutes,
      done: !event.done_at,
    });
    await refresh();
  };
  if (!agenda && !error) return <Skeleton rows={3} label="Cargando la agenda" />;
  return (
    <section className="panel padded platform-calendar">
      <header className="calendar-head">
        <div>
          <h2>Agenda del superadministrador</h2>
          <p className="helper">
            Instalaciones, reuniones, visitas y cobros. El recordatorio llega al correo de todas las cuentas
            superadministradoras, y la agenda se puede seguir desde Google Calendar. Los vencimientos de las
            mensualidades sin pagar aparecen solos, desde la cuenta de cada gimnasio.
          </p>
        </div>
        <div className="platform-actions">
          <button className="btn secondary" aria-label="Actualizar la agenda" onClick={() => void refresh()}>
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button className="btn primary" onClick={() => setEditing('new')}>
            <Plus size={16} aria-hidden="true" /> Agendar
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
      <div className="calendar-filters">
        <label className="calendar-toggle">
          <input type="checkbox" checked={showPast} onChange={(event) => setShowPast(event.target.checked)} />
          <span>Ver también lo que ya pasó</span>
        </label>
        <div className="platform-actions">
          <button
            className="btn secondary"
            onClick={() =>
              void (async () => {
                try {
                  const { token } = await api<{ token: string }>('platform/calendar/feed', 'POST');
                  setFeedLink(location.origin + '/api/platform/calendar.ics?token=' + token);
                  setNotice('');
                  await refresh();
                } catch (cause) {
                  setError((cause as Error).message);
                }
              })()
            }
          >
            <CalendarClock size={16} aria-hidden="true" />
            {agenda?.feed ? 'Rehacer el enlace de Google Calendar' : 'Conectar con Google Calendar'}
          </button>
          {agenda?.feed && (
            <button
              className="btn secondary danger"
              onClick={() =>
                void (async () => {
                  try {
                    await api('platform/calendar/feed', 'DELETE');
                    setFeedLink('');
                    setNotice('El enlace dejó de funcionar. Quita el calendario de Google si sigue ahí.');
                    await refresh();
                  } catch (cause) {
                    setError((cause as Error).message);
                  }
                })()
              }
            >
              Anular el enlace
            </button>
          )}
        </div>
      </div>
      {feedLink && (
        <div className="calendar-feed" role="status">
          <p>
            Copia este enlace y, en Google Calendar, usa <strong>Otros calendarios → Suscribirse mediante URL</strong>.
            Desde ahí la agenda aparece en tu Google Calendar y se actualiza sola.
          </p>
          <input readOnly value={feedLink} onFocus={(event) => event.target.select()} aria-label="Enlace de la agenda" />
          <p className="helper">
            Este enlace es la llave: cualquiera que lo tenga ve la agenda. Se muestra una sola vez; si se pierde,
            rehazlo y el anterior deja de servir.
          </p>
        </div>
      )}
      {!days.length ? (
        <Empty
          title="Nada agendado"
          text="Agenda una instalación, una reunión o una visita y aparecerá aquí, ordenada por día."
        />
      ) : (
        <ol className="calendar-days">
          {days.map(([key, items]) => (
            <li key={key}>
              <h3 className="calendar-day">{dayLabel(items[0].starts_at)}</h3>
              <ul className="calendar-list">
                {items.map((event) => (
                  <li
                    key={event.id}
                    className={
                      'calendar-event' + (event.done_at ? ' hecho' : '') + (event.readonly ? ' automatico' : '')
                    }
                  >
                    <div className="calendar-when">
                      <strong>{timeLabel(event.starts_at)}</strong>
                      <span>{timeLabel(event.ends_at)}</span>
                    </div>
                    <div className="calendar-body">
                      <div className="calendar-title">
                        <strong>{event.title}</strong>
                        <span className={'badge calendar-kind calendar-kind-' + event.kind}>{kinds[event.kind]}</span>
                      </div>
                      <p className="calendar-meta">
                        {[
                          event.gym_name,
                          event.location,
                          event.remind_minutes === null
                            ? 'Sin recordatorio'
                            : 'Aviso ' +
                              (reminders.find(([value]) => value === String(event.remind_minutes))?.[1] ?? '') .toLowerCase(),
                          event.reminded_at ? 'Avisado' : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {event.notes && <p className="calendar-notes">{event.notes}</p>}
                    </div>
                    <div className="calendar-actions">
                      {event.readonly ? (
                        <>
                          <span className="calendar-auto">De la cuenta del gimnasio</span>
                          <a className="btn secondary" href={googleLink(event)} target="_blank" rel="noreferrer">
                            Google
                          </a>
                        </>
                      ) : (
                        <>
                          <button className="btn secondary" onClick={() => void toggleDone(event)}>
                            {event.done_at ? 'Reabrir' : 'Hecho'}
                          </button>
                          <a className="btn secondary" href={googleLink(event)} target="_blank" rel="noreferrer">
                            Google
                          </a>
                          <button className="btn secondary" onClick={() => setEditing(event)}>
                            Editar
                          </button>
                          <button
                            className="btn secondary danger"
                            aria-label={'Borrar ' + event.title}
                            onClick={() => setRemoving(event)}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {editing && (
        <Modal
          title={editing === 'new' ? 'Agendar' : 'Editar ' + editing.title}
          onClose={() => setEditing(null)}
        >
          <Form
            label={editing === 'new' ? 'Agendar' : 'Guardar cambios'}
            onCancel={() => setEditing(null)}
            onSubmit={(form) => save(form, editing === 'new' ? null : editing)}
          >
            <Field label="Título">
              <input
                name="title"
                required
                maxLength={160}
                defaultValue={editing === 'new' ? '' : editing.title}
                placeholder="Instalación en Skull Gym"
              />
            </Field>
            <Field label="Tipo">
              <select name="kind" defaultValue={editing === 'new' ? 'installation' : editing.kind}>
                {Object.entries(kinds).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Empieza">
              <input
                name="starts_at"
                type="datetime-local"
                required
                defaultValue={localInput(editing === 'new' ? Date.now() + 3600000 : editing.starts_at)}
              />
            </Field>
            <Field label="Termina">
              <input
                name="ends_at"
                type="datetime-local"
                required
                defaultValue={localInput(editing === 'new' ? Date.now() + 7200000 : editing.ends_at)}
              />
            </Field>
            <Field label="Gimnasio (opcional)">
              <select name="gym_id" defaultValue={editing === 'new' ? '' : (editing.gym_id ?? '')}>
                <option value="">Sin gimnasio</option>
                {gyms.map((gym) => (
                  <option key={gym.id} value={gym.id}>
                    {gym.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Lugar (opcional)">
              <input name="location" maxLength={200} defaultValue={editing === 'new' ? '' : editing.location} />
            </Field>
            <Field label="Recordatorio por correo">
              <select
                name="remind_minutes"
                defaultValue={editing === 'new' ? '60' : (editing.remind_minutes?.toString() ?? '')}
              >
                {reminders.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Nota (opcional)">
              <textarea name="notes" maxLength={2000} rows={3} defaultValue={editing === 'new' ? '' : editing.notes} />
            </Field>
            <p className="helper">
              El recordatorio sale al correo de todas las cuentas superadministradoras activas, una sola vez. Cambiar
              la fecha o el aviso lo vuelve a armar.
            </p>
          </Form>
        </Modal>
      )}
      {removing && (
        <Modal title="Borrar de la agenda" onClose={() => setRemoving(null)}>
          <p>
            Se borra «{removing.title}» del {dayLabel(removing.starts_at)}. No se puede deshacer y desaparece también
            del calendario suscrito.
          </p>
          <div className="form-actions">
            <button type="button" className="btn secondary" onClick={() => setRemoving(null)}>
              Cancelar
            </button>
            <HoldButton
              className="secondary danger"
              warning={`«${removing.title}» se borra de la agenda y no se puede recuperar.`}
              onConfirm={() => {
                const event = removing;
                setRemoving(null);
                void (async () => {
                  try {
                    await api('platform/calendar/' + encodeURIComponent(event.id), 'DELETE');
                    setNotice('Evento borrado.');
                    await refresh();
                  } catch (cause) {
                    setError((cause as Error).message);
                  }
                })();
              }}
            >
              <Trash2 size={16} aria-hidden="true" /> <span>Borrar</span>
            </HoldButton>
          </div>
        </Modal>
      )}
    </section>
  );
}
