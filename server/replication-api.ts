import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PlatformStore } from "./platform-store.ts";
import type { TenantManager } from "./tenant-manager.ts";
import { ApiError } from "../lib/service.ts";
import { json, readJson, requestToken } from "./platform-http.ts";
import { loadMedia } from "./media.ts";
import { passwordHash } from "./auth.ts";
import {
  authorizeReplica,
  authorizeDeviceOrders,
  pairReplica,
  mergeReplica,
  replicaMetadata,
  replicaRevision,
  initializeReplication,
  projectPlatformStaff,
} from "./replication.ts";
import { prepareReplicaSnapshot } from './replication-stream.ts';
import { applyOrder, blockOrder, currentOrder, recordDevice } from './device-orders.ts';

export async function replicationApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  gymId: string,
  store: PlatformStore,
  manager: TenantManager,
) {
  const action = url.pathname.split("/").slice(5).join("/"),
    method = req.method || "GET";
  const gym = store.requireOperationalGym(gymId);
  if (
    ["pair", "devices", "conflicts"].includes(action) ||
    /^(devices|conflicts)\//.test(action)
  ) {
    const token = requestToken(req);
    const support = String(req.headers["x-gympass-support"] || "");
    const auth = await store.authorize(token, gymId, support, true);
    if (auth.support && action === "pair")
      throw new ApiError(
        403,
        "La vinculación requiere una cuenta del gimnasio.",
      );
    if (action !== "pair" && auth.actor.role !== "admin")
      throw new ApiError(
        403,
        "Solo el administrador gestiona las vinculaciones.",
      );
    const body = method === "GET" ? {} : await readJson(req, 20000);
    return manager.withTenant(gym, async (ctx) => {
      const fresh = store.authorizeSync(token, gymId, support, true);
      initializeReplication(ctx.db.raw);
      if (action === "pair" && method === "POST") {
        const paired = pairReplica(
          ctx,
          fresh,
          body,
          store.linkedCredentialRevision(fresh.user.id),
        );
        store.audit(auth.user.id, "sync.paired", gymId, paired.id);
        return json(res, paired, 201);
      }
      if (action === "devices" && method === "GET")
        return json(
          res,
          ctx.db.raw
            .prepare(
              "SELECT id,name,kind,user_id,created_at,last_sync_at,expires_at,revoked_at FROM sync_devices ORDER BY created_at DESC",
            )
            .all(),
        );
      if (action === "conflicts" && method === "GET")
        return json(
          res,
          ctx.db.raw
            .prepare(
              "SELECT b.device_id,b.batch_id,b.created_at,b.conflict,d.name,d.kind FROM sync_batches b JOIN sync_devices d ON d.id=b.device_id WHERE b.status='conflict' ORDER BY b.created_at",
            )
            .all(),
        );
      const parts = action.split("/");
      if (
        parts[0] === "conflicts" &&
        parts.length === 4 &&
        parts[3] === "export" &&
        method === "GET"
      ) {
        const batch = ctx.db.raw
          .prepare(
            "SELECT patch_json FROM sync_batches WHERE device_id=? AND batch_id=?",
          )
          .get(parts[1], parts[2]);
        if (!batch) throw new ApiError(404, "No se encontró el lote.");
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Disposition": 'attachment; filename="pendientes.json"',
          "Cache-Control": "no-store",
        });
        return res.end(String(batch.patch_json));
      }
      if (parts[0] === "devices" && parts.length === 2 && method === "DELETE") {
        ctx.db.raw
          .prepare("UPDATE sync_devices SET revoked_at=? WHERE id=?")
          .run(Date.now(), parts[1]);
        store.audit(auth.user.id, "sync.revoked", gymId, parts[1]);
        return json(res, { ok: true });
      }
      if (
        parts[0] === "devices" &&
        parts.length === 2 &&
        method === "POST" &&
        body.confirm === "REACTIVAR"
      ) {
        const device = ctx.db.raw
          .prepare("SELECT user_id FROM sync_devices WHERE id=?")
          .get(parts[1]);
        if (!device) throw new ApiError(404, "No se encontró el dispositivo.");
        ctx.db.raw
          .prepare(
            "UPDATE sync_devices SET revoked_at=NULL,expires_at=?,password_revision=? WHERE id=?",
          )
          .run(
            Date.now() + 90 * 86400000,
            store.linkedCredentialRevision(String(device.user_id)),
            parts[1],
          );
        store.audit(auth.user.id, "sync.reactivated", gymId, parts[1]);
        return json(res, { ok: true });
      }
      if (
        parts[0] === "conflicts" &&
        parts.length === 3 &&
        method === "POST" &&
        body.confirm === "CONSERVAR NUBE"
      ) {
        ctx.db.raw
          .prepare(
            "UPDATE sync_batches SET status='archived' WHERE device_id=? AND batch_id=? AND status='conflict'",
          )
          .run(parts[1], parts[2]);
        store.audit(auth.user.id, "sync.conflict_archived", gymId, parts[2]);
        return json(res, { ok: true });
      }
      throw new ApiError(404, "Operación de sincronización no disponible.");
    });
  }
  const token = req.headers.authorization?.match(
    /^Bearer (s_[a-f\d]{64})$/,
  )?.[1];
  if (!token)
    throw new ApiError(401, "Falta la clave del dispositivo vinculado.");
  // Órdenes de modo de trabajo del superadministrador. Van antes que `authorizeReplica`, que le
  // cerraría la puerta justo al equipo aislado que pregunta si ya puede volver.
  if (action === 'work-mode' || action.startsWith('work-mode/')) {
    const body = method === 'GET' ? {} : await readJson(req, 4000);
    return manager.withTenant(gym, async (ctx) => {
      const device = authorizeDeviceOrders(store, ctx, token);
      if (action === 'work-mode' && method === 'GET') {
        const reported = url.searchParams.get('mode') === 'isolated' ? 'isolated' : 'server';
        const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.exec(url.searchParams.get('version') || '')?.[0] ?? null;
        recordDevice(ctx, device, reported, version);
        // Las apps calculan sus alertas en su copia: los avisos de GymPASS solo les llegan por aquí.
        return json(res, {
          order: currentOrder(store, gymId, device, reported),
          announcements: store.gymAnnouncements(gymId),
        });
      }
      if (action === 'work-mode/blocked' && method === 'POST')
        return json(res, blockOrder(store, gymId, device, body.id, body.detail));
      if (action === 'work-mode/apply' && method === 'POST')
        return json(res, applyOrder(store, ctx, device, body.id, body.mode, body));
      throw new ApiError(404, 'Operación de sincronización no disponible.');
    });
  }
  await manager.withTenant(gym, async (ctx) => {
    authorizeReplica(store, ctx, token);
  });
  const productCosts = req.headers['x-gympass-product-costs'] === '1';
  const sessionPlans = req.headers['x-gympass-session-plans'] === '1';
  const renewalContacts = req.headers['x-gympass-renewal-contacts'] === '1';
  const planDays = req.headers['x-gympass-plan-days'] === '1';
  if (action === 'snapshot' && method === 'GET') {
    const unchanged = await manager.withTenant(gym, async ctx => {
      const { device, auth } = authorizeReplica(store, ctx, token);
      projectPlatformStaff(store, ctx, gymId);
      if (url.searchParams.get('revision') !== replicaRevision(ctx, device, productCosts, sessionPlans, renewalContacts, planDays)) return false;
      const metadata = await replicaMetadata(ctx, device, auth, productCosts, sessionPlans, renewalContacts, planDays);
      authorizeReplica(store, ctx, token);
      json(res, { ...metadata, unchanged: true });
      return true;
    });
    if (unchanged) return;
  }
  return manager.withHeavyOperation(async () => {
    const body = method === "GET" ? {} : await readJson(req, 64 * 1024 * 1024);
    const response = await manager.withTenant(gym, async (ctx) => {
    const { device, auth } = authorizeReplica(store, ctx, token);
    if (action === 'photo' && method === 'GET') {
      const person = ctx.db.raw.prepare('SELECT photo_path FROM people WHERE id=? AND deleted_at IS NULL')
        .get(url.searchParams.get('person') || '');
      if (!person?.photo_path || !/\.(png|webp)$/.test(String(person.photo_path)))
        throw new ApiError(404, 'Esta persona no tiene foto.');
      const bytes = await loadMedia(ctx.root, 'photos', String(person.photo_path));
      authorizeReplica(store, ctx, token);
      if (bytes.length > 2 * 1024 * 1024) throw new ApiError(413, 'La foto es demasiado grande.');
      return json(res, { photo_path: person.photo_path,
        data_uri: `data:image/${String(person.photo_path).endsWith('.webp') ? 'webp' : 'png'};base64,${bytes.toString('base64')}` });
    }
    // El telefono no puede cifrar la contraseña como lo hace el servidor (usa scrypt, que no existe
    // en Expo), asi que para dar de alta personal pide al servidor que la cree y luego se baja la
    // copia nueva. El escritorio no pasa por aqui: la crea en su propia base y la sube en el lote.
    if (action === "staff" && method === "POST") {
      const alta = body as Record<string, any>;
      const correo = String(alta.email || '').trim().toLowerCase();
      const nombre = String(alta.name || '').trim();
      const rol = String(alta.role || '');
      const clave = String(alta.password || '');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo) || correo.length > 200)
        throw new ApiError(400, 'Escribe un correo válido para el personal.');
      if (!nombre || nombre.length > 120) throw new ApiError(400, 'Escribe el nombre del personal.');
      if (!['admin', 'operator', 'viewer'].includes(rol)) throw new ApiError(400, 'Elige un rol válido.');
      const existente = store.gymStaff(gymId).find(person => person.email === correo);
      if (!existente && clave.length < 6) throw new ApiError(400, 'Establece una contraseña de al menos 6 caracteres.');
      const hashed = clave ? await passwordHash(clave) : existente!.password_hash;
      const motivo = store.applyReplicaStaff(gymId, auth.actor.id, [{
        user_id: existente?.user_id || randomUUID(),
        email: correo,
        name: nombre,
        role: rol,
        active: Number(alta.active) === 0 ? 0 : 1,
        password_hash: hashed,
      }]);
      if (motivo) throw new ApiError(409, motivo);
      projectPlatformStaff(store, ctx, gymId);
      return json(res, { ok: true });
    }
    if (action === "snapshot" && method === "GET") {
      projectPlatformStaff(store, ctx, gymId);
      return prepareReplicaSnapshot(ctx, res, device, auth, store, token, productCosts, undefined, sessionPlans, renewalContacts, planDays);
    }
    if (action === "push" && method === "POST") {
      const result = mergeReplica(ctx, device, auth, body as any);
      // El personal que cambio la copia tiene que llegar a la plataforma, que es la dueña de
      // las identidades; si no, la siguiente proyeccion lo borraria sin avisar.
      if (result.status !== 'conflict') {
        const staff = ((body.changes || []) as any[])
          .filter(change => change.table === 'members' && change.after)
          .map(change => ({
            user_id: String(change.after.user_id),
            email: String(change.after.email),
            name: String(change.after.name),
            role: String(change.after.role),
            active: Number(change.after.active) ? 1 : 0,
            password_hash: String(change.after.password_hash || ''),
          }));
        const motivo = staff.length ? store.applyReplicaStaff(gymId, auth.actor.id, staff) : null;
        if (motivo) {
          projectPlatformStaff(store, ctx, gymId);
          store.audit(auth.user.id, 'sync.staff_rejected', gymId, String(body.id));
          return json(res, { status: 'conflict', conflict: motivo });
        }
      }
      // Un envío normal ocurre cada pocos minutos por dispositivo y ahogaría la actividad: solo se registra lo que requiere revisión.
      if (result.status !== "applied")
        store.audit(
          auth.user.id,
          "sync." + result.status,
          gymId,
          String(body.id),
        );
      const ids: Record<string, number> = {};
      // Un alta de socio o credencial que resultó duplicada no se insertó: sobrevivió la que ya
      // estaba, con otro id. Se le devuelve al equipo esa equivalencia para que sus próximos
      // envíos hablen del registro que existe y no del que descartamos.
      const personIds: Record<string, string> = {};
      const credentialIds: Record<string, string> = {};
      if (result.status !== "conflict")
        for (const change of body.changes || []) {
          if (change.table === "events" && !change.before && change.after) {
            const row = ctx.db.raw
              .prepare("SELECT id FROM events WHERE request_key=?")
              .get(change.after.request_key);
            if (row) ids[String(change.after.id)] = Number(row.id);
          }
          for (const [table, column, into] of [
            ["people", "document", personIds],
            ["credentials", "hash", credentialIds],
          ] as const)
            if (change.table === table && !change.before && change.after) {
              const row = ctx.db.raw
                .prepare(`SELECT id FROM "${table}" WHERE "${column}" IS ?`)
                .get(change.after[column]) as { id?: string } | undefined;
              if (row?.id && String(row.id) !== String(change.after.id))
                into[String(change.after.id)] = String(row.id);
            }
        }
      const mapped = { event_ids: ids, person_ids: personIds, credential_ids: credentialIds };
      if (result.status === 'conflict') return json(res, { ...result, ...mapped });
      return prepareReplicaSnapshot(ctx, res, device, auth, store, token, productCosts, { ...result, ...mapped }, sessionPlans, renewalContacts, planDays);
    }
    throw new ApiError(404, "Operación de sincronización no disponible.");
    });
    if (typeof response === 'function') await response();
  });
}
