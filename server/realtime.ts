import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { requestToken } from './platform-http.ts';
import type { PlatformStore } from './platform-store.ts';

export type ChangeTopic = 'access' | 'people' | 'pos' | 'settings' | 'alerts' | 'time';
type Client = {
  socket: WebSocket;
  gym: string;
  token: string;
  support?: string;
  role: string;
  alive: boolean;
  /** Copia vinculada (el teléfono): entra con la clave del dispositivo, no con una sesión web. */
  device?: boolean;
};
/** Rechaza si la vinculación venció, fue revocada o ya no pertenece a ese gimnasio. */
type AuthorizeDevice = (gym: string, token: string) => Promise<{ role: string }>;

export function createRealtime(
  server: Server,
  store: PlatformStore,
  publicOrigin?: string,
  authorizeDevice?: AuthorizeDevice,
) {
  const clients = new Set<Client>();
  const pending = new Map<string, Set<ChangeTopic>>();
  const revisions = new Map<string, number>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) => (protocols.has('gympass.v1') ? 'gympass.v1' : false),
  });
  // La clave del dispositivo vive en la base del gimnasio, que se consulta en su propia cola: por
  // eso se comprueba al conectar y en cada latido, no en cada aviso. El aviso solo lleva nombres de
  // temas; los datos se piden después por HTTP, que vuelve a exigir la vinculación.
  const recheckDevice = (client: Client) => {
    void authorizeDevice!(client.gym, client.token).catch(() =>
      client.socket.close(4003, 'Vuelve a vincular el dispositivo.'),
    );
  };
  const authorized = (client: Client) => {
    if (client.device) return true;
    try {
      const auth = store.authorizeSync(client.token, client.gym, client.support);
      if (auth.actor.role !== client.role) throw Error('Permisos modificados');
      return true;
    } catch {
      client.socket.close(4003, 'Vuelve a iniciar sesión.');
      return false;
    }
  };
  const send = (client: Client, value: unknown) => {
    if (client.socket.readyState !== WebSocket.OPEN || !authorized(client)) return;
    if (client.socket.bufferedAmount > 65536) return client.socket.terminate();
    client.socket.send(JSON.stringify(value), (error) => {
      if (error) client.socket.terminate();
    });
  };
  const flush = () => {
    flushTimer = undefined;
    for (const [gym, topics] of pending) {
      if (![...clients].some((client) => client.gym === gym)) continue;
      const revision = (revisions.get(gym) || 0) + 1;
      revisions.set(gym, revision);
      for (const client of clients)
        if (client.gym === gym) send(client, { type: 'change', topics: [...topics], revision });
    }
    pending.clear();
  };
  const reject = (socket: Duplex, status: number) => {
    socket.end(
      `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nX-GymPASS-Realtime: websocket\r\nContent-Length: 0\r\n\r\n`,
    );
  };
  const accept = (req: IncomingMessage, socket: Duplex, head: Buffer, details: Omit<Client, 'socket' | 'alive'>) => {
    if (clients.size >= 2048 || [...clients].filter((c) => c.token === details.token).length >= 12)
      return reject(socket, 429);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { ...details, socket: ws, alive: true };
      clients.add(client);
      ws.on('error', () => {});
      ws.on('pong', () => {
        client.alive = true;
      });
      ws.on('message', () => ws.close(1008, 'Esta conexión recibe avisos de cambios.'));
      ws.on('close', () => {
        clients.delete(client);
        if (![...clients].some((c) => c.gym === client.gym)) revisions.delete(client.gym);
      });
      send(client, { type: 'ready', protocol: 1, revision: revisions.get(client.gym) || 0 });
    });
  };
  const upgradeDevice = async (req: IncomingMessage, socket: Duplex, head: Buffer, gym: string) => {
    const token = /^Bearer (s_[a-f\d]{64})$/.exec(req.headers.authorization || '')?.[1];
    if (!token || !authorizeDevice) return reject(socket, 401);
    if (req.headers['sec-websocket-protocol']?.trim() !== 'gympass.v1') return reject(socket, 400);
    try {
      const { role } = await authorizeDevice(gym, token);
      if (closed) return reject(socket, 503);
      if (!socket.destroyed) accept(req, socket, head, { gym, token, role, device: true });
    } catch {
      reject(socket, 401);
    }
  };
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {});
    if (closed) return reject(socket, 503);
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      return reject(socket, 400);
    }
    const device = /^\/api\/gyms\/([a-f\d-]{36})\/sync\/realtime$/.exec(url.pathname);
    if (device) return void upgradeDevice(req, socket, head, device[1]);
    const match = /^\/api\/gyms\/([a-f\d-]{36})\/realtime$/.exec(url.pathname);
    if (!match) return reject(socket, 404);
    const expected = publicOrigin || `http://${req.headers.host}`;
    if (req.headers.origin !== expected || req.headers.authorization) return reject(socket, 403);
    const protocols = String(req.headers['sec-websocket-protocol'] || '')
      .split(',')
      .map((p) => p.trim());
    if (!protocols.includes('gympass.v1') || protocols.length > 2) return reject(socket, 400);
    const support = protocols.find((p) => p.startsWith('support.'))?.slice(8);
    if (support && !/^[a-f\d]{64}$/.test(support)) return reject(socket, 400);
    try {
      const token = requestToken(req);
      if (store.authenticateSync(token)?.mobileGymId) return reject(socket, 403);
      const auth = store.authorizeSync(token, match[1], support);
      accept(req, socket, head, { gym: match[1], token, support, role: auth.actor.role });
    } catch {
      reject(socket, 401);
    }
  };
  server.on('upgrade', upgrade);
  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive || client.socket.readyState !== WebSocket.OPEN) {
        client.socket.terminate();
        continue;
      }
      if (!authorized(client)) continue;
      client.alive = false;
      client.socket.ping();
      if (client.device) {
        recheckDevice(client);
        // React Native no expone los ping: sin este aviso el teléfono no sabría que el canal murió.
        send(client, { type: 'alive' });
      }
    }
  }, 25000);
  heartbeat.unref();
  return {
    publish(gym: string, topics: ChangeTopic[]) {
      if (closed || ![...clients].some((c) => c.gym === gym)) return;
      const changes = pending.get(gym) || new Set<ChangeTopic>();
      topics.forEach((topic) => changes.add(topic));
      pending.set(gym, changes);
      flushTimer ||= setTimeout(flush, 80);
    },
    revalidate() {
      for (const client of clients)
        if (client.device) recheckDevice(client);
        else authorized(client);
    },
    /** Cuantas pantallas estan escuchando cambios ahora mismo: lo pide el informe de salud. */
    clients: () => clients.size,
    close() {
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(flushTimer);
      pending.clear();
      server.off('upgrade', upgrade);
      for (const client of clients) client.socket.terminate();
      clients.clear();
      wss.close();
    },
  };
}

export function changeTopics(resource: string): ChangeTopic[] {
  if (resource === 'access' || resource === 'device-access' || resource === 'gym-sessions') return ['access', 'alerts'];
  if (resource === 'pos') return ['pos', 'people', 'alerts'];
  if (resource === 'alerts') return ['alerts'];
  if (resource === 'people' || resource === 'credentials') return ['people', 'alerts'];
  return ['settings', 'people', 'access', 'pos', 'alerts'];
}
