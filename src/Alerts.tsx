import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, CheckCheck, CircleAlert, Download, Info, Megaphone, MessageCircle, TriangleAlert } from './icons';
import { api } from './api';
import type { Alert } from '../lib/domain';
import { Modal, stamp } from './ui';
import AppDownloads, { nativeApp } from './AppDownloads';

const icons = { info: Info, warning: TriangleAlert, danger: CircleAlert };

/** Abrir la ventana encima de un diálogo o de un campo a medio escribir interrumpiría un cobro. */
function occupied() {
  const field = document.activeElement;
  return (
    !!document.querySelector('[role="dialog"]') ||
    ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && !!field.value)
  );
}

/**
 * Alerts are recomputed by the server from live state, so this panel never shows a condition
 * that has already cleared. Marking as read only hides the badge, never the alert itself.
 */
export default function Alerts({ timezone }: { timezone: string }) {
  const [open, setOpen] = useState(false),
    [alerts, setAlerts] = useState<Alert[]>([]),
    [unread, setUnread] = useState(0),
    [error, setError] = useState(''),
    [expanded, setExpanded] = useState<string[]>([]),
    [popup, setPopup] = useState<Alert | null>(null);
  // «Más tarde» la aparta hasta volver a abrir GymPASS; «Entendido» la marca como leída.
  const postponed = useRef(new Set<string>());
  const panel = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null);

  async function load() {
    try {
      const result = await api<{ alerts: Alert[]; unread: number }>('alerts');
      setAlerts(result.alerts);
      setUnread(result.unread);
      setError('');
      const waiting = result.alerts.filter(
        (alert) => !alert.read && (alert.display === 'popup' || alert.display === 'download'),
      );
      setPopup((current) => {
        // Un aviso retirado o leído en otra pantalla se cierra solo.
        if (current) return waiting.find((alert) => alert.key === current.key) || null;
        return occupied() ? null : waiting.find((alert) => !postponed.current.has(alert.key)) || null;
      });
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('data-reloaded', refresh);
    window.addEventListener('focus', refresh);
    // Las apps reciben los avisos en segundo plano, y una ventana aplazada espera a que se desocupe.
    const timer = setInterval(refresh, 60000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('data-reloaded', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node))
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  async function markRead(keys: string[]) {
    if (!keys.length) return;
    try {
      await api('alerts/read', 'POST', { keys });
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    }
  }

  function closePopup(read: boolean) {
    if (!popup) return;
    postponed.current.add(popup.key);
    setPopup(null);
    if (read) void markRead([popup.key]);
  }

  return (
    <div className="alerts">
      <button
        ref={button}
        className="icon-btn alerts-trigger"
        aria-label={unread ? `Alertas: ${unread} sin leer` : 'Alertas'}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Bell size={18} />
        {!!unread && <span className="alerts-badge">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="alerts-panel" ref={panel} role="dialog" aria-label="Centro de alertas">
          <div className="alerts-head">
            <strong>Alertas</strong>
            {!!unread && (
              <button className="text-btn" onClick={() => markRead(alerts.filter((a) => !a.read).map((a) => a.key))}>
                <CheckCheck size={15} /> Marcar todas
              </button>
            )}
          </div>
          {error ? (
            <p className="error-message" role="alert">
              {error}
            </p>
          ) : !alerts.length ? (
            <p className="alerts-empty">Todo en orden. No hay alertas activas.</p>
          ) : (
            <ul>
              {alerts.map((alert) => {
                // Un aviso de GymPASS no describe el estado del gimnasio, así que se distingue a simple vista.
                const Icon = alert.kind === 'announcement' ? Megaphone : icons[alert.severity];
                const long = alert.detail.length > 180 || alert.detail.split('\n').length > 4;
                const full = expanded.includes(alert.key);
                return (
                  <li
                    key={alert.key}
                    className={(alert.read ? 'read' : '') + (alert.kind === 'announcement' ? ' announcement' : '')}
                  >
                    <span className={'alert-icon ' + alert.severity}>
                      <Icon size={17} />
                    </span>
                    <div>
                      <strong>{alert.title}</strong>
                      <p className={long && !full ? 'clamped' : undefined}>{alert.detail}</p>
                      {long && (
                        <button
                          type="button"
                          className="text-btn alert-more"
                          aria-expanded={full}
                          onClick={() =>
                            setExpanded((keys) => (full ? keys.filter((key) => key !== alert.key) : [...keys, alert.key]))
                          }
                        >
                          {full ? 'Leer menos' : 'Leer más'}
                        </button>
                      )}
                      <small>{stamp(alert.at, timezone, true)}</small>
                    </div>
                    <div className="alert-actions">
                      {alert.whatsapp && (
                        <a
                          className="btn small whatsapp"
                          href={`https://wa.me/${encodeURIComponent(alert.whatsapp.phone)}?text=${encodeURIComponent(alert.whatsapp.text)}`}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => void markRead([alert.key])}
                        >
                          <MessageCircle size={14} /> Avisar
                        </a>
                      )}
                      {alert.href && (
                        <a
                          className="text-btn"
                          href={alert.href}
                          onClick={() => {
                            setOpen(false);
                            void markRead([alert.key]);
                          }}
                        >
                          Ver
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {popup &&
        createPortal(
          <Modal title={popup.title} className="announcement-popup" onClose={() => closePopup(false)}>
            {/* El foco va al texto: un lector de códigos termina en Enter y cerraría el aviso sin leerlo. */}
            <div className="announcement-popup-text" data-autofocus tabIndex={-1}>
              {popup.detail}
            </div>
            {popup.display === 'download' && !nativeApp() && <AppDownloads />}
            <div className="button-row">
              <button className="btn secondary" onClick={() => closePopup(false)}>
                Más tarde
              </button>
              <button
                className={'btn ' + (popup.display === 'download' && nativeApp() ? 'secondary' : 'primary')}
                onClick={() => closePopup(true)}
              >
                Entendido
              </button>
              {popup.display === 'download' && nativeApp() && (
                <a className="btn primary" href="https://gympass.site/#descargas" target="_blank" rel="noreferrer">
                  <Download size={16} /> Descargar
                </a>
              )}
            </div>
          </Modal>,
          document.body,
        )}
    </div>
  );
}
