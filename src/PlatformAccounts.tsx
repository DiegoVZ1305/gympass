import { useEffect, useState } from 'react';
import { api } from './api';
import { Empty, Field, Form, Modal } from './ui';
import PasswordInput from './PasswordInput';
import { Copy, KeyRound, Pencil, Plus, ShieldCheck, Users } from './icons';
import './styles/platform-accounts.css';

type Account = {
  id: string;
  email: string;
  name: string;
  global_role: 'superadmin' | 'user';
  active: boolean;
  created_at: number;
  open_sessions: number;
  gyms: { id: string; name: string; role: string; active: boolean }[];
};

const roles: Record<string, string> = { admin: 'Administrador', operator: 'Cajero', viewer: 'Consulta' };

/**
 * Las cuentas con las que se entra a la plataforma. Hasta ahora solo se veían gimnasio por
 * gimnasio: una cuenta con acceso a varios, o un superadministrador, no aparecían en ninguna lista.
 */
export default function PlatformAccounts({ currentUserId }: { currentUserId: string }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [password, setPassword] = useState<Account | null>(null);
  const [recovery, setRecovery] = useState<{ account: Account; link: string; expires_at?: number } | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = async () => {
    const result = await api<{ accounts: Account[] }>('platform/accounts');
    setAccounts(result.accounts);
  };

  useEffect(() => {
    refresh().catch((cause) => setError((cause as Error).message));
  }, []);

  const run = async (key: string, work: () => Promise<void>, done: string) => {
    setError('');
    setNotice('');
    setBusy(key);
    try {
      await work();
      await refresh();
      setNotice(done);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  };

  const term = search.trim().toLocaleLowerCase();
  const shown = (accounts ?? []).filter(
    (account) =>
      !term ||
      (account.name + ' ' + account.email + ' ' + account.gyms.map((gym) => gym.name).join(' '))
        .toLocaleLowerCase()
        .includes(term),
  );
  const superadmins = (accounts ?? []).filter((account) => account.active && account.global_role === 'superadmin').length;

  return (
    <section className="panel padded platform-accounts">
      <header className="accounts-heading">
        <div>
          <h2>Cuentas centrales</h2>
          <p className="helper">
            Todas las cuentas que pueden iniciar sesión, con los gimnasios a los que entra cada una. Para cambiar el
            rol dentro de un gimnasio concreto usa «Usuarios» en la tarjeta de ese gimnasio.
          </p>
        </div>
        <button className="btn primary" onClick={() => { setNotice(''); setError(''); setCreating(true); }}>
          <Plus size={16} aria-hidden="true" />
          Nueva cuenta
        </button>
      </header>

      {error && <p role="alert" className="error-message">{error}</p>}
      {notice && <p role="status" className="platform-notice">{notice}</p>}

      <div className="platform-billing-filters">
        <Field label="Buscar cuenta">
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </Field>
      </div>

      {!accounts ? (
        <p className="helper">Cargando…</p>
      ) : !shown.length ? (
        <Empty title="Sin coincidencias" text="Prueba con otro nombre o correo." />
      ) : (
        <div className="accounts-list">
          {shown.map((account) => {
            const yo = account.id === currentUserId;
            const ultimo = account.global_role === 'superadmin' && account.active && superadmins <= 1;
            return (
              <article className={'account-card' + (account.active ? '' : ' inactiva')} key={account.id}>
                <header>
                  <h3>
                    {account.name}
                    {account.global_role === 'superadmin' && (
                      <span className="account-chip superadmin">
                        <ShieldCheck size={14} aria-hidden="true" /> Superadministrador
                      </span>
                    )}
                    {!account.active && <span className="account-chip">Desactivada</span>}
                    {yo && <span className="account-chip">Tu cuenta</span>}
                  </h3>
                  <p className="helper">
                    {account.email} · alta el {new Date(account.created_at).toLocaleDateString('es-BO')}
                    {account.open_sessions > 0 &&
                      ` · ${account.open_sessions} ${account.open_sessions === 1 ? 'sesión abierta' : 'sesiones abiertas'}`}
                  </p>
                </header>
                <p className="account-gyms">
                  <Users size={15} aria-hidden="true" />
                  {account.gyms.length ? (
                    <span>
                      {account.gyms
                        .map((gym) => gym.name + ' (' + (roles[gym.role] ?? gym.role) + (gym.active ? '' : ', sin acceso') + ')')
                        .join(' · ')}
                    </span>
                  ) : (
                    <span className="helper">
                      {account.global_role === 'superadmin'
                        ? 'Entra a cualquier gimnasio por soporte, sin pertenecer a ninguno.'
                        : 'Todavía no pertenece a ningún gimnasio.'}
                    </span>
                  )}
                </p>
                <footer className="account-actions">
                  <button type="button" className="btn secondary" disabled={!!busy} onClick={() => setEditing(account)}>
                    <Pencil size={16} aria-hidden="true" /> Editar
                  </button>
                  <button type="button" className="btn secondary" disabled={!!busy} onClick={() => setPassword(account)}>
                    <KeyRound size={16} aria-hidden="true" /> Cambiar contraseña
                  </button>
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={!!busy || !account.active}
                    title={account.active ? undefined : 'Reactiva la cuenta para generarle un enlace.'}
                    onClick={() =>
                      void run(
                        account.id,
                        async () => {
                          const result = await api<{ link: string; expires_at?: number }>(
                            'platform/users/' + encodeURIComponent(account.id) + '/recovery',
                            'POST',
                          );
                          setCopied(false);
                          setRecovery({ account, ...result });
                        },
                        'Enlace de recuperación generado para ' + account.name + '.',
                      )
                    }
                  >
                    Enlace de recuperación
                  </button>
                  <button
                    type="button"
                    className={'btn secondary' + (account.active ? ' danger' : '')}
                    disabled={!!busy || yo || ultimo}
                    title={
                      yo
                        ? 'No puedes desactivar tu propia cuenta.'
                        : ultimo
                          ? 'Es el único superadministrador activo.'
                          : undefined
                    }
                    onClick={() =>
                      void run(
                        account.id,
                        () => api('platform/accounts/' + encodeURIComponent(account.id), 'PATCH', { active: !account.active }),
                        account.active
                          ? `${account.name} ya no puede entrar y sus sesiones quedaron cerradas.`
                          : `${account.name} vuelve a poder entrar.`,
                      )
                    }
                  >
                    {account.active ? 'Desactivar' : 'Reactivar'}
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <p className="helper accounts-note">
        Desactivar una cuenta cierra en el acto las sesiones que tuviera abiertas. La plataforma nunca se queda sin un
        superadministrador activo: para quitarle el rol al último hay que nombrar antes a otro.
      </p>

      {creating && (
        <Modal title="Nueva cuenta central" onClose={() => setCreating(false)}>
          <p className="helper">
            La cuenta queda creada con la contraseña que pongas aquí; quien la use puede cambiarla después desde su
            propio panel. Para darle acceso a un gimnasio, usa «Usuarios» en la tarjeta de ese gimnasio.
          </p>
          <Form
            label="Crear cuenta"
            onCancel={() => setCreating(false)}
            onSubmit={async (form) => {
              if (form.get('password') !== form.get('password_confirmation')) throw Error('Las contraseñas no coinciden.');
              await api('platform/accounts', 'POST', {
                name: form.get('name'),
                email: form.get('email'),
                password: form.get('password'),
                superadmin: form.get('superadmin') === 'on',
              });
              setCreating(false);
              setNotice('La cuenta quedó creada.');
              await refresh();
            }}
          >
            <Field label="Nombre">
              <input name="name" maxLength={120} required data-autofocus />
            </Field>
            <Field label="Correo">
              <input name="email" type="email" maxLength={160} required />
            </Field>
            <Field label="Contraseña">
              <PasswordInput name="password" minLength={6} required />
            </Field>
            <Field label="Repite la contraseña">
              <PasswordInput name="password_confirmation" minLength={6} required />
            </Field>
            <label className="account-superadmin">
              <input type="checkbox" name="superadmin" /> Darle superadministrador: verá y administrará toda la
              plataforma, no solo un gimnasio.
            </label>
          </Form>
        </Modal>
      )}

      {editing && (
        <Modal title={'Editar ' + editing.name} onClose={() => setEditing(null)}>
          <Form
            label="Guardar"
            onCancel={() => setEditing(null)}
            onSubmit={async (form) => {
              await api('platform/accounts/' + encodeURIComponent(editing.id), 'PATCH', {
                name: form.get('name'),
                superadmin: form.get('superadmin') === 'on',
              });
              setEditing(null);
              setNotice('Los datos de la cuenta quedaron guardados.');
              await refresh();
            }}
          >
            <Field label="Nombre">
              <input name="name" maxLength={120} defaultValue={editing.name} required data-autofocus />
            </Field>
            <Field label="Correo" hint="El correo identifica la cuenta y no se cambia desde aquí.">
              <input value={editing.email} readOnly />
            </Field>
            <label className="account-superadmin">
              <input
                type="checkbox"
                name="superadmin"
                defaultChecked={editing.global_role === 'superadmin'}
                disabled={editing.id === currentUserId}
              />{' '}
              Superadministrador
              {editing.id === currentUserId && ' (no puedes quitártelo a ti mismo)'}
            </label>
          </Form>
        </Modal>
      )}

      {recovery && (
        <Modal title={'Enlace para ' + recovery.account.name} onClose={() => setRecovery(null)}>
          <p>
            Entrégaselo por un medio seguro. Con él entra y elige una contraseña nueva sin que nadie más tenga que
            saberla. Sirve una sola vez
            {recovery.expires_at ? ` y vence el ${new Date(recovery.expires_at).toLocaleString('es-BO')}` : ''}.
          </p>
          <Field label="Enlace">
            <input value={location.origin + '/' + recovery.link.replace(/^\//, '')} readOnly onFocus={(event) => event.target.select()} />
          </Field>
          <div className="form-actions">
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(location.origin + '/' + recovery.link.replace(/^\//, ''))
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false));
              }}
            >
              <Copy size={16} aria-hidden="true" /> {copied ? 'Copiado' : 'Copiar enlace'}
            </button>
            <button type="button" className="btn primary" onClick={() => setRecovery(null)}>
              Listo
            </button>
          </div>
        </Modal>
      )}

      {password && (
        <Modal title={'Contraseña de ' + password.name} onClose={() => setPassword(null)}>
          <p>
            La cuenta pasará a entrar con esta contraseña y sus otras sesiones se cerrarán. Entrégasela por un medio
            seguro y pídele que la cambie al entrar.
          </p>
          <Form
            label="Cambiar contraseña"
            onCancel={() => setPassword(null)}
            onSubmit={async (form) => {
              if (form.get('password') !== form.get('password_confirmation')) throw Error('Las contraseñas no coinciden.');
              await api('platform/accounts/' + encodeURIComponent(password.id) + '/password', 'POST', {
                password: form.get('password'),
              });
              setPassword(null);
              setNotice('La contraseña quedó cambiada.');
              await refresh();
            }}
          >
            <Field label="Contraseña nueva">
              <PasswordInput name="password" minLength={6} required data-autofocus />
            </Field>
            <Field label="Repite la contraseña">
              <PasswordInput name="password_confirmation" minLength={6} required />
            </Field>
          </Form>
        </Modal>
      )}
    </section>
  );
}
