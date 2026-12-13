import { emptySoundCatalog, type SoundCatalog } from '../lib/access-feedback';
import { platformFetch } from './platform-context';
import { adoptDefaultVoice } from './preferences';

/**
 * Las voces y los audios que subio el superadministrador. El lector pregunta una sola vez por
 * sesion: si el servidor no contesta -- un equipo en modo local independiente, por ejemplo -- se
 * queda con el catalogo vacio y suenan las nueve voces que vienen con la aplicacion.
 */
let catalog: SoundCatalog | null = null;
let work: Promise<SoundCatalog> | null = null;
const listeners = new Set<(value: SoundCatalog) => void>();

function normalize(value: any): SoundCatalog {
  const voices = Array.isArray(value?.voices) ? value.voices : [];
  return {
    voices: voices.filter((voice: any) => typeof voice?.id === 'string' && Array.isArray(voice?.moments)),
    replaced: Array.isArray(value?.replaced) ? value.replaced.filter((id: unknown) => typeof id === 'string') : [],
    default_voice: typeof value?.default_voice === 'string' ? value.default_voice : '',
  };
}

export function cachedSoundCatalog() {
  return catalog;
}

export function loadSoundCatalog(force = false): Promise<SoundCatalog> {
  if (!force && catalog) return Promise.resolve(catalog);
  if (!force && work) return work;
  work = (async () => {
    try {
      const response = await platformFetch('sounds');
      if (!response.ok) throw Error('Catalogo no disponible.');
      catalog = normalize(await response.json());
    } catch {
      // Sin catalogo el lector sigue funcionando: es lo que pasa en un equipo aislado.
      catalog = catalog ?? emptySoundCatalog;
    }
    // Un equipo recién instalado arranca con la voz que eligió el superadministrador.
    adoptDefaultVoice(catalog.default_voice);
    for (const listener of listeners) listener(catalog);
    return catalog;
  })();
  return work;
}

export function subscribeSoundCatalog(listener: (value: SoundCatalog) => void) {
  listeners.add(listener);
  void loadSoundCatalog();
  return () => {
    listeners.delete(listener);
  };
}

/** Tras subir, borrar o renombrar algo, el panel obliga a releer lo publicado. */
export function forgetSoundCatalog() {
  catalog = null;
  work = null;
  return loadSoundCatalog(true);
}
