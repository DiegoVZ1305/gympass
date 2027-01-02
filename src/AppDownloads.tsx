import { useEffect, useState } from 'react';
import { Download, Monitor, Smartphone } from './icons';
import { api } from './api';
import './styles/app-downloads.css';

type Installer = { name: string; version: string; bytes: number };
type Published = { android: Installer | null; windows: Installer | null };

const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024)) + ' MB';

/** Dentro de las aplicaciones la descarga se abre fuera, en el navegador del equipo. */
export const nativeApp = () =>
  /GymPASSConnection\/|GymPASS-(?:Android|iOS)\/|Electron\//.test(navigator.userAgent) ||
  'ReactNativeWebView' in window;

export default function AppDownloads() {
  // Lo publicado sale del servidor: al subir una entrega nueva desde el superadministrador los
  // botones cambian solos, sin recompilar la web.
  const [published, setPublished] = useState<Published | null>(null);
  const native = nativeApp();

  useEffect(() => {
    if (native) return;
    let current = true;
    // Un fallo aquí no es un error que mostrar: simplemente no se ofrece ninguna descarga.
    api<Published>('downloads')
      .then((result) => current && setPublished(result))
      .catch(() => current && setPublished({ android: null, windows: null }));
    return () => {
      current = false;
    };
  }, [native]);

  if (native || !published) return null;
  const options = [
    { installer: published.android, icon: Smartphone, title: 'Móvil Android', action: 'Descargar APK' },
    { installer: published.windows, icon: Monitor, title: 'Escritorio Windows', action: 'Descargar instalador' },
  ].filter((option) => option.installer);
  if (!options.length) return null;

  return (
    <section className="app-downloads" aria-labelledby="app-downloads-title">
      <h3 id="app-downloads-title">
        <Download size={18} aria-hidden="true" /> Descargas actuales
      </h3>
      <p>
        {options.length > 1
          ? 'Elige una de estas dos versiones actualizadas de GymPASS.'
          : 'La versión actualizada de GymPASS.'}
      </p>
      <div className="app-download-options">
        {options.map(({ installer, icon: Icon, title, action }) => (
          <a className="app-download" key={installer!.name} href={'/descargas/' + installer!.name} download>
            <Icon size={24} aria-hidden="true" />
            <span>
              <strong>{title}</strong>
              <small>
                {action} · v{installer!.version} · {megabytes(installer!.bytes)}
              </small>
            </span>
            <Download size={16} aria-hidden="true" />
          </a>
        ))}
      </div>
    </section>
  );
}
