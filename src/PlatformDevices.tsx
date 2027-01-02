import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, Monitor, RefreshCw, ShieldCheck, Smartphone, X } from './icons';
import { api } from './api';
import { Empty, Skeleton } from './ui';
import HoldButton from './HoldButton';

type Mode = 'isolated' | 'server';
type Device = {
  id: string;
  name: string;
  kind: 'desktop' | 'mobile';
  user_name: string;
  last_seen_at: number | null;
  version: string | null;
  manageable: boolean;
  supported: boolean;
  isolated: boolean;
  maybe_isolated: boolean;
  order: { mode: Mode; status: 'pending' | 'applied'; detail: string } | null;
};
type Lock = { device_name: string; device_id: string | null } | null;

const modes: Record<Mode, string> = { isolated: 'Local independiente', server: 'Servidor y copia automática' };
const when = (value: number) =>
  Date.now() - value < 2 * 60000 ? 'Conectado ahora' : 'Última conexión: ' + new Date(value).toLocaleString('es-BO');

/**
 * Los equipos vinculados a un gimnasio y en qué modo trabaja cada uno. El superadministrador deja
 * aquí la orden y el equipo la recoge solo: nadie escribe su contraseña en la recepción.
 */
export default function PlatformDevices({ gymId, operable, onChanged }: { gymId: string; operable: boolean; onChanged?: () => void }) {
  const [data, setData] = useState<{ devices: Device[]; lock: Lock } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const sequence = useRef(0);
  const path = 'platform/gyms/' + encodeURIComponent(gymId) + '/devices';
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const result = await api<{ devices: Device[]; lock: Lock }>(path);
      if (current !== sequence.current) return;
      setData(result);
      setError('');
    } catch (cause) {
      if (current === sequence.current) setError((cause as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void refresh();
    // El equipo aplica la orden por su cuenta: la ventana lo cuenta sin que haya que recargar.
    const timer = setInterval(() => void refresh(), 10000);
    return () => {
      clearInterval(timer);
      sequence.current++;
    };
  }, [refresh]);
  const run = async (device: Device, method: 'POST' | 'DELETE', mode?: Mode) => {
    if (busy) return;
    setBusy(device.id);
    try {
      await api(path + '/' + device.id + '/order', method, mode && { mode });
      await refresh();
      onChanged?.();
    } catch (cause) {
      await refresh();
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  };
  const taken = !!data?.lock || !!data?.devices.some((device) => device.order?.status === 'pending' && device.order.mode === 'isolated');
  return (
    <div className="platform-devices">
      <p className="helper">
        El equipo recibe la orden cuando tiene Internet, avisa un minuto en pantalla y se reinicia. Mientras uno trabaja en
        local independiente, nadie más entra al gimnasio y sus datos quedan solo en ese equipo.
      </p>
      {error && (
        <div className="error-message" role="alert">
          {error}
          <button className="text-btn" onClick={() => void refresh()}>
            Reintentar
          </button>
        </div>
      )}
      {!data && !error && <Skeleton rows={3} label="Cargando equipos" />}
      {data && !data.devices.length && (
        <Empty text="Todavía no hay equipos vinculados. Aparecen al iniciar sesión en GymPASS para Windows o Android." />
      )}
      {!!data?.devices.length && (
        <ul className="platform-device-list">
          {data.devices.map((device) => {
            const Icon = device.kind === 'desktop' ? Monitor : Smartphone;
            const pending = device.order?.status === 'pending' ? device.order : null;
            const back = device.isolated || device.maybe_isolated;
            return (
              <li key={device.id}>
                <Icon size={22} aria-hidden="true" />
                <div className="platform-device-info">
                  <strong>{device.name}</strong>
                  <small>
                    {[device.user_name, device.version && 'GymPASS ' + device.version, device.last_seen_at ? when(device.last_seen_at) : 'Sin conexiones']
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  <span>
                    {!device.manageable
                      ? 'Solo registra accesos: no cambia de modo.'
                      : device.maybe_isolated
                        ? 'Puede ser el equipo que tiene el uso exclusivo.'
                        : modes[device.isolated ? 'isolated' : 'server']}
                  </span>
                  {pending && (
                    <p className="platform-device-order" role="status">
                      <strong>Pendiente: pasar a {modes[pending.mode].toLowerCase()}.</strong>{' '}
                      {pending.detail ||
                        (device.supported ? 'Se aplicará cuando el equipo se conecte.' : 'Este equipo necesita GymPASS 6.5.0 o posterior para recibirla.')}
                    </p>
                  )}
                </div>
                {device.manageable && (
                  <div className="platform-actions">
                    {pending ? (
                      <button className="btn secondary" disabled={!!busy} onClick={() => void run(device, 'DELETE')}>
                        <X size={16} aria-hidden="true" /> Cancelar orden
                      </button>
                    ) : back ? (
                      <button className="btn primary" disabled={!!busy || !operable} onClick={() => void run(device, 'POST', 'server')}>
                        <Cloud size={16} aria-hidden="true" /> Volver al servidor
                      </button>
                    ) : (
                      <HoldButton
                        className="secondary"
                        disabled={!!busy || !operable || taken}
                        warning={`«${device.name}» se quedará con el gimnasio: nadie más podrá entrar, ni por la web ni con otro equipo, hasta que lo devuelvas al servidor.`}
                        onConfirm={() => run(device, 'POST', 'isolated')}
                      >
                        <ShieldCheck size={16} aria-hidden="true" /> Pasar a local independiente
                      </HoldButton>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <button className="text-btn" onClick={() => void refresh()}>
        <RefreshCw size={14} aria-hidden="true" /> Actualizar
      </button>
    </div>
  );
}
