import nodemailer from 'nodemailer';

export type Mail = { to: string; subject: string; text: string; replyTo?: string };
export type MailSender = (mail: Mail) => Promise<unknown>;
export type MailerOptions = {
  user?: string;
  password?: string;
  /** Servidor SMTP propio (puerto 465, cifrado). Sin él se usa Gmail. */
  host?: string;
  /** Envío ya resuelto: lo usan las pruebas para no abrir ninguna conexión. */
  send?: MailSender;
};

/**
 * El correo saliente del servidor. Sin usuario ni contraseña no hay envío: cada apartado que lo
 * necesita avisa a su manera en vez de dar por enviado un mensaje que nadie recibió.
 */
export function createMailer(options: MailerOptions = {}): MailSender | undefined {
  if (options.send) return options.send;
  if (!options.user || !options.password) return undefined;
  const transport = nodemailer.createTransport({
    ...(options.host ? { host: options.host, port: 465, secure: true } : { service: 'gmail' }),
    auth: { user: options.user, pass: options.password },
    connectionTimeout: 15000,
    socketTimeout: 20000,
  });
  const from = { name: 'GymPASS web', address: options.user };
  return (mail) => transport.sendMail({ from, ...mail });
}
