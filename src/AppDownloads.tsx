import { Download, Monitor, Smartphone } from './icons';
import './styles/app-downloads.css';

// Del propio dominio: el servidor los entrega desde /descargas, no desde GitHub.
const version = '5.9.9';
const androidApk = `/descargas/GymPASS-Android-${version}.apk`;
const windowsSetup = `/descargas/GymPASS-Setup-${version}.exe`;

export default function AppDownloads() {
  if (
    /GymPASSConnection\/|GymPASS-(?:Android|iOS)\/|Electron\//.test(navigator.userAgent) ||
    'ReactNativeWebView' in window
  )
    return null;

  return (
    <section className="app-downloads" aria-labelledby="app-downloads-title">
      <h3 id="app-downloads-title">
        <Download size={18} aria-hidden="true" /> Descargas actuales
      </h3>
      <p>Elige una de estas dos versiones actualizadas de GymPASS.</p>
      <div className="app-download-options">
        <a className="app-download" href={androidApk} download>
          <Smartphone size={24} aria-hidden="true" />
          <span>
            <strong>Móvil Android</strong>
            <small>Descargar APK · v{version}</small>
          </span>
          <Download size={16} aria-hidden="true" />
        </a>
        <a className="app-download" href={windowsSetup} download>
          <Monitor size={24} aria-hidden="true" />
          <span>
            <strong>Escritorio Windows</strong>
            <small>Descargar instalador · v{version}</small>
          </span>
          <Download size={16} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
