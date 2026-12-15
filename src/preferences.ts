import { useSyncExternalStore } from 'react';
import { accentProperties, accentTokens, defaultAccent, normalizeAccent } from '../lib/accent';
import { accessVoiceMode, defaultVoiceSettings, normalizeVoiceSettings, recordedAccessVoice, type VoiceSettings } from '../lib/access-feedback';
import { gymAppearance, defaultGymAppearance, type GymAppearance } from '../lib/gym-appearance';
import type { Settings } from '../lib/domain';

export type Preferences = VoiceSettings & {
  theme: 'light' | 'dark';
  density: 'comfortable' | 'compact';
  /** Con un gimnasio abierto es la elección de la cuenta; antes del acceso, la preferencia del login. */
  accent: string;
  /** Hay un gimnasio abierto. */
  sharedAppearance?: boolean;
  sound: boolean;
  vibration: boolean;
};
const key = 'gympass.preferences';
const preferencesVersion = 5;
let user = '';
const listeners = new Set<() => void>();
let voiceChosen = false;
function load(): Preferences {
  const defaults: Preferences = { theme: 'light', density: 'comfortable', accent: defaultAccent, sound: false, vibration: false, ...defaultVoiceSettings, voiceURI: recordedAccessVoice };
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}') || {};
    voiceChosen = typeof saved.voiceURI === 'string';
    const theme =
      saved.theme === 'system'
        ? globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : saved.theme;
    return {
      ...defaults,
      theme: theme === 'dark' ? 'dark' : 'light',
      accent: normalizeAccent(saved.accent),
      sound: saved.sound === true,
      vibration: saved.vibration === true,
      ...normalizeVoiceSettings({
        ...saved,
        voiceURI: typeof saved.voiceURI === 'string' ? accessVoiceMode(saved.voiceURI) : recordedAccessVoice,
        voiceGender: 'auto',
      }),
    };
  } catch {
    return defaults;
  }
}
let preferences = load();
/**
 * Si este navegador ya eligió un aviso de acceso alguna vez. Mientras no lo haya hecho, la voz
 * predeterminada que fijó el superadministrador puede ocupar su sitio; en cuanto alguien elige,
 * manda su elección y el servidor deja de cambiarla.
 */
export function adoptDefaultVoice(voiceURI: string) {
  if (voiceChosen || !voiceURI) return;
  const mode = accessVoiceMode(voiceURI);
  if (!mode || mode === preferences.voiceURI) return;
  preferences = { ...preferences, voiceURI: mode };
  applyPreferences();
  listeners.forEach((listener) => listener());
}
/** Apariencia del gimnasio abierto: lo que ve cada cuenta mientras no elija la suya. */
let gym: GymAppearance | null = null;
const appearanceKey = () => 'gympass.appearance.' + user;
type OwnAppearance = Partial<GymAppearance>;
/** Guarda en la cuenta. Falta en las copias locales, donde la elección se queda en el equipo. */
type AccountSave = (appearance: OwnAppearance) => Promise<unknown>;
let accountSave: AccountSave | undefined;
/** Lo último que esta cuenta eligió en este equipo; `pending` si la cuenta aún no lo recibió. */
function storedAppearance(): { values: OwnAppearance; pending: boolean } {
  if (user) {
    try {
      const { theme, accent, density, pending } = JSON.parse(localStorage.getItem(appearanceKey()) || '{}') || {};
      return {
        values: {
          ...(theme === 'light' || theme === 'dark' ? { theme } : {}),
          ...(typeof accent === 'string' ? { accent: normalizeAccent(accent) } : {}),
          ...(density === 'comfortable' || density === 'compact' ? { density } : {}),
        },
        pending: pending === true,
      };
    } catch {
      /* Sin almacenamiento se usa lo que venga de la cuenta. */
    }
  }
  return { values: {}, pending: false };
}
function storeAppearance(values: OwnAppearance, pending: boolean) {
  if (!user) return;
  try {
    localStorage.setItem(appearanceKey(), JSON.stringify({ ...values, ...(pending ? { pending } : {}) }));
  } catch {
    /* Sin almacenamiento la elección dura lo que dure la sesión. */
  }
}
/** Devuelve si la cuenta la recibió; si no, queda pendiente para la próxima vez que se abra. */
async function sendAppearance(values: OwnAppearance) {
  const save = accountSave,
    email = user;
  if (!save) return false;
  storeAppearance(values, true);
  try {
    await save(values);
  } catch {
    return false;
  }
  // Solo se da por enviada si mientras tanto no se eligió otra cosa ni cambió la cuenta.
  if (user === email && JSON.stringify(storedAppearance().values) === JSON.stringify(values))
    storeAppearance(values, false);
  return true;
}
function show(change: Partial<Preferences>) {
  preferences = { ...preferences, ...change };
  applyPreferences();
  listeners.forEach((listener) => listener());
}
/**
 * `account` es lo guardado en la cuenta: manda sobre este equipo, salvo que aquí haya una elección
 * sin enviar o que la cuenta todavía no tenga ninguna.
 */
export function setGymAppearance(settings: Settings | null, account?: OwnAppearance | null, save?: AccountSave) {
  gym = settings ? gymAppearance(settings) : null;
  accountSave = gym ? save : undefined;
  if (!gym) {
    show({ ...defaultGymAppearance, sharedAppearance: false });
    return;
  }
  const local = storedAppearance();
  let own = local.values;
  if (accountSave && (local.pending || (!account && Object.keys(own).length))) {
    own = { ...account, ...own };
    void sendAppearance(own);
  } else if (account) {
    own = account;
    storeAppearance(own, false);
  }
  show({ ...gym, ...own, sharedAppearance: true });
}
/** Devuelve si quedó guardada en la cuenta y no solo en este equipo. */
export async function saveAppearance(change: OwnAppearance) {
  if (!gym) {
    updatePreferences(change);
    return false;
  }
  const next = change.accent === undefined ? change : { ...change, accent: normalizeAccent(change.accent) };
  const own = { ...storedAppearance().values, ...next };
  show(next);
  if (!accountSave) {
    storeAppearance(own, false);
    return false;
  }
  return sendAppearance(own);
}
export function applyPreferences() {
  document.documentElement.dataset.theme = preferences.theme;
  document.documentElement.dataset.density = preferences.density;
  const accent = accentTokens(preferences.accent, preferences.theme);
  const style = document.documentElement.style as CSSStyleDeclaration | undefined;
  for (const name of accentProperties) {
    if (accent) style?.setProperty(name, accent[name]);
    else style?.removeProperty(name);
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', preferences.theme === 'dark' ? '#1c2128' : '#ffffff');
}
export function setPreferencesUser(email: string) {
  user = email;
  if (gym) {
    show({ ...gym, ...storedAppearance().values });
    return;
  }
  let density: Preferences['density'] = 'comfortable';
  try {
    if (localStorage.getItem('gympass.density.' + user) === 'compact') density = 'compact';
  } catch {
    /* Storage is optional. */
  }
  preferences = { ...preferences, density };
  applyPreferences();
  listeners.forEach((listener) => listener());
}
export function updatePreferences(change: Partial<Preferences>) {
  // Native chrome, storage events and old device preferences cannot override a gym.
  if (gym) {
    const { theme, accent, density, ...local } = change;
    change = local;
  }
  preferences = {
    ...preferences,
    ...change,
    ...normalizeVoiceSettings({ ...preferences, ...change }),
    voiceURI: accessVoiceMode(change.voiceURI ?? preferences.voiceURI),
    voiceGender: 'auto',
    accent: normalizeAccent(change.accent ?? preferences.accent),
  };
  if (change.voiceURI !== undefined) voiceChosen = true;
  let stored = true;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: preferencesVersion,
        theme: preferences.theme,
        accent: preferences.accent,
        sound: preferences.sound,
        vibration: preferences.vibration,
        voiceURI: preferences.voiceURI,
        voiceGender: preferences.voiceGender,
        voiceRate: preferences.voiceRate,
      }),
    );
    if (change.density) localStorage.setItem('gympass.density.' + user, preferences.density);
  } catch {
    stored = false;
  }
  applyPreferences();
  listeners.forEach((listener) => listener());
  return stored;
}
export function usePreferences() {
  return useSyncExternalStore(
    (callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    () => preferences,
  );
}
window.addEventListener('gympass-theme', (event) => {
  const theme = (event as CustomEvent).detail;
  if (theme === 'light' || theme === 'dark') updatePreferences({ theme });
});
