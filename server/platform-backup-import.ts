import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ApiError } from '../lib/service.ts';
import { maxBackupTransferBytes, backupTransferLimitLabel } from '../lib/backup-limits.ts';
import { safeBackupDirectory, digestBackupFile } from './backups.ts';

/**
 * Subir al servidor una copia completa descargada antes. Existia `export` pero no su contraria:
 * si el servidor se perdia, el `.tar.gz` guardado fuera del hosting solo entraba por consola.
 * Esto lo recibe, lo desempaqueta en una carpeta aparte y lo revisa entero —hashes, bases y
 * registro central— sin tocar ni un byte de los datos vivos. Restaurarlo encima sigue siendo
 * trabajo con el servidor parado: ver `scripts/platform-restore.ts` y `docs/OPERACION.md`.
 */

/** Un tar de los nuestros: solo archivos corrientes, sin directorios ni enlaces ni extensiones. */
function parseHeader(header: Buffer) {
  if (header.every((byte) => byte === 0)) return null;
  const expected = Number.parseInt(header.toString('latin1', 148, 154).trim(), 8);
  const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
  if (!Number.isInteger(expected) || sum !== expected) throw new ApiError(400, 'El archivo no es un respaldo de GymPASS.');
  const text = (start: number, length: number) => {
    const slice = header.subarray(start, start + length);
    const end = slice.indexOf(0);
    return slice.toString('utf8', 0, end < 0 ? slice.length : end);
  };
  const type = header.toString('latin1', 156, 157);
  if (type !== '0' && type !== '\0') throw new ApiError(400, 'El respaldo contiene algo que no es un archivo corriente.');
  const size = Number.parseInt(text(124, 12).trim() || '0', 8);
  if (!Number.isInteger(size) || size < 0) throw new ApiError(400, 'El respaldo declara un tamaño inválido.');
  const prefix = text(345, 155);
  const name = text(0, 100);
  return { file: prefix ? prefix + '/' + name : name, size };
}

/** Las mismas reglas que al exportar: nada absoluto, nada que suba de carpeta, nada enorme. */
function safeEntry(destination: string, file: string) {
  if (!file || file.includes('\\') || file.startsWith('/') || Buffer.byteLength(file) > 255)
    throw new ApiError(400, 'El respaldo contiene una ruta inválida.');
  if (file.split('/').some((part) => !part || part === '.' || part === '..'))
    throw new ApiError(400, 'El respaldo contiene una ruta inválida.');
  const target = resolve(destination, file);
  if (!target.startsWith(destination + sep)) throw new ApiError(400, 'El respaldo apunta fuera de su carpeta.');
  return target;
}

/** Desempaqueta el `.tar.gz` recibido dentro de `destination`, que debe estar vacío. */
async function extract(file: string, destination: string) {
  const open: { path: string; remaining: number }[] = [];
  let pending: Buffer = Buffer.alloc(0);
  let current: { path: string; remaining: number; padding: number } | null = null;
  let total = 0;
  let ended = false;
  const stream = createReadStream(file).pipe(createGunzip());
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk as Uint8Array]) : Buffer.from(chunk as Uint8Array);
    // Cabecera, datos y relleno se van consumiendo del mismo buffer hasta que no alcance.
    for (;;) {
      if (current) {
        if (!pending.length) break;
        if (current.remaining > 0) {
          const take = Math.min(current.remaining, pending.length);
          writeFileSync(current.path, pending.subarray(0, take), { flag: 'a' });
          current.remaining -= take;
          pending = pending.subarray(take);
          continue;
        }
        if (pending.length < current.padding) break;
        pending = pending.subarray(current.padding);
        current = null;
        continue;
      }
      if (ended || pending.length < 512) break;
      const header = parseHeader(pending.subarray(0, 512));
      pending = pending.subarray(512);
      if (!header) {
        ended = true;
        break;
      }
      total += header.size;
      if (total > maxBackupTransferBytes)
        throw new ApiError(413, 'La copia supera el límite de ' + backupTransferLimitLabel + '.');
      const path = safeEntry(destination, header.file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
      current = { path, remaining: header.size, padding: (512 - (header.size % 512)) % 512 };
      open.push({ path, remaining: header.size });
    }
  }
  if (current?.remaining) throw new ApiError(400, 'El respaldo se cortó a mitad de un archivo.');
  if (!open.length) throw new ApiError(400, 'El respaldo llegó vacío.');
  return open.map((entry) => entry.path);
}

/** Los archivos del árbol, con su ruta relativa en el mismo formato que usa el manifiesto. */
function treeFiles(root: string, prefix = ''): string[] {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const file = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new ApiError(400, 'El respaldo contiene un enlace.');
    if (entry.isDirectory()) return treeFiles(root, file);
    if (!entry.isFile()) throw new ApiError(400, 'El respaldo contiene un archivo especial.');
    return [file];
  });
}

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

/**
 * Revisa la copia ya desempaquetada: el manifiesto, el hash de cada archivo, la base central y
 * la de cada gimnasio. Todo en solo lectura. Devuelve lo que la copia contiene, para poder
 * enseñarlo antes de que nadie decida restaurarla.
 */
function verify(directory: string) {
  const manifestPath = join(directory, 'complete.json');
  if (!existsSync(manifestPath)) throw new ApiError(400, 'Al respaldo le falta su manifiesto.');
  if (statSync(manifestPath).size > 16 * 1024 * 1024) throw new ApiError(400, 'Manifiesto de respaldo inválido.');
  let manifest: { format?: number; created_at?: number; files?: Record<string, string> };
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new ApiError(400, 'El manifiesto del respaldo no se pudo leer.');
  }
  if (manifest.format !== 1 || !Number.isFinite(manifest.created_at))
    throw new ApiError(400, 'Esto no es una copia completa de GymPASS.');
  const created = Number(manifest.created_at);
  // El nombre de una copia lleva su fecha en trece dígitos: fuera de ese rango no se podría listar.
  if (!Number.isInteger(created) || created < 1e12 || created >= 1e13)
    throw new ApiError(400, 'La fecha de la copia no es válida.');
  const files = manifest.files;
  if (!files || typeof files !== 'object' || Array.isArray(files) || !files['platform.sqlite'])
    throw new ApiError(400, 'Al respaldo le falta el registro central.');
  const actual = treeFiles(directory)
    .filter((file) => file !== 'complete.json')
    .sort();
  if (JSON.stringify(actual) !== JSON.stringify(Object.keys(files).sort()))
    throw new ApiError(400, 'La copia está incompleta o trae archivos que no figuran en su manifiesto.');
  for (const file of actual)
    if (typeof files[file] !== 'string' || digestBackupFile(join(directory, ...file.split('/'))) !== files[file])
      throw new ApiError(400, 'Un archivo de la copia no coincide con su hash: está dañada.');

  const registry = new DatabaseSync(pathToFileURL(join(directory, 'platform.sqlite')).href + '?immutable=1', {
    readOnly: true,
  });
  let gyms: { id: string; status: string; name: string }[];
  let superadmins = 0;
  try {
    if (
      registry.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
      registry.prepare('PRAGMA foreign_key_check').all().length
    )
      throw new ApiError(400, 'El registro central de la copia no pasó la comprobación de integridad.');
    superadmins = Number(
      registry.prepare("SELECT COUNT(*) n FROM platform_users WHERE global_role='superadmin' AND active=1").get()?.n ?? 0,
    );
    if (!superadmins) throw new ApiError(400, 'La copia no conserva ningún superadministrador activo.');
    gyms = registry.prepare('SELECT id,status,name FROM gyms WHERE deleted_at IS NULL').all() as unknown as typeof gyms;
  } finally {
    registry.close();
  }
  const known = new Set(gyms.map((gym) => gym.id));
  const tenants = join(directory, 'tenants');
  if (existsSync(tenants))
    for (const entry of readdirSync(tenants))
      if (!known.has(entry)) throw new ApiError(400, 'La copia trae un gimnasio que no está en el registro central.');
  let checked = 0;
  for (const gym of gyms) {
    if (!uuid.test(gym.id)) throw new ApiError(400, 'La identidad de un gimnasio de la copia no es válida.');
    const database = join(tenants, gym.id, 'gympass.sqlite');
    if (!existsSync(database)) {
      if (gym.status === 'provisioning') continue;
      throw new ApiError(400, 'Faltan los datos de ' + gym.name + ' dentro de la copia.');
    }
    const tenant = new DatabaseSync(pathToFileURL(database).href + '?immutable=1', { readOnly: true });
    try {
      if (
        tenant.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
        tenant.prepare('PRAGMA foreign_key_check').all().length
      )
        throw new ApiError(400, 'La base de ' + gym.name + ' dentro de la copia no pasó la comprobación.');
      if (tenant.prepare('SELECT owner FROM settings WHERE id=1').get()?.owner !== gym.id)
        throw new ApiError(400, 'La identidad de ' + gym.name + ' no coincide con el registro central.');
      checked++;
    } finally {
      tenant.close();
    }
  }
  return { created_at: created, gyms: gyms.length, databases: checked, superadmins };
}

/**
 * Recibe el archivo subido y, si pasa todas las revisiones, lo deja como una copia mas de la
 * lista. Se marca con `imported_at` para que la limpieza diaria no se la lleve: una copia vieja
 * subida a mano se sube justamente porque hace falta, y la poda cuenta por fecha.
 */
export async function importPlatformArchive(root: string, file: string) {
  const backups = safeBackupDirectory(join(root, 'platform-backups'), true);
  const temporary = mkdtempSync(join(backups, '.platform-import-'));
  let destination = '';
  try {
    await extract(file, temporary);
    const result = verify(temporary);
    const id = `platform-${result.created_at}-${crypto.randomUUID()}`;
    destination = safeBackupDirectory(join(backups, id));
    if (!resolve(destination).startsWith(resolve(backups) + sep)) throw new ApiError(400, 'Destino de respaldo inválido.');
    if (existsSync(destination)) throw new ApiError(409, 'Ya hay una copia guardada con ese nombre.');
    renameSync(temporary, destination);
    const manifestPath = join(destination, 'complete.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    // `complete.json` no entra en su propia lista de hashes, asi que anotarlo no la invalida.
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, imported_at: Date.now() }), { mode: 0o600 });
    const bytes = Object.keys(manifest.files ?? {}).reduce((total: number, entry: string) => {
      try {
        return total + statSync(join(destination, entry)).size;
      } catch {
        return total;
      }
    }, 0);
    return { id, created_at: result.created_at, bytes, gyms: result.gyms, databases: result.databases, imported: true };
  } catch (error) {
    if (destination) rmSync(destination, { recursive: true, force: true });
    throw error;
  } finally {
    if (resolve(dirname(temporary)) === resolve(backups)) rmSync(temporary, { recursive: true, force: true });
  }
}
