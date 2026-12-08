import { useEffect, useRef, useState, type ReactNode } from 'react';

const holdMs = 1200;

/**
 * Acciones que no se deshacen con un toque: hay que mantener presionado (ratón, dedo, Espacio o Enter).
 * El aviso explica la consecuencia antes y durante la pulsación.
 */
export default function HoldButton({
  className = '',
  warning,
  onConfirm,
  disabled,
  children,
  'aria-label': label,
}: {
  className?: string;
  warning: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  children: ReactNode;
  'aria-label'?: string;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef(0);
  // Distingue un toque corto de la activación de un lector de pantalla, que no genera pulsación.
  const pressed = useRef(false);
  const stop = () => {
    window.clearTimeout(timer.current);
    setHolding(false);
  };
  const start = () => {
    if (disabled) return;
    stop();
    pressed.current = true;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      setHolding(false);
      void onConfirm();
    }, holdMs);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={'btn hold-btn ' + className + (holding ? ' holding' : '')}
      disabled={disabled}
      aria-label={(label ? label + '. ' : '') + 'Mantén presionado para confirmar. ' + warning}
      onPointerDown={(event) => {
        if (event.button === 0) start();
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onBlur={stop}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        if (!event.repeat) start();
      }}
      onKeyUp={stop}
      onClick={() => {
        if (pressed.current) pressed.current = false;
        else if (confirm(warning)) void onConfirm();
      }}
    >
      {children}
      <span className="hold-tip" aria-hidden="true">
        <b>Mantén presionado</b> {warning}
      </span>
    </button>
  );
}
