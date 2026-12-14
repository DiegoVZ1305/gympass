import { useState, type CSSProperties } from 'react';
import { accentButtonColor, accentPresets } from '../lib/accent';
import { Field } from './ui';
import { usePreferences, saveAppearance, type Preferences } from './preferences';
import './styles/appearance.css';

export default function Appearance() {
  const preferences = usePreferences();
  const [changes, setChanges] = useState<Partial<Preferences>>({});
  const [saveMessage, setSaveMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const editable = preferences.appearanceEditable !== false;
  // Sin gimnasio abierto esto es el panel central del superadministrador: los ajustes son suyos,
  // de este navegador, y no viajan a ningun dispositivo.
  const delGimnasio = preferences.sharedAppearance === true;
  const draft = { ...preferences, ...changes };
  const dirty = Object.entries(changes).some(([key, value]) => preferences[key as keyof Preferences] !== value);
  const edit = (change: Partial<Preferences>) => {
    setSaveMessage('');
    setChanges((current) => ({ ...current, ...change }));
  };
  const save = async () => {
    if (!dirty || saving || !editable) return;
    setSaving(true);
    try {
      await saveAppearance(changes);
      setChanges({});
      setSaveMessage(
        delGimnasio
          ? 'Apariencia guardada para este gimnasio. Se comparte al sincronizar los dispositivos.'
          : 'Apariencia guardada en este navegador.',
      );
    } catch (cause) { setSaveMessage((cause as Error).message); }
    finally { setSaving(false); }
  };
  // El interruptor se aplica al momento, igual que el botón de la barra superior.
  const toggleTheme = async () => {
    if (saving || !editable) return;
    setSaving(true);
    setSaveMessage('');
    try {
      await saveAppearance({ theme: preferences.theme === 'dark' ? 'light' : 'dark' });
    } catch (cause) { setSaveMessage((cause as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <section
      className="panel padded appearance-panel"
      style={{ '--brand-base': accentButtonColor(draft.accent) } as CSSProperties}
    >
      <div className="theme-switch-row">
        <span>{preferences.theme === 'dark' ? 'Modo oscuro' : 'Modo claro'}</span>
        <button
          type="button"
          role="switch"
          className="theme-switch"
          aria-label="Modo oscuro"
          aria-checked={preferences.theme === 'dark'}
          disabled={!editable || saving}
          onClick={() => void toggleTheme()}
        >
          {preferences.theme === 'dark' ? 'ON' : 'OFF'}
        </button>
      </div>
      <fieldset className="appearance-accent-picker" disabled={!editable || saving}>
        <legend>Color de acento</legend>
        <p className="helper">
          Se usa en los botones, el menú activo y los enlaces{delGimnasio ? ' del gimnasio' : ' del panel'}, en ambos temas.
        </p>
        <div className="appearance-accent-options">
          {accentPresets.map((preset) => (
            <button
              key={preset.color}
              type="button"
              className="appearance-accent-swatch"
              style={{ background: preset.color }}
              aria-label={preset.name}
              title={preset.name}
              aria-pressed={draft.accent === preset.color}
              onClick={() => edit({ accent: preset.color })}
            />
          ))}
          <label className="appearance-accent-custom">
            Otro color
            <input
              type="color"
              value={draft.accent}
              onChange={(event) => edit({ accent: event.target.value })}
            />
          </label>
        </div>
      </fieldset>
      <div className="form-grid appearance-density">
        <Field
          label="Densidad de las tablas"
          hint={delGimnasio ? 'Se comparte con los dispositivos de este gimnasio.' : 'Solo para tu cuenta, en este navegador.'}
        >
          <select
            disabled={!editable || saving}
            value={draft.density}
            onChange={(event) => edit({ density: event.target.value as Preferences['density'] })}
          >
            <option value="comfortable">Cómoda</option>
            <option value="compact">Compacta</option>
          </select>
        </Field>
      </div>
      <div className="appearance-save">
        <button type="button" className="btn primary" disabled={!dirty || saving || !editable} onClick={() => void save()}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
        <p className="helper" role="status">{saveMessage || (!editable ? 'Un administrador puede cambiar la apariencia del gimnasio.' : dirty ? 'Tienes cambios sin guardar.' : delGimnasio ? 'Los ajustes pertenecen a este gimnasio, también en las copias sin conexión.' : 'Los ajustes se guardan en este navegador.')}</p>
      </div>
    </section>
  );
}
