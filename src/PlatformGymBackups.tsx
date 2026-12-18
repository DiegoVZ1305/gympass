import { useEffect, useRef, useState } from 'react';
import { api, download, uploadBackup } from './api';
import { Empty, Field, Form, Modal } from './ui';
import HoldButton from './HoldButton';
import { Download, HardDrive, RefreshCw, Trash2, Upload } from './icons';
import { maxBackupTransferBytes, backupTransferLimitLabel } from '../lib/backup-limits';
import './styles/platform-activity.css';

type Gym = { id: string; name: string; status: string; archived?: boolean; deleted?: boolean };
type Copy = { id: string; created_at: number; version: string; kind: string; bytes?: number; people?: number; events?: number };
/** Una copia junto al gimnasio del que salió: así se pueden mezclar todas en una sola lista. */
type Row = Copy & { gym: Gym };
type GymCopies = { gym: Gym; copies: Copy[]; error?: string };

const size = (bytes?: number) =>
  bytes === undefined
    ? '—'
    : bytes < 1024 * 1024
      ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
      : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
const kinds: Record<string, string> = { manual: 'Manual', automatic: 'Automática', safety: 'Previa a restaurar', import: 'Importada' };

/**
 * Las copias de todos los gimnasios en una sola lista, de la más reciente a la más antigua. Antes
 * había que abrir gimnasio por gimnasio para saber a quién le faltaba una copia reciente.
 */
export default function PlatformGymBackups({ gyms }: { gyms: Gym[] }) {
  const [data, setData] = useState<GymCopies[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [gymFilter, setGymFilter] = useState('');
  const [restore, setRestore] = useState<{ row: Row; preview: Copy } | null>(null);
  const [removing, setRemoving] = useState<Row | null>(null);
  const [importing, setImporting] = useState<Gym | null>(null);
  const sequence = useRef(0);

  // Un gimnasio dado de baja no tiene operación que respaldar; el resto sí, incluso suspendidos.
  const listed = gyms.filter((gym) => !gym.deleted && gym.status !== 'provisioning');

  const refresh = async () => {
    const current = ++sequence.current;
    const results = await Promise.all(
      listed.map(async (gym) => {
        try {
          const result = await api<{ copies: Copy[] }>('platform/gyms/' + encodeURIComponent(gym.id) + '/backups');
          return { gym, copies: result.copies ?? [] };
        } catch (cause) {
          return { gym, copies: [], error: (cause as Error).message };
        }
      }),
    );
    if (current !== sequence.current) return;
    setData(results);
  };

  useEffect(() => {
    refresh().catch((cause) => setError((cause as Error).message));
    return () => {
      sequence.current++;
    };
    // La lista de gimnasios llega del panel y no cambia mientras esta sección está abierta.
  }, [gyms.length]);

  const run = async (key: string, work: () => Promise<void>, done: string) => {
    if (busy) return;
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await work();
      await refresh();
      setNotice(done);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  };

  const endpoint = (gym: Gym) => 'platform/gyms/' + encodeURIComponent(gym.id) + '/backups';
  const operable = (gym: Gym) => gym.status === 'active' && !gym.archived;

  const rows: Row[] = (data ?? [])
    .filter((entry) => !gymFilter || entry.gym.id === gymFilter)
    .flatMap((entry) => entry.copies.map((copy) => ({ ...copy, gym: entry.gym })))
    .sort((left, right) => right.created_at - left.created_at);
  const sinCopia = (data ?? []).filter((entry) => !entry.copies.length && !entry.error);
  const fallidos = (data ?? []).filter((entry) => entry.error);

  return (
    <>
      <section className="panel padded platform-activity">
        <header className="activity-heading">
          <div>
            <h2>Copias de los gimnasios</h2>
            <p className="helper">
              Todas las copias guardadas en el servidor, de la más reciente a la más antigua. Crear una copia no
              interrumpe al gimnasio; borrarla solo libera espacio.
            </p>
          </div>
          <div className="platform-actions">
            <button
              className="btn secondary"
              disabled={!!busy}
              aria-label="Actualizar respaldos"
              onClick={() => void run('refresh', async () => {}, 'Lista actualizada.')}
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {error && <p role="alert" className="error-message">{error}</p>}
        {notice && <p role="status" className="platform-notice">{notice}</p>}

        {!data ? (
          <p className="helper">Consultando los respaldos de cada gimnasio…</p>
        ) : (
          <>
            {(sinCopia.length > 0 || fallidos.length > 0) && (
              <div className="backups-warnings">
                {sinCopia.length > 0 && (
                  <p className="helper">
                    Sin ninguna copia: <strong>{sinCopia.map((entry) => entry.gym.name).join(', ')}</strong>.
                  </p>
                )}
                {fallidos.map((entry) => (
                  <p className="helper" key={entry.gym.id}>
                    {entry.gym.name}: {entry.error}
                  </p>
                ))}
              </div>
            )}

            <div className="activity-filters">
              <Field label="Gimnasio">
                <select value={gymFilter} onChange={(event) => setGymFilter(event.target.value)}>
                  <option value="">Todos ({rows.length ? (data ?? []).reduce((sum, entry) => sum + entry.copies.length, 0) : 0} copias)</option>
                  {(data ?? []).map((entry) => (
                    <option key={entry.gym.id} value={entry.gym.id}>
                      {entry.gym.name} ({entry.copies.length})
                    </option>
                  ))}
                </select>
              </Field>
              {gymFilter && (
                <div className="backups-gym-actions">
                  {(() => {
                    const gym = listed.find((item) => item.id === gymFilter);
                    if (!gym) return null;
                    return (
                      <>
                        <button
                          className="btn primary"
                          disabled={!!busy}
                          onClick={() =>
                            void run(
                              'create',
                              async () => {
                                await api<Copy>(endpoint(gym), 'POST');
                              },
                              'Copia creada para ' + gym.name + '.',
                            )
                          }
                        >
                          <HardDrive size={16} aria-hidden="true" />
                          {busy === 'create' ? 'Creando…' : 'Crear copia'}
                        </button>
                        <button className="btn secondary" disabled={!!busy || !operable(gym)} onClick={() => setImporting(gym)}>
                          <Upload size={16} aria-hidden="true" />
                          Importar archivo
                        </button>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>

            {!rows.length ? (
              <Empty
                title="Sin copias guardadas"
                text={gymFilter ? 'Este gimnasio todavía no tiene ninguna copia.' : 'Elige un gimnasio y crea su primera copia.'}
              />
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Gimnasio</th>
                      <th>Tipo</th>
                      <th>Tamaño</th>
                      <th>Versión</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.gym.id + '/' + row.id}>
                        <td data-label="Fecha">
                          {new Date(row.created_at).toLocaleString('es-BO')}
                          <small className="activity-detail">{row.id}</small>
                        </td>
                        <td data-label="Gimnasio">{row.gym.name}</td>
                        <td data-label="Tipo">{kinds[row.kind] ?? row.kind}</td>
                        <td data-label="Tamaño">{size(row.bytes)}</td>
                        <td data-label="Versión">{row.version}</td>
                        <td>
                          <div className="platform-actions">
                            <button
                              className="btn secondary"
                              disabled={!!busy}
                              onClick={() =>
                                void run(
                                  row.id,
                                  () => download(endpoint(row.gym) + '/' + encodeURIComponent(row.id) + '/export', row.id + '.gympassbackup'),
                                  'Descarga iniciada.',
                                )
                              }
                            >
                              <Download size={16} aria-hidden="true" />
                              Descargar
                            </button>
                            <button
                              className="btn secondary"
                              disabled={!!busy || !operable(row.gym)}
                              title={operable(row.gym) ? undefined : 'Reactiva el gimnasio para restaurar.'}
                              onClick={() =>
                                void run(
                                  row.id,
                                  async () => {
                                    const preview = await api<Copy>(endpoint(row.gym) + '/' + encodeURIComponent(row.id) + '/inspect');
                                    setRestore({ row, preview });
                                  },
                                  'Revisa la copia antes de restaurarla.',
                                )
                              }
                            >
                              Restaurar
                            </button>
                            <button
                              className="btn secondary danger"
                              disabled={!!busy}
                              onClick={() => setRemoving(row)}
                              aria-label={'Borrar la copia del ' + new Date(row.created_at).toLocaleString('es-BO')}
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        <p className="helper activity-note">
          Restaurar reemplaza los datos del gimnasio por los de la copia y el servidor guarda antes una copia previa.
          Un gimnasio archivado o suspendido conserva sus copias: se pueden descargar y borrar, pero hay que
          reactivarlo para restaurar o importar.
        </p>
      </section>

      {importing && (
        <Modal title={'Importar una copia a ' + importing.name} onClose={() => { if (!busy) setImporting(null); }}>
          <p>
            Selecciona un archivo .gympassbackup de este gimnasio. Se verifica antes de añadirlo a la lista; los datos
            actuales no se tocan hasta que lo restaures.
          </p>
          <p className="helper">El archivo puede pesar hasta {backupTransferLimitLabel}.</p>
          <Form
            label="Importar y verificar"
            onCancel={() => { if (!busy) setImporting(null); }}
            onSubmit={async (form) => {
              const file = form.get('backup');
              if (!file || typeof file === 'string' || !/\.gympassbackup$/i.test(file.name))
                throw Error('Selecciona un archivo .gympassbackup.');
              if (!file.size || file.size > maxBackupTransferBytes)
                throw Error('El archivo debe contener un respaldo de hasta ' + backupTransferLimitLabel + '.');
              setBusy('import');
              try {
                await uploadBackup<Copy>(file, endpoint(importing) + '/import');
                setImporting(null);
                await refresh();
                setNotice('Copia importada y verificada. Ya aparece en la lista.');
              } finally {
                setBusy('');
              }
            }}
          >
            <Field label="Archivo de respaldo">
              <input name="backup" type="file" accept=".gympassbackup" required />
            </Field>
          </Form>
        </Modal>
      )}

      {restore && (
        <Modal title={'Restaurar ' + restore.row.gym.name} onClose={() => setRestore(null)}>
          <p>
            Se reemplazarán los datos de {restore.row.gym.name} por los de la copia del{' '}
            {new Date(restore.preview.created_at).toLocaleString('es-BO')}: {restore.preview.people} socios y{' '}
            {restore.preview.events} movimientos. El servidor guarda antes una copia previa.
          </p>
          <Form
            label="Restaurar copia"
            onCancel={() => setRestore(null)}
            onSubmit={async (form) => {
              if (form.get('confirm') !== 'RESTAURAR') throw Error('Escribe RESTAURAR para confirmar.');
              const result = await api<{ safety: string }>(
                endpoint(restore.row.gym) + '/' + encodeURIComponent(restore.row.id) + '/restore',
                'POST',
                { confirm: 'RESTAURAR', password: form.get('password') },
              );
              setRestore(null);
              await refresh();
              setNotice('Datos restaurados. Copia previa: ' + result.safety + '.');
            }}
          >
            <Field label="Confirmación" hint="Escribe RESTAURAR.">
              <input name="confirm" autoComplete="off" required pattern="RESTAURAR" />
            </Field>
            <Field label="Tu contraseña de superadministrador">
              <input name="password" type="password" autoComplete="current-password" required maxLength={200} />
            </Field>
          </Form>
        </Modal>
      )}

      {removing && (
        <Modal title="Borrar esta copia" onClose={() => setRemoving(null)}>
          <p>
            Se borra del servidor la copia de <strong>{removing.gym.name}</strong> del{' '}
            {new Date(removing.created_at).toLocaleString('es-BO')} ({size(removing.bytes)}). No se puede deshacer, y
            si no la descargaste antes no queda en ningún otro sitio.
          </p>
          <p className="helper">Los datos del gimnasio no se tocan: solo desaparece esta copia.</p>
          <div className="form-actions">
            <button type="button" className="btn secondary" onClick={() => setRemoving(null)}>
              Cancelar
            </button>
            <HoldButton
              className="secondary danger"
              warning={`La copia de ${removing.gym.name} del ${new Date(removing.created_at).toLocaleString('es-BO')} se borra del servidor y no se puede recuperar.`}
              disabled={!!busy}
              onConfirm={() => {
                const row = removing;
                setRemoving(null);
                void run(
                  row.id,
                  () => api(endpoint(row.gym) + '/' + encodeURIComponent(row.id), 'DELETE'),
                  'La copia se borró del servidor.',
                );
              }}
            >
              <Trash2 size={16} aria-hidden="true" /> <span>Borrar copia</span>
            </HoldButton>
          </div>
        </Modal>
      )}
    </>
  );
}
