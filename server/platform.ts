import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ZodError } from 'zod';
import { PlatformStore } from './platform-store.ts';
import { createPlatformApi } from './platform-api.ts';
import { TenantManager } from './tenant-manager.ts';
import { gymApi, gymBackupApi, downloadGymBackup } from './platform-gym-api.ts';
import { ApiError, Service, hash } from '../lib/service.ts';
import { reasons } from '../lib/domain.ts';
import { json, cookieValue, requestToken, readJson } from './platform-http.ts';
import { acquirePlatformLock } from './platform-lock.ts';
import { createContactHandler } from './contact.ts';
import { createMailer, type MailSender } from './mailer.ts';
import { staticAsset, staticBytes, streamThreshold } from './static-files.ts';
import { authorizedDatabase } from './authorized-database.ts';
import { createRealtime, changeTopics } from './realtime.ts';
import { authorizeReplica } from './replication.ts';
import { platformCopies, exportPlatformCopy, deletePlatformCopy, checkNewestCopy, copyCheck } from './platform-backup-export.ts';
import { calendarIcs } from './platform-calendar.ts';
import { alertSettings, alertsMessage, collectAlerts, markAlertsSent, pendingAlerts } from './platform-alerts.ts';
import { statfs } from 'node:fs/promises';
import { replicationApi } from './replication-api.ts';
import { cancelOrder, createOrder, listDevices } from './device-orders.ts';
import { applicationVersion } from './backups.ts';
import { withBackupUpload } from './backup-transfer.ts';
import { backupJob } from './backup-jobs.ts';
import { serveCredentialShare } from './credential-shares.ts';
import {
  listInstallers,
  publishedDownloads,
  receiveInstaller,
  removeInstaller,
  serveInstaller,
} from './installer-downloads.ts';
import {
  createVoice,
  defaultVoiceSetting,
  listSounds,
  receiveSound,
  removeClip,
  removeSound,
  renameVoice,
  serveSound,
  soundCatalog,
  writeSetting,
} from './access-sounds.ts';
import { accessVoiceMode, replaceableSoundIds, uploadedVoice } from '../lib/access-feedback.ts';
import { sendStream } from './stream-transfer.ts';
import { createGymMemberCounter, createGymSnapshotReader } from './gym-member-counts.ts';
import { platformHealth, platformOverview } from './platform-overview.ts';
import { clientAddressResolver } from './auth-rate-limit.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
type Options = {
  dataDirectory: string;
  downloadsDirectory?: string;
  port?: number;
  host?: string;
  publicOrigin?: string;
  landingHosts?: string;
  allowHttp?: boolean;
  maxOpen?: number;
  trustedProxies?: string;
  smtpUser?: string;
  smtpPassword?: string;
  smtpHost?: string;
  contactEmail?: string;
  /** Envío ya resuelto: lo usan las pruebas para no abrir ninguna conexión SMTP. */
  sendMail?: MailSender;
};

export async function startPlatform(options: Options) {
  const host = options.host || '127.0.0.1';
  const origin = options.publicOrigin?.replace(/\/$/, '');
  const landingHosts = new Set(
    (options.landingHosts || 'gympass.site,www.gympass.site,landing.gympass.site,info.gympass.site')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!landingHosts.size) throw Error('Configura al menos un hostname de landing.');
  for (const name of landingHosts)
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name)) throw Error('Hostname de landing inválido: ' + name);
  if (!options.allowHttp && (!origin || new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin))
    throw Error('Configura PUBLIC_ORIGIN con el dominio HTTPS de la plataforma.');
  if (options.allowHttp && !['127.0.0.1', '::1', 'localhost'].includes(host))
    throw Error('HTTP de prueba solo se permite en la computadora local.');
  // Fuera de `dist/`, que el despliegue sincroniza con borrado, y fuera del código.
  const downloadsDirectory = options.downloadsDirectory || resolve(options.dataDirectory, 'descargas');
  // Las voces y los audios subidos, por el mismo motivo: fuera de `dist/` y fuera del codigo.
  const soundsDirectory = resolve(options.dataDirectory, 'sonidos');
  const tenants = new TenantManager(options.dataDirectory, { maxOpen: options.maxOpen });
  // Lectura de solo lectura de cada gimnasio para el resumen y el informe de salud.
  const gymSnapshots = createGymSnapshotReader(resolve(options.dataDirectory));
  const unlock = acquirePlatformLock(tenants.root);
  const store = new PlatformStore(options.dataDirectory);
  // Un solo transporte para el formulario de contacto y para los enlaces de recuperación.
  const sendMail = createMailer({
    user: options.smtpUser,
    password: options.smtpPassword,
    host: options.smtpHost,
    send: options.sendMail,
  });
  const platformApi = createPlatformApi(store, {
    memberCounts: createGymMemberCounter(tenants.root),
    provisionGym: async (gym) => {
      tenants.provision(gym);
    },
    // Eliminar de verdad un gimnasio dado de baja: su base, sus fotos y sus respaldos.
    purgeGym: (gymId) => tenants.withHeavyOperation(() => tenants.purgeTenant(gymId)),
    secureCookies: !!origin,
    trustedProxies: options.trustedProxies,
    publicOrigin: origin,
    sendMail,
    // Un aviso nuevo o retirado cambia el centro de alertas de los gimnasios que lo reciben.
    announced: (gymIds) => {
      for (const gym of gymIds) realtime?.publish(gym, ['alerts']);
    },
  });
  const contact = createContactHandler({
    send: sendMail,
    to: options.contactEmail,
    trustedProxies: options.trustedProxies,
  });
  const limits = new Map<string, { count: number; until: number }>();
  // Tras el proxy, remoteAddress es siempre el del proxy: sin esto todos los anónimos comparten un cupo.
  const clientAddress = clientAddressResolver(options.trustedProxies);
  let maintenanceWork: Promise<void> | null = null;
  let backupUploadInProgress = false;
  let installerUploadInProgress = false;
  let realtime: ReturnType<typeof createRealtime> | undefined;
  const server = createServer(async (req, res) => {
    // Keep the former two-minute body deadline except for authenticated large uploads.
    let bodyTimer = setTimeout(() => { if (!req.complete) req.destroy(); }, 120000);
    const clearBodyTimer = () => clearTimeout(bodyTimer);
    req.once('end', clearBodyTimer);
    res.once('finish', clearBodyTimer);
    res.once('close', clearBodyTimer);
    const allowLongUpload = () => {
      clearBodyTimer();
      bodyTimer = setTimeout(() => { if (!req.complete) req.destroy(); }, 30 * 60000);
    };
    res.once('finish', () => {
      if (res.statusCode >= 400 || ['GET', 'HEAD'].includes(req.method || 'GET')) return;
      let route: string;
      try {
        route = new URL(req.url || '/', 'http://localhost').pathname;
      } catch {
        return;
      }
      const gym = /^\/api\/gyms\/([a-f\d-]{36})\/([^/]+)/.exec(route);
      if (gym && gym[2] !== 'auth' && (gym[2] !== 'backups' || route.endsWith('/restore')))
        realtime?.publish(gym[1], changeTopics(gym[2]));
      if (gym?.[2] === 'auth') realtime?.revalidate();
      if (route.startsWith('/api/platform/')) {
        realtime?.revalidate();
        const changed = /^\/api\/platform\/gyms\/([a-f\d-]{36})/.exec(route);
        if (changed) realtime?.publish(changed[1], ['settings', 'people', 'pos', 'access', 'alerts']);
      }
    });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=()');
    const voiceWorker = /^\/assets\/voice-worker-[\w-]+\.js(?:\?|$)/.test(req.url || '');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self'${voiceWorker ? " 'wasm-unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ${origin ? origin.replace(/^https:/, 'wss:') : `ws://${req.headers.host}`}${voiceWorker ? ' https://huggingface.co https://*.hf.co' : ''}; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
    );
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    if (origin) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const method = req.method || 'GET';
      const writing = !['GET', 'HEAD'].includes(method);
      // Public credential links: no session, only an unguessable token that expires.
      const shared = /^\/c\/([a-f\d-]{36})\/([A-Za-z\d_-]{32})(\.png)?$/i.exec(url.pathname);
      if (shared && (method === 'GET' || method === 'HEAD')) {
        const reply = async () => {
          const gym = store.requireOperationalGym(shared[1]);
          await tenants.withTenant(gym, (ctx) =>
            serveCredentialShare(req, res, ctx, gym.id, shared[2], !!shared[3], origin || `http://${req.headers.host}`),
          );
        };
        try {
          await reply();
        } catch {
          if (!res.headersSent) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end('No disponible.');
          }
        }
        return;
      }
      // Los instaladores se descargan del propio dominio: la página no manda a ningún otro sitio.
      // El nombre se valida dentro de serveInstaller antes de tocar el disco.
      const installer = /^\/descargas\/([^/]+)$/.exec(url.pathname);
      if (installer && (method === 'GET' || method === 'HEAD')) {
        // Sin decodificar: los nombres válidos no llevan ningún carácter que haya que escapar.
        if (await serveInstaller(req, res, downloadsDirectory, installer[1])) return;
        throw new ApiError(404, 'Ese instalador no está publicado.');
      }
      // Los audios subidos los pide la pantalla del lector en cada acceso, tambien sin sesion:
      // el nombre del archivo sale de la base, nunca de la URL.
      const uploadedSound = /^\/sonidos\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (uploadedSound && (method === 'GET' || method === 'HEAD')) {
        if (await serveSound(req, res, store.raw, soundsDirectory, uploadedSound[1], uploadedSound[2])) return;
        throw new ApiError(404, 'Ese audio no está subido.');
      }
      // La agenda suscrita: Google Calendar la pide desde sus propios servidores, sin sesión
      // ni cookies, asi que el enlace secreto es toda la credencial. Solo lee.
      if (url.pathname === '/api/platform/calendar.ics' && (method === 'GET' || method === 'HEAD')) {
        const events = store.calendar.feed(url.searchParams.get('token') ?? '');
        if (!events) throw new ApiError(404, 'Ese enlace de agenda ya no sirve.');
        const body = Buffer.from(calendarIcs(events), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Length': body.length,
          'Cache-Control': 'private, max-age=300',
        });
        res.end(method === 'HEAD' ? undefined : body);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const expected = origin || `http://${req.headers.host}`;
        if (writing) {
          if (req.headers.origin && req.headers.origin !== expected) throw new ApiError(403, 'Origen no permitido.');
          if (req.headers['sec-fetch-site'] === 'cross-site') throw new ApiError(403, 'Solicitud no permitida.');
          const deviceRoute = /^\/api\/gyms\/[a-f\d-]{36}\/device-access$/.test(url.pathname);
          if (!deviceRoute && req.headers['x-requested-with'] !== 'GymPASS')
            throw new ApiError(403, 'Solicitud no permitida.');
        }
        if (/\/(accept|password)$/.test(url.pathname) && writing) {
          const key = requestToken(req) || 'ip:' + clientAddress(req);
          const now = Date.now();
          if (limits.size > 10000) for (const [key, value] of limits) if (value.until < now) limits.delete(key);
          let value = limits.get(key);
          if (!value || value.until < now) {
            value = { count: 0, until: now + 15 * 60000 };
            limits.set(key, value);
          }
          if (++value.count > 30) throw new ApiError(429, 'Demasiados intentos. Espera unos minutos.');
        }
        if (url.pathname === '/api/health' && method === 'GET') {
          res.setHeader('X-GymPASS-Realtime', '1');
          return json(res, { ok: true, mode: 'platform', protocol: 1, version: applicationVersion });
        }
        if (url.pathname === '/api/contact' && method === 'POST') return await contact(req, res);
        // Lo que la pagina ofrece descargar sale del disco, no del paquete compilado: subir una
        // entrega nueva desde el superadministrador actualiza los botones sin recompilar.
        if (url.pathname === '/api/downloads' && method === 'GET') {
          res.setHeader('Cache-Control', 'no-cache');
          return json(res, await publishedDownloads(downloadsDirectory));
        }
        // Las cifras del panel estaban repartidas por cinco secciones; el resumen las junta.
        if (url.pathname === '/api/platform/overview' && method === 'GET') {
          const session = await store.requireWebSession(requestToken(req));
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          const snapshots = await gymSnapshots(store.listAllGyms().filter((gym) => !gym.deleted));
          res.setHeader('Cache-Control', 'no-store');
          return json(res, await platformOverview(store, session.user, snapshots, downloadsDirectory));
        }
        if (url.pathname === '/api/platform/health-report' && method === 'GET') {
          const session = await store.requireWebSession(requestToken(req));
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          const snapshots = await gymSnapshots(store.listAllGyms().filter((gym) => !gym.deleted));
          res.setHeader('Cache-Control', 'no-store');
          return json(
            res,
            await platformHealth(
              store,
              snapshots,
              { data: resolve(options.dataDirectory), downloads: downloadsDirectory, sounds: soundsDirectory },
              realtime?.clients() ?? null,
            ),
          );
        }
        const accountRoute = /^\/api\/platform\/accounts(?:\/([^/]+)(?:\/(password))?)?$/.exec(url.pathname);
        if (accountRoute) {
          const token = requestToken(req);
          const session = await store.requireWebSession(token);
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          const [, accountId, resource] = accountRoute;
          if (method === 'GET' && !accountId) return json(res, { accounts: store.listAccounts(session.user) });
          if (method === 'POST' && !accountId) {
            const body = await readJson(req);
            return json(
              res,
              {
                account: await store.createAccount(session.user, {
                  name: String(body.name ?? ''),
                  email: String(body.email ?? ''),
                  password: String(body.password ?? ''),
                  superadmin: body.superadmin === true,
                }),
              },
              201,
            );
          }
          if (method === 'PATCH' && accountId && !resource) {
            const body = await readJson(req);
            return json(res, {
              account: store.updateAccount(session.user, accountId, {
                name: body.name,
                active: body.active,
                superadmin: body.superadmin,
              }),
            });
          }
          if (method === 'POST' && accountId && resource === 'password') {
            const body = await readJson(req);
            await store.setAccountPassword(session.user, accountId, String(body.password ?? ''), token);
            return json(res, { ok: true });
          }
          throw new ApiError(405, 'Método no permitido.');
        }
        const sessionRoute = /^\/api\/platform\/sessions(?:\/([^/]+))?$/.exec(url.pathname);
        if (sessionRoute) {
          const token = requestToken(req);
          const session = await store.requireWebSession(token);
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          if (method === 'GET' && !sessionRoute[1]) {
            res.setHeader('Cache-Control', 'no-store');
            return json(res, { sessions: store.listSessions(session.user, token) });
          }
          if (method === 'DELETE' && sessionRoute[1])
            return json(res, store.revokeSession(session.user, sessionRoute[1], token));
          throw new ApiError(405, 'Método no permitido.');
        }
        // El catalogo de lo subido: lo consulta cualquier pantalla de acceso para saber que
        // archivos pedir, asi que no exige sesion y no lleva nada privado.
        if (url.pathname === '/api/sounds' && method === 'GET') {
          res.setHeader('Cache-Control', 'no-cache');
          return json(res, soundCatalog(store.raw));
        }
        const soundRoute = /^\/api\/platform\/sounds(?:\/(default|[^/]+)(?:\/clips\/([^/]+))?)?$/.exec(url.pathname);
        if (soundRoute) {
          const requireSuperadmin = async () => {
            const session = await store.requireWebSession(requestToken(req));
            if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
            return session;
          };
          const session = await requireSuperadmin();
          const [, target, moment] = soundRoute;
          if (method === 'GET' && !target)
            return json(res, { sounds: listSounds(store.raw), catalog: soundCatalog(store.raw) });
          if (method === 'POST' && !target) {
            const body = await readJson(req);
            const sound = createVoice(store.raw, session.user.id, {
              id: String(body.id ?? ''),
              name: String(body.name ?? ''),
              gender: String(body.gender ?? ''),
            });
            store.audit(session.user.id, 'sound.voice_created', undefined, sound.id);
            return json(res, { sound }, 201);
          }
          // La voz que toma un equipo recien instalado mientras nadie elija otra cosa.
          if (method === 'PUT' && target === 'default') {
            const body = await readJson(req);
            const value = accessVoiceMode(body.voice ?? '');
            if (value && !uploadedVoice(value)) throw new ApiError(400, 'Elige una voz subida, o ninguna.');
            if (uploadedVoice(value) && !soundCatalog(store.raw).voices.some((voice) => 'subida:' + voice.id === value))
              throw new ApiError(404, 'Esa voz todavía no tiene sus audios.');
            writeSetting(store.raw, defaultVoiceSetting, value);
            store.audit(session.user.id, 'sound.default_changed', undefined, value || 'ninguna');
            return json(res, soundCatalog(store.raw));
          }
          if (target && target !== 'default') {
            const kind = replaceableSoundIds.includes(target) ? ('effect' as const) : ('voice' as const);
            if (method === 'PATCH' && !moment) {
              const body = await readJson(req);
              const sound = renameVoice(store.raw, target, { name: body.name, gender: body.gender });
              store.audit(session.user.id, 'sound.voice_updated', undefined, sound.id);
              return json(res, { sound });
            }
            if (method === 'DELETE' && !moment) {
              const sound = await removeSound(store.raw, soundsDirectory, target);
              store.audit(session.user.id, kind === 'effect' ? 'sound.restored' : 'sound.voice_removed', undefined, sound.id);
              return json(res, { ok: true });
            }
            if (method === 'POST' && moment) {
              const sound = await receiveSound(req, store.raw, soundsDirectory, session.user.id, kind, target, moment);
              await requireSuperadmin();
              store.audit(session.user.id, 'sound.clip_uploaded', undefined, target + '/' + moment);
              return json(res, { sound }, 201);
            }
            if (method === 'DELETE' && moment) {
              await removeClip(store.raw, soundsDirectory, target, moment);
              store.audit(session.user.id, 'sound.clip_removed', undefined, target + '/' + moment);
              return json(res, { ok: true });
            }
          }
          throw new ApiError(405, 'Método no permitido.');
        }
        const installerRoute = /^\/api\/platform\/installers(?:\/([^/]+))?$/.exec(url.pathname);
        if (installerRoute) {
          const requireSuperadmin = async () => {
            const session = await store.requireWebSession(requestToken(req));
            if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
            return session;
          };
          const session = await requireSuperadmin();
          if (method === 'GET' && !installerRoute[1])
            return json(res, { installers: await listInstallers(downloadsDirectory) });
          if (method === 'POST' && installerRoute[1]) {
            if (installerUploadInProgress) throw new ApiError(429, 'Ya se está subiendo un instalador. Inténtalo en unos instantes.');
            // Son cientos de MB: sin esto el plazo de dos minutos del cuerpo corta la subida.
            allowLongUpload();
            installerUploadInProgress = true;
            let installer;
            try {
              installer = await receiveInstaller(req, downloadsDirectory, installerRoute[1]);
            } finally {
              installerUploadInProgress = false;
            }
            // La subida tarda minutos: la sesion se vuelve a comprobar antes de dar por buena la entrega.
            await requireSuperadmin();
            store.audit(session.user.id, 'installer.published', undefined, installer.name);
            return json(res, { installer }, 201);
          }
          if (method === 'DELETE' && installerRoute[1]) {
            await removeInstaller(downloadsDirectory, installerRoute[1]);
            store.audit(session.user.id, 'installer.removed', undefined, installerRoute[1]);
            return json(res, { ok: true });
          }
          throw new ApiError(405, 'Método no permitido.');
        }
        /**
         * Las copias de todos los gimnasios en una sola peticion. El panel las pedia gimnasio
         * por gimnasio: con decenas de gimnasios eso era una llamada por cada uno en cada
         * refresco. Cada gimnasio se abre por turno y el que falle solo se lleva su propia fila.
         */
        if (url.pathname === '/api/platform/gym-backups' && method === 'GET') {
          const token = requestToken(req);
          const session = await store.requireWebSession(token);
          if (session.user.global_role !== 'superadmin')
            throw new ApiError(403, 'Los respaldos los administra exclusivamente el superadministrador.');
          const authorize = () => {
            const current = store.authenticateSync(token);
            if (!current || current.mobileGymId || current.kioskGymId) throw new ApiError(401, 'Inicia sesion de nuevo.');
            if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          };
          const listed = store.listAllGyms().filter(gym => !gym.deleted && gym.status !== 'provisioning');
          const gyms = [];
          for (const gym of listed) {
            authorize();
            const row = { id: gym.id, name: gym.name, status: gym.status, archived: gym.archived, deleted: gym.deleted };
            try {
              const result = await tenants.withTenant(gym, async ctx => {
                authorize();
                return { copies: ctx.backups.list(), keep: ctx.backups.settings().keep };
              });
              gyms.push({ gym: row, copies: result.copies, keep: result.keep });
            } catch (cause) {
              if (cause instanceof ApiError && cause.status === 401) throw cause;
              gyms.push({ gym: row, copies: [], keep: null, error: (cause as Error).message });
            }
          }
          authorize();
          return json(res, { gyms });
        }
        const platformCopyRoute = /^\/api\/platform\/backups\/([^/]+)$/.exec(url.pathname);
        if (platformCopyRoute && method === 'DELETE') {
          const session = await store.requireWebSession(requestToken(req));
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          await tenants.withHeavyOperation(async () => deletePlatformCopy(tenants.root, platformCopyRoute[1]));
          store.audit(session.user.id, 'platform.backup_deleted', undefined, platformCopyRoute[1]);
          return json(res, { ok: true });
        }
        const platformBackup = /^\/api\/platform\/backups(?:\/([^/]+)\/export)?$/.exec(url.pathname);
        if (platformBackup && method === 'GET') {
          const token = requestToken(req);
          const session = await store.requireWebSession(token);
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          if (!platformBackup[1]) return json(res, { copies: platformCopies(tenants.root) });
          return await tenants.withHeavyOperation(async () => {
            const copy = await exportPlatformCopy(tenants.root, platformBackup[1]);
            const authorize = () => {
              const current = store.authenticateSync(token);
              if (!current || current.mobileGymId || current.kioskGymId || current.user.global_role !== 'superadmin') throw new ApiError(401, 'Inicia sesión de nuevo.');
            };
            authorize();
            store.audit(session.user.id, 'platform.backup_download', undefined, platformBackup[1]);
            await sendStream(res, copy.chunks, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${copy.filename}"` }, authorize, 'archive-gzip');
          });
        }
        /**
         * Subir una copia completa guardada fuera del hosting. Se desempaqueta y se revisa
         * entera antes de aparecer en la lista; los datos vivos no se tocan. Reponerla encima
         * del servidor sigue exigiendo pararlo: eso lo hace `scripts/platform-restore.ts`.
         */
        if (url.pathname === '/api/platform/backups/import' && method === 'POST') {
          const token = requestToken(req);
          const session = await store.requireWebSession(token);
          const authorize = () => {
            const current = store.authenticateSync(token);
            if (!current || current.mobileGymId || current.kioskGymId) throw new ApiError(401, 'Inicia sesión de nuevo.');
            if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          };
          authorize();
          allowLongUpload();
          if (backupUploadInProgress) throw new ApiError(429, 'Ya se está subiendo un respaldo.');
          backupUploadInProgress = true;
          try {
            const copy = await tenants.withHeavyOperation(() =>
              withBackupUpload(req, tenants.root, async file => {
                authorize();
                const imported = await backupJob<{ id: string; created_at: number; bytes: number; gyms: number; databases: number }>(
                  'import-platform',
                  { root: tenants.root, file },
                );
                authorize();
                return imported;
              }),
            );
            if (res.destroyed) return;
            store.audit(session.user.id, 'platform.backup_imported', undefined, copy.id);
            return json(res, copy, 201);
          } finally {
            backupUploadInProgress = false;
          }
        }
        if (url.pathname === '/api/platform/backups' && method === 'POST') {
          const requestSession = requestToken(req);
          const session = await store.requireWebSession(requestSession);
          if (session.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
          const body = await readJson(req);
          await store.requireWebSession(requestSession);
          const row = store.raw.prepare('SELECT password_hash FROM platform_users WHERE id=?').get(session.user.id);
          const { verifyPassword } = await import('./auth.ts');
          if (
            !row ||
            typeof body.password !== 'string' ||
            !(await verifyPassword(body.password, String(row.password_hash)))
          )
            throw new ApiError(403, 'Confirma tu contraseña de superadministrador.');
          const authorize = () => {
            const current = store.authenticateSync(requestSession);
            if (!current || current.mobileGymId) throw new ApiError(401, 'Inicia sesión de nuevo.');
            if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Se requiere superadministrador.');
            if (
              store.raw.prepare('SELECT password_hash FROM platform_users WHERE id=? AND active=1').get(current.user.id)
                ?.password_hash !== row.password_hash
            )
              throw new ApiError(401, 'Las credenciales cambiaron. Inicia sesión de nuevo.');
          };
          authorize();
          const copy = await tenants.withHeavyOperation(() => tenants.snapshotPlatform(store.raw, authorize));
          authorize();
          store.audit(session.user.id, 'platform.backup', undefined, copy.id);
          return json(res, copy, 201);
        }
        const gymBackup = /^\/api\/platform\/gyms\/([a-f\d-]{36})\/backups(?:\/([^/]+)(?:\/(inspect|export|restore))?)?$/.exec(url.pathname);
        if (gymBackup) {
          const token = requestToken(req);
          await store.requireWebSession(token);
          const importing = method === 'POST' && gymBackup[2] === 'import';
          // Borrar una copia vieja o cambiar cuantas se guardan es limpieza, no operacion sobre
          // los datos vivos: tambien vale en un gimnasio archivado, que es justo donde el disco
          // se queda ocupado sin motivo. Solo importar y restaurar tocan los datos.
          const operational = importing || gymBackup[3] === 'restore';
          const authorize = () => {
            const current = store.authenticateSync(token);
            if (!current || current.mobileGymId || current.kioskGymId) throw new ApiError(401, 'Inicia sesión de nuevo.');
            if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Los respaldos los administra exclusivamente el superadministrador.');
            const gym = store.getGym(gymBackup[1]);
            if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
            if (gym.status === 'provisioning') throw new ApiError(409, 'El gimnasio todavía se está preparando.');
            if (operational && (gym.status !== 'active' || gym.archived || gym.deleted)) throw new ApiError(409, 'Reactiva el gimnasio antes de importar o restaurar un respaldo.');
            return { gym, user: current.user };
          };
          const selected = authorize();
          if (method === 'GET' && gymBackup[3] === 'export')
            return await downloadGymBackup(res, tenants, store, selected.gym, gymBackup[2], selected.user.id, () => { authorize(); });
          if (importing) {
            allowLongUpload();
            if (backupUploadInProgress) throw new ApiError(429, 'Ya se está subiendo un respaldo.');
            backupUploadInProgress = true;
            try {
              const copy = await tenants.withHeavyOperation(() => withBackupUpload(req, tenants.root, async file => await tenants.withTenant(selected.gym, async ctx => {
                const current = authorize(); if (res.destroyed) return;
                const copy = await ctx.backups.importFileAsync(file, ctx.id);
                authorize();
                store.audit(current.user.id, 'backup.imported', ctx.id, copy.id); return copy;
              })));
              if (copy) return json(res, copy, 201); return;
            } finally { backupUploadInProgress = false; }
          }
          const body = method === 'GET' ? {} : await readJson(req);
          return await tenants.withTenant(selected.gym, async ctx => {
            const current = authorize();
            return gymBackupApi(req, res, ['backups', gymBackup[2] || '', gymBackup[3] || ''], ctx, current.user, store, tenants, () => { authorize(); }, body);
          });
        }
        const gymDevices = /^\/api\/platform\/gyms\/([a-f\d-]{36})\/devices(?:\/([a-f\d-]{36})\/order)?$/.exec(url.pathname);
        if (gymDevices) {
          const token = requestToken(req);
          await store.requireWebSession(token);
          const [, gymId, deviceId] = gymDevices;
          const authorize = () => {
            const current = store.authenticateSync(token);
            if (!current || current.mobileGymId || current.kioskGymId) throw new ApiError(401, 'Inicia sesión de nuevo.');
            if (current.user.global_role !== 'superadmin')
              throw new ApiError(403, 'Solo el superadministrador decide en qué modo trabaja cada equipo.');
            return current.user;
          };
          authorize();
          const gym = store.getGym(gymId);
          if (!gym) throw new ApiError(404, 'Gimnasio no encontrado.');
          if (gym.status === 'provisioning' || gym.deleted) throw new ApiError(409, 'Este gimnasio no tiene equipos que administrar.');
          const body = method === 'POST' ? await readJson(req, 4000) : {};
          return await tenants.withTenant(gym, async (ctx) => {
            const user = authorize();
            if (!deviceId && method === 'GET') return json(res, listDevices(store, ctx));
            if (deviceId && method === 'POST') {
              store.requireOperationalGym(gymId);
              return json(res, { order: createOrder(store, user, ctx, deviceId, body.mode) }, 201);
            }
            if (deviceId && method === 'DELETE') return json(res, cancelOrder(store, user, gymId, deviceId));
            throw new ApiError(405, 'Operación no disponible para los equipos.');
          });
        }
        if (await platformApi(req, res, url)) return;
        const match = url.pathname.match(/^\/api\/gyms\/([a-f\d-]{36})\/(.+)$/i);
        if (!match) throw new ApiError(404, 'Ruta no encontrada.');
        const gymId = match[1];
        const path = match[2].split('/').filter(Boolean);
        const operationalWrite =
          writing && path[0] !== 'auth' && !(method === 'POST' && path.length === 1 && path[0] === 'backups');
        const token = requestToken(req);
        if (path[0] === 'sync') return await replicationApi(req, res, url, gymId, store, tenants);
        if (
          path.length === 1 &&
          ((path[0] === 'device-access' && method === 'POST') || (path[0] === 'device-check' && method === 'GET'))
        ) {
          const gym = store.requireOperationalGym(gymId);
          const deviceToken = req.headers.authorization?.match(/^Bearer ([A-Za-z\d_-]+)$/)?.[1];
          if (!deviceToken) throw new ApiError(401, 'Falta la clave del lector.');
          const body = method === 'POST' ? await readJson(req) : undefined;
          return await tenants.withTenant(gym, async (ctx) => {
            store.requireOperationalGym(gymId);
            const device = await ctx.db
              .prepare('SELECT * FROM devices WHERE hash=? AND active=1')
              .bind(await hash(deviceToken))
              .first<Record<string, any>>();
            if (!device) throw new ApiError(401, 'Lector no autorizado.');
            store.requireOperationalGym(gymId);
            if (path[0] === 'device-check')
              return json(res, {
                ok: true,
                device: {
                  id: device.id,
                  name: device.name,
                  kind: device.kind,
                  direction: device.direction,
                  zone_id: device.zone_id,
                },
              });
            const reauthorizeDevice = () => {
              store.requireOperationalGym(gymId);
              if (
                !ctx.db.raw
                  .prepare('SELECT 1 FROM devices WHERE id=? AND hash=? AND active=1')
                  .get(device.id, device.hash)
              )
                throw new ApiError(401, 'Lector no autorizado.');
            };
            const service = new Service(
              authorizedDatabase(ctx.db, reauthorizeDevice),
              { id: device.id, email: 'device', name: device.name, role: 'operator' },
              ctx.codec,
            );
            const event = await service.access(body, device);
            return json(res, {
              allowed: !!event.allowed,
              reason: event.reason,
              message: reasons[event.reason],
              event_id: event.id,
              person_name: event.person_name,
            });
          });
        }
        const mobile = !!req.headers.authorization;
        const kioskRoute =
          (method === 'GET' && path.join('/') === 'kiosk/bootstrap') ||
          (method === 'POST' && path.join('/') === 'kiosk/start') ||
          (method === 'POST' && path.join('/') === 'access') ||
          (method === 'GET' && path.join('/') === 'branding/logo');
        if (mobile) {
          const allowed =
            (method === 'GET' &&
              path.length === 2 &&
              path[0] === 'mobile' &&
              ['bootstrap', 'people', 'presence', 'events', 'gym-sessions'].includes(path[1])) ||
            (method === 'GET' && path[0] === 'people' && path[2] === 'photo' && path.length === 3) ||
            (method === 'POST' && path.length === 1 && path[0] === 'access') ||
            (method === 'POST' && path.join('/') === 'auth/mobile-logout');
          if (!allowed) throw new ApiError(403, 'La sesión móvil solo permite controlar accesos.');
        }
        const imageGet =
          method === 'GET' &&
          ((path[0] === 'branding' && path[1] === 'logo') || (path[0] === 'people' && path[2] === 'photo'));
        const support = String(
          req.headers['x-gympass-support'] || (imageGet ? cookieValue(req, 'gympass_support') : '') || '',
        );
        const auth = await store.authorize(token, gymId, support, operationalWrite, kioskRoute);
        // La copia de escritorio y la del teléfono dicen qué versión traen en cada llamada.
        const clientKind = String(req.headers['x-gympass-client'] || '').toLowerCase();
        if (clientKind) store.noteGymClient(gymId, clientKind, req.headers['x-gympass-version']);
        if (method === 'GET' && path[0] === 'backups' && path[2] === 'export') {
          const authorizeBackup = () => {
            const current = store.authorizeSync(token, gymId, support);
            if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Los respaldos los administra exclusivamente el superadministrador.');
          };
          authorizeBackup();
          return await downloadGymBackup(res, tenants, store, auth.gym, path[1], auth.user.id, authorizeBackup);
        }
        if (method === 'POST' && path.join('/') === 'backups/import') {
          if (auth.user.global_role !== 'superadmin') throw new ApiError(403, 'Solo el superadministrador puede importar un respaldo.');
          allowLongUpload();
          if (backupUploadInProgress) throw new ApiError(429, 'Ya se está subiendo un respaldo. Inténtalo en unos instantes.');
          backupUploadInProgress = true;
          let copy;
          try {
            copy = await tenants.withHeavyOperation(() => withBackupUpload(req, tenants.root, async (file) =>
              await tenants.withTenant(auth.gym, async (ctx) => {
                const current = store.authorizeSync(token, gymId, support, true);
                if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Solo el superadministrador puede importar un respaldo.');
                if (res.destroyed) return;
                const copy = await ctx.backups.importFileAsync(file, ctx.id);
                const verified = store.authorizeSync(token, gymId, support, true);
                if (verified.user.global_role !== 'superadmin') throw new ApiError(403, 'Solo el superadministrador puede importar un respaldo.');
                store.audit(current.user.id, 'backup.imported', gymId, copy.id);
                return copy;
              }),
            ));
          } finally {
            backupUploadInProgress = false;
          }
          if (copy) return json(res, copy, 201);
          return;
        }
        if (path[0] === 'auth' && ['logout', 'password'].includes(path[1])) {
          const alias = new URL(url);
          alias.pathname = '/api/platform/' + path[1];
          if (await platformApi(req, res, alias)) return;
        }
        if (path.join('/') === 'auth/mobile-logout' && method === 'POST') {
          await store.logout(token);
          return json(res, { ok: true });
        }
        return await tenants.withTenant(auth.gym, async (ctx) => {
          const current = await store.authorize(token, gymId, support, operationalWrite, kioskRoute);
          if (current.support && writing)
            store.audit(current.user.id, 'support.request', gymId, method + ' ' + path.join('/'));
          const reauthorize = () => {
            const latest = store.authorizeSync(token, gymId, support, operationalWrite, kioskRoute);
            if (latest.actor.role !== current.actor.role)
              throw new ApiError(403, 'Tus permisos cambiaron. Vuelve a abrir el gimnasio.');
          };
          await gymApi(req, res, url, path, ctx, current, store, tenants, reauthorize, token, support);
        });
      }
      if (method !== 'GET' && method !== 'HEAD') throw new ApiError(404, 'Ruta no encontrada.');
      const requestHost = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
      // La landing se publica en la raiz de los hosts de landing (incluido el dominio principal) y en /info.
      // La aplicacion vive en /app.
      // Tiene que resolverse antes de staticAsset, que cae a index.html en las rutas sin extension.
      const landingRequest =
        url.pathname === '/info' ||
        url.pathname === '/info/' ||
        (landingHosts.has(requestHost) && url.pathname === '/');
      // /landing.html es el archivo interno de la landing: una sola dirección por página.
      if (url.pathname === '/landing.html') {
        res.writeHead(301, { Location: landingHosts.has(requestHost) ? '/' : '/info', 'Cache-Control': 'no-cache' });
        res.end();
        return;
      }
      // staticAsset cae a index.html en toda ruta sin extension. Solo la aplicacion tiene rutas propias:
      // el resto debe responder 404 para que los buscadores no indexen paginas inexistentes.
      // /c/ queda fuera: un enlace de credencial mal formado cae a la aplicacion a proposito (ver check-credential-share).
      if (
        !landingRequest &&
        !extname(url.pathname) &&
        !url.pathname.startsWith('/c/') &&
        !['/', '/app', '/app/'].includes(url.pathname)
      ) {
        // La pagina con el diseno de la landing; si el archivo falta, una minima para no responder en blanco.
        const page = await readFile(resolve(root, 'dist', '404.html')).catch(
          () =>
            '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<meta name="robots" content="noindex"><title>Página no encontrada · GymPASS</title>' +
            '<body style="font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center">' +
            '<main><h1>Página no encontrada</h1><p><a href="/">Volver al inicio de GymPASS</a></p></main></body></html>',
        );
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(page);
        return;
      }
      const publicPath = landingRequest ? '/landing.html' : url.pathname;
      const asset = await staticAsset(
        resolve(root, 'dist'),
        decodeURIComponent(publicPath),
        String(req.headers['accept-encoding'] || ''),
      );
      if (!asset) throw new ApiError(404, 'Archivo no encontrado.');
      if (req.headers['if-none-match'] === asset.etag) {
        res.writeHead(304, asset.headers);
        res.end();
        return;
      }
      if (method === 'HEAD') {
        res.writeHead(200, asset.headers);
        res.end();
        return;
      }
      // El instalador de Android pesa decenas de MB: se envía por partes para no reservar
      // toda esa memoria en cada descarga simultánea.
      if (Number(asset.headers['Content-Length']) > streamThreshold) {
        res.writeHead(200, asset.headers);
        const file = createReadStream(asset.filename);
        file.on('error', () => res.destroy());
        res.on('close', () => file.destroy());
        file.pipe(res);
        return;
      }
      const content = await staticBytes(asset);
      res.writeHead(200, asset.headers);
      res.end(content);
    } catch (error) {
      if (res.headersSent) {
        // A failed stream must be visibly incomplete, never a successful truncated archive.
        res.destroy();
        return;
      }
      if (error instanceof ApiError) {
        if (error.status === 429) res.setHeader('Retry-After', '5');
        return json(res, { error: error.message }, error.status);
      }
      if (error instanceof ZodError)
        return json(
          res,
          { error: 'Revisa los campos: ' + error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ') },
          400,
        );
      if (error instanceof URIError) return json(res, { error: 'Dirección inválida.' }, 400);
      if (error instanceof Error && /UNIQUE constraint/.test(error.message))
        return json(res, { error: 'Ya existe un registro con ese identificador.' }, 409);
      console.error('Plataforma:', error instanceof Error ? error.message : 'Error interno');
      return json(res, { error: 'No se pudo completar la operación.' }, 500);
    }
  });
  realtime = createRealtime(server, store, origin, (gymId, token) =>
    tenants.withTenant(store.requireOperationalGym(gymId), async (ctx) => ({
      role: authorizeReplica(store, ctx, token).auth.actor.role,
    })),
  );
  server.requestTimeout = 30 * 60000;
  server.headersTimeout = 15000;
  try {
    await new Promise<void>((done, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 3000, host, done);
    });
  } catch (error) {
    realtime.close();
    await tenants.close();
    store.close();
    unlock();
    throw error;
  }
  const address = server.address();
  const url = `http://${host.includes(':') ? '[' + host + ']' : host}:${typeof address === 'object' && address ? address.port : options.port}`;
  /** Lo que falló en la última copia automática, para avisarlo una vez. */
  let backupFailedAt: number | null = null;
  let alertsCheckedAt = 0;
  /** Cuando se comprobo por ultima vez una copia completa: una al dia basta. */
  let copyCheckedAt = 0;
  const bootedAt = Date.now();
  /**
   * Avisos del servidor al superadministrador: disco, copia fallida, mensualidad vencida,
   * términos sin firmar y gimnasios callados. Van en un solo correo y cada aviso se manda una
   * vez: su clave lleva dentro el día o el mes al que corresponde.
   */
  const sendPlatformAlerts = async () => {
    if (!sendMail) return;
    // Media hora entre revisiones: leer cada gimnasio es caro y nada de esto cambia por minuto.
    if (Date.now() - alertsCheckedAt < 30 * 60_000) return;
    if (!alertSettings(store.raw).enabled) return;
    alertsCheckedAt = Date.now();
    const gyms = store.listAllGyms().filter((gym) => !gym.deleted && !gym.archived);
    const [disk, snapshots] = await Promise.all([
      statfs(options.dataDirectory).catch(() => null),
      gymSnapshots(gyms).catch(() => ({})),
    ]);
    const lastAccess = Object.fromEntries(
      Object.entries(snapshots).map(([id, snapshot]) => [id, snapshot?.last_access ?? null]),
    );
    const alerts = pendingAlerts(
      store.raw,
      collectAlerts(store, {
        disk: disk ? { free_bytes: disk.bavail * disk.bsize, total_bytes: disk.blocks * disk.bsize } : null,
        backupFailedAt,
        copyCheck: copyCheck(store.raw),
        lastAccess,
      }),
    );
    if (!alerts.length) return;
    const recipients = store.superadminEmails();
    if (!recipients.length) return;
    const subject =
      alerts.length === 1 ? 'GymPASS: ' + alerts[0].title : `GymPASS: ${alerts.length} cosas que mirar`;
    const text = alertsMessage(alerts, origin ? origin + '/#mantenimiento' : undefined);
    const results = await Promise.allSettled(recipients.map((person) => sendMail({ to: person.email, subject, text })));
    if (results.some((result) => result.status === 'fulfilled')) {
      markAlertsSent(store.raw, alerts);
      backupFailedAt = null;
    } else console.error('Avisos de plataforma: ningún correo pudo enviarse');
  };

  /**
   * Avisos de la agenda por correo. Sin SMTP configurado no se marca nada como avisado: en
   * cuanto haya correo saliente, el aviso pendiente sale en la siguiente vuelta.
   */
  const sendCalendarReminders = async () => {
    if (!sendMail) return;
    const pending = store.calendar.pendingReminders();
    if (!pending.length) return;
    const recipients = store.superadminEmails();
    if (!recipients.length) return;
    const when = (value: number) =>
      new Intl.DateTimeFormat('es-BO', {
        timeZone: 'America/La_Paz',
        dateStyle: 'full',
        timeStyle: 'short',
      }).format(value);
    for (const event of pending) {
      const lines = [
        event.title,
        '',
        'Cuándo: ' + when(event.starts_at),
        ...(event.gym_name ? ['Gimnasio: ' + event.gym_name] : []),
        ...(event.location ? ['Lugar: ' + event.location] : []),
        ...(event.notes ? ['', event.notes] : []),
        '',
        'Agenda de GymPASS' + (origin ? ': ' + origin + '/#agenda' : ''),
      ];
      const results = await Promise.allSettled(
        recipients.map((person) =>
          sendMail({ to: person.email, subject: 'Agenda GymPASS: ' + event.title, text: lines.join('\n') }),
        ),
      );
      // Se marca cuando al menos un correo salió: reintentar en bucle llenaría la bandeja.
      if (results.some((result) => result.status === 'fulfilled')) store.calendar.markReminded(event.id);
      else console.error('Aviso de agenda:', event.id, 'ningún correo pudo enviarse');
    }
  };
  const maintain = () => {
    if (maintenanceWork) return;
    maintenanceWork = tenants
      .maintain(
        store.listAllGyms().filter((g) => g.status !== 'provisioning' && !g.deleted),
        new Date(),
        (gym) => realtime?.publish(gym, ['access', 'alerts']),
      )
      .then(() =>
        tenants.withHeavyOperation(() => tenants.automaticPlatformBackup(store.raw)).catch((error) => {
          backupFailedAt = Date.now();
          throw error;
        }),
      )
      /**
       * Una copia al dia: rehashearla entera es caro y nada la cambia entre una vuelta y otra. No
       * toma el cerrojo de operaciones pesadas —solo lee archivos inmutables, que nadie reescribe—
       * porque retenerlo devolvia 429 a quien estuviera trabajando en ese momento. Y no corre nada
       * mas arrancar: el primer trafico del dia va antes que esto.
       */
      .then(async () => {
        if (Date.now() - bootedAt < 5 * 60_000) return;
        if (Date.now() - copyCheckedAt < 24 * 3600_000) return;
        copyCheckedAt = Date.now();
        const checked = await checkNewestCopy(tenants.root, store.raw).catch((error: unknown) => {
          console.error('Comprobacion de copia:', (error as Error).message);
          return null;
        });
        if (checked?.error) console.error('Copia danada:', checked.id, checked.error);
      })
      .then(() => {
        // Lo que vencio deja de figurar como abierto, y lo cerrado hace un mes se va del registro.
        store.closeStaleSessions();
      })
      .then(() => sendCalendarReminders())
      .then(() => sendPlatformAlerts())
      .catch((error) => console.error('Respaldo de plataforma:', error.message))
      .finally(() => {
        maintenanceWork = null;
      });
  };
  const timer = setInterval(maintain, 60000);
  timer.unref();
  maintain();
  return {
    server,
    store,
    tenants,
    url,
    /**
     * Fuerza una vuelta entera de mantenimiento y espera a que termine. La usan las pruebas:
     * si hubiera una vuelta en marcha, primero la deja acabar, porque esa pudo empezar antes
     * de lo que se quiere comprobar.
     */
    async maintain() {
      await maintenanceWork;
      maintain();
      await maintenanceWork;
    },
    async close() {
      clearInterval(timer);
      realtime?.close();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeIdleConnections();
      });
      await maintenanceWork;
      await tenants.close();
      store.close();
      unlock();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const allowHttp = process.env.GYMPASS_ALLOW_HTTP === '1';
  // Sin top-level await: LiteSpeed carga el arranque con require() y falla
  // con ERR_REQUIRE_ASYNC_MODULE si este modulo queda asincrono.
  void startPlatform({
    dataDirectory: resolve(process.env.GYMPASS_DATA_DIR || resolve(root, 'platform-data')),
    port: Number(process.env.PORT || 3000),
    host: process.env.HOST || '127.0.0.1',
    publicOrigin: process.env.PUBLIC_ORIGIN,
    allowHttp,
    maxOpen: Number(process.env.GYMPASS_MAX_OPEN || 32),
    trustedProxies: process.env.GYMPASS_TRUSTED_PROXIES,
  }).then((app) => {
    console.log('GymPASS plataforma:', process.env.PUBLIC_ORIGIN || app.url);
    for (const event of ['SIGINT', 'SIGTERM'] as const)
      process.once(event, () => {
        void app.close().then(() => process.exit(0));
      });
  });
}
