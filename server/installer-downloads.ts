import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Los instaladores no viven en `dist/`: el despliegue sincroniza ese directorio con `--delete` y
 * borraría cada entrega. Se suben una vez al directorio de descargas, fuera del código, y se
 * conservan entre despliegues.
 */
export const installerName = /^GymPASS-(?:Android|Setup)-\d+\.\d+\.\d+\.(apk|exe)$/;

const types: Record<string, string> = {
  apk: 'application/vnd.android.package-archive',
  exe: 'application/octet-stream',
};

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
 * Entrega `name` desde `directory`. El nombre se valida contra `installerName` antes de tocar el
 * disco, así que nada de la URL se concatena libre. Devuelve `false` cuando el archivo todavía no
 * se ha subido, para que quien llama responda 404.
 */
export async function serveInstaller(
  req: IncomingMessage,
  res: ServerResponse,
  directory: string,
  name: string,
) {
  const extension = installerName.exec(name)?.[1];
  if (!extension) return false;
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
    'Content-Type': types[extension],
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
