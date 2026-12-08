import { lazy, Suspense } from 'react';
import { Modal, Skeleton } from './ui';

const PlatformTerms = lazy(() => import('./PlatformTerms'));

/**
 * Puerta de entrada de un gimnasio nuevo: mientras su ticket de términos siga sin firmar,
 * quien puede firmarlo no pasa de aquí. El diálogo no se cierra ni con Escape ni pinchando fuera.
 */
export default function TermsGate({
  gymId,
  gymName,
  onAccepted,
  onLogout,
}: {
  gymId: string;
  gymName: string;
  onAccepted: () => void;
  onLogout: () => void;
}) {
  return (
    <Modal title="Acepta los términos para empezar" wide dismissible={false} onClose={() => {}}>
      <p className="helper">
        {gymName} todavía no tiene firmados los términos de uso. Acéptalos para abrir la plataforma; queda registrado
        tu nombre y la fecha.
      </p>
      <Suspense fallback={<Skeleton rows={4} label="Abriendo los términos" />}>
        <PlatformTerms gymId={gymId} canAccept onAccepted={onAccepted} />
      </Suspense>
      <div className="form-actions">
        <button type="button" className="btn secondary" onClick={onLogout}>
          Cerrar sesión
        </button>
      </div>
    </Modal>
  );
}
