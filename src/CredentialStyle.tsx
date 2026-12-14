import { useEffect, useState } from 'react';
import { api } from './api';
import { inlineLogo } from './card-download';
import {
  cardBackgroundColor,
  cardDataUri,
  cardHeaderAllowed,
  cardInk,
  defaultCardBackground,
  defaultCardHeader,
  type CardOrientation,
} from '../lib/card';

/** Colores de franja que dejan leer el nombre del gimnasio en blanco. */
const headerColors = [
  { name: 'GymPASS', color: defaultCardHeader },
  { name: 'Negro', color: '#111111' },
  { name: 'Verde oliva', color: '#636b2f' },
  { name: 'Azul', color: '#2455a4' },
  { name: 'Bosque', color: '#356653' },
  { name: 'Ciruela', color: '#75516f' },
  { name: 'Terracota', color: '#9a533f' },
  { name: 'Grafito', color: '#515e6d' },
];

/** Fondos del cuerpo. Cualquiera vale: los datos cambian de tinta según sea claro u oscuro. */
const backgroundColors = [
  { name: 'Blanco', color: defaultCardBackground },
  { name: 'Hueso', color: '#f6f3ec' },
  { name: 'Gris claro', color: '#eef1f4' },
  { name: 'Arena', color: '#efe6d6' },
  { name: 'Menta', color: '#e7f1ec' },
  { name: 'Grafito', color: '#2b313a' },
  { name: 'Azul noche', color: '#121c2e' },
  { name: 'Negro', color: '#111111' },
];

type Change = {
  credential_color?: string;
  credential_watermark_size?: number;
  credential_background?: string | null;
  credential_orientation?: CardOrientation;
};

/**
 * Cómo se ve la credencial del gimnasio: orientación, color de la franja, fondo del cuerpo y
 * tamaño de la marca de agua, con una tarjeta de ejemplo que cambia a la vez que los controles.
 */
export default function CredentialStyle({
  name,
  logoPath,
  color: savedColor,
  size: savedSize,
  background: savedBackground,
  orientation: savedOrientation,
  saved,
}: {
  name: string;
  logoPath: string | null;
  color: string | null;
  size: number;
  background: string | null;
  orientation: CardOrientation;
  saved: () => Promise<void>;
}) {
  const current = savedColor || defaultCardHeader;
  const [color, setColor] = useState(current);
  const [size, setSize] = useState(savedSize);
  const [background, setBackground] = useState(savedBackground || defaultCardBackground);
  const [orientation, setOrientation] = useState<CardOrientation>(savedOrientation);
  const [logo, setLogo] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => setColor(current), [current]);
  useEffect(() => setSize(savedSize), [savedSize]);
  useEffect(() => setBackground(savedBackground || defaultCardBackground), [savedBackground]);
  useEffect(() => setOrientation(savedOrientation), [savedOrientation]);
  useEffect(() => {
    let live = true;
    setLogo(null);
    if (logoPath) void inlineLogo(logoPath).then((value) => live && setLogo(value));
    return () => {
      live = false;
    };
  }, [logoPath]);
  const allowed = cardHeaderAllowed(color);
  const save = async (change: Change) => {
    setError('');
    try {
      await api('settings', 'PATCH', change);
      await saved();
    } catch (failure) {
      setColor(current);
      setSize(savedSize);
      setBackground(savedBackground || defaultCardBackground);
      setOrientation(savedOrientation);
      setError((failure as Error).message || 'No se pudo guardar el cambio.');
    }
  };
  const saveColor = (value: string) => {
    const next = value.toLowerCase();
    setColor(next);
    if (!cardHeaderAllowed(next)) {
      setError('Ese color es demasiado claro: el nombre del gimnasio va en blanco sobre la franja. Elige uno más oscuro.');
      return;
    }
    if (next !== current) void save({ credential_color: next });
    else setError('');
  };
  const saveBackground = (value: string) => {
    const next = value.toLowerCase();
    setBackground(next);
    if (next !== (savedBackground || defaultCardBackground))
      void save({ credential_background: next === defaultCardBackground ? null : next });
  };
  const saveSize = () => {
    if (size !== savedSize) void save({ credential_watermark_size: size });
  };
  const saveOrientation = (value: CardOrientation) => {
    setOrientation(value);
    if (value !== savedOrientation) void save({ credential_orientation: value });
  };
  // La tinta del ejemplo la decide el fondo, igual que en la credencial de verdad.
  const ink = cardInk(cardBackgroundColor({ background_color: background }));
  return (
    <section className="credential-style" aria-labelledby="credential-style-title">
      <h3 id="credential-style-title">Credenciales</h3>
      <p className="helper">
        Así se ven las credenciales que descargas, imprimes o compartes. El nombre del gimnasio va arriba, en grande,
        y GymPASS queda al pie.
      </p>
      <div className={'credential-style-layout' + (orientation === 'horizontal' ? ' horizontal' : '')}>
        <img
          className="credential-style-preview"
          alt="Ejemplo de credencial"
          src={cardDataUri({
            name: 'María Pérez',
            document: '1234567',
            subtitle: 'Socio',
            organization: name,
            code: 'GYMPASS-EJEMPLO',
            expires: null,
            access_note: 'Acceso según el plan vigente',
            plan_name: 'Mensual completo',
            label: 'Credencial permanente',
            accent: allowed ? color : current,
            header: allowed ? color : current,
            background_color: background,
            orientation,
            watermark: logo,
            watermark_size: size,
          })}
        />
        <div className="credential-style-controls">
          <fieldset className="gym-card-color">
            <legend>Orientación</legend>
            <div className="credential-orientation">
              {(
                [
                  { value: 'vertical', label: 'Vertical', hint: 'Como una tarjeta de socio.' },
                  { value: 'horizontal', label: 'Horizontal', hint: 'Como un carnet de oficina.' },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={'credential-orientation-option' + (orientation === option.value ? ' activa' : '')}
                  aria-pressed={orientation === option.value}
                  onClick={() => saveOrientation(option.value)}
                >
                  <span className={'credential-orientation-shape ' + option.value} aria-hidden="true" />
                  <strong>{option.label}</strong>
                  <small>{option.hint}</small>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="gym-card-color">
            <legend>Color de la franja</legend>
            <p className="helper">Detrás del nombre del gimnasio y de la pastilla de GymPASS al pie.</p>
            <div className="gym-card-color-options">
              {headerColors.map((option) => (
                <button
                  key={option.color}
                  type="button"
                  className="gym-card-swatch"
                  style={{ background: option.color }}
                  aria-label={option.name}
                  title={option.name}
                  aria-pressed={color === option.color}
                  onClick={() => saveColor(option.color)}
                />
              ))}
            </div>
            <label className="gym-card-custom">
              Otro color
              <input
                type="color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
                onBlur={(event) => saveColor(event.target.value)}
              />
            </label>
          </fieldset>
          <fieldset className="gym-card-color">
            <legend>Fondo de la tarjeta</legend>
            <p className="helper">
              Los datos cambian solos a tinta {ink.strong === '#ffffff' ? 'clara' : 'oscura'} para que se lean sobre
              el fondo elegido. El QR conserva su recuadro blanco: es lo que necesita el lector.
            </p>
            <div className="gym-card-color-options">
              {backgroundColors.map((option) => (
                <button
                  key={option.color}
                  type="button"
                  className="gym-card-swatch"
                  style={{ background: option.color }}
                  aria-label={option.name}
                  title={option.name}
                  aria-pressed={background === option.color}
                  onClick={() => saveBackground(option.color)}
                />
              ))}
            </div>
            <label className="gym-card-custom">
              Otro color
              <input
                type="color"
                value={background}
                onChange={(event) => setBackground(event.target.value)}
                onBlur={(event) => saveBackground(event.target.value)}
              />
            </label>
          </fieldset>
          {logoPath ? (
            <div className="field gym-logo-size">
              <label htmlFor="credential-watermark-size">Tamaño de la marca de agua en la credencial</label>
              <div className="gym-logo-size-control">
                <input
                  id="credential-watermark-size"
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={size}
                  onChange={(event) => setSize(Number(event.target.value))}
                  onPointerUp={saveSize}
                  onKeyUp={saveSize}
                  onBlur={saveSize}
                />
                <output htmlFor="credential-watermark-size">{size} %</output>
              </div>
              <small>Se guarda al soltar el control.</small>
            </div>
          ) : (
            <p className="helper">Sube el logo del gimnasio para añadirlo como marca de agua.</p>
          )}
          {error && (
            <p className="gym-logo-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
