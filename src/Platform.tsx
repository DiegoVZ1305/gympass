import HoldButton from './HoldButton';
import { Fragment, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  Community,
  Download,
  FileCheck2,
  History,
  Home,
  Group,
  Fingerprint,
  LogOut,
  Palette,
  Megaphone,
  Plus,
  RefreshCw,
  RotateCcw,
  KeyRound,
  ShieldCheck,
  Trash2,
  Users,
  Volume2,
  Wallet,
  HardDrive,
  Pencil,
  Ticket,
} from './icons';
import BrandLogo from './BrandLogo';
import AppDownloads from './AppDownloads';
import ConnectionStatus from './ConnectionStatus';
import ThemeToggle from './ThemeToggle';
import PhoneField from './PhoneField';
import { api, HttpError } from './api';
import { Empty, Field, Form, Modal, Skeleton } from './ui';
import { setPlatformContext } from './platform-context';
import './styles/platform.css';
import { dropGymParam } from './gym-url';
const App = lazy(() => import('./App'));
const PlatformKiosk = lazy(() => import('./PlatformKiosk'));
const PlatformMembers = lazy(() => import('./PlatformMembers'));
const PlatformAnnouncements = lazy(() => import('./PlatformAnnouncements'));
const PlatformBackups = lazy(() => import('./PlatformBackups'));
const CloudSync = lazy(() => import('./CloudSync'));
const PlatformBilling = lazy(() => import('./PlatformBilling'));
const PlatformTerms = lazy(() => import('./PlatformTerms'));
const PlatformMemberCharts = lazy(() => import('./PlatformMemberCharts'));
const PlatformInstallers = lazy(() => import('./PlatformInstallers'));
const PlatformCalendar = lazy(() => import('./PlatformCalendar'));
const PlatformSecurity = lazy(() => import('./PlatformSecurity'));
const PlatformSounds = lazy(() => import('./PlatformSounds'));
const PlatformOverview = lazy(() => import('./PlatformOverview'));
const PlatformAccounts = lazy(() => import('./PlatformAccounts'));
const PlatformSessions = lazy(() => import('./PlatformSessions'));
const PlatformHealth = lazy(() => import('./PlatformHealth'));
const PlatformGymBackups = lazy(() => import('./PlatformGymBackups'));
const PlatformActivity = lazy(() => import('./PlatformActivity'));
const Appearance = lazy(() => import('./Appearance'));
const PlatformBillingSummary = lazy(() =>
  import('./PlatformBilling').then((module) => ({ default: module.PlatformBillingSummary })),
);

type CentralUser = { id: string; email: string; name: string; global_role: 'superadmin' | 'user' };

/**
 * Doce secciones no caben en una fila de pestanas: la barra acababa desplazandose en horizontal y
 * media docena quedaba fuera de la vista. Viven en una columna lateral, agrupadas por el tipo de
 * trabajo, donde entran todas con su nombre completo y queda sitio para las que vengan.
 */
const sections = [
  { id: 'resumen', group: 'General', label: 'Resumen', icon: Home, title: 'Resumen de la plataforma', hint: 'Las cifras de todos los gimnasios y lo que pide atención.' },
  { id: 'gimnasios', group: 'General', label: 'Gimnasios', icon: Building2, title: 'Gimnasios', hint: 'Administra accesos, usuarios y soporte de la plataforma.' },
  { id: 'socios', group: 'General', label: 'Socios', icon: Users, title: 'Socios por gimnasio', hint: 'Cuántas personas activas tiene cada gimnasio.' },
  { id: 'mensualidades', group: 'General', label: 'Mensualidades', icon: Wallet, title: 'Mensualidades', hint: 'Lo cobrado y lo pendiente de cada gimnasio.' },
  { id: 'agenda', group: 'General', label: 'Agenda', icon: CalendarClock, title: 'Agenda', hint: 'Instalaciones, reuniones y visitas, con aviso por correo.' },
  { id: 'instaladores', group: 'Publicación', label: 'Instaladores', icon: Download, title: 'Instaladores', hint: 'Las versiones que la página ofrece descargar.' },
  { id: 'sonidos', group: 'Publicación', label: 'Sonidos', icon: Volume2, title: 'Sonidos y voces de acceso', hint: 'Las voces y los audios que suenan en el lector de cada gimnasio.' },
  { id: 'avisos', group: 'Publicación', label: 'Avisos', icon: Megaphone, title: 'Avisos a los gimnasios', hint: 'Mensajes que aparecen en la campana de cada gimnasio.' },
  { id: 'cuentas', group: 'Acceso', label: 'Cuentas', icon: Group, title: 'Cuentas centrales', hint: 'Quién puede entrar a la plataforma y a qué gimnasios.' },
  { id: 'sesiones', group: 'Acceso', label: 'Sesiones', icon: Fingerprint, title: 'Sesiones abiertas', hint: 'Qué equipos están dentro ahora mismo.' },
  { id: 'respaldos', group: 'Sistema', label: 'Respaldos', icon: HardDrive, title: 'Respaldos', hint: 'Las copias de cada gimnasio y la de toda la plataforma.' },
  { id: 'mantenimiento', group: 'Sistema', label: 'Mantenimiento', icon: History, title: 'Mantenimiento', hint: 'Salud del servidor y registro de actividad.' },
  { id: 'apariencia', group: 'Sistema', label: 'Apariencia', icon: Palette, title: 'Apariencia del panel', hint: 'El color y el modo con los que ves tu panel central.' },
] as const;
type Section = (typeof sections)[number]['id'];

type Gym = {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended' | 'provisioning';
  role?: string;
  created_at: number;
  archived: boolean;
  deleted: boolean;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  terms_accepted_at: number | null;
  terms_accepted_name: string;
  member_count?: number | null;
  /** Un dispositivo en «Local independiente» tiene el gimnasio en uso exclusivo. */
  local_lock?: { device_kind: 'desktop' | 'mobile'; device_name: string; claimed_at: number } | null;
  clients?: { kind: 'web' | 'desktop' | 'mobile'; version: string; last_seen_at: number }[];
};
type Status = {
  mode: 'platform' | 'local';
  protocol: number;
  user: CentralUser | null;
  gyms: Gym[];
  kiosk?: { id: string; name: string };
  replica_required?: boolean;
};
type Selection = { gym: Gym; supportToken?: string; expiresAt?: number };
type Editor =
  | { kind: 'create' | 'backup' | 'password' | 'security' }
  | { kind: 'edit' | 'members' | 'support' | 'gym-backups' | 'terms' | 'purge'; gym: Gym }
  | { kind: 'billing'; gym: { id: string; name: string } };
const statuses = { active: 'Activo', suspended: 'Suspendido', provisioning: 'En preparación' };

function tokenFromHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (params.has('invite')) return { kind: 'invite' as const, token: params.get('invite')! };
  if (params.has('recover') || params.has('recovery'))
    return { kind: 'recover' as const, token: params.get('recover') || params.get('recovery')! };
  return null;
}

function mayLeave() {
  return (
    !document.querySelector('[data-dirty="true"]') ||
    confirm('Hay cambios sin guardar. ¿Descartarlos y cambiar de gimnasio?')
  );
}

function writeGymUrl(gymId?: string) {
  const url = new URL(location.origin + location.pathname + location.search + location.hash);
  if (gymId) url.searchParams.set('gym', gymId);
  else url.searchParams.delete('gym');
  history.replaceState(null, '', url.pathname + url.search + (gymId ? '#dashboard' : ''));
}

export default function Platform() {
  const [mode, setMode] = useState<'loading' | 'local' | 'platform' | 'error' | 'link'>('loading');
  const [status, setStatus] = useState<Status | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [linkToken, setLinkToken] = useState(tokenFromHash);
  const [existingAccount, setExistingAccount] = useState(false);
  /** Contraseña aceptada y código pendiente: el acceso se completa en dos pasos. */
  const [totpStep, setTotpStep] = useState<{ challenge: string; name: string; remember: boolean } | null>(null);
  const [forgot, setForgot] = useState(false);
  const [scope, setScope] = useState<'active' | 'archived' | 'deleted'>('active');
  /** En el teléfono las secciones viven detrás de un botón: trece pestañas se comían la pantalla. */
  const [navOpen, setNavOpen] = useState(false);
  const [busyGym, setBusyGym] = useState('');
  // La lista de gimnasios sigue siendo la portada: es a lo que se entra a trabajar. El resumen
  // queda primero en la barra, a un clic, y no cuesta una lectura de todas las bases al entrar.
  const [section, setSection] = useState<Section>('gimnasios');
  const [billingLocked, setBillingLocked] = useState(false);
  const billingPending = useRef(false);
  const [search, setSearch] = useState('');
  const requestSequence = useRef(0);
  const selected = useRef<Selection | null>(null);
  selected.current = selection;

  const enter = useCallback((next: Selection) => {
    setPlatformContext({ gymId: next.gym.id, ...(next.supportToken ? { supportToken: next.supportToken } : {}) });
    setSelection(next);
    setEditor(null);
    setError('');
    writeGymUrl(next.gym.id);
  }, []);

  const refresh = useCallback(
    async (autoOpen = false) => {
      const sequence = ++requestSequence.current;
      try {
        const next = await api<Status>('platform/status' + (scope === 'active' ? '' : '?scope=' + scope));
        if (sequence !== requestSequence.current) return;
        if (next.mode === 'local') {
          setPlatformContext(null);
          setMode(next.replica_required ? 'link' : 'local');
          return;
        }
        if (next.mode !== 'platform' || next.protocol !== 1)
          throw Error('Este servidor necesita una versión compatible de GymPASS.');
        setStatus(next);
        setMode('platform');
        setError('');
        if (next.user?.global_role === 'superadmin') {
          const updateCounts = (counts: Record<string, number | null>) => {
            if (sequence !== requestSequence.current) return;
            setStatus(current => current?.user?.global_role === 'superadmin' && current.user.id === next.user?.id
              ? { ...current, gyms: current.gyms.map(gym => ({ ...gym, member_count: counts[gym.id] ?? null })) }
              : current);
          };
          void api<{ counts: Record<string, number | null> }>('platform/gym-member-counts' + (scope === 'active' ? '' : '?scope=' + scope))
            .then(result => updateCounts(result.counts || {}))
            .catch(() => updateCounts({}));
        }
        let entered = false;
        if (autoOpen && next.user?.global_role === 'user' && !tokenFromHash()) {
          const allowed = next.gyms.filter((gym) => gym.status === 'active');
          const requested = new URLSearchParams(location.search).get('gym');
          const gym = allowed.find((item) => item.id === requested) || (allowed.length === 1 ? allowed[0] : undefined);
          if (gym) {
            enter({ gym });
            entered = true;
          }
        }
        // El enlace directo solo sirve con sesión y pertenencia: sin ellas, o si no abrió ningún gimnasio, no se deja en la barra.
        if (!entered && (!next.user || (autoOpen && !tokenFromHash()))) dropGymParam();
        if (!next.user) {
          setPlatformContext(null);
          setSelection(null);
        }
      } catch (cause) {
        if (sequence !== requestSequence.current) return;
        if (cause && typeof cause === 'object' && 'status' in cause && cause.status === 404) {
          setPlatformContext(null);
          setMode('local');
        } else {
          setError((cause as Error).message);
          setMode((previous) => (previous === 'loading' ? 'error' : previous));
        }
      }
    },
    [enter, scope],
  );

  useEffect(() => {
    void refresh(true);
    const hashChanged = () => {
      setLinkToken(tokenFromHash());
      setExistingAccount(false);
    };
    const expired = () => {
      requestSequence.current++;
      setPlatformContext(null);
      setSelection(null);
      setNotice('Tu acceso terminó. Vuelve a entrar o elige un gimnasio disponible.');
      void refresh(false);
    };
    window.addEventListener('hashchange', hashChanged);
    window.addEventListener('session-expired', expired);
    return () => {
      requestSequence.current++;
      window.removeEventListener('hashchange', hashChanged);
      window.removeEventListener('session-expired', expired);
    };
  }, [refresh]);


  useEffect(() => {
    if (!selection?.expiresAt) return;
    const remaining = selection.expiresAt - Date.now();
    const timer = setTimeout(
      () => {
        setPlatformContext(null);
        setSelection(null);
        writeGymUrl();
        setNotice('El tiempo de soporte terminó. Puedes abrir otra sesión indicando el motivo.');
      },
      Math.max(0, remaining),
    );
    return () => clearTimeout(timer);
  }, [selection?.supportToken, selection?.expiresAt]);

  const leave = async () => {
    if (!mayLeave() || busy) return;
    setBusy(true);
    setError('');
    try {
      if (selected.current?.supportToken)
        await api('platform/support/' + encodeURIComponent(selected.current.supportToken), 'DELETE');
      setPlatformContext(null);
      setSelection(null);
      writeGymUrl();
      await refresh(false);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    if (!mayLeave() || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('platform/logout', 'POST');
      setPlatformContext(null);
      setSelection(null);
      setEditor(null);
      setScope('active');
      setSection('gimnasios');
      setSearch('');
      writeGymUrl();
      await refresh(false);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const login = async (form: FormData) => {
    const remember = form.has('remember');
    try {
      await api('platform/login', 'POST', {
        email: form.get('email'),
        password: form.get('password'),
        remember,
      });
    } catch (cause) {
      // La contraseña estaba bien y la cuenta tiene segundo factor: falta el código.
      if (cause instanceof HttpError && cause.data?.totp_required) {
        setTotpStep({ challenge: cause.data.challenge, name: cause.data.name ?? '', remember });
        setError('');
        return;
      }
      throw cause;
    }
    await refresh(true);
    setNotice('');
  };

  if (mode === 'loading')
    return (
      <div className="loading-screen">
        <Skeleton rows={3} label="Abriendo GymPASS" />
      </div>
    );
  if (mode === 'local') return <App />;
  if (mode === 'link') return <CloudSync initial />;
  if (status?.kiosk) return <PlatformKiosk gymId={status.kiosk.id} />;
  if (mode === 'error')
    return (
      <main className="loading-screen">
        <h1>No pudimos conectar</h1>
        <p role="alert">{error}</p>
        <button className="btn primary" onClick={() => void refresh(true)}>
          Reintentar
        </button>
      </main>
    );

  const superadmin = status?.user?.global_role === 'superadmin';
  const seccion = sections.find((item) => item.id === section) ?? sections[0];
  /** Baja o restauración de un gimnasio, con el panel recargado al terminar. */
  async function runOnGym(gym: Gym, work: () => Promise<unknown>) {
    setBusyGym(gym.id);
    setError('');
    try {
      await work();
      await refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusyGym('');
    }
  }
  const loginFields = (
    <>
      <Field label="Correo electrónico">
        <input type="email" name="email" autoComplete="username" required maxLength={254} />
      </Field>
      <Field label="Contraseña">
        <input type="password" name="password" autoComplete="current-password" required maxLength={200} />
      </Field>
      <label className="check-inline">
        <input type="checkbox" name="remember" defaultChecked /> Mantener sesión durante 30 días
      </label>
    </>
  );

  if (linkToken || !status?.user)
    return (
      <div className="auth-layout platform-auth">
        <section className="auth-story">
          <a className="brand" href="#">
            <BrandLogo />
          </a>
          <div className="auth-copy">
            <h1>
              Tu gimnasio.
              <br />
              Cada visita cuenta.
            </h1>
            <p>Socios, recepción y visitas en el gimnasio que administras.</p>
          </div>
          <p className="auth-foot">GymPASS / ACCESO AL GIMNASIO</p>
        </section>
        <main className="auth-main">
          <div className="auth-card">
            <ThemeToggle />
            <ConnectionStatus platform />
            <span className="auth-icon">
              <ShieldCheck size={24} aria-hidden="true" />
            </span>
            <h2>
              {totpStep
                ? 'Código de seguridad'
                : linkToken?.kind === 'recover'
                ? 'Restablecer contraseña'
                : linkToken
                  ? 'Aceptar invitación'
                  : forgot
                    ? 'Recuperar tu cuenta'
                    : 'Iniciar sesión'}
            </h2>
            {notice && <p role="status">{notice}</p>}
            {error && (
              <p className="error-message" role="alert">
                {error}
              </p>
            )}
            {linkToken?.kind === 'recover' ? (
              <Form
                label="Guardar nueva contraseña"
                onSubmit={async (form) => {
                  if (form.get('password') !== form.get('confirm')) throw Error('Las contraseñas no coinciden.');
                  await api('platform/recovery/accept', 'POST', {
                    token: linkToken.token,
                    password: form.get('password'),
                  });
                  history.replaceState(null, '', location.pathname);
                  setLinkToken(null);
                  setNotice('Contraseña restablecida. Inicia sesión con tu nueva contraseña.');
                  await refresh(false);
                }}
              >
                <Field label="Nueva contraseña" hint="Entre 6 y 200 caracteres.">
                  <input
                    name="password"
                    type="password"
                    minLength={6}
                    maxLength={200}
                    autoComplete="new-password"
                    required
                  />
                </Field>
                <Field label="Repetir contraseña">
                  <input
                    name="confirm"
                    type="password"
                    minLength={6}
                    maxLength={200}
                    autoComplete="new-password"
                    required
                  />
                </Field>
              </Form>
            ) : linkToken && !existingAccount ? (
              <>
                <p>
                  {status?.user
                    ? 'Acepta con la cuenta ' + status.user.email + '.'
                    : 'Crea tu contraseña para entrar. Si ya tienes una cuenta de GymPASS, inicia sesión primero.'}
                </p>
                <Form
                  label="Aceptar invitación"
                  onSubmit={async (form) => {
                    await api('platform/invitations/accept', 'POST', {
                      token: linkToken.token,
                      ...(status?.user ? {} : { name: form.get('name') || undefined, password: form.get('password') }),
                    });
                    history.replaceState(null, '', location.pathname);
                    setLinkToken(null);
                    setNotice('Invitación aceptada. Ya puedes acceder al gimnasio con tu cuenta.');
                    await refresh(true);
                  }}
                >
                  {!status?.user && (
                    <>
                      <Field label="Tu nombre">
                        <input name="name" autoComplete="name" maxLength={120} />
                      </Field>
                      <Field label="Crea tu contraseña" hint="Entre 6 y 200 caracteres.">
                        <input
                          name="password"
                          type="password"
                          autoComplete="new-password"
                          minLength={6}
                          maxLength={200}
                          required
                        />
                      </Field>
                    </>
                  )}
                </Form>
                {!status?.user && (
                  <button className="text-btn" onClick={() => setExistingAccount(true)}>
                    Ya tengo cuenta: iniciar sesión
                  </button>
                )}
                {status?.user && (
                  <button className="text-btn" onClick={() => void logout()} disabled={busy}>
                    Usar otra cuenta
                  </button>
                )}
              </>
            ) : forgot ? (
              <>
                <p>
                  Escribe el correo de tu cuenta y te enviamos un enlace para crear una contraseña nueva. El enlace
                  sirve una sola vez y vence en 24 horas.
                </p>
                <Form
                  label="Enviarme el enlace"
                  onSubmit={async (form) => {
                    await api('platform/recovery/request', 'POST', { email: form.get('email') });
                    setForgot(false);
                    setNotice(
                      'Si esa cuenta existe, el enlace ya va camino a su correo. Revisa también el correo no deseado.',
                    );
                  }}
                >
                  <Field label="Correo electrónico">
                    <input type="email" name="email" autoComplete="username" required maxLength={254} />
                  </Field>
                </Form>
                <button className="text-btn" onClick={() => setForgot(false)}>
                  Volver a iniciar sesión
                </button>
              </>
            ) : totpStep ? (
              <>
                <p>
                  {totpStep.name ? 'Hola, ' + totpStep.name + '. ' : ''}Abre tu aplicación de códigos y escribe el de
                  seis cifras. Si perdiste el teléfono, usa uno de tus códigos de recuperación.
                </p>
                <Form
                  label="Entrar"
                  onSubmit={async (form) => {
                    await api('platform/login/verify', 'POST', {
                      challenge: totpStep.challenge,
                      code: form.get('code'),
                      remember: totpStep.remember,
                    });
                    setTotpStep(null);
                    await refresh(true);
                    setNotice('');
                  }}
                >
                  <Field label="Código" hint="Seis cifras, o un código de recuperación como 1234-5678.">
                    <input
                      name="code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      maxLength={12}
                      autoFocus
                    />
                  </Field>
                </Form>
                <button
                  className="text-btn"
                  onClick={() => {
                    setTotpStep(null);
                    setError('');
                  }}
                >
                  Volver a empezar
                </button>
              </>
            ) : (
              <>
                {linkToken && <p>Inicia sesión con el correo al que se envió la invitación.</p>}
                <Form
                  label="Iniciar sesión"
                  onSubmit={async (form) => {
                    await login(form);
                    setExistingAccount(false);
                  }}
                >
                  {loginFields}
                </Form>
                <button
                  className="text-btn"
                  onClick={() => {
                    setNotice('');
                    setError('');
                    setForgot(true);
                  }}
                >
                  Olvidé mi contraseña
                </button>
                {linkToken && (
                  <button className="text-btn" onClick={() => setExistingAccount(false)}>
                    Volver a la invitación
                  </button>
                )}
              </>
            )}
            <p className="helper legal-note">
              GymPASS está en fase beta. Al entrar aceptas los{' '}
              <a href="/privacidad.html" target="_blank" rel="noopener noreferrer">
                términos de uso y la política de privacidad
              </a>
              , que explican qué hacemos con los datos y en qué casos el servicio puede cerrarse. ¿No
              conoces GymPASS todavía?{' '}
              <a href="/info" target="_blank" rel="noopener noreferrer">
                Mira qué hace y cuánto cuesta
              </a>
              .
            </p>
            {!linkToken && <AppDownloads />}
          </div>
        </main>
      </div>
    );

  if (selection)
    return (
      <div className={'platform-operational' + (selection.supportToken ? ' platform-support' : superadmin ? '' : ' platform-member')}>
        <div className="platform-context-bar" aria-label="Gimnasio actual">
          <div>
            <BrandLogo />
            <span>
              {selection.supportToken
                ? 'Soporte · ' + status.user.name + (selection.gym.status === 'suspended' ? ' · Solo lectura' : '')
                : status.user.name}
            </span>
          </div>
          <div className="platform-actions">
            {superadmin && <button className="btn secondary" disabled={busy} onClick={() => void leave()}>
              <ArrowLeft size={16} aria-hidden="true" />
              {selection.supportToken ? 'Terminar soporte' : 'Volver a gimnasios'}
            </button>}
            <button className="btn secondary" disabled={busy} onClick={() => void logout()}>
              <LogOut size={16} aria-hidden="true" />
              Cerrar sesión
            </button>
          </div>
          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}
        </div>
        <App
          key={selection.gym.id + ':' + status.user.id + ':' + (selection.supportToken || 'member')}
          onLogout={() => {
            setPlatformContext(null);
            setSelection(null);
            writeGymUrl();
            void refresh(false);
          }}
        />
      </div>
    );

  const openSection = (next: Section) => {
    setNotice('');
    setError('');
    setSection(next);
  };
  return (
    <div className={'platform-page' + (superadmin ? ' platform-console' : '')}>
      <header className="platform-header">
        <a className="brand" href="#">
          <BrandLogo />
        </a>
        <div className="platform-actions">
          <ConnectionStatus platform />
          <ThemeToggle />
          <span className="platform-user">{status.user.name}</span>
          <button className="btn secondary" onClick={() => setEditor({ kind: 'password' })}>
            <KeyRound size={16} aria-hidden="true" />
            <span>Cambiar contraseña</span>
          </button>
          <button className="btn secondary" onClick={() => setEditor({ kind: 'security' })}>
            <ShieldCheck size={16} aria-hidden="true" />
            <span>Seguridad</span>
          </button>
          <button className="btn secondary" disabled={busy} onClick={() => void logout()}>
            <LogOut size={16} aria-hidden="true" />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </header>
      <div className="console-body">
        {superadmin && (
          <>
          <button
            type="button"
            className="console-nav-toggle"
            aria-expanded={navOpen}
            aria-controls="console-nav"
            onClick={() => setNavOpen((open) => !open)}
          >
            <Group size={18} aria-hidden="true" />
            <span>Secciones · {seccion.label}</span>
          </button>
          <nav
            className={'console-nav' + (navOpen ? ' abierta' : '')}
            id="console-nav"
            aria-label="Secciones de la plataforma"
          >
            {sections.map(({ id, group, label, icon: Icon }, index) => (
              <Fragment key={id}>
                {/* El titulo del grupo solo encabeza la primera seccion que lo estrena. */}
                {sections[index - 1]?.group !== group && <p className="console-nav-group">{group}</p>}
                <button
                  type="button"
                  className={'console-nav-item' + (section === id ? ' activa' : '')}
                  aria-current={section === id ? 'page' : undefined}
                  onClick={() => {
                    setNavOpen(false);
                    openSection(id);
                  }}
                >
                  <Icon size={18} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              </Fragment>
            ))}
          </nav>
          </>
        )}
      <main className="platform-main" id="main-content">
        <header className="platform-heading">
          <div>
            <h1>{superadmin ? seccion.title : 'Elige tu gimnasio'}</h1>
            <p>{superadmin ? seccion.hint : 'Tu cuenta tiene acceso a estos gimnasios.'}</p>
          </div>
          <div className="platform-actions">
            <button
              className="btn secondary"
              disabled={busy}
              onClick={() => void refresh(false)}
              aria-label="Actualizar gimnasios"
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
            {/* Solo la accion principal de la seccion abierta: el resto vive en su propia seccion. */}
            {superadmin && section === 'gimnasios' && (
              <button
                className="btn primary"
                onClick={() => {
                  setNotice('');
                  setEditor({ kind: 'create' });
                }}
              >
                <Plus size={16} aria-hidden="true" />
                Crear gimnasio
              </button>
            )}
            {superadmin && section === 'respaldos' && (
              <button className="btn secondary" onClick={() => setEditor({ kind: 'backup' })}>
                <HardDrive size={16} aria-hidden="true" />
                Copia de plataforma
              </button>
            )}
          </div>
        </header>
        {notice && (
          <p role="status" className="platform-notice">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        {superadmin && section === 'socios' && <PlatformMemberCharts gyms={status.gyms} />}
        {superadmin && section === 'mensualidades' && (
          <PlatformBillingSummary onOpen={(gym) => setEditor({ kind: 'billing', gym })} />
        )}
        {superadmin && section === 'agenda' && (
          <PlatformCalendar gyms={status.gyms.map((gym) => ({ id: gym.id, name: gym.name }))} />
        )}
        {superadmin && section === 'instaladores' && <PlatformInstallers />}
        {superadmin && section === 'sonidos' && <PlatformSounds />}
        {superadmin && section === 'resumen' && (
          <PlatformOverview
            onSection={(next) => {
              setNotice('');
              setError('');
              if (sections.some((item) => item.id === next)) setSection(next as Section);
            }}
          />
        )}
        {superadmin && section === 'cuentas' && <PlatformAccounts currentUserId={status.user.id} />}
        {superadmin && section === 'sesiones' && <PlatformSessions />}
        {superadmin && section === 'avisos' && (
          <section className="panel padded">
            <p>
              Escribe un aviso y aparecerá en la campana de alertas de cada gimnasio: mantenimientos programados,
              actualizaciones o cualquier cosa que deban saber.
            </p>
            <PlatformAnnouncements gyms={status.gyms.map((gym) => ({ id: gym.id, name: gym.name }))} />
          </section>
        )}
        {superadmin && section === 'respaldos' && <PlatformGymBackups gyms={status.gyms} />}
        {superadmin && section === 'apariencia' && (
          <>
            <p className="helper console-note">
              Esto cambia solo tu panel central, en este navegador. La apariencia de cada gimnasio se
              configura dentro del gimnasio y la comparten sus dispositivos.
            </p>
            <Appearance />
          </>
        )}
        {superadmin && section === 'mantenimiento' && <PlatformHealth />}
        {superadmin && section === 'mantenimiento' && <PlatformActivity gyms={status.gyms} />}
        {/* La lista de gimnasios es la seccion inicial, y la unica que ve una cuenta sin
            superadministrador: para ella no hay secciones que elegir. */}
        {superadmin && section !== 'gimnasios' ? null : (
          <>
        <div className="platform-billing-filters">
          <Field label="Buscar gimnasio">
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </Field>
          {superadmin && (
            <Field label="Mostrar">
              <select
                value={scope}
                onChange={(event) => setScope(event.target.value as 'active' | 'archived' | 'deleted')}
              >
                <option value="active">Gimnasios en servicio</option>
                <option value="archived">Gimnasios archivados</option>
                <option value="deleted">Gimnasios dados de baja</option>
              </select>
            </Field>
          )}
        </div>
        {!status.gyms.length ? (
          <Empty
            title={
              !superadmin
                ? 'Sin gimnasios disponibles'
                : scope === 'archived'
                  ? 'Sin gimnasios archivados'
                  : scope === 'deleted'
                    ? 'Sin gimnasios dados de baja'
                    : 'Todavía no hay gimnasios'
            }
            text={
              !superadmin
                ? 'Solicita al administrador de tu gimnasio una cuenta con acceso.'
                : scope === 'archived'
                  ? 'Los gimnasios archivados aparecerán aquí y podrán restaurarse.'
                  : scope === 'deleted'
                    ? 'Los gimnasios que des de baja aparecerán aquí con todos sus datos, listos para restaurarse.'
                    : 'Crea un gimnasio y la cuenta de su primer administrador.'
            }
          />
        ) : (
          <div className="platform-gym-list">
            {status.gyms
              .filter((gym) => (gym.name + ' ' + gym.slug).toLocaleLowerCase().includes(search.toLocaleLowerCase()))
              .map((gym) => (
                <section className="panel platform-gym" key={gym.id}>
                  <div className="platform-gym-identity">
                    <Community size={24} aria-hidden="true" />
                    <div>
                      <h2>{gym.name}</h2>
                      <p>
                        {superadmin
                          ? gym.slug
                          : gym.role === 'admin'
                            ? 'Administrador'
                            : gym.role === 'operator'
                              ? 'Cajero'
                              : 'Consulta'}
                      </p>
                      {superadmin && !!gym.clients?.length && (
                        <p className="platform-member-count">
                          <Download size={15} aria-hidden="true" />
                          <span>
                            {gym.clients
                              .map(
                                (client) =>
                                  ({ desktop: 'Windows', mobile: 'Android', web: 'Web' })[client.kind] +
                                  ' ' +
                                  client.version,
                              )
                              .join(' · ')}{' '}
                            <small>
                              visto {new Date(Math.max(...gym.clients.map((c) => c.last_seen_at))).toLocaleDateString('es-BO')}
                            </small>
                          </span>
                        </p>
                      )}
                      {superadmin && !!gym.created_at && (
                        <p className="platform-member-count">
                          <CalendarClock size={15} aria-hidden="true" />
                          <span>
                            Cuenta creada el{' '}
                            <strong>{new Date(gym.created_at).toLocaleDateString('es-BO')}</strong>
                          </span>
                        </p>
                      )}
                      {superadmin && (
                        <p className={'platform-terms-chip' + (gym.terms_accepted_at ? ' aceptado' : '')}>
                          <FileCheck2 size={15} aria-hidden="true" />
                          <span>
                            Términos:{' '}
                            <strong>
                              {gym.terms_accepted_at
                                ? 'aceptados por ' +
                                  (gym.terms_accepted_name || 'el gimnasio') +
                                  ' · ' +
                                  new Date(gym.terms_accepted_at).toLocaleDateString('es-BO')
                                : 'pendientes'}
                            </strong>
                          </span>
                        </p>
                      )}
                      {superadmin && (
                        <p className="platform-member-count">
                          <Users size={15} aria-hidden="true" />
                          <span>Socios registrados: <strong>{gym.member_count === undefined
                            ? 'Consultando…'
                            : gym.member_count === null ? 'No disponible' : gym.member_count.toLocaleString('es-BO')}</strong></span>
                        </p>
                      )}
                      {gym.local_lock && (
                        <p className="platform-lock-chip">
                          <ShieldCheck size={15} aria-hidden="true" />
                          <span>
                            En uso exclusivo por <strong>{gym.local_lock.device_name}</strong>, en modo local
                            independiente desde el {new Date(gym.local_lock.claimed_at).toLocaleDateString('es-BO')}.
                            Nadie más entra hasta que ese dispositivo vuelva al modo con servidor.
                          </span>
                        </p>
                      )}
                    </div>
                    <span className={'platform-state platform-state-' + gym.status}>
                      {gym.deleted ? 'Dado de baja' : gym.archived ? 'Archivado' : statuses[gym.status]}
                    </span>
                  </div>
                  <div className="platform-actions">
                    {superadmin && !gym.deleted && (
                      <button className="btn secondary fab" onClick={() => setEditor({ kind: 'terms', gym })}>
                        <FileCheck2 size={16} aria-hidden="true" />
                        <span>Términos</span>
                      </button>
                    )}
                    {superadmin && <button className="btn secondary fab" disabled={gym.status === 'provisioning'} onClick={() => setEditor({ kind: 'gym-backups', gym })}><HardDrive size={16} aria-hidden="true" /><span>Respaldos</span></button>}
                    {superadmin && gym.deleted ? (
                      <>
                        <button className="btn secondary fab" onClick={() => setEditor({ kind: 'billing', gym })}>
                          <Ticket size={16} aria-hidden="true" />
                          <span>Cuenta GymPASS</span>
                        </button>
                        <button
                          className="btn primary"
                          disabled={busyGym === gym.id}
                          onClick={() =>
                            void runOnGym(gym, () =>
                              api('platform/gyms/' + encodeURIComponent(gym.id) + '/restore', 'POST'),
                            )
                          }
                        >
                          <RotateCcw size={16} aria-hidden="true" /> {busyGym === gym.id ? 'Restaurando…' : 'Restaurar'}
                        </button>
                        <button
                          className="btn secondary danger fab"
                          disabled={busyGym === gym.id}
                          onClick={() => setEditor({ kind: 'purge', gym })}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                          <span>Eliminar para siempre</span>
                        </button>
                      </>
                    ) : superadmin ? (
                      <>
                        <button className="btn secondary fab" onClick={() => setEditor({ kind: 'edit', gym })}>
                          <Pencil size={16} aria-hidden="true" />
                          <span>Editar</span>
                        </button>
                        <button className="btn secondary fab" onClick={() => setEditor({ kind: 'billing', gym })}>
                          <Ticket size={16} aria-hidden="true" />
                          <span>Cuenta GymPASS</span>
                        </button>
                        <button className="btn secondary fab" onClick={() => setEditor({ kind: 'members', gym })}>
                          <Users size={16} aria-hidden="true" />
                          <span>Usuarios</span>
                        </button>
                        <button
                          className="btn primary"
                          disabled={gym.status === 'provisioning' || gym.archived}
                          onClick={() => setEditor({ kind: 'support', gym })}
                        >
                          Abrir soporte
                        </button>
                        {gym.local_lock && (
                          <HoldButton
                            className="secondary fab"
                            warning={`Libera «${gym.name}» para que vuelva a entrar todo el mundo. Úsalo solo si ${gym.local_lock.device_name} se perdió, se rompió o se reinstaló: lo que ese dispositivo guardó mientras estuvo aislado sigue únicamente en él y no se sincronizará solo.`}
                            disabled={busyGym === gym.id}
                            onConfirm={() => {
                              void runOnGym(gym, () =>
                                api('platform/gyms/' + encodeURIComponent(gym.id) + '/local-lock', 'DELETE'),
                              );
                            }}
                          >
                            <ShieldCheck size={16} aria-hidden="true" />{' '}
                            <span>{busyGym === gym.id ? 'Liberando…' : 'Liberar uso exclusivo'}</span>
                          </HoldButton>
                        )}
                        <HoldButton
                          className="secondary danger fab"
                          warning={`«${gym.name}» saldrá del panel, nadie podrá operarlo y dejará de cobrarse desde el mes siguiente. Sus datos se conservan.`}
                          disabled={busyGym === gym.id}
                          onConfirm={() => {
                            void runOnGym(gym, () => api('platform/gyms/' + encodeURIComponent(gym.id), 'DELETE'));
                          }}
                        >
                          <Trash2 size={16} aria-hidden="true" /> <span>{busyGym === gym.id ? 'Dando de baja…' : 'Dar de baja'}</span>
                        </HoldButton>
                      </>
                    ) : gym.role === 'admin' && !gym.terms_accepted_at ? (
                      <>
                        <span className="platform-terms-chip">
                          <FileCheck2 size={15} aria-hidden="true" />
                          <span>Términos pendientes de aceptar</span>
                        </span>
                        <button className="btn primary" onClick={() => setEditor({ kind: 'terms', gym })}>
                          Revisar y aceptar
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn primary"
                        disabled={gym.status !== 'active' || !!gym.local_lock}
                        onClick={() => enter({ gym })}
                      >
                        {gym.local_lock ? 'En uso exclusivo' : 'Entrar a ' + gym.name}
                      </button>
                    )}
                  </div>
                </section>
              ))}
          </div>
        )}
        {status.gyms.length > 0 &&
          !status.gyms.some((gym) =>
            (gym.name + ' ' + gym.slug).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
          ) && <Empty title="Sin coincidencias" text="Prueba con otro nombre o identificador." />}
        </>
        )}
      </main>
      </div>
      {editor?.kind === 'create' && (
        <Modal title="Crear gimnasio" onClose={() => setEditor(null)}>
          <Form
            label="Crear gimnasio y administrador"
            onCancel={() => setEditor(null)}
            onSubmit={async (form) => {
              const { admin_password_confirmation, ...input } = Object.fromEntries(form);
              if (input.admin_password !== admin_password_confirmation) throw Error('Las contraseñas no coinciden.');
              await api('platform/gyms', 'POST', input);
              setNotice('Gimnasio creado. El administrador ya puede iniciar sesión y crear a su personal.');
              setEditor(null);
              await refresh(false);
            }}
          >
            <Field label="Nombre del gimnasio">
              <input name="name" required minLength={2} maxLength={120} />
            </Field>
            <Field label="Identificador" hint="Letras minúsculas, números y guiones. Ejemplo: gimnasio-centro.">
              <input name="slug" required minLength={2} maxLength={80} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" />
            </Field>
            <Field label="Nombre del primer administrador">
              <input name="admin_name" required maxLength={120} autoComplete="name" />
            </Field>
            <Field label="Correo del administrador">
              <input name="admin_email" type="email" required maxLength={254} autoComplete="email" />
            </Field>
            <Field label="Contraseña del administrador" hint="Entre 6 y 200 caracteres.">
              <input
                name="admin_password"
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                maxLength={200}
              />
            </Field>
            <Field label="Repetir contraseña">
              <input
                name="admin_password_confirmation"
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                maxLength={200}
              />
            </Field>
            <p className="helper">
              Entrega el correo y la contraseña al administrador. Podrá gestionar el gimnasio y crear sus usuarios desde
              Configuración.
            </p>
          </Form>
        </Modal>
      )}
      {editor?.kind === 'edit' && (
        <Modal title={'Editar ' + editor.gym.name} onClose={() => setEditor(null)}>
          <Form
            onCancel={() => setEditor(null)}
            onSubmit={async (form) => {
              await api('platform/gyms/' + encodeURIComponent(editor.gym.id), 'PATCH', Object.fromEntries(form));
              setEditor(null);
              await refresh(false);
            }}
          >
            <Field label="Nombre del gimnasio">
              <input name="name" required maxLength={120} defaultValue={editor.gym.name} />
            </Field>
            <Field label="Identificador estable">
              <input readOnly value={editor.gym.slug} />
            </Field>
            <Field label="Contacto de cobros">
              <input name="contact_name" maxLength={120} defaultValue={editor.gym.contact_name} />
            </Field>
            <Field label="Correo de contacto">
              <input name="contact_email" type="email" maxLength={254} defaultValue={editor.gym.contact_email} />
            </Field>
            <PhoneField
              label="Teléfono de contacto"
              name="contact_phone"
              defaultValue={editor.gym.contact_phone}
              hint="Elige el país y escribe el número sin el código. Con él se recuerda el cobro por WhatsApp."
            />
            {editor.gym.status !== 'provisioning' && (
              <Field label="Estado" hint="Suspender bloquea el acceso del gimnasio y conserva sus datos.">
                <select name="status" defaultValue={editor.gym.status}>
                  <option value="active">Activo</option>
                  <option value="suspended">Suspendido</option>
                </select>
              </Field>
            )}
          </Form>
          <Form
            label={editor.gym.archived ? 'Restaurar gimnasio' : 'Archivar gimnasio'}
            onSubmit={async () => {
              if (
                !confirm(
                  editor.gym.archived
                    ? '¿Restaurar este gimnasio? Si está activo, se reanudarán los cargos desde este mes.'
                    : '¿Archivar este gimnasio? Dejará de operar y conservará todos sus datos y su deuda.',
                )
              )
                return;
              await api('platform/gyms/' + encodeURIComponent(editor.gym.id), 'PATCH', {
                archived: !editor.gym.archived,
              });
              setEditor(null);
              await refresh(false);
            }}
          >
            <p className="helper">
              Archivar impide operar, conserva el historial y detiene cargos desde el mes siguiente. Restaurar respeta
              el estado de suspensión.
            </p>
          </Form>
        </Modal>
      )}
      {editor?.kind === 'billing' && (
        <Modal
          title={'Mensualidades · ' + editor.gym.name}
          wide
          protectChanges={!billingLocked}
          onClose={() => {
            if (billingPending.current)
              alert('Hay un pago pendiente de confirmación. Reintenta el mismo pago antes de cerrar la cuenta.');
            else setEditor(null);
          }}
        >
          <PlatformBilling
            key={status.user.id + ':' + editor.gym.id}
            userId={status.user.id}
            gymId={editor.gym.id}
            gymName={editor.gym.name}
            onPendingChange={(pending) => {
              billingPending.current = pending;
              setBillingLocked(pending);
            }}
          />
        </Modal>
      )}
      {editor?.kind === 'security' && (
        <PlatformSecurity email={status.user.email} onClose={() => setEditor(null)} />
      )}
      {editor?.kind === 'purge' && (
        <Modal title={'Eliminar para siempre ' + editor.gym.name} onClose={() => setEditor(null)}>
          <p>
            Se borra del servidor <strong>todo</strong> lo de «{editor.gym.name}»: su base de datos con socios, pagos
            y accesos, sus fotos y su marca, sus respaldos, sus cuentas de acceso y su cuenta de cobros con el
            historial de pagos. No se puede deshacer.
          </p>
          <p className="helper">
            Las cuentas que además trabajan en otros gimnasios siguen existiendo: solo pierden el acceso a este. Lo
            único que conserva sus datos es una copia de plataforma anterior, mientras no se borre ni rote; si quieres
            poder recuperarlo, descarga una copia antes desde Respaldos.
          </p>
          <div className="form-actions">
            <button type="button" className="btn secondary" disabled={busyGym === editor.gym.id} onClick={() => setEditor(null)}>
              Cancelar
            </button>
            <HoldButton
              className="secondary danger"
              warning={`«${editor.gym.name}» y todos sus datos se borran del servidor para siempre. Esto no se puede deshacer.`}
              disabled={busyGym === editor.gym.id}
              onConfirm={() => {
                const gym = editor.gym;
                setEditor(null);
                setNotice('');
                void runOnGym(gym, async () => {
                  await api('platform/gyms/' + encodeURIComponent(gym.id) + '/purge', 'DELETE');
                  setNotice(`«${gym.name}» y todos sus datos se eliminaron del servidor.`);
                });
              }}
            >
              <Trash2 size={16} aria-hidden="true" /> <span>Eliminar para siempre</span>
            </HoldButton>
          </div>
        </Modal>
      )}
      {editor?.kind === 'terms' && (
        <Modal title={'Términos · ' + editor.gym.name} onClose={() => setEditor(null)}>
          <p>
            Cada gimnasio tiene su propio ticket de términos. Se abre al crearlo y lo firma una vez su administrador;
            aquí queda a nombre de quién y en qué fecha.
          </p>
          <PlatformTerms
            gymId={editor.gym.id}
            canAccept={superadmin || editor.gym.role === 'admin'}
            onAccepted={() => {
              setNotice('Términos aceptados para ' + editor.gym.name + '.');
              setEditor(null);
              void refresh(false);
            }}
          />
        </Modal>
      )}
      {editor?.kind === 'members' && (
        <Modal title={'Usuarios de ' + editor.gym.name} wide onClose={() => setEditor(null)}>
          <PlatformMembers gymId={editor.gym.id} superadmin currentUserId={status.user.id} />
        </Modal>
      )}
      {editor?.kind === 'gym-backups' && (
        <Modal title={'Respaldos de ' + editor.gym.name} wide onClose={() => setEditor(null)}>
          <PlatformBackups gymId={editor.gym.id} gymName={editor.gym.name} canRestore suspended={editor.gym.status !== 'active' || editor.gym.archived || editor.gym.deleted} />
        </Modal>
      )}
      {editor?.kind === 'support' && (
        <Modal title={'Soporte · ' + editor.gym.name} onClose={() => setEditor(null)}>
          <p>
            Entrarás con tu identidad. El motivo y las acciones quedan registrados. La autorización vence a los 30
            minutos.
            {editor.gym.status === 'suspended' ? ' El gimnasio está suspendido; el soporte será de solo lectura.' : ''}
          </p>
          <Form
            label="Iniciar soporte"
            onCancel={() => setEditor(null)}
            onSubmit={async (form) => {
              const reason = String(form.get('reason') || '').trim();
              if (reason.length < 5) throw Error('Describe el motivo del soporte (al menos 5 caracteres).');
              const result = await api<{ support_token: string; expires_at: number }>(
                'platform/gyms/' + encodeURIComponent(editor.gym.id) + '/support',
                'POST',
                { reason },
              );
              enter({ gym: editor.gym, supportToken: result.support_token, expiresAt: result.expires_at });
            }}
          >
            <Field label="Motivo del soporte">
              <textarea name="reason" required minLength={5} maxLength={1000} rows={3} />
            </Field>
          </Form>
        </Modal>
      )}
      {editor?.kind === 'password' && (
        <Modal title="Cambiar contraseña" onClose={() => setEditor(null)}>
          <p>
            Cambia la contraseña de tu cuenta de la plataforma. Al guardarla se cierran todas las sesiones abiertas,
            también esta, y hay que volver a entrar.
          </p>
          <Form
            label="Cambiar contraseña"
            onCancel={() => setEditor(null)}
            onSubmit={async (form) => {
              if (form.get('password') !== form.get('confirm')) throw Error('Las contraseñas nuevas no coinciden.');
              await api('platform/password', 'POST', {
                current: form.get('current'),
                password: form.get('password'),
              });
              setEditor(null);
              window.dispatchEvent(new Event('session-expired'));
              setNotice('Contraseña actualizada. Vuelve a entrar con la nueva.');
            }}
          >
            <Field label="Contraseña actual">
              <input name="current" type="password" autoComplete="current-password" required maxLength={200} />
            </Field>
            <Field label="Nueva contraseña" hint="Al menos 6 caracteres.">
              <input name="password" type="password" autoComplete="new-password" required minLength={6} maxLength={200} />
            </Field>
            <Field label="Repetir contraseña">
              <input name="confirm" type="password" autoComplete="new-password" required minLength={6} maxLength={200} />
            </Field>
          </Form>
        </Modal>
      )}
      {editor?.kind === 'backup' && (
        <Modal title="Copia de la plataforma" onClose={() => setEditor(null)}>
          <p>
            Prepara en el servidor una copia coordinada del registro central y los gimnasios. La operación puede tardar;
            después puedes descargarla en esta computadora.
          </p>
          <Form
            label="Crear copia de plataforma"
            onCancel={() => setEditor(null)}
            onSubmit={async (form) => {
              const result = await api<{ id: string; created_at: number }>('platform/backups', 'POST', {
                password: form.get('password'),
              });
              setNotice(
                'Copia de plataforma guardada en el servidor: ' +
                  result.id +
                  ' · ' +
                  new Date(result.created_at).toLocaleString(),
              );
            }}
          >
            <Field label="Tu contraseña de superadministrador">
              <input name="password" type="password" autoComplete="current-password" required maxLength={200} />
            </Field>
          </Form>
          <PlatformBackups key={notice} gymName="la plataforma" global />
        </Modal>
      )}
    </div>
  );
}
