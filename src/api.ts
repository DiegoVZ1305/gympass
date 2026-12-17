import { apiUrl, assertPlatformGeneration, getPlatformGeneration, platformFetch } from './platform-context.ts';

/** The request never reached the server, so retrying it later is safe. */
export class NetworkError extends Error {
  constructor(message = 'Sin conexión con el servidor.') {
    super(message);
    this.name = 'NetworkError';
  }
}
export class HttpError extends Error {
  status: number;
  /** El cuerpo de la respuesta, para los errores que traen algo más que un mensaje. */
  data: any;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}
let sessionRevision = 0;
function expireSession(revision: number) {
  if (revision !== sessionRevision) return;
  sessionRevision++;
  window.dispatchEvent(new Event('session-expired'));
}
export async function api<T = any>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  const revision = sessionRevision;
  const contextGeneration = getPlatformGeneration();
  const requestBody = body === undefined && !['GET', 'HEAD'].includes(method.toUpperCase()) ? {} : body;
  const backupOperation = path.startsWith('backups') || path === 'platform/backups' || /^platform\/gyms\/[^/]+\/backups(?:\/|$)/.test(path);
  const timeout = AbortSignal.timeout(
    backupOperation ? 30 * 60000 : path === 'network/check' ||
      path.startsWith('cloud-sync/') ||
      // Cambiar el modo de trabajo del teléfono sincroniza la copia antes de aplicarlo.
      path === 'mobile/work-mode' ||
      path === 'system/update' ||
      path === 'system/reset'
      ? 120000
      : 12000,
  );
  try {
    response = await platformFetch(path, {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
      ...(requestBody !== undefined ? { body: JSON.stringify(requestBody) } : {}),
    });
  } catch (error) {
    // An aborted request was cancelled on purpose; anything else means the server is unreachable.
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    throw new NetworkError();
  }
  const data = await response.json().catch(() => null);
  assertPlatformGeneration(contextGeneration);
  if (!response.ok) {
    if (
      response.status === 401 &&
      !path.startsWith('auth/') &&
      !['platform/login', 'platform/login/verify', 'platform/recovery/accept', 'platform/invitations/accept'].includes(
        path,
      )
    )
      expireSession(revision);
    throw new HttpError(response.status, data?.error || 'No se pudo completar la solicitud.', data);
  }
  if (data === null) throw new NetworkError('El servidor devolvió una respuesta ilegible.');
  if (
    method.toUpperCase() === 'POST' &&
    [
      'auth/login',
      'auth/setup',
      'auth/logout',
      'platform/login',
      'platform/logout',
      'platform/password',
      'platform/recovery/accept',
    ].includes(path)
  )
    sessionRevision++;
  return data as T;
}
export async function download(path: string, name: string) {
  const generation = getPlatformGeneration();
  if (/^platform\/(?:backups\/[^/]+|gyms\/[^/]+\/backups\/[^/]+)\/export$/.test(path)) {
    // Let the browser stream private backup attachments to disk, without a multi-gigabyte Blob.
    // The same-origin request carries the session cookie; errors remain readable in the new tab.
    const link = document.createElement('a');
    link.href = apiUrl(path);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    assertPlatformGeneration(generation);
    link.click();
    return;
  }
  const r = await platformFetch(path);
  if (!r.ok) {
    const data = await r.json();
    throw Error(data.error || 'No se pudo exportar.');
  }
  const blob = await r.blob();
  assertPlatformGeneration(generation);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function uploadBackup<T>(file: File, path = 'backups/import'): Promise<T> {
  const revision = sessionRevision;
  const generation = getPlatformGeneration();
  const response = await platformFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'GymPASS' },
    body: file,
    signal: AbortSignal.timeout(30 * 60000),
  });
  const data = await response.json().catch(() => null);
  assertPlatformGeneration(generation);
  if (!response.ok) {
    if (response.status === 401) expireSession(revision);
    throw new HttpError(response.status, data?.error || 'No se pudo importar el respaldo.');
  }
  if (!data) throw new NetworkError('El servidor no confirmó la importación.');
  return data as T;
}
/**
 * Un instalador pesa cientos de MB: se manda con XMLHttpRequest, que es lo unico que informa del
 * avance de la subida, y el llamante dibuja la barra con `onProgress`.
 */
export function uploadInstaller<T>(path: string, file: File, onProgress: (fraction: number) => void) {
  const generation = getPlatformGeneration();
  return new Promise<T>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', apiUrl(path));
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.setRequestHeader('X-Requested-With', 'GymPASS');
    request.withCredentials = true;
    request.timeout = 60 * 60000;
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener('load', () => {
      let data: any = null;
      try {
        data = JSON.parse(request.responseText);
      } catch {
        data = null;
      }
      try {
        assertPlatformGeneration(generation);
      } catch (cause) {
        reject(cause);
        return;
      }
      if (request.status >= 200 && request.status < 300 && data) resolve(data as T);
      else reject(new HttpError(request.status, data?.error || 'No se pudo subir el instalador.'));
    });
    request.addEventListener('error', () => reject(new NetworkError('Se cortó la conexión durante la subida.')));
    request.addEventListener('timeout', () => reject(new NetworkError('La subida tardó demasiado.')));
    request.addEventListener('abort', () => reject(new NetworkError('Subida cancelada.')));
    request.send(file);
  });
}
/**
 * Un aviso de acceso pesa unos pocos cientos de KB: se manda tal cual, con su tipo, y el servidor
 * comprueba el contenido antes de publicarlo.
 */
export async function uploadSound<T>(path: string, file: File): Promise<T> {
  const revision = sessionRevision;
  const generation = getPlatformGeneration();
  const response = await platformFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Requested-With': 'GymPASS' },
    body: file,
    signal: AbortSignal.timeout(120000),
  });
  const data = await response.json().catch(() => null);
  assertPlatformGeneration(generation);
  if (!response.ok) {
    if (response.status === 401) expireSession(revision);
    throw new HttpError(response.status, data?.error || 'No se pudo subir el audio.');
  }
  if (!data) throw new NetworkError('El servidor no confirmó la subida.');
  return data as T;
}
export async function upload(path: string, file: Blob) {
  const revision = sessionRevision;
  const generation = getPlatformGeneration();
  const response = await platformFetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': file.type, 'X-Requested-With': 'GymPASS' },
    body: file,
  });
  const data = await response.json();
  assertPlatformGeneration(generation);
  if (!response.ok) {
    if (response.status === 401) expireSession(revision);
    throw Error(data.error || 'No se pudo guardar la imagen.');
  }
  return data as { path: string };
}
