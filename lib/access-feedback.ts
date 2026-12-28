import { reasons, type AccessEvent } from './domain.ts';
import { accessDaysLabel } from './pos-types.ts';

export type FeedbackEvent = Pick<AccessEvent, 'allowed' | 'direction' | 'person_name' | 'zone_name' | 'reason'> &
  Partial<Pick<AccessEvent, 'person_id' | 'photo_path' | 'membership'>>;
export const feedbackTiming = { enter: 180, hold: 3520, exit: 300, total: 4000, clear: 5000 } as const;
export function feedbackSound(event: Pick<AccessEvent, 'allowed' | 'direction'>) {
  return !event.allowed ? 'denied' : event.direction === 'exit' ? 'exit' : 'entry';
}
export function feedbackAnnouncement(direction: string, personName = '', allowed = true) {
  const name = personName.trim().replace(/\s+/g, ' ');
  return `${!allowed ? 'Acceso denegado' : direction === 'exit' ? 'Saliendo' : 'Entrando'}${name ? `, ${name}` : ''}.`;
}

export type VoiceGender = 'auto' | 'female' | 'male';
export type VoiceSettings = { voiceURI: string; voiceGender: VoiceGender; voiceRate: number };
export const voiceRateLimits = { min: 0.5, max: 3, step: 0.01 } as const;
export const defaultVoiceSettings: VoiceSettings = { voiceURI: '', voiceGender: 'auto', voiceRate: 0.98 };
export const recordedAccessVoice = 'recorded:access';
export const beepAccessVoice = 'tone:beep';
export function accessVoiceMode(value: unknown) {
  if (value === recordedAccessVoice) return recordedAccessVoice;
  if (value === beepAccessVoice) return beepAccessVoice;
  // Una voz grabada o subida se guarda tal cual; cualquier otra cosa cae en la voz del dispositivo.
  if (uploadedVoice(value)) return value as string;
  return findReaderVoice(value) ? (value as string) : '';
}
export function recordedAccessSound(allowed: boolean) {
  return allowed ? 'allowed-recorded' : 'denied-recorded';
}

/**
 * Los tres momentos que distingue el lector. Cada voz, venga con la aplicacion o la haya subido el
 * superadministrador, trae un audio por momento.
 */
export const soundMoments = ['entrada', 'salida', 'denegado'] as const;
export type SoundMoment = (typeof soundMoments)[number];
export const soundMomentLabels: Record<SoundMoment, string> = {
  entrada: 'Entrada permitida',
  salida: 'Salida permitida',
  denegado: 'Acceso denegado',
};
export function soundMoment(allowed: boolean, direction: string): SoundMoment {
  return !allowed ? 'denegado' : direction === 'exit' ? 'salida' : 'entrada';
}

/**
 * Los audios que vienen en la aplicacion y que el superadministrador puede reemplazar sin
 * recompilar: los beeps y las dos grabaciones genericas. El id es el mismo nombre del archivo
 * de `public/sounds`, asi que reemplazar uno no cambia ninguna llamada.
 */
export const replaceableSounds = [
  { id: 'entry', label: 'Beep de entrada' },
  { id: 'exit', label: 'Beep de salida' },
  { id: 'denied', label: 'Beep de acceso denegado' },
  { id: 'allowed-recorded', label: 'Grabacion de acceso permitido' },
  { id: 'denied-recorded', label: 'Grabacion de acceso denegado' },
] as const;
export const replaceableSoundIds: readonly string[] = replaceableSounds.map((sound) => sound.id);
/** El unico momento de un audio suelto: no distingue entrada de salida. */
export const singleMoment = 'unico';

/** Las voces que sube el superadministrador. El prefijo las separa de las nueve del codigo. */
export const uploadedVoicePrefix = 'subida:';
/** Un id de sonido viaja en la URL y en el nombre del archivo: solo minusculas, numeros y guiones. */
export const soundIdPattern = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const uploadedVoiceId = (id: string) => uploadedVoicePrefix + id;
/**
 * El id de la voz subida que nombra esta preferencia, sin consultar el catalogo: la eleccion se
 * conserva aunque el catalogo todavia no haya llegado, o aunque el equipo este sin conexion.
 */
export function uploadedVoice(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith(uploadedVoicePrefix)) return undefined;
  const id = value.slice(uploadedVoicePrefix.length);
  return soundIdPattern.test(id) && !replaceableSoundIds.includes(id) ? id : undefined;
}
/** Un nombre escrito a mano convertido en id: «Voz de Ana» queda en «voz-de-ana». */
export function soundSlug(name: string) {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

export type UploadedVoice = {
  id: string;
  name: string;
  gender: 'female' | 'male';
  /** Los momentos que tienen audio. Sin `salida` el lector repite el de entrada. */
  moments: SoundMoment[];
  created_at: string;
};
/** Lo que el servidor publica en `/api/sounds`: lo subido, no lo que trae la aplicacion. */
export type SoundCatalog = {
  voices: UploadedVoice[];
  /** Ids de `replaceableSounds` que tienen un audio subido encima. */
  replaced: string[];
  /** La voz que un equipo recien instalado toma como aviso, o '' para dejar la del codigo. */
  default_voice: string;
};
export const emptySoundCatalog: SoundCatalog = { voices: [], replaced: [], default_voice: '' };

/** El audio de una voz subida, en la forma que entiende `soundUrl`. */
export function uploadedVoiceSound(id: string, allowed: boolean, direction: string, available?: SoundMoment[]) {
  const moment = soundMoment(allowed, direction);
  // Una voz sin audio de salida anuncia la salida con el de entrada, igual que un torno de una via.
  const chosen = moment === 'salida' && available && !available.includes('salida') ? 'entrada' : moment;
  return `subidas/${id}/${chosen}`;
}

/**
 * De un nombre de sonido al archivo que hay que pedir. Lo subido sale de `/sonidos`; lo que trae
 * la aplicacion, de `/sounds`, salvo que el superadministrador lo haya reemplazado.
 */
export function soundUrl(name: string, catalog: SoundCatalog | null = null) {
  if (name.startsWith('subidas/')) return '/sonidos/' + name.slice('subidas/'.length);
  if (catalog?.replaced.includes(name)) return `/sonidos/${name}/${singleMoment}`;
  // Las voces grabadas del lector vienen en MP3; los tonos y las grabaciones viejas, en WAV.
  return '/sounds/' + name + (name.startsWith('lector/') ? '.mp3' : '.wav');
}

/** Lo que el catalogo del servidor deja en claro de una preferencia guardada. */
export function voiceCatalogEntry(voiceURI: string, catalog: SoundCatalog | null) {
  const id = uploadedVoice(voiceURI);
  return id ? catalog?.voices.find((voice) => voice.id === id) : undefined;
}

/**
 * Voces grabadas del lector. Cada una trae las tres frases que distingue `feedbackSound`:
 * entrada, salida y denegado. A diferencia de la voz del dispositivo no dicen el nombre del
 * socio, asi que suenan igual para todos y no dependen de que el equipo tenga voces en espanol.
 */
export const readerVoices = [
  { id: 'lily', name: 'Lily', gender: 'female' },
  { id: 'matilda', name: 'Matilda', gender: 'female' },
  { id: 'sofia', name: 'Sofía', gender: 'female' },
  { id: 'vale', name: 'Vale', gender: 'female' },
  { id: 'brian', name: 'Brian', gender: 'male' },
  { id: 'daniel', name: 'Daniel', gender: 'male' },
  { id: 'edgardo', name: 'Edgardo', gender: 'male' },
  { id: 'gerardo', name: 'Gerardo', gender: 'male' },
  { id: 'ramon', name: 'Ramón', gender: 'male' },
] as const;
export type ReaderVoice = (typeof readerVoices)[number];
export const readerVoiceId = (voice: Pick<ReaderVoice, 'id'>) => 'lector:' + voice.id;
export function findReaderVoice(value: unknown) {
  return typeof value === 'string' && value.startsWith('lector:')
    ? readerVoices.find((voice) => readerVoiceId(voice) === value)
    : undefined;
}
/** Archivo de `public/sounds/lector` para esta voz y este momento. */
export function readerVoiceSound(id: string, allowed: boolean, direction: string) {
  return 'lector/' + id + '-' + soundMoment(allowed, direction);
}
export function normalizeVoiceSettings(value: Partial<VoiceSettings>): VoiceSettings {
  return {
    voiceURI: typeof value.voiceURI === 'string' ? value.voiceURI : '',
    voiceGender: value.voiceGender === 'female' || value.voiceGender === 'male' ? value.voiceGender : 'auto',
    voiceRate: typeof value.voiceRate === 'number' && Number.isFinite(value.voiceRate)
      ? Math.max(voiceRateLimits.min, Math.min(voiceRateLimits.max, value.voiceRate)) : defaultVoiceSettings.voiceRate,
  };
}

type FeedbackVoice = { name: string; lang: string; localService: boolean; default: boolean; voiceURI?: string };
export function voiceIdentity(voice: FeedbackVoice) {
  return voice.voiceURI || `${voice.lang}:${voice.name}`;
}
export function voiceGender(voice: FeedbackVoice): VoiceGender {
  // Web Speech has no gender field. Classify known Spanish voices; leave other names unspecified.
  const name = voice.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/(?:multilingual)?neural\b/g, ' ').replaceAll('_', ' ');
  if (/\b(female|femenina|dalia|sofia|elena|catalina|salome|maria|belkys|ramona|marta|beatriz|camila|carlota|conchita|helena|hilda|laura|lucia|lupe|mia|monica|paloma|paulina|penelope|sabina|ximena)\b/.test(name)) return 'female';
  if (/\b(male|masculina|marcelo|tomas|lorenzo|gonzalo|juan|manuel|emilio|enric|alonso|alvaro|andres|carlos|cecilio|gerardo|javier|jeronimo|jorge|julio|leon|luis|luciano|mateo|miguel|pablo|paco|rafael|raul|rodrigo|rogelio|roberto|diego)\b/.test(name)) return 'male';
  return 'auto';
}
export function isNaturalVoice(voice: FeedbackVoice) {
  return /natural|neural|premium|enhanced/i.test(voice.name);
}
export function preferredSpanishVoice<T extends FeedbackVoice>(voices: T[], online = true, choice: Partial<VoiceSettings> = {}): T | undefined {
  const score = (voice: T) => {
    const language = voice.lang.replaceAll('_', '-').toLowerCase();
    return (voice.localService ? 200 : 0) + (isNaturalVoice(voice) ? 100 : 0) +
      (/google/i.test(voice.name) ? 40 : 0) +
      (!voice.localService ? 20 : 0) +
      (language === 'es-bo' ? 15 : language === 'es-mx' || language === 'es-419' ? 10 : 0) +
      (voice.default ? 1 : 0);
  };
  const available = voices.filter((voice) => /^es(?:[-_]|$)/i.test(voice.lang) && (online || voice.localService));
  const matching = choice.voiceGender && choice.voiceGender !== 'auto'
    ? available.filter((voice) => voiceGender(voice) === choice.voiceGender) : available;
  const selected = choice.voiceURI && matching.find((voice) => voiceIdentity(voice) === choice.voiceURI);
  if (selected) return selected;
  return (matching.length ? matching : available).sort((a, b) => score(b) - score(a))[0];
}
export function accessPresentation(event: FeedbackEvent) {
  return {
    phase: event.allowed ? 'allowed' : 'denied',
    color: event.allowed ? '#2e7d4f' : '#b3261e',
    title: !event.allowed
      ? 'Acceso denegado'
      : event.direction === 'exit'
        ? 'Salida registrada'
        : event.direction === 'entry'
          ? 'Entrada registrada'
          : 'Movimiento registrado',
    name: event.person_name,
    initials: event.person_name
      .split(' ')
      .filter(Boolean)
      .map((word) => word[0])
      .slice(0, 2)
      .join('')
      .toUpperCase(),
    detail: [event.zone_name, reasons[event.reason] || event.reason].filter(Boolean).join(' · '),
    membership: event.membership?.managed
      ? `${event.membership.valid_until ? `Plan vigente hasta ${event.membership.valid_until} · ` : ''}${event.membership.sessions_remaining} sesiones disponibles${event.membership.access_days ? ` · Días de ingreso: ${accessDaysLabel(event.membership.access_days)}` : ''}`
      : '',
  };
}
