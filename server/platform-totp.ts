import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Segundo factor por código temporal (TOTP, RFC 6238): el mismo que generan Google
 * Authenticator, Authy o 1Password. No necesita dependencias: es un HMAC-SHA1 sobre el
 * número de ventana de treinta segundos.
 */
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** Tamaño de ventana en segundos. Treinta es lo que esperan todas las aplicaciones. */
export const totpStep = 30;
/** Se aceptan la ventana anterior y la siguiente: los relojes nunca van exactos. */
const drift = 1;

export function base32Encode(bytes: Buffer): string {
  let bits = 0,
    value = 0,
    output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(secret: string): Buffer {
  let bits = 0,
    value = 0;
  const output: number[] = [];
  for (const character of secret.replace(/=+$/, '').toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw Error('Secreto inválido.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

/** Un secreto nuevo, de 20 bytes, que es lo que recomienda el estándar. */
export function totpSecret() {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / totpStep)));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary =
    ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(binary % 1_000_000).padStart(6, '0');
}

/** Comprueba el código contra la ventana actual y sus vecinas, sin filtrar por tiempo de respuesta. */
export function verifyTotp(secret: string, code: unknown, at = Date.now()): boolean {
  const given = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(given)) return false;
  let valid = false;
  for (let window = -drift; window <= drift; window++) {
    const expected = Buffer.from(totpCode(secret, at + window * totpStep * 1000));
    const candidate = Buffer.from(given);
    if (expected.length === candidate.length && timingSafeEqual(expected, candidate)) valid = true;
  }
  return valid;
}

/** El enlace que lee la aplicación del teléfono al escanear el QR. */
export function otpauthUri(secret: string, email: string, issuer = 'GymPASS') {
  const label = encodeURIComponent(issuer) + ':' + encodeURIComponent(email);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${totpStep}`;
}

/**
 * Códigos de recuperación: para entrar cuando el teléfono se pierde. Se entregan una sola vez,
 * se guardan cifrados y cada uno sirve una vez.
 */
export function recoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  while (codes.length < count) {
    const digits = String(randomInt(0, 100000000)).padStart(8, '0');
    const code = digits.slice(0, 4) + '-' + digits.slice(4);
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}
