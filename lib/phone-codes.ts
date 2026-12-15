/**
 * Códigos de país para el WhatsApp de los socios. El número se guarda sin signos,
 * como `59171234567`, que es lo que valida el servidor y lo que entiende `wa.me`.
 */
export const defaultPhoneCode = '591';

export type PhoneCode = { code: string; name: string };

export const phoneCodes: PhoneCode[] = [
  { code: '591', name: 'Bolivia' },
  { code: '54', name: 'Argentina' },
  { code: '55', name: 'Brasil' },
  { code: '56', name: 'Chile' },
  { code: '57', name: 'Colombia' },
  { code: '506', name: 'Costa Rica' },
  { code: '53', name: 'Cuba' },
  { code: '593', name: 'Ecuador' },
  { code: '503', name: 'El Salvador' },
  { code: '34', name: 'España' },
  { code: '1', name: 'Estados Unidos y Canadá' },
  { code: '502', name: 'Guatemala' },
  { code: '504', name: 'Honduras' },
  { code: '52', name: 'México' },
  { code: '505', name: 'Nicaragua' },
  { code: '507', name: 'Panamá' },
  { code: '595', name: 'Paraguay' },
  { code: '51', name: 'Perú' },
  { code: '351', name: 'Portugal' },
  { code: '1809', name: 'República Dominicana' },
  { code: '598', name: 'Uruguay' },
  { code: '58', name: 'Venezuela' },
];

/**
 * Separa un número guardado en código de país y resto. Compara primero los códigos
 * más largos: `1809` tiene que ganarle a `1`, y `591` a `59`.
 *
 * Un número guardado que no empiece por ningún código conocido se devuelve entero,
 * con el código vacío. Así editar otro campo de la ficha no le antepone `591` y
 * cambia el número del socio sin que nadie lo pida; la pantalla lo marca para corregirlo.
 */
export function splitPhone(value: string | undefined | null): { code: string; national: string } {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return { code: defaultPhoneCode, national: '' };
  const match = [...phoneCodes]
    .sort((a, b) => b.code.length - a.code.length)
    .find((entry) => digits.startsWith(entry.code) && digits.length > entry.code.length);
  return match ? { code: match.code, national: digits.slice(match.code.length) } : { code: '', national: digits };
}

/** Une código y número en el formato que se guarda. Devuelve '' si no hay número. */
export function joinPhone(code: string, national: string) {
  const rest = String(national ?? '').replace(/\D/g, '');
  return rest ? String(code ?? '').replace(/\D/g, '') + rest : '';
}

/**
 * El número tal como `wa.me` lo entiende, o `null` si WhatsApp no podría abrir ese chat.
 *
 * No basta con contar dígitos: `71234567` pasa cualquier largo mínimo y aun así `wa.me/71234567`
 * abre WhatsApp sin chat, porque sin código de país no hay a quién abrir. Ese era el «a veces sí
 * y a veces no» que reportaba el gimnasio. Aquí se exige un código conocido y un número nacional
 * de largo creíble, así que un botón de WhatsApp o aparece con el chat correcto o no aparece.
 */
export function whatsappDigits(value: string | undefined | null): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  const { code, national } = splitPhone(digits);
  // Sin código reconocible, o con un nacional demasiado corto o largo, el chat no se abre.
  if (!code || national.length < 6 || national.length > 13) return null;
  // Un número pegado entero sobre su propio código («591» + «59171234567») no es de nadie.
  if (national.startsWith(code) && national.length > code.length + 6) return null;
  return digits;
}
