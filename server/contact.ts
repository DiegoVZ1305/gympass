import type { IncomingMessage, ServerResponse } from 'node:http';
import nodemailer from 'nodemailer';
import { ApiError } from '../lib/service.ts';
import { clientAddressResolver } from './auth-rate-limit.ts';
import { json, readJson } from './platform-http.ts';

export type ContactMail = { to: string; subject: string; text: string; replyTo?: string };
export type ContactOptions = {
  user?: string;
  password?: string;
  /** Servidor SMTP propio (puerto 465, cifrado). Sin él se usa Gmail. */
  host?: string;
  to?: string;
  trustedProxies?: string;
  send?: (mail: ContactMail) => Promise<unknown>;
};

const windowMs = 60 * 60_000;

/** Un campo de una sola línea no admite saltos: así no se pueden falsificar cabeceras del correo. */
function field(value: unknown, label: string, max: number, required = false, multiline = false) {
  if (value !== undefined && typeof value !== 'string') throw new ApiError(400, `${label} no es válido.`);
  const text = String(value ?? '').replace(multiline ? /\r/g : /[\r\n\t]+/g, multiline ? '' : ' ').trim();
  if (required && !text) throw new ApiError(400, `Completa el campo ${label.toLowerCase()}.`);
  if (text.length > max) throw new ApiError(400, `${label} es demasiado largo.`);
  return text;
}

/** Formulario público de la página informativa: valida, limita y reenvía por correo. */
export function createContactHandler(options: ContactOptions = {}) {
  const to = options.to || 'gympassbo@gmail.com';
  const address = clientAddressResolver(options.trustedProxies);
  let send = options.send;
  if (!send && options.user && options.password) {
    const transport = nodemailer.createTransport({
      ...(options.host ? { host: options.host, port: 465, secure: true } : { service: 'gmail' }),
      auth: { user: options.user, pass: options.password },
      connectionTimeout: 15000,
      socketTimeout: 20000,
    });
    send = (mail) => transport.sendMail({ from: { name: 'GymPASS web', address: options.user! }, ...mail });
  }
  // Un cupo por visitante y otro total, para que nadie llene el buzón.
  const counts = new Map<string, { count: number; until: number }>();
  const spend = (key: string, maximum: number) => {
    const now = Date.now();
    for (const [name, value] of counts) if (value.until <= now) counts.delete(name);
    const value = counts.get(key) ?? { count: 0, until: now + windowMs };
    if (value.count >= maximum) throw new ApiError(429, 'Recibimos demasiados mensajes. Intenta más tarde.');
    value.count++;
    counts.set(key, value);
  };
  return async function contact(req: IncomingMessage, res: ServerResponse) {
    const input = await readJson(req, 10000);
    // Casilla oculta que una persona no ve: si llega llena, es un robot.
    if (input.sitio) return json(res, { ok: true });
    const name = field(input.nombre, 'Nombre', 120, true);
    const gym = field(input.gimnasio, 'Gimnasio', 120, true);
    const phone = field(input.telefono, 'Teléfono', 40, true);
    const email = field(input.correo, 'Correo', 254);
    const plan = field(input.plan, 'Plan', 80);
    const message = field(input.mensaje, 'Mensaje', 2000, false, true);
    if (!/^[+\d][\d\s()-]{5,}$/.test(phone)) throw new ApiError(400, 'Escribe un número de teléfono válido.');
    if (email && !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email))
      throw new ApiError(400, 'Escribe un correo válido.');
    if (!send) throw new ApiError(503, `El formulario no está disponible. Escríbenos a ${to}.`);
    spend('client:' + address(req), 10);
    spend('total', 60);
    try {
      await send({
        to,
        subject: `Solicitud de demo: ${gym}`,
        text: [
          `Nombre: ${name}`,
          `Gimnasio: ${gym}`,
          `Teléfono: ${phone}`,
          `Correo: ${email || 'no indicado'}`,
          `Plan: ${plan || 'no elegido'}`,
          '',
          message || '(sin mensaje)',
        ].join('\n'),
        ...(email ? { replyTo: email } : {}),
      });
    } catch (error) {
      console.error('Formulario de contacto:', error instanceof Error ? error.message : 'Error de envío');
      throw new ApiError(502, `No se pudo enviar. Escríbenos a ${to}.`);
    }
    return json(res, { ok: true });
  };
}
