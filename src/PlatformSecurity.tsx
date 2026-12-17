import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { Field, Form, Modal, Skeleton } from './ui';
import HoldButton from './HoldButton';
import { ShieldCheck } from './icons';
import { connectionQr } from '../lib/connection-qr';
import './styles/platform-accounts.css';

type Status = { enabled: boolean; pending: boolean; recovery_left: number };
type Enrollment = { secret: string; uri: string };

/**
 * Segundo factor de la propia cuenta. La cuenta de superadministrador lo ve todo y puede
 * borrar un gimnasio entero: con la contraseña sola, quien la robe tiene todo eso.
 */
export default function PlatformSecurity({ email, onClose }: { email: string; onClose: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [disabling, setDisabling] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api<Status>('platform/account/totp'));
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const run = async (work: () => Promise<void>) => {
    try {
      await work();
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  return (
    <Modal title="Seguridad de tu cuenta" onClose={onClose}>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="platform-notice">
          {notice}
        </p>
      )}
      {!status ? (
        <Skeleton rows={2} label="Consultando la seguridad de la cuenta" />
      ) : codes ? (
        <>
          <h3>Guarda estos códigos de recuperación</h3>
          <p>
            Son tu única entrada si pierdes el teléfono. Cada uno sirve una vez. Guárdalos donde no estén junto a tu
            contraseña; <strong>no se vuelven a mostrar</strong>.
          </p>
          <ul className="security-codes">
            {codes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <div className="form-actions">
            <button
              className="btn secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(codes.join('\n')).catch(() => {});
                setNotice('Códigos copiados.');
              }}
            >
              Copiar los códigos
            </button>
            <button className="btn primary" onClick={() => setCodes(null)}>
              Ya los guardé
            </button>
          </div>
        </>
      ) : enrollment ? (
        <>
          <h3>Escanea el código con tu aplicación</h3>
          <p>
            Sirve Google Authenticator, Authy, 1Password o la que uses. Si no puedes escanear, escribe esta clave a
            mano: <code className="security-secret">{enrollment.secret}</code>
          </p>
          <div
            className="security-qr"
            role="img"
            aria-label="Código para la aplicación de códigos"
            dangerouslySetInnerHTML={{ __html: connectionQr(enrollment.uri) }}
          />
          <Form
            label="Confirmar"
            onCancel={() => setEnrollment(null)}
            onSubmit={async (form) => {
              const result = await api<{ codes: string[] } & Status>('platform/account/totp/confirm', 'POST', {
                code: form.get('code'),
              });
              setEnrollment(null);
              setCodes(result.codes);
              setNotice('Segundo factor activado.');
              await refresh();
            }}
          >
            <Field label="Código de seis cifras" hint="El que muestra la aplicación ahora mismo.">
              <input name="code" inputMode="numeric" required maxLength={6} autoFocus />
            </Field>
          </Form>
        </>
      ) : status.enabled ? (
        <>
          <p className="security-state activo">
            <ShieldCheck size={18} aria-hidden="true" />
            <span>
              Segundo factor <strong>activo</strong> en {email}. Te quedan {status.recovery_left} códigos de
              recuperación sin usar.
            </span>
          </p>
          <p className="helper">
            Al entrar se te pedirá el código de la aplicación. Si te quedas sin códigos de recuperación, haz unos
            nuevos antes de cambiar de teléfono.
          </p>
          <div className="form-actions">
            <button
              className="btn secondary"
              onClick={() =>
                void run(async () => {
                  const result = await api<{ codes: string[] }>('platform/account/totp/recovery', 'POST');
                  setCodes(result.codes);
                  setNotice('Códigos nuevos. Los anteriores dejaron de servir.');
                  await refresh();
                })
              }
            >
              Hacer códigos nuevos
            </button>
            <button className="btn secondary danger" onClick={() => setDisabling(true)}>
              Quitar el segundo factor
            </button>
          </div>
          {disabling && (
            <Form
              label="Quitar el segundo factor"
              onCancel={() => setDisabling(false)}
              onSubmit={async (form) => {
                await api('platform/account/totp/disable', 'POST', { password: form.get('password') });
                setDisabling(false);
                setNotice('Segundo factor quitado. Tu cuenta vuelve a entrar solo con la contraseña.');
                await refresh();
              }}
            >
              <p className="helper">
                Tu cuenta quedará protegida solo por la contraseña. Hace falta escribirla para confirmar.
              </p>
              <Field label="Tu contraseña">
                <input type="password" name="password" autoComplete="current-password" required maxLength={200} />
              </Field>
            </Form>
          )}
        </>
      ) : (
        <>
          <p className="security-state">
            <ShieldCheck size={18} aria-hidden="true" />
            <span>
              Esta cuenta entra <strong>solo con la contraseña</strong>.
            </span>
          </p>
          <p>
            Con el segundo factor, además de la contraseña hace falta un código de seis cifras que cambia cada medio
            minuto en tu teléfono. Una contraseña robada deja de alcanzar.
          </p>
          <div className="form-actions">
            <HoldButton
              className="primary"
              warning="Vas a activar el segundo factor para tu cuenta. Necesitas tu teléfono a mano."
              onConfirm={() =>
                void run(async () => {
                  setEnrollment(await api<Enrollment>('platform/account/totp', 'POST'));
                })
              }
            >
              <ShieldCheck size={16} aria-hidden="true" /> <span>Activar el segundo factor</span>
            </HoldButton>
          </div>
          {status.pending && (
            <p className="helper">Había un alta a medias. Al activarlo otra vez se empieza con una clave nueva.</p>
          )}
        </>
      )}
    </Modal>
  );
}
