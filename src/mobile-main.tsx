import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { installMobileTransport } from './mobile-transport';
import { setPlatformContext } from './platform-context';
import { applyPreferences } from './preferences';
import { api } from './api';
import { installAndroidShell } from './android-shell';
import './styles/index.css';

installMobileTransport();
applyPreferences();
installAndroidShell();

async function start() {
  const context = await api<{ gym_id: string }>('mobile/context');
  setPlatformContext({ gymId: context.gym_id });
  createRoot(document.getElementById('root')!).render(<React.StrictMode><React.Suspense fallback={<p>Abriendo GymPASS…</p>}><App onLogout={() => location.reload()} /></React.Suspense></React.StrictMode>);
}
void start().catch(error => {
  const root = document.getElementById('root')!;
  const message = document.createElement('p');
  message.textContent = 'No se pudo abrir la copia local: ' + error.message;
  const login = document.createElement('button');
  login.className = 'btn primary';
  login.textContent = 'Volver a iniciar sesión';
  login.onclick = async () => {
    login.disabled = true;
    try { await api('auth/logout', 'POST'); login.textContent = 'Abriendo el acceso…'; }
    catch (cause) { message.textContent = (cause as Error).message; login.disabled = false; }
  };
  root.replaceChildren(message, login);
});
