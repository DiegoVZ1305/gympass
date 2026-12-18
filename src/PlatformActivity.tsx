import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Empty, Field } from './ui';
import { activityDetail, platformActionLabel } from './activity-labels';
import { Download, RefreshCw } from './icons';
import './styles/platform-activity.css';

type Entry = {
  id: string | number;
  actor?: string;
  actor_name?: string;
  actor_email?: string;
  action: string;
  gym_id?: string | null;
  entity_id?: string | null;
  created_at: number;
};
type Gym = { id: string; name: string };
type Filters = { gym_id: string; user_id: string; group: string; from: string; to: string; limit: string };

const empty: Filters = { gym_id: '', user_id: '', group: '', from: '', to: '', limit: '200' };

/** Nombres corrientes para los grupos de acción; uno nuevo se muestra tal cual, sin romper nada. */
const groupLabels: Record<string, string> = {
  account: 'Cuentas centrales',
  announcement: 'Avisos',
  backup: 'Respaldos',
  billing: 'Mensualidades',
  connection: 'Modo de conexión',
  gym: 'Gimnasios',
  installer: 'Instaladores',
  invitation: 'Invitaciones',
  member: 'Usuarios del gimnasio',
  membership: 'Permisos',
  password: 'Contraseñas',
  platform: 'Plataforma',
  recovery: 'Recuperación de cuentas',
  session: 'Sesiones',
  sound: 'Sonidos del lector',
  support: 'Soporte',
  sync: 'Sincronización',
};

/** Una celda de CSV: las comillas se duplican y todo va entrecomillado, que es lo que Excel espera. */
const cell = (value: unknown) => '"' + String(value ?? '').replaceAll('"', '""') + '"';

export default function PlatformActivity({ gyms }: { gyms: Gym[] }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [groups, setGroups] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<{ id: string; name: string; email: string }[]>([]);
  const [filters, setFilters] = useState<Filters>(empty);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);

  const load = async (next: Filters) => {
    const current = ++sequence.current;
    setBusy(true);
    setError('');
    const query = new URLSearchParams();
    if (next.gym_id) query.set('gym_id', next.gym_id);
    if (next.user_id) query.set('user_id', next.user_id);
    if (next.group) query.set('group', next.group);
    if (next.from) query.set('from', next.from);
    // El día elegido entra completo: la fecha sola marca su medianoche.
    if (next.to) query.set('to', next.to + 'T23:59:59.999');
    query.set('limit', next.limit);
    try {
      const result = await api<{ audit: Entry[]; groups: string[] }>('platform/audit?' + query);
      if (current !== sequence.current) return;
      setEntries(result.audit);
      setGroups(result.groups ?? []);
    } catch (cause) {
      if (current === sequence.current) setError((cause as Error).message);
    } finally {
      if (current === sequence.current) setBusy(false);
    }
  };

  useEffect(() => {
    void load(empty);
    // Las cuentas llenan el filtro de quién hizo cada cosa; si fallan, el resto sigue sirviendo.
    api<{ accounts: { id: string; name: string; email: string }[] }>('platform/accounts')
      .then((result) => setAccounts(result.accounts))
      .catch(() => setAccounts([]));
    return () => {
      sequence.current++;
    };
  }, []);

  const edit = (change: Partial<Filters>) => {
    const next = { ...filters, ...change };
    setFilters(next);
    void load(next);
  };

  const gymName = (id?: string | null) => gyms.find((gym) => gym.id === id)?.name || id || 'Toda la plataforma';

  const exportCsv = () => {
    const rows = [
      ['Fecha', 'Cuenta', 'Correo', 'Qué pasó', 'Gimnasio', 'Acción', 'Detalle'],
      ...(entries ?? []).map((entry) => [
        new Date(entry.created_at).toISOString(),
        entry.actor_name || entry.actor || '',
        entry.actor_email || '',
        platformActionLabel(entry.action),
        gymName(entry.gym_id),
        entry.action,
        activityDetail(entry),
      ]),
    ];
    // El BOM es lo que hace que Excel abra los acentos bien al pinchar el archivo.
    const blob = new Blob(['﻿' + rows.map((row) => row.map(cell).join(';')).join('\r\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'actividad-gympass-' + new Date().toISOString().slice(0, 10) + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const filtered = filters.gym_id || filters.user_id || filters.group || filters.from || filters.to;

  return (
    <section className="panel padded platform-activity">
      <header className="activity-heading">
        <div>
          <h2>Actividad de la plataforma</h2>
          <p className="helper">Todo lo que se hace desde las cuentas centrales queda aquí.</p>
        </div>
        <div className="platform-actions">
          <button className="btn secondary" disabled={busy} onClick={() => void load(filters)} aria-label="Actualizar actividad">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button className="btn secondary" disabled={busy || !entries?.length} onClick={exportCsv}>
            <Download size={16} aria-hidden="true" />
            Descargar CSV
          </button>
        </div>
      </header>

      {error && <p role="alert" className="error-message">{error}</p>}

      <div className="activity-filters">
        <Field label="Gimnasio">
          <select value={filters.gym_id} onChange={(event) => edit({ gym_id: event.target.value })}>
            <option value="">Todos</option>
            {gyms.map((gym) => (
              <option key={gym.id} value={gym.id}>{gym.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Cuenta">
          <select value={filters.user_id} onChange={(event) => edit({ user_id: event.target.value })}>
            <option value="">Todas</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>{account.name || account.email}</option>
            ))}
          </select>
        </Field>
        <Field label="Tipo">
          <select value={filters.group} onChange={(event) => edit({ group: event.target.value })}>
            <option value="">Todo</option>
            {groups.map((group) => (
              <option key={group} value={group}>{groupLabels[group] ?? group}</option>
            ))}
          </select>
        </Field>
        <Field label="Desde">
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => edit({ from: event.target.value })} />
        </Field>
        <Field label="Hasta">
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => edit({ to: event.target.value })} />
        </Field>
        <Field label="Filas">
          <select value={filters.limit} onChange={(event) => edit({ limit: event.target.value })}>
            {['100', '200', '500', '1000', '5000'].map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </Field>
      </div>

      {filtered && (
        <p className="helper activity-count">
          {entries ? `${entries.length} ${entries.length === 1 ? 'operación' : 'operaciones'}` : 'Buscando…'}
          <button type="button" className="btn secondary" onClick={() => { setFilters(empty); void load(empty); }}>
            Quitar filtros
          </button>
        </p>
      )}

      {!entries ? (
        <p className="helper">Cargando…</p>
      ) : !entries.length ? (
        <Empty
          title={filtered ? 'Sin coincidencias' : 'Sin actividad'}
          text={filtered ? 'Prueba con otro gimnasio, otra cuenta o un rango de fechas más amplio.' : 'Todavía no hay operaciones registradas.'}
        />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Usuario</th>
                <th>Qué pasó</th>
                <th>Gimnasio</th>
                <th>Fecha</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const detail = activityDetail(entry);
                return (
                  <tr key={entry.id}>
                    <td data-label="Usuario">{entry.actor_name || entry.actor_email || entry.actor || '—'}</td>
                    <td data-label="Qué pasó">
                      {platformActionLabel(entry.action)}
                      {detail && <small className="activity-detail">{detail}</small>}
                    </td>
                    <td data-label="Gimnasio">{gymName(entry.gym_id)}</td>
                    <td data-label="Fecha">{new Date(entry.created_at).toLocaleString('es-BO')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="helper activity-note">
        El CSV baja exactamente lo que ves con los filtros puestos, con fecha, cuenta, gimnasio y la clave técnica de
        cada acción. Se abre en Excel sin tocar nada.
      </p>
    </section>
  );
}
