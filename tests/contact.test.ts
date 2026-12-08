import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createContactHandler, type ContactMail } from '../server/contact.ts';

async function serve(handler: ReturnType<typeof createContactHandler>) {
  const server = createServer((req, res) => {
    handler(req, res).catch((error) => {
      res.writeHead(error.status ?? 500);
      res.end(error.message);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (body: unknown) =>
    (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;
  return { post, close: () => server.close() };
}

const valid = { nombre: 'Ana', gimnasio: 'Gym\r\nBcc: x@example.test', telefono: '+591 70000000', correo: 'ana@example.test' };

test('el formulario envía al buzón, sin saltos en las cabeceras y con límite', async () => {
  const sent: ContactMail[] = [];
  const app = await serve(createContactHandler({ send: async (mail) => sent.push(mail) }));
  try {
    assert.equal(await app.post(valid), 200);
    assert.equal(sent[0].to, 'gympassbo@gmail.com');
    assert.doesNotMatch(sent[0].subject, /[\r\n]/);
    assert.equal(sent[0].replyTo, 'ana@example.test');
    assert.equal(await app.post({ ...valid, telefono: 'abc' }), 400);
    assert.equal(await app.post({ ...valid, nombre: '' }), 400);
    assert.equal(await app.post({ ...valid, sitio: 'robot' }), 200);
    assert.equal(sent.length, 1);
    for (let i = 1; i < 10; i++) assert.equal(await app.post(valid), 200);
    assert.equal(await app.post(valid), 429);
  } finally {
    app.close();
  }
});

test('sin configuración de correo avisa en lugar de perder el mensaje', async () => {
  const app = await serve(createContactHandler());
  try {
    assert.equal(await app.post(valid), 503);
  } finally {
    app.close();
  }
});
