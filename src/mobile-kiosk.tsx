import { useEffect, useState } from 'react';
import { api } from './api';
import type { Bootstrap } from '../lib/domain';
import Kiosk from './Kiosk';

export function StartPlatformKiosk() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const reload = async () => { setData(await api<Bootstrap>('bootstrap?compact=1')); setError(''); };
  useEffect(() => { void reload().catch(cause => setError(cause.message)); const refresh = () => void reload().catch(() => {});
    const changed = (event: Event) => { if ((event as CustomEvent).detail === 'data') refresh(); };
    window.addEventListener('gympass-replica', changed);
    const timer = setInterval(refresh, 300000);
    return () => { clearInterval(timer); window.removeEventListener('gympass-replica', changed); };
  }, []);
  if (error) return <main><p role="alert">{error}</p><a href="#access">Volver a Recepción</a></main>;
  return data ? <Kiosk data={data} reload={reload} /> : <p>Abriendo acceso automático…</p>;
}
