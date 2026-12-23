import { useEffect, useState } from 'react';
import { api } from './api';
import { Empty, Field, Form } from './ui';
import { RefreshCw } from './icons';
import './styles/platform-overview.css';

type Health = {
  generated_at: string;
  version: string;
  node: string;
  uptime_seconds: number;
  memory_bytes: { resident: number; heap: number };
  realtime_clients: number | null;
  disk: { free_bytes: number; total_bytes: number } | null;
  storage: {
    platform_db_bytes: number | null;
    tenants_bytes: number | null;
    downloads_bytes: number | null;
    sounds_bytes: number | null;
    platform_backups_bytes: number | null;
    platform_backups_count: number;
    backup_check: { at: number; id: string; error: string } | null;
  };
  databases: { id: string; name: string; bytes: number | null }[];
};
type Alerts = {
  enabled: boolean;
  disk_percent: number;
  overdue_days: number;
  quiet_days: number;
  terms_days: number;
};

/** Un directorio que todavia no existe pesa cero; decir «no disponible» haria pensar en un fallo. */
function size(bytes: number | null, emptyLabel = 'No disponible') {
  if (bytes === null) return emptyLabel;
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days} d ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

/** Lo que conviene mirar antes de subir un instalador o lanzar una copia: disco, memoria y bases. */
export default function PlatformHealth() {
  const [health, setHealth] = useState<Health | null>(null);
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setBusy(true);
    setError('');
    try {
      const [report, settings] = await Promise.all([
        api<Health>('platform/health-report'),
        api<Alerts>('platform/alert-settings'),
      ]);
      setHealth(report);
      setAlerts(settings);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  if (!health)
    return (
      <section className="panel padded">
        {error ? (
          <>
            <p role="alert" className="error-message">{error}</p>
            <button className="btn secondary" onClick={() => void refresh()}>
              <RefreshCw size={16} aria-hidden="true" /> Reintentar
            </button>
          </>
        ) : (
          <p className="helper">Midiendo el servidor…</p>
        )}
      </section>
    );

  const { disk, storage } = health;
  const used = disk ? disk.total_bytes - disk.free_bytes : 0;
  const occupied = disk && disk.total_bytes ? used / disk.total_bytes : 0;
  // Con el disco casi lleno no entra ni un instalador ni una copia: hay que avisarlo antes.
  const tight = !!disk && (disk.free_bytes < 2 * 1024 * 1024 * 1024 || occupied > 0.9);

  return (
    <section className="platform-overview">
      <div className="overview-actions">
        <p className="helper">
          Al {new Date(health.generated_at).toLocaleString('es-BO')} · GymPASS {health.version} · Node {health.node}
        </p>
        <button className="btn secondary" disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={16} aria-hidden="true" /> {busy ? 'Midiendo…' : 'Actualizar'}
        </button>
      </div>
      {error && <p role="alert" className="error-message">{error}</p>}

      <div className="overview-grid">
        <div className={'overview-tile ' + (tight ? 'warning' : 'neutral')}>
          <p className="overview-label">Disco libre</p>
          <p className="overview-value">{disk ? size(disk.free_bytes) : 'No disponible'}</p>
          {disk && (
            <>
              <progress value={occupied} max={1} aria-label="Disco ocupado" />
              <p className="helper">
                {size(used)} ocupados de {size(disk.total_bytes)} ({Math.round(occupied * 100)} %)
              </p>
            </>
          )}
          {tight && <p className="helper">Queda poco: borra instaladores viejos o copias de plataforma antes de subir otra entrega.</p>}
        </div>
        <div className="overview-tile neutral">
          <p className="overview-label">Encendido desde hace</p>
          <p className="overview-value">{uptime(health.uptime_seconds)}</p>
          <p className="helper">
            Memoria en uso: {size(health.memory_bytes.resident)} · montón {size(health.memory_bytes.heap)}
          </p>
        </div>
        <div className="overview-tile neutral">
          <p className="overview-label">Pantallas escuchando</p>
          <p className="overview-value">{health.realtime_clients === null ? 'No disponible' : health.realtime_clients.toLocaleString('es-BO')}</p>
          <p className="helper">Paneles y lectores conectados que reciben cambios al instante.</p>
        </div>
      </div>

      <section className="panel padded">
        <h3>Qué ocupa el directorio de datos</h3>
        <ul className="overview-links">
          <li>
            <span>Bases de los gimnasios</span>
            <strong>{size(storage.tenants_bytes)}</strong>
          </li>
          <li>
            <span>Base central de la plataforma</span>
            <strong>{size(storage.platform_db_bytes)}</strong>
          </li>
          <li>
            <span>
              Copias de la plataforma
              {storage.platform_backups_count > 0 && (
                <small>
                  {storage.platform_backups_count === 1
                    ? 'Una copia guardada'
                    : storage.platform_backups_count + ' copias guardadas, sumadas'}
                  . Se conservan las catorce más nuevas; las demás se pueden borrar desde Respaldos.
                </small>
              )}
            </span>
            <strong>{size(storage.platform_backups_bytes, 'Ninguna guardada')}</strong>
          </li>
          {/* El servidor rehashea una copia al dia: aqui se ve si la ultima aguanto la revision. */}
          <li>
            <span>
              Comprobación de copias
              {storage.backup_check && (
                <small>
                  {storage.backup_check.error
                    ? 'La copia ' + storage.backup_check.id + ' está dañada: ' + storage.backup_check.error
                    : 'Se revisó la copia ' + storage.backup_check.id + ' archivo por archivo y coincidía entera.'}
                </small>
              )}
            </span>
            <strong>
              {!storage.backup_check
                ? 'Todavía ninguna'
                : storage.backup_check.error
                  ? 'Dañada'
                  : 'Sana el ' + new Date(storage.backup_check.at).toLocaleDateString('es-BO')}
            </strong>
          </li>
          <li>
            <span>Instaladores publicados</span>
            <strong>{size(storage.downloads_bytes, 'Nada publicado')}</strong>
          </li>
          <li>
            <span>Voces y audios subidos</span>
            <strong>{size(storage.sounds_bytes, 'Nada subido')}</strong>
          </li>
        </ul>
      </section>

      <section className="panel padded">
        <h3>Avisos por correo</h3>
        <p className="helper">
          Lo que el servidor encuentra te busca a ti, sin que tengas que entrar a mirar. Va al correo de todas las
          cuentas superadministradoras, en un solo mensaje y una sola vez por cosa. Hace falta que el servidor tenga
          correo saliente configurado.
        </p>
        {!alerts ? (
          <p className="helper">Cargando…</p>
        ) : (
          <Form
            label="Guardar los avisos"
            onSubmit={async (form) => {
              setNotice('');
              const next = await api<Alerts>('platform/alert-settings', 'PATCH', {
                enabled: form.get('enabled') === 'on',
                disk_percent: Number(form.get('disk_percent')),
                overdue_days: Number(form.get('overdue_days')),
                quiet_days: Number(form.get('quiet_days')),
                terms_days: Number(form.get('terms_days')),
              });
              setAlerts(next);
              setNotice('Avisos guardados.');
            }}
          >
            <label className="check-inline">
              <input type="checkbox" name="enabled" defaultChecked={alerts.enabled} /> Mandarme estos avisos
            </label>
            <div className="overview-grid">
              <Field label="Disco ocupado (%)" hint="Avisa al pasar de aquí. Entre 50 y 99.">
                <input name="disk_percent" type="number" min={50} max={99} required defaultValue={alerts.disk_percent} />
              </Field>
              <Field label="Mensualidad vencida (días)" hint="Días de retraso antes de avisar.">
                <input name="overdue_days" type="number" min={1} max={180} required defaultValue={alerts.overdue_days} />
              </Field>
              <Field label="Gimnasio sin accesos (días)" hint="Suele ser un problema técnico.">
                <input name="quiet_days" type="number" min={1} max={180} required defaultValue={alerts.quiet_days} />
              </Field>
              <Field label="Términos sin firmar (días)" hint="Contados desde el alta del gimnasio.">
                <input name="terms_days" type="number" min={1} max={180} required defaultValue={alerts.terms_days} />
              </Field>
            </div>
            <p className="helper">
              También avisa cuando la copia automática de la plataforma falla, sin ajuste que valga.
            </p>
          </Form>
        )}
        {notice && (
          <p role="status" className="platform-notice">
            {notice}
          </p>
        )}
      </section>

      <section className="panel padded">
        <h3>Bases por tamaño</h3>
        <p className="helper">De la que más ocupa a la que menos. Una que crece mucho más que el resto merece una mirada.</p>
        {!health.databases.length ? (
          <Empty title="Sin gimnasios" text="Todavía no hay ninguna base de gimnasio en el servidor." />
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Gimnasio</th>
                  <th>Tamaño</th>
                </tr>
              </thead>
              <tbody>
                {health.databases.map((database) => (
                  <tr key={database.id}>
                    <td data-label="Gimnasio">{database.name}</td>
                    <td data-label="Tamaño">{size(database.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
