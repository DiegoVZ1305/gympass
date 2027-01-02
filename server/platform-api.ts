import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError } from '../lib/service.ts';
import { sessionSeconds } from './auth.ts';
import { PlatformStore, TotpRequired, type Gym, type GymScope } from './platform-store.ts';
import { alertSettings, setAlertSettings } from './platform-alerts.ts';
import { clientAddressResolver, createLoginLimiter } from './auth-rate-limit.ts';
import type { MailSender } from './mailer.ts';
import { z } from 'zod';

const appearanceSchema = z
  .object({
    theme: z.enum(['light', 'dark']).optional(),
    accent: z.string().regex(/^#[\da-f]{6}$/i).transform((value) => value.toLowerCase()).optional(),
    density: z.enum(['comfortable', 'compact']).optional(),
  })
  .strict();

export const platformCookieName = 'gympass_platform';
export function platformRequestToken(req: IncomingMessage) {
  return (
    req.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(platformCookieName + '='))
      ?.slice(platformCookieName.length + 1) ?? ''
  );
}

function secure(req: IncomingMessage, force = false) {
  return (
    force ||
    process.env.NODE_ENV === 'production' ||
    process.env.SECURE_COOKIES === '1' ||
    Boolean((req.socket as { encrypted?: boolean }).encrypted) ||
    process.env.PUBLIC_ORIGIN?.startsWith('https://') === true
  );
}

function sessionCookie(req: IncomingMessage, value: string, remember = false, clear = false, force = false) {
  return `${platformCookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${clear ? 0 : sessionSeconds(remember)}${secure(req, force) ? '; Secure' : ''}`;
}

async function body(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 64 * 1024) throw new ApiError(413, 'La solicitud es demasiado grande.');
    chunks.push(Buffer.from(chunk));
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object required');
    return parsed as Record<string, any>;
  } catch {
    throw new ApiError(400, 'JSON inválido.');
  }
}

function send(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

/** `?scope=archived|deleted` elige la vista del panel; cualquier otro valor lista los activos. */
function gymScope(params: URLSearchParams): GymScope {
  const scope = params.get('scope') ?? (params.get('archived') === '1' ? 'archived' : 'active');
  return scope === 'archived' || scope === 'deleted' ? scope : 'active';
}

function required(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new ApiError(400, `${label} es obligatorio.`);
  return value;
}

/**
 * El enlace viaja por correo, así que su dominio no puede salir de la cabecera `Host`, que la manda
 * quien llama: con PUBLIC_ORIGIN se usa ese; sin él, sólo se admite la computadora local.
 */
function recoveryOrigin(req: IncomingMessage, publicOrigin?: string) {
  if (publicOrigin) return publicOrigin.replace(/\/$/, '');
  const host = req.headers.host ?? '';
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) return 'http://' + host;
  throw new ApiError(503, 'Configura el dominio público del servidor para enviar enlaces de recuperación.');
}

/**
 * Pedir el enlace no falla nunca —responde igual exista o no la cuenta—, así que el cupo del
 * inicio de sesión, que cuenta rechazos, no lo frena: lleva el suyo por correo y por visitante.
 */
function createRecoveryQuota(trustedProxies?: string, windowMs = 60 * 60_000) {
  const address = clientAddressResolver(trustedProxies);
  const counts = new Map<string, { count: number; until: number }>();
  return (req: IncomingMessage, res: ServerResponse, email: string) => {
    if (email.length > 254) throw new ApiError(400, 'Correo inválido.');
    const now = Date.now();
    for (const [key, value] of counts) if (value.until <= now) counts.delete(key);
    const keys = ['account:' + email.trim().toLowerCase(), 'client:' + address(req)];
    const maximums = [5, 20];
    // Memoria acotada sin perder los cupos en curso: con la tabla llena nadie estrena cupo.
    if (keys.some((key) => !counts.has(key)) && counts.size > 20_000) {
      res.setHeader('Retry-After', '60');
      throw new ApiError(429, 'Pediste el enlace demasiadas veces. Revisa tu correo o espera una hora.');
    }
    const values = keys.map((key) => counts.get(key) ?? { count: 0, until: now + windowMs });
    const spent = values.findIndex((value, index) => value.count >= maximums[index]);
    if (spent >= 0) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((values[spent].until - now) / 1000))));
      throw new ApiError(429, 'Pediste el enlace demasiadas veces. Revisa tu correo o espera una hora.');
    }
    values.forEach((value, index) => {
      value.count++;
      counts.set(keys[index], value);
    });
  };
}

export function createPlatformApi(
  store: PlatformStore,
  options: {
    provisionGym: (gym: Gym) => Promise<void>;
    /** Borra del disco la base, los archivos y los respaldos de un gimnasio dado de baja. */
    purgeGym?: (gymId: string) => Promise<void>;
    secureCookies?: boolean;
    trustedProxies?: string;
    announced?: (gymIds: string[]) => void;
    memberCounts?: (gyms: Gym[]) => Promise<Record<string, number | null>>;
    /** Dominio público con el que se arma el enlace de recuperación que se envía por correo. */
    publicOrigin?: string;
    sendMail?: MailSender;
  },
) {
  const limitedLogin = createLoginLimiter(options.trustedProxies);
  const recoveryRequests = createRecoveryQuota(options.trustedProxies);
  const cookie = (req: IncomingMessage, value: string, remember = false, clear = false) =>
    sessionCookie(req, value, remember, clear, options.secureCookies);
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    const path = url.pathname;
    if (!path.startsWith('/api/platform/')) return false;
    const method = req.method ?? 'GET',
      value = platformRequestToken(req);
    try {
      if (method === 'GET' && path === '/api/platform/status') {
        const current = await store.authenticate(value);
        if (current?.kioskGymId) {
          const gym = store.requireOperationalGym(current.kioskGymId);
          store.authorizeSync(value, gym.id, undefined, false, true);
          send(res, { mode: 'platform', protocol: 1, user: null, gyms: [], kiosk: { id: gym.id, name: gym.name } });
          return true;
        }
        const user = current && !current.mobileGymId ? current.user : null;
        send(res, {
          mode: 'platform',
          protocol: 1,
          user,
          gyms: user ? store.listGyms(user, gymScope(url.searchParams)) : [],
        });
        return true;
      }
      if (method === 'POST' && (path === '/api/platform/login' || path === '/api/platform/mobile-login')) {
        const input = await body(req);
        const credentials = {
          email: required(input.email, 'El correo'),
          password: required(input.password, 'La contraseña'),
          remember: input.remember === true,
        };
        if (path.endsWith('/mobile-login')) {
          if (input.gym_id !== undefined && typeof input.gym_id !== 'string')
            throw new ApiError(400, 'Gimnasio inválido.');
          send(res, await limitedLogin(req, res, credentials.email, () => store.mobileLogin({ ...credentials, gymId: input.gym_id })));
        } else {
          try {
            const login = await limitedLogin(req, res, credentials.email, () => store.login(credentials));
            res.setHeader('Set-Cookie', cookie(req, login.token, credentials.remember));
            send(res, { user: login.session.user, gyms: store.listGyms(login.session.user) });
          } catch (cause) {
            // La contraseña era correcta: falta el código. No es un fallo de credenciales.
            if (!(cause instanceof TotpRequired)) throw cause;
            send(res, { totp_required: true, challenge: cause.challenge, name: cause.name }, 401);
          }
        }
        return true;
      }
      // Segundo paso del acceso con código. El desafío caduca a los cinco minutos y aguanta
      // cinco intentos: pasado eso hay que volver a escribir la contraseña.
      if (method === 'POST' && path === '/api/platform/login/verify') {
        const input = await body(req);
        const login = await store.verifyLogin(input.challenge, input.code);
        res.setHeader('Set-Cookie', cookie(req, login.token, Boolean(input.remember)));
        send(res, { user: login.session.user, gyms: store.listGyms(login.session.user) });
        return true;
      }
      // Cambiar el modo de conexión de una computadora o de un teléfono exige al superadministrador.
      // El cliente pide el permiso aquí y lo gasta en /connection-authorization/consume al aplicarlo.
      if (method === 'POST' && path === '/api/platform/connection-authorize') {
        const input = await body(req);
        const email = required(input.email, 'El correo');
        send(
          res,
          await limitedLogin(req, res, email, () =>
            store.authorizeConnection({ email, password: required(input.password, 'La contraseña'), gymId: input.gym_id, deviceId: input.device_id }),
          ),
        );
        return true;
      }
      if (method === 'POST' && path === '/api/platform/connection-authorization/consume') {
        const input = await body(req);
        send(res, store.consumeConnectionAuthorization(input.token, input));
        return true;
      }
      if (method === 'POST' && path === '/api/platform/invitations/accept') {
        const input = await body(req);
        send(res, {
          user: await store.acceptInvitation(
            { token: required(input.token, 'El enlace'), name: input.name, password: input.password },
            value || undefined,
          ),
        });
        return true;
      }
      if (method === 'POST' && path === '/api/platform/recovery/accept') {
        const input = await body(req);
        await store.acceptRecovery(required(input.token, 'El enlace'), required(input.password, 'La contraseña'));
        res.setHeader('Set-Cookie', cookie(req, '', false, true));
        send(res, { ok: true });
        return true;
      }
      // «Olvidé mi contraseña»: el enlace que el superadministrador genera a mano, pedido por la
      // propia cuenta y enviado a su correo. La respuesta es la misma exista o no la cuenta.
      if (method === 'POST' && path === '/api/platform/recovery/request') {
        const requested = await body(req);
        const address = required(requested.email, 'El correo');
        if (!options.sendMail)
          throw new ApiError(503, 'Este servidor no tiene configurado el correo. Pide el enlace al superadministrador.');
        // El dominio se resuelve antes de crear nada: un enlace que no se puede entregar ya habría
        // invalidado el anterior.
        const origin = recoveryOrigin(req, options.publicOrigin);
        recoveryRequests(req, res, address);
        const recovery = store.requestRecovery(address);
        if (recovery) {
          const link = `${origin}/#recovery=${recovery.token}`;
          try {
            await options.sendMail({
              to: recovery.email,
              subject: 'Restablece tu contraseña de GymPASS',
              text: [
                `Hola ${recovery.name}:`,
                '',
                'Pediste restablecer la contraseña de tu cuenta de GymPASS. Abre este enlace y escribe la nueva:',
                link,
                '',
                `El enlace sirve una sola vez y vence el ${new Date(recovery.expires_at).toLocaleString('es-BO')}.`,
                'Si no fuiste tú, ignora este mensaje: tu contraseña sigue siendo la misma.',
              ].join('\n'),
            });
          } catch (error) {
            // El enlace ya está creado; sin correo no hay forma de entregarlo, así que se dice.
            console.error('Enlace de recuperación:', error instanceof Error ? error.message : 'Error de envío');
            throw new ApiError(502, 'No se pudo enviar el correo. Intenta más tarde o pide el enlace al superadministrador.');
          }
        }
        send(res, { ok: true });
        return true;
      }
      // Read the body before resolving permissions so an upload cannot retain an old grant.
      const input = ['POST', 'PATCH', 'PUT'].includes(method) ? await body(req) : {};
      if (method === 'POST' && path === '/api/platform/logout') {
        const current = store.authenticateSync(value);
        if (!current || current.mobileGymId) throw new ApiError(401, 'Inicia sesión en la plataforma.');
        await store.logout(value);
        res.setHeader('Set-Cookie', cookie(req, '', false, true));
        send(res, { ok: true });
        return true;
      }
      if (method === 'POST' && path === '/api/platform/kiosk/stop') {
        const current = store.authenticateSync(value);
        if (!current?.kioskGymId) throw new ApiError(401, 'Inicia sesión en la plataforma.');
        const password = required(input.password, 'La contraseña');
        // Same throttle as sign-in: the reader is public, so guesses must be limited.
        await limitedLogin(req, res, current.user.email, () => store.stopKiosk(value, password));
        send(res, { ok: true });
        return true;
      }
      const session = await store.requireWebSession(value);
      const actor = session.user;
      // Cada cuenta guarda la suya, también las de consulta: no pasa por los permisos del gimnasio.
      if (method === 'PATCH' && path === '/api/platform/appearance') {
        const change = appearanceSchema.safeParse(input);
        if (!change.success) throw new ApiError(400, 'Revisa el tema, el color y la densidad.');
        send(res, store.saveAppearance(actor.id, change.data));
        return true;
      }
      if (method === 'POST' && path === '/api/platform/password') {
        await store.changePassword(
          value,
          required(input.current, 'La contraseña actual'),
          required(input.password, 'La contraseña'),
        );
        res.setHeader('Set-Cookie', cookie(req, '', false, true));
        send(res, { ok: true });
      } else if (method === 'GET' && path === '/api/platform/gyms') {
        send(res, { gyms: store.listGyms(actor, gymScope(url.searchParams)) });
      } else if (method === 'GET' && path === '/api/platform/gym-member-counts') {
        if (actor.global_role !== 'superadmin') throw new ApiError(403, 'Solo el superadministrador puede consultar los totales de socios.');
        const gyms = store.listGyms(actor, gymScope(url.searchParams));
        const counts = options.memberCounts ? await options.memberCounts(gyms) : {};
        const current = await store.requireWebSession(value);
        if (current.user.global_role !== 'superadmin') throw new ApiError(403, 'Solo el superadministrador puede consultar los totales de socios.');
        send(res, { counts });
      } else if (method === 'GET' && path === '/api/platform/billing') {
        send(res, store.billing.summary(actor, url.searchParams.get('month') ?? ''));
      } else if (method === 'POST' && path === '/api/platform/gyms') {
        const admin = {
          name: required(input.admin_name, 'El nombre del administrador'),
          email: required(input.admin_email, 'El correo del administrador'),
          role: 'admin' as const,
        };
        if (
          !admin.name.trim() ||
          admin.name.trim().length > 120 ||
          admin.email.length > 254 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email.trim())
        )
          throw new ApiError(400, 'Revisa el nombre y correo del administrador.');
        const direct = Object.prototype.hasOwnProperty.call(input, 'admin_password');
        const password = direct ? required(input.admin_password, 'La contraseña del administrador') : undefined;
        if (password !== undefined && (password.length < 6 || password.length > 200))
          throw new ApiError(400, 'La contraseña debe tener entre 6 y 200 caracteres.');
        const gym = store.createGym(actor, {
          name: required(input.name, 'El nombre'),
          slug: required(input.slug, 'El identificador'),
        });
        await options.provisionGym(gym);
        const freshSession = await store.requireWebSession(value);
        store.markGymProvisioned(gym.id);
        if (direct) {
          const member = await store.createMember(freshSession.user, gym.id, { ...admin, password: password! }, value);
          send(res, { gym: store.getGym(gym.id), member }, 201);
        } else {
          const invitation = store.invite(freshSession.user, gym.id, admin);
          send(res, { gym: store.getGym(gym.id), invitation }, 201);
        }
      } else if (method === 'GET' && path === '/api/platform/audit') {
        const number = (name: string) => {
          const raw = url.searchParams.get(name);
          const value = raw ? Date.parse(raw) : NaN;
          return Number.isFinite(value) ? value : undefined;
        };
        send(res, {
          audit: store.listAudit(actor, {
            gym_id: url.searchParams.get('gym_id') || undefined,
            user_id: url.searchParams.get('user_id') || undefined,
            group: url.searchParams.get('group') || undefined,
            from: number('from'),
            to: number('to'),
            limit: Number(url.searchParams.get('limit')) || undefined,
          }),
          groups: store.auditGroups(actor),
        });
      } else if (method === 'GET' && path === '/api/platform/announcements') {
        send(res, { announcements: store.listAnnouncements(actor) });
      } else if (method === 'POST' && path === '/api/platform/announcements') {
        const announcement = store.createAnnouncement(actor, {
          title: required(input.title, 'El título'),
          body: required(input.body, 'El mensaje'),
          severity: required(input.severity, 'La importancia'),
          display: input.display,
          gym_ids: input.gym_ids,
          days: input.days,
        });
        send(res, { announcement }, 201);
        options.announced?.(store.announcementGymIds(announcement.id));
      } else {
        const securityRoute = /^\/api\/platform\/account\/totp(?:\/(confirm|recovery|disable))?$/.exec(path);
        if (securityRoute) {
          const step = securityRoute[1];
          if (method === 'GET' && !step) send(res, store.totpStatus(actor));
          else if (method === 'POST' && !step) send(res, store.startTotp(actor));
          else if (method === 'POST' && step === 'confirm') send(res, store.confirmTotp(actor, input.code));
          else if (method === 'POST' && step === 'recovery') send(res, store.renewRecoveryCodes(actor));
          else if (method === 'POST' && step === 'disable') send(res, await store.disableTotp(actor, input.password));
          else throw new ApiError(404, 'Ruta de seguridad no encontrada.');
          return true;
        }
        if (path === '/api/platform/alert-settings') {
          store.superadminActor(actor);
          if (method === 'GET') send(res, alertSettings(store.raw));
          else if (method === 'PATCH') send(res, setAlertSettings(store, actor, input));
          else throw new ApiError(405, 'Método no permitido.');
          return true;
        }
        if (path === '/api/platform/session-policy') {
          if (method === 'GET') send(res, store.sessionPolicy());
          else if (method === 'PATCH')
            send(res, store.setSessionPolicy(actor, { hours: input.hours, remember_days: input.remember_days }));
          else throw new ApiError(405, 'Método no permitido.');
          return true;
        }
        const calendarRoute = /^\/api\/platform\/calendar(?:\/(feed|[a-f\d-]{36}))?$/.exec(path);
        if (calendarRoute) {
          const target = calendarRoute[1];
          const event = () => ({
            title: input.title,
            kind: input.kind,
            starts_at: input.starts_at,
            ends_at: input.ends_at,
            location: input.location,
            notes: input.notes,
            gym_id: input.gym_id,
            remind_minutes: input.remind_minutes,
            done: input.done,
          });
          if (method === 'GET' && !target)
            send(res, {
              events: store.calendar.list(actor, url.searchParams.get('from'), url.searchParams.get('to')),
              feed: store.calendar.hasFeed(actor),
            });
          else if (method === 'POST' && !target) send(res, { event: store.calendar.create(actor, event()) }, 201);
          else if (method === 'PATCH' && target && target !== 'feed')
            send(res, { event: store.calendar.update(actor, target, event()) });
          else if (method === 'DELETE' && target && target !== 'feed') {
            store.calendar.remove(actor, target);
            send(res, { ok: true });
          } else if (method === 'POST' && target === 'feed')
            send(res, { token: store.calendar.feedToken(actor) });
          else if (method === 'DELETE' && target === 'feed') {
            store.calendar.revokeFeed(actor);
            send(res, { ok: true });
          } else throw new ApiError(404, 'Ruta de agenda no encontrada.');
          return true;
        }
        const billingRoute = /^\/api\/platform\/gyms\/([^/]+)\/billing(?:\/(payments)(?:\/([^/]+)\/(void))?)?$/.exec(
          path,
        );
        if (billingRoute) {
          const [, gymId, resource, paymentId] = billingRoute;
          if (method === 'GET' && !resource) send(res, store.billing.account(actor, gymId));
          else if (method === 'PATCH' && !resource)
            send(
              res,
              store.billing.configure(actor, gymId, {
                monthly_fee_cents: input.monthly_fee_cents,
                start_month: input.start_month,
                due_day: input.due_day,
                plan: input.plan,
              }),
            );
          else if (method === 'POST' && resource === 'payments' && !paymentId)
            send(
              res,
              {
                payment: store.billing.pay(actor, gymId, {
                  request_id: input.request_id,
                  charge_id: input.charge_id,
                  amount_cents: input.amount_cents,
                  paid_on: input.paid_on,
                  method: input.method,
                  reference: input.reference,
                }),
              },
              201,
            );
          else if (method === 'POST' && paymentId)
            send(res, { payment: store.billing.voidPayment(actor, gymId, paymentId, input.reason) });
          else throw new ApiError(404, 'Ruta de cobros no encontrada.');
          return true;
        }
        const gymRoute =
          /^\/api\/platform\/gyms\/([^/]+)(?:\/(members|invitations|support|restore|terms|local-lock|purge)(?:\/([^/]+))?)?$/.exec(path);
        const memberPasswordRoute = /^\/api\/platform\/gyms\/([^/]+)\/members\/([^/]+)\/password$/.exec(path);
        const supportRoute = /^\/api\/platform\/support\/([a-f0-9]{64})$/.exec(path);
        const recoveryRoute = /^\/api\/platform\/users\/([^/]+)\/recovery$/.exec(path);
        const announcementRoute = /^\/api\/platform\/announcements\/([^/]+)$/.exec(path);
        if (method === 'POST' && memberPasswordRoute) {
          await store.setMemberPassword(
            actor,
            memberPasswordRoute[1],
            memberPasswordRoute[2],
            required(input.password, 'La contraseña'),
            value,
          );
          send(res, { ok: true });
        } else if (gymRoute) {
          const [, gymId, resource, memberId] = gymRoute;
          if (method === 'DELETE' && !resource) send(res, { gym: store.deleteGym(actor, gymId) });
          // Primero el disco y despues el registro: si el borrado de archivos falla, el
          // gimnasio sigue en la lista de bajas y se puede reintentar sin dejar basura suelta.
          else if (method === 'DELETE' && resource === 'purge' && !memberId) {
            store.purgeable(actor, gymId);
            await options.purgeGym?.(gymId);
            send(res, { gym: store.purgeGym(actor, gymId) });
          }
          else if (method === 'POST' && resource === 'restore' && !memberId)
            send(res, { gym: store.restoreGym(actor, gymId) });
          // La salida cuando el dispositivo aislado ya no va a devolver el gimnasio por su cuenta.
          else if (method === 'DELETE' && resource === 'local-lock' && !memberId)
            send(res, store.releaseGymLocalLock(actor, gymId));
          else if (method === 'PATCH' && !resource)
            send(res, {
              gym: store.updateGym(actor, gymId, {
                name: input.name,
                status: input.status,
                archived: input.archived,
                contact_name: input.contact_name,
                contact_email: input.contact_email,
                contact_phone: input.contact_phone,
              }),
            });
          else if (method === 'GET' && resource === 'terms' && !memberId)
            send(res, { terms: store.gymTerms(actor, gymId) });
          else if (method === 'POST' && resource === 'terms' && !memberId)
            send(res, { terms: store.acceptTerms(actor, gymId) });
          else if (method === 'GET' && resource === 'members' && !memberId)
            send(res, { members: store.listMembers(actor, gymId) });
          else if (method === 'POST' && resource === 'members' && !memberId)
            send(
              res,
              {
                member: await store.createMember(
                  actor,
                  gymId,
                  {
                    name: required(input.name, 'El nombre'),
                    email: required(input.email, 'El correo'),
                    role: input.role,
                    password: required(input.password, 'La contraseña'),
                  },
                  value,
                ),
              },
              201,
            );
          else if (method === 'POST' && resource === 'invitations' && !memberId)
            send(
              res,
              {
                invitation: store.invite(actor, gymId, {
                  name: required(input.name, 'El nombre'),
                  email: required(input.email, 'El correo'),
                  role: input.role,
                }),
              },
              201,
            );
          else if (method === 'PATCH' && resource === 'members' && memberId)
            send(res, {
              member: store.updateMembership(actor, gymId, memberId, { role: input.role, active: input.active }),
            });
          else if (method === 'POST' && resource === 'support' && !memberId) {
            const grant = await store.createSupport(value, gymId, required(input.reason, 'El motivo'));
            res.setHeader(
              'Set-Cookie',
              `gympass_support=${grant.support_token}; HttpOnly; SameSite=Strict; Path=/api/gyms/${gymId}/; Max-Age=1800${secure(req, options.secureCookies) ? '; Secure' : ''}`,
            );
            send(res, grant, 201);
          } else throw new ApiError(404, 'Ruta de plataforma no encontrada.');
        } else if (method === 'DELETE' && announcementRoute) {
          const announcement = store.revokeAnnouncement(actor, announcementRoute[1]);
          send(res, { announcement });
          options.announced?.(store.announcementGymIds(announcement.id));
        } else if (method === 'DELETE' && supportRoute) {
          await store.revokeSupport(value, supportRoute[1]);
          send(res, { ok: true });
        } else if (method === 'POST' && recoveryRoute) {
          const recovery = store.createRecovery(actor, recoveryRoute[1]);
          send(res, { ...recovery, link: `/#recovery=${recovery.token}` }, 201);
        } else throw new ApiError(404, 'Ruta de plataforma no encontrada.');
      }
    } catch (error) {
      if (error instanceof ApiError) send(res, { error: error.message }, error.status);
      else send(res, { error: 'No se pudo completar la operación.' }, 500);
    }
    return true;
  };
}
