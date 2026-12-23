import { useEffect, useRef, useState } from 'react';
import { Download, HardDrive, RefreshCw, Trash2, Upload } from './icons';
import HoldButton from './HoldButton';
import { maxBackupTransferBytes, backupTransferLimitLabel } from '../lib/backup-limits';
import { api, download, uploadBackup } from './api';
import { Empty, Field, Form, Modal, Skeleton } from './ui';

type Copy = {
  id: string;
  created_at: number;
  version: string;
  kind: string;
  people?: number;
  events?: number;
  invitations?: number;
  schema?: number;
  bytes?: number;
  /** Una copia subida a mano: no la borra la limpieza diaria. */
  imported?: boolean;
  gyms?: number;
  databases?: number;
};
type Backups = { copies: Copy[]; last?: Copy | null; error?: string };
const size = (bytes?: number) =>
  bytes === undefined
    ? '—'
    : bytes < 1024 * 1024
      ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
      : bytes < 1024 * 1024 * 1024
        ? (bytes / (1024 * 1024)).toFixed(1) + ' MB'
        : (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';

export default function PlatformBackups({
  gymName,
  suspended = false,
  onRestored,
  canRestore = false,
  global = false,
  gymId,
}: {
  gymName: string;
  suspended?: boolean;
  onRestored?: () => Promise<void>;
  canRestore?: boolean;
  global?: boolean;
  gymId?: string;
}) {
  const [data, setData] = useState<Backups | null>(null);
  const [restore, setRestore] = useState<Copy | null>(null);
  const [removing, setRemoving] = useState<Copy | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const endpoint = global ? 'platform/backups' : gymId ? 'platform/gyms/' + encodeURIComponent(gymId) + '/backups' : 'backups';
  const refresh = async () => {
    const current = ++sequence.current;
    try {
      const next = await api<Backups>(endpoint);
      if (current !== sequence.current) return;
      setData(next);
      setError('');
    } catch (cause) {
      if (current === sequence.current) setError((cause as Error).message);
    }
  };
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, []);
  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel platform-backups">
      <div className="panel-heading">
        <div>
          <h2>Respaldos de {gymName}</h2>
          <p>
            {global ? 'Las copias completas incluyen el registro central y todos los gimnasios.' : 'Las copias incluyen los datos y archivos de este gimnasio. Las cuentas y los permisos se administran en el registro central.'}
          </p>
        </div>
        <div className="platform-actions">
          <button
            className="btn secondary"
            disabled={busy}
            aria-label="Actualizar respaldos"
            onClick={() => void perform(refresh)}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          {!global && (
            <button className="btn secondary" disabled={busy || suspended} onClick={() => setImportOpen(true)}>
              <Upload size={16} aria-hidden="true" />
              Usar respaldo descargado
            </button>
          )}
          {global && (
            <button className="btn secondary" disabled={busy} onClick={() => { setNotice(''); setUploadOpen(true); }}>
              <Upload size={16} aria-hidden="true" />
              Subir copia guardada
            </button>
          )}
          {global ? (
            /* La copia completa pide la contraseña del superadministrador: se confirma en su propia ventana. */
            <button className="btn primary" disabled={busy} onClick={() => { setNotice(''); setCreateOpen(true); }}>
              <HardDrive size={16} aria-hidden="true" />
              Crear copia de todo GymPASS
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  const copy = await api<Copy>(endpoint, 'POST');
                  await refresh();
                  setNotice('Respaldo creado: ' + copy.id);
                })
              }
            >
              <HardDrive size={16} aria-hidden="true" />
              {busy ? 'Procesando…' : 'Crear respaldo'}
            </button>
          )}
        </div>
      </div>
      {suspended && (
        <p className="helper">
          El gimnasio está suspendido. Puedes crear, consultar y descargar copias. Reactívalo para importar o restaurar
          un respaldo.
        </p>
      )}
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {data?.error && (
        <p className="error-message" role="alert">
          {data.error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <Skeleton rows={3} label="Cargando respaldos" />}
      {data &&
        (!data.copies.length ? (
          <Empty
            text={
              global
                ? 'Todavía no hay ninguna copia completa. Créala ahora o espera a la copia automática del día.'
                : 'Crea el primer respaldo de este gimnasio.'
            }
          />
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Tamaño</th>
                  {!global && <th>Versión</th>}
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {data.copies.map((copy) => (
                  <tr key={copy.id}>
                    <td data-label="Fecha">
                      {new Date(copy.created_at).toLocaleString()}
                      {!global && <small>{copy.id}</small>}
                      {/* La fecha de una copia subida es la del dia en que se tomo, no la de hoy:
                          sin decirlo, aparece en medio de la lista como si fuera una mas. */}
                      {global && copy.imported && <small>Subida a mano · no la borra la limpieza diaria</small>}
                    </td>
                    <td data-label="Tamaño">{size(copy.bytes)}</td>
                    {!global && <td data-label="Versión">{copy.version}</td>}
                    <td>
                      <div className="platform-actions">
                        <button
                          className="btn secondary"
                          disabled={busy}
                          onClick={() =>
                            void perform(() =>
                              download(
                                endpoint + '/' + encodeURIComponent(copy.id) + '/export',
                                copy.id + (global ? '.tar.gz' : '.gympassbackup'),
                              ),
                            )
                          }
                        >
                          <Download size={16} aria-hidden="true" />
                          Descargar
                        </button>
                        {canRestore && (
                          <button
                            className="btn secondary"
                            disabled={busy || suspended}
                            onClick={() =>
                              void perform(async () => {
                                const preview = await api<Copy>(endpoint + '/' + encodeURIComponent(copy.id) + '/inspect');
                                setRestore(preview);
                              })
                            }
                          >
                            Restaurar
                          </button>
                        )}
                        {global && (
                          <button
                            className="btn secondary danger"
                            disabled={busy}
                            onClick={() => setRemoving(copy)}
                            aria-label={'Borrar la copia del ' + new Date(copy.created_at).toLocaleString('es-BO')}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      {global && (
        <p className="helper">
          <button type="button" className="btn secondary" onClick={() => setHelpOpen(true)}>
            Cómo reponer la plataforma con una copia
          </button>
        </p>
      )}
      {global && (
        <p className="helper">
          Cada copia guarda la plataforma entera de ese día. El servidor conserva las últimas catorce y borra las más
          viejas al guardar la copia automática del día; borrar aquí una copia libera su espacio de inmediato. Las
          fotos que una copia comparte con otra solo desaparecen cuando se borra la última que las usa.
        </p>
      )}
      {removing && (
        <Modal title="Borrar esta copia de la plataforma" onClose={() => { if (!busy) setRemoving(null); }}>
          <p>
            Se borra del servidor la copia del <strong>{new Date(removing.created_at).toLocaleString('es-BO')}</strong>{' '}
            ({size(removing.bytes)}). No se puede deshacer, y si no la descargaste antes no queda en ningún otro sitio.
          </p>
          <p className="helper">
            Los datos vivos de la plataforma y de los gimnasios no se tocan: solo desaparece esta copia.
          </p>
          <div className="form-actions">
            <button type="button" className="btn secondary" disabled={busy} onClick={() => setRemoving(null)}>
              Cancelar
            </button>
            <HoldButton
              className="secondary danger"
              warning={`La copia del ${new Date(removing.created_at).toLocaleString('es-BO')} se borra del servidor y no se puede recuperar.`}
              disabled={busy}
              onConfirm={() => {
                const copy = removing;
                setRemoving(null);
                void perform(async () => {
                  await api(endpoint + '/' + encodeURIComponent(copy.id), 'DELETE');
                  await refresh();
                  setNotice('La copia se borró del servidor.');
                });
              }}
            >
              <Trash2 size={16} aria-hidden="true" /> <span>Borrar copia</span>
            </HoldButton>
          </div>
        </Modal>
      )}
      {uploadOpen && (
        <Modal title="Subir una copia guardada de todo GymPASS" onClose={() => { if (!busy) setUploadOpen(false); }}>
          <p>
            Selecciona el archivo <strong>.tar.gz</strong> que descargaste antes. El servidor lo desempaqueta en una
            carpeta aparte y lo revisa entero —el hash de cada archivo, el registro central y la base de cada
            gimnasio— antes de añadirlo a la lista.
          </p>
          <p className="helper">
            Los datos vivos no se tocan: esto solo deja la copia guardada y comprobada en el servidor. Reponerla encima
            de la plataforma es un paso aparte, con el servidor parado; está explicado en «Cómo reponer la plataforma
            con una copia». El archivo puede pesar hasta {backupTransferLimitLabel} y la revisión tarda varios minutos.
          </p>
          <Form
            label="Subir y comprobar"
            onCancel={() => { if (!busy) setUploadOpen(false); }}
            onSubmit={async (form) => {
              const file = form.get('archive');
              if (!file || typeof file === 'string' || !/\.tar\.gz$/i.test(file.name))
                throw Error('Selecciona el archivo .tar.gz de una copia de plataforma.');
              if (!file.size || file.size > maxBackupTransferBytes)
                throw Error('El archivo debe contener una copia de hasta ' + backupTransferLimitLabel + '.');
              setBusy(true);
              setNotice('');
              try {
                const copy = await uploadBackup<Copy>(file, 'platform/backups/import');
                setUploadOpen(false);
                await refresh();
                setNotice(
                  'Copia comprobada y guardada: ' +
                    new Date(copy.created_at).toLocaleString('es-BO') +
                    (copy.gyms ? ', con ' + copy.gyms + (copy.gyms === 1 ? ' gimnasio' : ' gimnasios') : '') +
                    '. No la borra la limpieza diaria.',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="Archivo de la copia">
              <input name="archive" type="file" accept=".gz,.tar.gz,application/gzip" required />
            </Field>
          </Form>
        </Modal>
      )}
      {helpOpen && (
        <Modal title="Cómo reponer la plataforma con una copia" onClose={() => setHelpOpen(false)} wide>
          <p>
            Desde aquí se puede <strong>crear</strong>, <strong>descargar</strong>, <strong>subir</strong> y{' '}
            <strong>comprobar</strong> una copia completa. El último paso —poner esa copia en el lugar de la
            plataforma— no se puede hacer desde el panel: cambia la base que el propio servidor tiene abierta, así que
            exige el servidor parado y un directorio de datos nuevo y vacío.
          </p>
          <ol>
            <li>
              <strong>Consigue la copia.</strong> Descárgala con el botón «Descargar» de esta lista, o súbela con
              «Subir copia guardada» si la tienes fuera del hosting; al subirla queda comprobada archivo por archivo.
            </li>
            <li>
              <strong>Para el servidor</strong> de GymPASS. Mientras siga encendido, el paso siguiente se niega: lo
              comprueba solo.
            </li>
            <li>
              <strong>Extrae el .tar.gz</strong> en un directorio nuevo. Dentro tiene que quedar{' '}
              <code>platform.sqlite</code>, la carpeta <code>tenants</code> y <code>complete.json</code>.
            </li>
            <li>
              <strong>Ejecuta la reposición</strong> apuntando al directorio extraído y a un directorio de datos nuevo
              y vacío: <code>node scripts/platform-restore.ts --snapshot &lt;copia&gt; --data &lt;directorio-nuevo&gt;</code>
              . El script vuelve a validar todo, cierra las sesiones y las invitaciones que estaban abiertas, y deja
              anotada la reposición en la actividad.
            </li>
            <li>
              <strong>Apunta el servidor</strong> a ese directorio nuevo y enciéndelo. Todos tendrán que volver a
              entrar, porque las sesiones de la copia quedaron cerradas.
            </li>
          </ol>
          <p className="helper">
            Las contraseñas, las claves de credenciales y las fotos viajan dentro de la copia: quien tenga el archivo
            tiene la plataforma. Guárdalo donde guardarías la llave del gimnasio.
          </p>
          <div className="form-actions">
            <button type="button" className="btn secondary" onClick={() => setHelpOpen(false)}>
              Entendido
            </button>
          </div>
        </Modal>
      )}
      {createOpen && (
        <Modal title="Copia de todo GymPASS" onClose={() => { if (!busy) setCreateOpen(false); }}>
          <p>
            Se prepara en el servidor una copia coordinada del registro central y de todos los gimnasios, tomada en el
            mismo instante. La operación puede tardar; después la descargas desde esta misma lista.
          </p>
          <p className="helper">
            Si solo quieres la copia de un gimnasio, créala en «Copia de cada gimnasio»: ahí cada uno tiene su propio
            archivo.
          </p>
          <Form
            label="Crear copia de todo GymPASS"
            onCancel={() => { if (!busy) setCreateOpen(false); }}
            onSubmit={async (form) => {
              setBusy(true);
              setNotice('');
              try {
                const copy = await api<Copy>(endpoint, 'POST', { password: form.get('password') });
                setCreateOpen(false);
                await refresh();
                setNotice(
                  'Copia de todo GymPASS guardada en el servidor el ' +
                    new Date(copy.created_at).toLocaleString('es-BO') +
                    '. Ya se puede descargar.',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="Tu contraseña de superadministrador">
              <input name="password" type="password" autoComplete="current-password" required maxLength={200} />
            </Field>
          </Form>
        </Modal>
      )}
      {importOpen && (
        <Modal title="Usar respaldo descargado" onClose={() => { if (!busy) setImportOpen(false); }}>
          <p>Selecciona un archivo .gympassbackup de este gimnasio. Se verificará antes de añadirlo a la lista de respaldos.</p>
          <p className="helper">Importar conserva los datos actuales. El archivo puede pesar hasta {backupTransferLimitLabel}.</p>
          <Form
            label="Importar y verificar"
            onCancel={() => { if (!busy) setImportOpen(false); }}
            onSubmit={async (form) => {
              const file = form.get('backup');
              if (!file || typeof file === 'string' || !/\.gympassbackup$/i.test(file.name))
                throw Error('Selecciona un archivo .gympassbackup.');
              if (!file.size || file.size > maxBackupTransferBytes)
                throw Error('El archivo debe contener un respaldo de hasta ' + backupTransferLimitLabel + '.');
              setBusy(true);
              setNotice('');
              try {
                const copy = await uploadBackup<Copy>(file, endpoint + '/import');
                setImportOpen(false);
                await refresh();
                if (canRestore && !suspended) setRestore(copy);
                else setNotice('Respaldo importado y verificado. Un superadministrador en modo soporte puede restaurarlo.');
              } finally {
                setBusy(false);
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
        <Modal title={'Restaurar ' + gymName} onClose={() => setRestore(null)}>
          <p>
            Se reemplazarán los datos operativos de este gimnasio por la copia del{' '}
            {new Date(restore.created_at).toLocaleString()}: {restore.people} socios y {restore.events} movimientos. El
            servidor prepara una copia previa.
          </p>
          <Form
            label="Restaurar respaldo"
            onCancel={() => setRestore(null)}
            onSubmit={async (form) => {
              if (form.get('confirm') !== 'RESTAURAR') throw Error('Escribe RESTAURAR para confirmar.');
              const result = await api<{ safety: string; restart: boolean }>(
                endpoint + '/' + encodeURIComponent(restore.id) + '/restore',
                'POST',
                { confirm: 'RESTAURAR', password: form.get('password') },
              );
              setRestore(null);
              await refresh();
              await onRestored?.();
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
    </section>
  );
}
