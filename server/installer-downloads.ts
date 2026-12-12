import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError } from '../lib/service.ts';

/**
 * Los instaladores no viven en `dist/`: el despliegue sincroniza ese directorio con `--delete` y
 * borraría cada entrega. Se suben desde el superadministrador al directorio de descargas, fuera
 * del código, y se conservan entre despliegues.
 */
const naming = /^GymPASS-(Android|Setup)-(\d+)\.(\d+)\.(\d+)\.(apk|exe)$/;
/** Cada sistema tiene su formato: un .apk llamado Setup, o al revés, no es una entrega válida. */
const formats = { Android: { extension: 'apk', platform: 'android' }, Setup: { extension: 'exe', platform: 'windows' } } as const;

const types: Record<string, string> = {
  apk: 'application/vnd.android.package-archive',
  exe: 'application/octet-stream',
};

/** Un instalador de Windows ronda los 150 MB; el margen deja crecer sin volver a tocar esto. */
export const maxInstallerBytes = 512 * 1024 * 1024;
export const installerLimitLabel = '512 MB';

export type Platform = 'android' | 'windows';
export type Installer = { name: string; platform: Platform; version: string; bytes: number; modified: string };

/** Devuelve la plataforma y la versión del nombre, o `null` si no es un instalador publicable. */
export function describeInstaller(name: string) {
  const parts = naming.exec(name);
  if (!parts) return null;
  const format = formats[parts[1] as keyof typeof formats];
  if (format.extension !== parts[5]) return null;
  return {
    platform: format.platform,
    version: parts.slice(2, 5).join('.'),
    order: [Number(parts[2]), Number(parts[3]), Number(parts[4])],
    extension: parts[5],
  };
}

/** De la más nueva a la más antigua, por número de versión y no por texto: 5.9.10 va sobre 5.9.9. */
export async function listInstallers(directory: string): Promise<Installer[]> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const found: (Installer & { order: number[] })[] = [];
  for (const name of names) {
    const described = describeInstaller(name);
    if (!described) continue;
    const info = await stat(join(directory, name)).catch(() => null);
    if (!info?.isFile()) continue;
    found.push({
      name,
      platform: described.platform,
      version: described.version,
      order: described.order,
      bytes: info.size,
      modified: new Date(info.mtimeMs).toISOString(),
    });
  }
  return found
    .sort((left, right) => right.order[0] - left.order[0] || right.order[1] - left.order[1] || right.order[2] - left.order[2] || left.name.localeCompare(right.name))
    .map(({ order: _order, ...installer }) => installer);
}

/**
 * Lo que ofrece la página: la versión más nueva de cada sistema que realmente está en el disco.
 * Así subir una entrega nueva actualiza los botones sin recompilar ni tocar el código.
 */
export async function publishedDownloads(directory: string) {
  // La pantalla de ingreso pide esto en cada visita anonima; el disco se relee cada pocos segundos
  // y las publicaciones invalidan la copia, asi que subir una entrega se ve de inmediato.
  if (cached && cached.directory === directory && Date.now() - cached.at < 10000) return cached.value;
  const installers = await listInstallers(directory);
  const newest = (platform: Platform) => installers.find((installer) => installer.platform === platform) ?? null;
  const value = { android: newest('android'), windows: newest('windows') };
  cached = { directory, at: Date.now(), value };
  return value;
}
let cached: { directory: string; at: number; value: { android: Installer | null; windows: Installer | null } } | null = null;
const forget = () => {
  cached = null;
};

export async function removeInstaller(directory: string, name: string) {
  if (!describeInstaller(name)) throw new ApiError(400, 'Ese nombre no corresponde a un instalador.');
  await unlink(join(directory, name)).catch(() => {
    throw new ApiError(404, 'Ese instalador ya no está publicado.');
  });
  forget();
}

/**
 * Recibe el archivo en un temporal del mismo directorio y lo mueve a su sitio al final: quien
 * descargue mientras tanto recibe la versión anterior completa, nunca una a medio subir.
 */
export async function receiveInstaller(req: IncomingMessage, directory: string, name: string) {
  const described = describeInstaller(name);
  if (!described) throw new ApiError(400, 'El nombre debe ser GymPASS-Android-<versión>.apk o GymPASS-Setup-<versión>.exe.');
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/octet-stream')
    throw new ApiError(415, 'Envía el instalador como archivo.');
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxInstallerBytes || declared < 0)
    throw new ApiError(413, 'El instalador no puede pasar de ' + installerLimitLabel + '.');
  await mkdir(directory, { recursive: true });
  const ensureSpace = async (bytes: number) => {
    const disk = await statfs(directory);
    if (disk.bavail * disk.bsize < bytes + 64 * 1024 * 1024)
      throw new ApiError(507, 'No hay espacio suficiente en el servidor para recibir el instalador.');
  };
  await ensureSpace(declared || 64 * 1024 * 1024);
  const temp = join(directory, '.subiendo-' + process.pid + '-' + Date.now());
  let size = 0;
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxInstallerBytes) throw new ApiError(413, 'El instalador no puede pasar de ' + installerLimitLabel + '.');
        if (Math.floor(size / (16 * 1024 * 1024)) !== Math.floor((size - chunk.length) / (16 * 1024 * 1024)))
          await ensureSpace(size);
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    if (!size || !req.complete || (declared && size !== declared))
      throw new ApiError(400, 'El instalador no llegó completo. Vuelve a intentarlo.');
    await rename(temp, join(directory, name));
    forget();
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return { name, platform: described.platform, version: described.version, bytes: size, modified: new Date().toISOString() } satisfies Installer;
}

/** Una sola petición de partes, la que mandan los navegadores al reanudar una descarga cortada. */
function requestedRange(header: string | undefined, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header || '').trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : size - Number(match[2]);
  const end = match[1] ? (match[2] ? Math.min(Number(match[2]), size - 1) : size - 1) : size - 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size)
    return { unsatisfiable: true as const };
  return { start, end };
}

/**
 * Entrega `name` desde `directory`. El nombre se valida antes de tocar el disco, así que nada de
 * la URL se concatena libre. Devuelve `false` cuando el archivo todavía no se ha subido, para que
 * quien llama responda 404.
 */
export async function serveInstaller(
  req: IncomingMessage,
  res: ServerResponse,
  directory: string,
  name: string,
) {
  const described = describeInstaller(name);
  if (!described) return false;
  const filename = join(directory, name);
  let info;
  try {
    info = await stat(filename);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  // El archivo se reemplaza al publicar otra firma de la misma versión: el navegador revalida
  // siempre y el ETag le ahorra volver a bajar decenas de MB cuando no cambió.
  const etag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
  const headers: Record<string, string> = {
    'Content-Type': types[described.extension],
    'Content-Disposition': `attachment; filename="${name}"`,
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
    ETag: etag,
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': headers['Cache-Control'] });
    res.end();
    return true;
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, { ...headers, 'Content-Length': String(info.size) });
    res.end();
    return true;
  }
  // Reanudar solo vale si la copia del navegador sigue siendo esta; si no, se manda completo.
  const range =
    req.headers['if-range'] && req.headers['if-range'] !== etag
      ? null
      : requestedRange(req.headers.range, info.size);
  if (range && 'unsatisfiable' in range) {
    res.writeHead(416, { 'Content-Range': `bytes */${info.size}`, 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : info.size - 1;
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': String(end - start + 1) });
  // Decenas de MB por descarga: se envía por partes para no reservar el archivo entero en memoria.
  const file = createReadStream(filename, { start, end });
  file.on('error', () => res.destroy());
  res.on('close', () => file.destroy());
  file.pipe(res);
  return true;
}
