import { useEffect, useState } from 'react';
import { FileCheck2 } from './icons';
import { api } from './api';
import { Form, Skeleton } from './ui';

/** El ticket de términos que se abre con el gimnasio y que su administrador firma una vez. */
export type GymTerms = {
  gym_id: string;
  gym_name: string;
  version: string;
  body: string;
  created_at: number;
  accepted_at: number | null;
  accepted_name: string;
  accepted_email: string;
};

const stamp = (at: number) => new Date(at).toLocaleString('es-BO');

export default function PlatformTerms({
  gymId,
  canAccept,
  onAccepted,
}: {
  gymId: string;
  canAccept: boolean;
  onAccepted?: (terms: GymTerms) => void;
}) {
  const [terms, setTerms] = useState<GymTerms | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setError('');
    void api<{ terms: GymTerms }>('platform/gyms/' + encodeURIComponent(gymId) + '/terms')
      .then((result) => live && setTerms(result.terms))
      .catch((cause) => live && setError((cause as Error).message));
    return () => {
      live = false;
    };
  }, [gymId]);

  if (error)
    return (
      <p className="error-message" role="alert">
        {error}
      </p>
    );
  if (!terms) return <Skeleton />;
  return (
    <div className="platform-terms">
      <p className="platform-terms-state">
        <FileCheck2 size={16} aria-hidden="true" />
        {terms.accepted_at
          ? `Aceptados el ${stamp(terms.accepted_at)} por ${terms.accepted_name}${terms.accepted_email ? ' · ' + terms.accepted_email : ''}.`
          : // En es-BO la hora ya termina en «p. m.»: la frase no repite el punto.
            `Pendientes desde el ${stamp(terms.created_at)}`.replace(/\.?$/, '.')}
      </p>
      <blockquote className="platform-terms-body">{terms.body}</blockquote>
      <p className="helper">
        Versión {terms.version} ·{' '}
        <a href="/privacidad.html" target="_blank" rel="noopener noreferrer">
          Leer los términos de uso y la política de privacidad
        </a>
      </p>
      {!terms.accepted_at && canAccept && (
        <Form
          label="Aceptar los términos"
          onSubmit={async () => {
            const result = await api<{ terms: GymTerms }>(
              'platform/gyms/' + encodeURIComponent(gymId) + '/terms',
              'POST',
            );
            setTerms(result.terms);
            onAccepted?.(result.terms);
          }}
        >
          <p className="helper">
            Quedará registrado tu nombre, tu correo y la fecha. Es la aceptación del gimnasio, no la de cada usuario.
          </p>
        </Form>
      )}
      {!terms.accepted_at && !canAccept && (
        <p className="helper">Solo un administrador del gimnasio puede aceptarlos.</p>
      )}
    </div>
  );
}
