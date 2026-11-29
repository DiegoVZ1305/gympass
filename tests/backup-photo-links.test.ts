import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteDatabase } from '../server/database.ts';
import { createBackup, inspectBackup } from '../server/backups.ts';

/** Datos de un gimnasio con una foto de socio y un logo, como los que respalda el servidor. */
function gimnasio(t: { after(fn: () => void): void }) {
  const raiz = mkdtempSync(join(tmpdir(), 'gympass-fotos-'));
  const fuente = join(raiz, 'gympass.sqlite');
  const base = new SqliteDatabase(fuente);
  // En Windows la carpeta no se borra mientras la base siga abierta: cerrar primero.
  t.after(() => {
    base.close();
    rmSync(raiz, { recursive: true, force: true });
  });
  const db = base.raw;
  db.exec("INSERT INTO settings(id,owner,name,timezone) VALUES(1,'owner','Gym','America/La_Paz')");
  const esquema = Number(db.prepare('SELECT MAX(version) v FROM schema_version').get()!.v);
  mkdirSync(join(raiz, 'photos'));
  mkdirSync(join(raiz, 'branding'));
  // Una foto pesada: es justo lo que antes se duplicaba en cada copia.
  const foto = join(raiz, 'photos', 'b1f4b0f0-0000-4000-8000-000000000001.jpg');
  writeFileSync(foto, Buffer.alloc(512 * 1024, 7));
  writeFileSync(join(raiz, 'branding', 'logo.png'), Buffer.alloc(16 * 1024, 3));
  writeFileSync(join(raiz, 'cloud-sync.json'), '{"linked":false}');
  const copias = join(raiz, 'backups');
  mkdirSync(copias);
  return { raiz, fuente, db, foto, copias, esquema };
}

test('las copias enlazan las fotos en vez de duplicarlas, y conservan su contenido', (t) => {
  const g = gimnasio(t);
  const original = statSync(g.foto);

  const primera = createBackup(g.db, g.fuente, g.copias, 'automatic');
  const segunda = createBackup(g.db, g.fuente, g.copias, 'automatic');

  const enPrimera = join(g.copias, primera.id, 'photos', 'b1f4b0f0-0000-4000-8000-000000000001.jpg');
  const enSegunda = join(g.copias, segunda.id, 'photos', 'b1f4b0f0-0000-4000-8000-000000000001.jpg');

  // Mismo inodo: las tres rutas son el mismo archivo en disco, no tres copias.
  assert.equal(statSync(enPrimera).ino, original.ino);
  assert.equal(statSync(enSegunda).ino, original.ino);
  assert.ok(statSync(enPrimera).nlink >= 3, 'la foto debe tener un enlace por copia');
  assert.deepEqual(readFileSync(enPrimera), readFileSync(g.foto));

  // Los archivos pequeños y mutables se siguen copiando aparte.
  const config = join(g.copias, primera.id, 'cloud-sync.json');
  assert.notEqual(statSync(config).ino, statSync(join(g.raiz, 'cloud-sync.json')).ino);

  // El manifiesto sigue describiendo el contenido real de la copia.
  assert.ok(primera.files[join('photos', 'b1f4b0f0-0000-4000-8000-000000000001.jpg')]);
  assert.doesNotThrow(() => inspectBackup(g.copias, primera.id, g.esquema));
});

test('la copia conserva la foto aunque el socio la reemplace o se borre la original', (t) => {
  const g = gimnasio(t);
  const copia = createBackup(g.db, g.fuente, g.copias, 'manual');
  const guardada = join(g.copias, copia.id, 'photos', 'b1f4b0f0-0000-4000-8000-000000000001.jpg');
  const antes = readFileSync(guardada);

  // El servidor nunca sobrescribe una foto: borra la anterior y escribe otra con nombre nuevo.
  unlinkSync(g.foto);
  writeFileSync(join(g.raiz, 'photos', 'b1f4b0f0-0000-4000-8000-000000000002.jpg'), Buffer.alloc(1024, 9));

  assert.deepEqual(readFileSync(guardada), antes, 'el respaldo mantiene la foto original');
  assert.doesNotThrow(() => inspectBackup(g.copias, copia.id, g.esquema));
});
