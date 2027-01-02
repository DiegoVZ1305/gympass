import { useEffect, useState } from 'react';
import { Cloud, HardDrive, WifiOff } from './icons';
import { api } from './api';

/** Cambio de modo que pidió el superadministrador. `applies_at` es nulo mientras algo lo impida. */
export type WorkOrder = { mode: 'isolated' | 'server'; applies_at: number | null; detail: string };
type Sync = { linked: boolean; isolated?: boolean; online?: boolean; pending?: number; error?: string; conflict?: string; revoked?: boolean; work_order?: WorkOrder | null };
export default function ConnectionStatus({ platform = false, replica = false, onWorkOrder }: { platform?: boolean; replica?: boolean; onWorkOrder?: (order: WorkOrder | null) => void }) {
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [sync, setSync] = useState<Sync | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        const next = await api<Sync | { ok: boolean }>(replica ? 'cloud-sync/status' : 'health', 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setReachable(true);
          if ('linked' in next) {
            setSync(next);
            onWorkOrder?.(next.work_order ?? null);
          }
        }
      } catch {
        if (!controller.signal.aborted) setReachable(false);
      } finally { running = false; }
    };
    void refresh();
    // En Android la copia avisa sus cambios; contar lo pendiente la recorre entera, así que no se sondea.
    const native = 'ReactNativeWebView' in window;
    const timer = setInterval(() => void refresh(), native ? 60000 : 15000);
    const events = native ? ['gympass-replica', 'data-reloaded'] : [];
    events.forEach((name) => window.addEventListener(name, refresh));
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      events.forEach((name) => window.removeEventListener(name, refresh));
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [platform, replica]);
  const problem = reachable === false || sync?.revoked || !!sync?.conflict || !!sync?.error;
  const label = reachable === false
    ? 'Sin conexión al servidor'
    : replica ? sync?.isolated ? 'Local independiente · copia del gimnasio' : sync?.online && !problem ? 'Servidor conectado · copia local' : 'Servidor local · copia del gimnasio'
    : platform ? 'Servidor central'
    : 'Servidor local · computadora';
  const Icon = reachable === false ? WifiOff : platform ? Cloud : HardDrive;
  return (
    <span className={'connection-status' + (problem ? ' connection-warning' : '')} role="status" title={sync?.conflict || sync?.error || label}>
      <Icon size={16} aria-hidden="true" />
      <span>{reachable === null ? 'Comprobando conexión…' : label}{sync?.revoked ? ' · acceso revocado' : sync?.pending ? ` · ${sync.pending} pendientes` : ''}</span>
    </span>
  );
}
