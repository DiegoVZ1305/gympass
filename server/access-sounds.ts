import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../lib/service.ts';
import {
  replaceableSoundIds,
  singleMoment,
  soundIdPattern,
  soundMoments,
  uploadedVoiceId,
  type SoundCatalog,
  type SoundMoment,
  type UploadedVoice,
} from '../lib/access-feedback.ts';

/**
 * Las voces y los audios que sube el superadministrador. Como los instaladores, no viven en
 * `dist/`: el despliegue sincroniza ese directorio con `--delete` y borraria cada subida. Los
 * bytes van al directorio de datos y la ficha (nombre, genero, momentos) a la base de la
 * plataforma, que es lo que entra en la copia de seguridad.
 */
type Row = Record<string, any>;

/** Un aviso dura segundos: con 4 MB sobra incluso para un WAV sin comprimir. */
export const maxSoundBytes = 4 * 1024 * 1024;
export const soundLimitLabel = '4 MB';

/** Formatos que cualquier navegador reproduce. La extension sale del tipo, no del nombre subido. */
const formats: Record<string, { extension: string; matches: (bytes: Buffer) => boolean }> = {
  'audio/mpeg': { extension: 'mp3', matches: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  'audio/wav': { extension: 'wav', matches: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE' },
  'audio/ogg': { extension: 'ogg', matches: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  'audio/webm': { extension: 'webm', matches: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  'audio/mp4': { extension: 'm4a', matches: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
};
const aliases: Record<string, string> = {
  'audio/mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4',
  'audio/aac': 'audio/mp4',
};
export const acceptedSoundTypes = Object.keys(formats);

export function initializeAccessSounds(raw: DatabaseSync) {
  raw.exec(`CREATE TABLE IF NOT EXISTS access_sounds(id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('voice','effect')),name TEXT NOT NULL,gender TEXT NOT NULL CHECK(gender IN ('female','male')),created_by TEXT NOT NULL REFERENCES platform_users(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS access_sound_clips(sound_id TEXT NOT NULL REFERENCES access_sounds(id) ON DELETE CASCADE,moment TEXT NOT NULL,filename TEXT NOT NULL,content_type TEXT NOT NULL,bytes INTEGER NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(sound_id,moment));
    CREATE TABLE IF NOT EXISTS platform_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);`);
}

function setting(raw: DatabaseSync, key: string) {
  return String((raw.prepare('SELECT value FROM platform_settings WHERE key=?').get(key) as Row | undefined)?.value ?? '');
}
export function writeSetting(raw: DatabaseSync, key: string, value: string) {
  raw
    .prepare('INSERT INTO platform_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
    .run(key, value, Date.now());
}
export const defaultVoiceSetting = 'access.default_voice';

/** Un id de sonido viaja en la URL y en el nombre del archivo, asi que se valida antes de todo. */
export function requireSoundId(value: string, kind: 'voice' | 'effect') {
  if (kind === 'effect') {
    if (!replaceableSoundIds.includes(value)) throw new ApiError(400, 'Ese audio de la aplicación no se puede reemplazar.');
    return value;
  }
  if (!soundIdPattern.test(value) || replaceableSoundIds.includes(value))
    throw new ApiError(400, 'El identificador admite minúsculas, números y guiones, hasta 40 caracteres.');
  return value;
}
export function requireMoment(value: string, kind: 'voice' | 'effect'): SoundMoment | typeof singleMoment {
  if (kind === 'effect') {
    if (value !== singleMoment) throw new ApiError(400, 'Un audio suelto tiene un único archivo.');
    return singleMoment;
  }
  if (!(soundMoments as readonly string[]).includes(value)) throw new ApiError(400, 'Ese momento no existe.');
  return value as SoundMoment;
}

export type SoundClip = { moment: string; bytes: number; content_type: string; updated_at: string };
export type StoredSound = {
  id: string;
  kind: 'voice' | 'effect';
  name: string;
  gender: 'female' | 'male';
  clips: SoundClip[];
  created_at: string;
  updated_at: string;
  created_by: string;
};

function describe(raw: DatabaseSync, row: Row): StoredSound {
  const clips = raw
    .prepare('SELECT moment,bytes,content_type,updated_at FROM access_sound_clips WHERE sound_id=? ORDER BY moment')
    .all(row.id) as Row[];
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    gender: row.gender,
    clips: clips.map((clip) => ({
      moment: clip.moment,
      bytes: clip.bytes,
      content_type: clip.content_type,
      updated_at: new Date(clip.updated_at).toISOString(),
    })),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    created_by: row.created_by_name ?? '',
  };
}

/** Todo lo subido, con su ficha: es la vista del panel de superadministrador. */
export function listSounds(raw: DatabaseSync): StoredSound[] {
  return (
    raw
      .prepare('SELECT s.*,u.name AS created_by_name FROM access_sounds s LEFT JOIN platform_users u ON u.id=s.created_by ORDER BY s.kind,s.name,s.id')
      .all() as Row[]
  ).map((row) => describe(raw, row));
}

export function getSound(raw: DatabaseSync, id: string): StoredSound | null {
  const row = raw.prepare('SELECT s.*,u.name AS created_by_name FROM access_sounds s LEFT JOIN platform_users u ON u.id=s.created_by WHERE s.id=?').get(id) as Row | undefined;
  return row ? describe(raw, row) : null;
}

/**
 * El catalogo publico: lo unico que necesita el lector para pedir los archivos. No lleva quien
 * subio cada voz ni cuanto pesa, porque lo consulta cualquier pantalla de acceso.
 */
export function soundCatalog(raw: DatabaseSync): SoundCatalog {
  const voices: UploadedVoice[] = [];
  const replaced: string[] = [];
  for (const sound of listSounds(raw)) {
    if (!sound.clips.length) continue;
    if (sound.kind === 'effect') replaced.push(sound.id);
    else
      voices.push({
        id: sound.id,
        name: sound.name,
        gender: sound.gender,
        moments: sound.clips.map((clip) => clip.moment) as SoundMoment[],
        created_at: sound.created_at,
      });
  }
  // Una voz sin audio de entrada no se puede ofrecer: la entrada es el aviso que nunca falta.
  const usable = voices.filter((voice) => voice.moments.includes('entrada') && voice.moments.includes('denegado'));
  const chosen = setting(raw, defaultVoiceSetting);
  return {
    voices: usable,
    replaced,
    default_voice: usable.some((voice) => uploadedVoiceId(voice.id) === chosen) ? chosen : '',
  };
}

export function createVoice(raw: DatabaseSync, userId: string, input: { id: string; name: string; gender: string }) {
  const id = requireSoundId(input.id, 'voice');
  const name = input.name.trim();
  if (!name || name.length > 60) throw new ApiError(400, 'El nombre es obligatorio y admite hasta 60 caracteres.');
  if (input.gender !== 'female' && input.gender !== 'male') throw new ApiError(400, 'Elige si la voz es de mujer o de hombre.');
  if (raw.prepare('SELECT 1 FROM access_sounds WHERE id=?').get(id)) throw new ApiError(409, 'Ya hay una voz con ese identificador.');
  const now = Date.now();
  raw
    .prepare('INSERT INTO access_sounds(id,kind,name,gender,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(id, 'voice', name, input.gender, userId, now, now);
  return getSound(raw, id)!;
}

export function renameVoice(raw: DatabaseSync, id: string, input: { name?: unknown; gender?: unknown }) {
  const current = raw.prepare("SELECT * FROM access_sounds WHERE id=? AND kind='voice'").get(id) as Row | undefined;
  if (!current) throw new ApiError(404, 'Esa voz ya no está en el catálogo.');
  const name = typeof input.name === 'string' ? input.name.trim() : current.name;
  if (!name || name.length > 60) throw new ApiError(400, 'El nombre es obligatorio y admite hasta 60 caracteres.');
  const gender = input.gender === 'female' || input.gender === 'male' ? input.gender : current.gender;
  raw.prepare('UPDATE access_sounds SET name=?,gender=?,updated_at=? WHERE id=?').run(name, gender, Date.now(), id);
  return getSound(raw, id)!;
}

/** Borra la ficha y los archivos. Si era la voz predeterminada, deja de serlo. */
export async function removeSound(raw: DatabaseSync, directory: string, id: string) {
  const sound = getSound(raw, id);
  if (!sound) throw new ApiError(404, 'Ese sonido ya no está en el catálogo.');
  const files = (raw.prepare('SELECT filename FROM access_sound_clips WHERE sound_id=?').all(id) as Row[]).map((row) => String(row.filename));
  raw.prepare('DELETE FROM access_sound_clips WHERE sound_id=?').run(id);
  raw.prepare('DELETE FROM access_sounds WHERE id=?').run(id);
  if (setting(raw, defaultVoiceSetting) === uploadedVoiceId(id)) writeSetting(raw, defaultVoiceSetting, '');
  // Los bytes se borran despues: que quede un archivo huerfano es preferible a una ficha sin audio.
  for (const filename of files) await unlink(join(directory, filename)).catch(() => {});
  return sound;
}

export async function removeClip(raw: DatabaseSync, directory: string, id: string, moment: string) {
  const row = raw.prepare('SELECT filename FROM access_sound_clips WHERE sound_id=? AND moment=?').get(id, moment) as Row | undefined;
  if (!row) throw new ApiError(404, 'Ese audio ya no está subido.');
  raw.prepare('DELETE FROM access_sound_clips WHERE sound_id=? AND moment=?').run(id, moment);
  raw.prepare('UPDATE access_sounds SET updated_at=? WHERE id=?').run(Date.now(), id);
  await unlink(join(directory, String(row.filename))).catch(() => {});
}

/**
 * Recibe un audio en un temporal del mismo directorio y lo mueve a su sitio al final: quien este
 * entrando en ese momento oye el audio anterior completo, nunca uno a medio subir.
 */
export async function receiveSound(
  req: IncomingMessage,
  raw: DatabaseSync,
  directory: string,
  userId: string,
  kind: 'voice' | 'effect',
  rawId: string,
  rawMoment: string,
) {
  const id = requireSoundId(rawId, kind);
  const moment = requireMoment(rawMoment, kind);
  const declaredType = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const type = aliases[declaredType] || declaredType;
  if (!formats[type]) throw new ApiError(415, 'Sube el audio en MP3, WAV, OGG, M4A o WebM.');
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxSoundBytes || declared < 0) throw new ApiError(413, 'El audio no puede pasar de ' + soundLimitLabel + '.');
  if (kind === 'voice' && !raw.prepare("SELECT 1 FROM access_sounds WHERE id=? AND kind='voice'").get(id))
    throw new ApiError(404, 'Crea la voz antes de subirle audios.');
  await mkdir(directory, { recursive: true });
  const filename = `${id}-${moment}.${formats[type].extension}`;
  const temp = join(directory, '.subiendo-' + process.pid + '-' + Date.now());
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxSoundBytes) throw new ApiError(413, 'El audio no puede pasar de ' + soundLimitLabel + '.');
        if (chunks.length < 2) chunks.push(Buffer.from(chunk));
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    if (!size || !req.complete || (declared && size !== declared))
      throw new ApiError(400, 'El audio no llegó completo. Vuelve a intentarlo.');
    // Un archivo con la extension cambiada a mano no suena en el navegador: se comprueba el contenido.
    if (!formats[type].matches(Buffer.concat(chunks).subarray(0, 16)))
      throw new ApiError(415, 'El archivo no parece un audio ' + formats[type].extension.toUpperCase() + '.');
    const previous = raw.prepare('SELECT filename FROM access_sound_clips WHERE sound_id=? AND moment=?').get(id, moment) as Row | undefined;
    await rename(temp, join(directory, filename));
    const now = Date.now();
    if (kind === 'effect' && !raw.prepare('SELECT 1 FROM access_sounds WHERE id=?').get(id))
      raw
        .prepare('INSERT INTO access_sounds(id,kind,name,gender,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, 'effect', id, 'female', userId, now, now);
    raw
      .prepare('INSERT INTO access_sound_clips(sound_id,moment,filename,content_type,bytes,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(sound_id,moment) DO UPDATE SET filename=excluded.filename,content_type=excluded.content_type,bytes=excluded.bytes,updated_at=excluded.updated_at')
      .run(id, moment, filename, type, size, now);
    raw.prepare('UPDATE access_sounds SET updated_at=? WHERE id=?').run(now, id);
    // Otro formato deja otro nombre: el anterior queda sin ficha y solo ocuparia disco.
    if (previous && previous.filename !== filename) await unlink(join(directory, String(previous.filename))).catch(() => {});
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return getSound(raw, id)!;
}

/**
 * Entrega `/sonidos/<id>/<momento>`. El nombre del archivo sale de la base, no de la URL, asi que
 * nada de lo que llega se concatena a una ruta. Devuelve `false` cuando no hay nada subido, para
 * que quien llama responda 404.
 */
export async function serveSound(
  req: IncomingMessage,
  res: ServerResponse,
  raw: DatabaseSync,
  directory: string,
  id: string,
  moment: string,
) {
  if (!soundIdPattern.test(id) && !replaceableSoundIds.includes(id)) return false;
  if (moment !== singleMoment && !(soundMoments as readonly string[]).includes(moment)) return false;
  const row = raw
    .prepare('SELECT filename,content_type FROM access_sound_clips WHERE sound_id=? AND moment=?')
    .get(id, moment) as Row | undefined;
  if (!row) return false;
  const filename = join(directory, String(row.filename));
  let info;
  try {
    info = await stat(filename);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  // El archivo se reemplaza al subir otra toma: el navegador revalida y el ETag le ahorra bajarla
  // de nuevo en cada acceso, que es decenas de veces al dia en la pantalla del lector.
  const etag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return true;
  }
  const headers = {
    'Content-Type': String(row.content_type),
    'Cache-Control': 'no-cache',
    'Content-Length': String(info.size),
    ETag: etag,
  };
  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return true;
  }
  res.writeHead(200, headers);
  const file = createReadStream(filename);
  file.on('error', () => res.destroy());
  res.on('close', () => file.destroy());
  file.pipe(res);
  return true;
}
