import { useEffect, useState } from 'react';
import { api, uploadInstaller } from './api';
import { Field, Form, Modal } from './ui';
import { Download, Monitor, Smartphone, Trash2, Upload } from './icons';
import './styles/platform-installers.css';

type Installer = { name: string; platform: 'android' | 'windows'; version: string; bytes: number; modified: string };

const sistemas = {
  android: { label: 'Android', icon: Smartphone, extension: '.apk' },
  windows: { label: 'Windows', icon: Monitor, extension: '.exe' },
} as const;

const megabytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1) + ' MB';

/** El nombre es el contrato con la página: de él salen el sistema y la versión que se ofrece. */
function nombreValido(name: string) {
  return /^GymPASS-(?:Android-\d+\.\d+\.\d+\.apk|Setup-\d+\.\d+\.\d+\.exe)$/.test(name);
}

export default function PlatformInstallers() {
  const [installers, setInstallers] = useState<Installer[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState<{ name: string; fraction: number } | null>(null);
  const [removing, setRemoving] = useState<Installer | null>(null);

  const refresh = async () => {
    const result = await api<{ installers: Installer[] }>('platform/installers');
    setInstallers(result.installers);
  };

  useEffect(() => {
    refresh().catch((cause) => setError((cause as Error).message));
  }, []);

  const publicados = new Map<string, Installer>();
  for (const installer of installers ?? []) if (!publicados.has(installer.platform)) publicados.set(installer.platform, installer);

  const subir = async (file: File) => {
    if (!nombreValido(file.name))
      throw Error('El archivo debe llamarse GymPASS-Android-<versión>.apk o GymPASS-Setup-<versión>.exe, sin renombrar.');
    if (!file.size) throw Error('El archivo está vacío.');
    setError('');
    setNotice('');
    setProgress({ name: file.name, fraction: 0 });
    try {
      await uploadInstaller<{ installer: Installer }>(
        'platform/installers/' + encodeURIComponent(file.name),
        file,
        (fraction) => setProgress({ name: file.name, fraction }),
      );
      await refresh();
      setNotice(file.name + ' quedó publicado. La página ya ofrece esta versión.');
    } finally {
      setProgress(null);
    }
  };

  return (
    <section className="panel padded platform-installers">
      <header className="installers-heading">
        <div>
          <h2>Instaladores</h2>
          <p className="helper">
            Lo que esté aquí es lo que la página ofrece descargar. Se guardan fuera del código, así que un
            despliegue no los borra.
          </p>
        </div>
      </header>

      {error && <p role="alert" className="error-message">{error}</p>}
      {notice && <p role="status" className="platform-notice">{notice}</p>}

      <div className="installers-current">
        {(['android', 'windows'] as const).map((platform) => {
          const sistema = sistemas[platform];
          const actual = publicados.get(platform);
          const Icon = sistema.icon;
          return (
            <article className={'installer-slot' + (actual ? '' : ' vacio')} key={platform}>
              <h3>
                <Icon size={18} aria-hidden="true" /> {sistema.label}
              </h3>
              {actual ? (
                <>
                  <p className="installer-version">v{actual.version}</p>
                  <p className="helper">
                    {megabytes(actual.bytes)} · subido el {new Date(actual.modified).toLocaleDateString()}
                  </p>
                  <a className="btn secondary" href={'/descargas/' + actual.name} download>
                    <Download size={16} aria-hidden="true" />
                    Probar la descarga
                  </a>
                </>
              ) : (
                <p className="helper">
                  Sin publicar. La página no muestra el botón de {sistema.label} hasta que subas un{' '}
                  {sistema.extension}.
                </p>
              )}
              <label className={'btn primary image-upload installer-upload' + (progress ? ' disabled' : '')}>
                <Upload size={16} aria-hidden="true" />
                {actual ? 'Subir versión nueva' : 'Subir instalador'}
                <input
                  type="file"
                  accept={sistema.extension}
                  disabled={!!progress}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (!file) return;
                    subir(file).catch((cause) => setError((cause as Error).message));
                  }}
                />
              </label>
            </article>
          );
        })}
      </div>

      {progress && (
        <div className="installer-progress" role="status">
          <p>
            Subiendo {progress.name} · {Math.round(progress.fraction * 100)}%
          </p>
          {/* Son minutos de subida: cerrar la pestaña ahora la corta. */}
          <progress value={progress.fraction} max={1} />
          <p className="helper">No cierres esta pestaña hasta que termine.</p>
        </div>
      )}

      <h3 className="installers-subtitulo">Todo lo publicado</h3>
      {!installers ? (
        <p className="helper">Cargando…</p>
      ) : !installers.length ? (
        <p className="helper">Todavía no hay ningún instalador en el servidor.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Archivo</th>
                <th>Sistema</th>
                <th>Versión</th>
                <th>Tamaño</th>
                <th>Subido</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {installers.map((installer) => {
                const actual = publicados.get(installer.platform)?.name === installer.name;
                return (
                  <tr key={installer.name}>
                    <td data-label="Archivo">
                      {installer.name}
                      {actual && <span className="installer-actual">En la página</span>}
                    </td>
                    <td data-label="Sistema">{sistemas[installer.platform].label}</td>
                    <td data-label="Versión">{installer.version}</td>
                    <td data-label="Tamaño">{megabytes(installer.bytes)}</td>
                    <td data-label="Subido">{new Date(installer.modified).toLocaleDateString()}</td>
                    <td>
                      <button
                        className="btn secondary"
                        disabled={!!progress}
                        onClick={() => setRemoving(installer)}
                        aria-label={'Borrar ' + installer.name}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="helper">
        Cada pareja de instaladores ocupa unos 215 MB en el servidor. Borra las versiones viejas que ya nadie
        necesite.
      </p>

      {removing && (
        <Modal title={'Borrar ' + removing.name} onClose={() => setRemoving(null)}>
          {publicados.get(removing.platform)?.name === removing.name ? (
            <p>
              Es la versión que la página ofrece hoy para {sistemas[removing.platform].label}. Al borrarla, el botón
              pasa a ofrecer la versión anterior que quede publicada, o desaparece si no queda ninguna.
            </p>
          ) : (
            <p>Es una versión antigua: la página no la ofrece. Borrarla solo libera espacio en el servidor.</p>
          )}
          <Form
            label="Borrar del servidor"
            onCancel={() => setRemoving(null)}
            onSubmit={async () => {
              await api('platform/installers/' + encodeURIComponent(removing.name), 'DELETE');
              setRemoving(null);
              setNotice(removing.name + ' se borró del servidor.');
              await refresh();
            }}
          >
            <Field label="Archivo">
              <input value={removing.name} readOnly />
            </Field>
          </Form>
        </Modal>
      )}
    </section>
  );
}
