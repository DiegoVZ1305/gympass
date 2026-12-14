import { gympassLogo } from './gympass-logo.ts';
import { qrMatrix } from './qr.ts';
import { invitationSvg, invitationLines } from './invitation-art.ts';
import type { InvitationAccess, InvitationTheme } from './domain.ts';
import { contrast } from './branding.ts';

export type CardData = {
  name: string;
  document: string;
  subtitle: string;
  organization: string;
  code: string;
  expires: string | null;
  access_note?: string;
  plan_name?: string;
  valid_on?: string;
  /** A data: URI for the person's photo, or null to draw initials instead. */
  photo?: string | null;
  label?: string;
  accent?: string;
  /** Logo del gimnasio como data: URI, dibujado tenue detrás de los datos. */
  watermark?: string | null;
  /** Lado de la marca de agua, como porcentaje del ancho de la tarjeta (10 a 100). */
  watermark_size?: number;
  /** Color de la franja superior. Debe contrastar con el texto blanco; si no, se usa el de GymPASS. */
  header?: string | null;
  /** Color del cuerpo de la tarjeta. Blanco si no se elige otro; la tinta se ajusta sola. */
  background_color?: string | null;
  /** Vertical como una tarjeta de socio, u horizontal como un carnet de oficina. */
  orientation?: CardOrientation;
  layout?: 'portrait';
  /** Embedded raster image for invitations. */
  background?: string | null;
  background_ratio?: number;
  background_x?: number;
  background_y?: number;
  background_zoom?: number;
  background_shade?: number;
  logo_data?: string;
  guest?: string;
  note?: string;
  location?: string;
  event_time?: string;
  theme?: InvitationTheme;
  access_mode?: InvitationAccess;
  ticket_number?: string;
};

export type CardOrientation = 'vertical' | 'horizontal';
export const cardOrientations: readonly CardOrientation[] = ['vertical', 'horizontal'];
export function cardOrientation(value: unknown): CardOrientation {
  return value === 'horizontal' ? 'horizontal' : 'vertical';
}

/** Invitations and vertical credentials share this geometry; horizontal ones just swap the sides. */
export const cardSize = { width: 638, height: 1012 };
export const cardLandscapeSize = { width: 1012, height: 638 };
export const invitationSize = cardSize;
export function cardDimensions(card: CardData) {
  return card.layout !== 'portrait' && cardOrientation(card.orientation) === 'horizontal' ? cardLandscapeSize : cardSize;
}

export const defaultCardHeader = '#061426';
export const defaultCardBackground = '#ffffff';
/** El nombre del gimnasio va en blanco sobre la franja: necesita un color que lo deje leer. */
export function cardHeaderAllowed(color: string) {
  return /^#[\da-f]{6}$/i.test(color) && contrast(color, '#ffffff') >= 3;
}
/** El fondo del cuerpo. Cualquier color vale: la tinta se elige despues segun su claridad. */
export function cardBackgroundColor(card: Pick<CardData, 'background_color'>) {
  return /^#[\da-f]{6}$/i.test(card.background_color || '') ? card.background_color!.toLowerCase() : defaultCardBackground;
}
/**
 * Tinta legible sobre el fondo elegido: oscura sobre fondos claros y clara sobre oscuros, para que
 * un fondo negro no deje los datos invisibles.
 */
export function cardInk(background: string) {
  const dark = contrast(background, '#ffffff') >= 3.2;
  return dark
    ? { strong: '#ffffff', soft: '#cdd4dd', line: '#ffffff', lineOpacity: '0.22', watermark: '0.14' }
    : { strong: '#16191d', soft: '#5b6471', line: '#dfe3e8', lineOpacity: '1', watermark: '0.08' };
}

export function cardBackground(card: CardData) {
  return /^data:image\/(?:png|webp|jpeg);base64,[a-z\d+/=]+$/i.test(card.background || '') ? card.background! : null;
}

function escapeXml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
}
function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}
/** Trims a label so it cannot run past the card edge at the given font size. */
function fit(value: string, maxChars: number) {
  return value.length > maxChars ? value.slice(0, maxChars - 1) + '…' : value;
}

/** El QR siempre sobre blanco: un lector no distingue los modulos sobre un fondo de color. */
function qrBlock(code: string, x: number, y: number, box: number) {
  const matrix = qrMatrix(code);
  const modules = matrix.length;
  const quiet = 4;
  const unit = box / (modules + quiet * 2);
  let path = '';
  for (let row = 0; row < modules; row++)
    for (let column = 0; column < modules; column++)
      if (matrix[row][column])
        path += `M${((column + quiet) * unit).toFixed(2)},${((row + quiet) * unit).toFixed(2)}h${unit.toFixed(2)}v${unit.toFixed(2)}h-${unit.toFixed(2)}z`;
  return `<rect x="${x - 14}" y="${y - 14}" width="${box + 28}" height="${box + 28}" rx="18" fill="#ffffff" stroke="#dfe3e8" stroke-width="2"/>
  <g transform="translate(${x},${y})"><rect width="${box}" height="${box}" fill="#ffffff"/><path d="${path}" fill="#16191d"/></g>`;
}

/**
 * «GymPASS» al pie, dentro de una pastilla del color de la franja: el logotipo es blanco y asi se
 * lee sobre cualquier fondo, incluido el blanco, sin tener que guardar una segunda version.
 */
function cardFootprint(centerX: number, top: number, header: string) {
  const width = 186;
  const height = 52;
  return `<rect x="${centerX - width / 2}" y="${top}" width="${width}" height="${height}" rx="26" fill="${header}"/>
  <image x="${centerX - 63}" y="${top + 11}" width="126" height="30" href="${gympassLogo}" aria-label="GymPASS"/>`;
}

/** El nombre del gimnasio ocupa la franja: una linea grande, o dos algo menores si es largo. */
function cardBanner(name: string, width: number, bandHeight: number, header: string, big: number) {
  const lines = invitationLines(name || 'GymPASS', 22, 2);
  const size = lines.length > 1 ? Math.round(big * 0.74) : big;
  const first = lines.length > 1 ? bandHeight / 2 - size * 0.18 : bandHeight / 2 + size * 0.36;
  return `<rect width="${width}" height="${bandHeight}" rx="34" fill="${header}"/>
  <rect y="${bandHeight - 34}" width="${width}" height="34" fill="${header}"/>
  ${lines
    .map(
      (line, index) =>
        `<text x="${width / 2}" y="${(first + index * (size + 8)).toFixed(0)}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="${size}" font-weight="700" fill="#ffffff">${escapeXml(line)}</text>`,
    )
    .join('')}`;
}

/**
 * A complete, self-contained credential card. Everything is inline — no external fonts, no
 * network — so the same markup renders identically on screen, on paper and inside a PNG.
 */
export function cardSvg(card: CardData) {
  if (card.layout === 'portrait') return invitationSvg(card);
  const horizontal = cardOrientation(card.orientation) === 'horizontal';
  const { width, height } = horizontal ? cardLandscapeSize : cardSize;
  const accent = /^#[\da-f]{6}$/i.test(card.accent || '') ? card.accent! : '#008568';
  const header = cardHeaderAllowed(card.header || '') ? card.header! : defaultCardHeader;
  const background = cardBackgroundColor(card);
  const ink = cardInk(background);
  const bandHeight = horizontal ? 128 : 150;
  const watermarkSide = (width * Math.min(100, Math.max(10, card.watermark_size ?? 70))) / 100;
  const watermark = /^data:image\/(?:png|webp|svg\+xml);base64,[a-z\d+/=]+$/i.test(card.watermark || '')
    ? `<image href="${card.watermark}" x="${(width - watermarkSide) / 2}" y="${(bandHeight + height - watermarkSide) / 2}" width="${watermarkSide}" height="${watermarkSide}" preserveAspectRatio="xMidYMid meet" opacity="${ink.watermark}" filter="url(#watermarkGray)"/>`
    : '';
  const validity = card.valid_on
    ? `Válida solo el ${card.valid_on}`
    : card.access_note
      ? card.access_note
      : card.expires
        ? `Válida hasta ${card.expires}`
        : 'Sujeta a permisos vigentes';
  const font = 'Segoe UI, Arial, sans-serif';
  const caption = (x: number, y: number, value: string, anchor = 'middle') =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${font}" font-size="13" font-weight="700" fill="${ink.soft}" letter-spacing="2.4">${escapeXml(value)}</text>`;

  // El cuerpo cambia de sitio segun la orientacion; la franja, el QR y el pie son los mismos.
  const body = horizontal
    ? (() => {
        const left = 56;
        const qrBox = 252;
        const qrX = width - qrBox - 86;
        // Centrado en el alto del cuerpo: deja el mismo aire arriba y abajo junto a los datos.
        const qrY = bandHeight + (height - bandHeight - qrBox) / 2 - 14;
        return `${caption(left, bandHeight + 58, 'PLAN', 'start')}
  ${invitationLines(card.plan_name || 'Sin plan vigente', 22, 2)
    .map(
      (line, index) =>
        `<text x="${left}" y="${bandHeight + 104 + index * 38}" text-anchor="start" font-family="${font}" font-size="30" font-weight="700" fill="${accent}">${escapeXml(line)}</text>`,
    )
    .join('')}
  ${caption(left, bandHeight + 190, fit((card.label || 'CREDENCIAL').toUpperCase(), 34), 'start')}
  ${invitationLines(card.name, 20, 2)
    .map(
      (line, index) =>
        `<text x="${left}" y="${bandHeight + 238 + index * 40}" text-anchor="start" font-family="${font}" font-size="34" font-weight="700" fill="${ink.strong}">${escapeXml(line)}</text>`,
    )
    .join('')}
  <text x="${left}" y="${bandHeight + 322}" text-anchor="start" font-family="${font}" font-size="22" fill="${ink.soft}">${escapeXml(fit(card.subtitle, 32))}</text>
  <text x="${left}" y="${bandHeight + 358}" text-anchor="start" font-family="${font}" font-size="24" font-weight="650" fill="${ink.strong}">ID ${escapeXml(fit(card.document, 26))}</text>
  <text x="${left}" y="${bandHeight + 394}" text-anchor="start" font-family="${font}" font-size="19" fill="${ink.soft}">${escapeXml(fit(validity, 42))}</text>
  ${qrBlock(card.code, qrX, qrY, qrBox)}
  ${cardFootprint(width / 2, height - 96, header)}`;
      })()
    : (() => {
        const qrBox = 282;
        const qrX = (width - qrBox) / 2;
        const qrY = 594;
        return `${caption(width / 2, 212, 'PLAN')}
  ${invitationLines(card.plan_name || 'Sin plan vigente', 26, 2)
    .map(
      (line, index) =>
        `<text x="${width / 2}" y="${258 + index * 38}" text-anchor="middle" font-family="${font}" font-size="30" font-weight="700" fill="${accent}">${escapeXml(line)}</text>`,
    )
    .join('')}
  ${caption(width / 2, 352, fit((card.label || 'CREDENCIAL').toUpperCase(), 40))}
  ${invitationLines(card.name, 26, 2)
    .map(
      (line, index) =>
        `<text x="${width / 2}" y="${402 + index * 40}" text-anchor="middle" font-family="${font}" font-size="34" font-weight="700" fill="${ink.strong}">${escapeXml(line)}</text>`,
    )
    .join('')}
  <text x="${width / 2}" y="486" text-anchor="middle" font-family="${font}" font-size="22" fill="${ink.soft}">${escapeXml(fit(card.subtitle, 36))}</text>
  <text x="${width / 2}" y="524" text-anchor="middle" font-family="${font}" font-size="24" font-weight="650" fill="${ink.strong}">ID ${escapeXml(fit(card.document, 30))}</text>
  <text x="${width / 2}" y="560" text-anchor="middle" font-family="${font}" font-size="19" fill="${ink.soft}">${escapeXml(fit(validity, 44))}</text>
  ${qrBlock(card.code, qrX, qrY, qrBox)}
  ${cardFootprint(width / 2, height - 78, header)}`;
      })();

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Credencial de ${escapeXml(card.name)}">
  <defs>
    <filter id="watermarkGray"><feColorMatrix type="saturate" values="0"/></filter>
  </defs>
  <rect width="${width}" height="${height}" rx="34" fill="${background}"/>
  <rect width="${width}" height="${height}" rx="34" fill="none" stroke="${ink.line}" stroke-opacity="${ink.lineOpacity}" stroke-width="2"/>
  ${watermark}
  ${cardBanner(card.organization, width, bandHeight, header, horizontal ? 38 : 42)}
  ${body}
</svg>`;
}

/** The card as a data: URI, ready for an <img src> or a download link. */
export function cardDataUri(card: CardData) {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(cardSvg(card));
}

/** A4 portrait sheet of cards, two per row, for printing a batch at once. */
export function cardSheetSvg(cards: CardData[]) {
  // A4 at ~96 dpi, with a 40px margin and 24px gutter.
  const page = { width: 794, height: 1123, margin: 40, gap: 20 };
  // Dos por fila cabe con las verticales; una horizontal ocupa el ancho util de la hoja.
  const columns = cards.some((card) => cardDimensions(card).width > cardDimensions(card).height) ? 1 : 2;
  const cardWidth = (page.width - page.margin * 2 - page.gap * (columns - 1)) / columns;
  const cardHeight = Math.max(
    ...cards.map((card) => (cardWidth * cardDimensions(card).height) / cardDimensions(card).width),
    0,
  );
  const rows = Math.floor((page.height - page.margin * 2 + page.gap) / (cardHeight + page.gap));
  const perPage = columns * rows;
  const pages = Math.max(1, Math.ceil(cards.length / perPage));

  let content = '';
  for (let index = 0; index < cards.length; index++) {
    const pageIndex = Math.floor(index / perPage);
    const slot = index % perPage;
    const x = page.margin + (slot % columns) * (cardWidth + page.gap);
    const y = page.margin + Math.floor(slot / columns) * (cardHeight + page.gap) + pageIndex * page.height;
    const inner = cardSvg(cards[index])
      .replace(/^<svg[^>]*>/, '')
      .replace(/<\/svg>$/, '');
    content += `<g transform="translate(${x},${y}) scale(${(cardWidth / cardDimensions(cards[index]).width).toFixed(4)})">${inner}</g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}" height="${page.height * pages}" viewBox="0 0 ${page.width} ${page.height * pages}">
  <rect width="${page.width}" height="${page.height * pages}" fill="#ffffff"/>${content}</svg>`;
}

/** Separate A4 pages, so browser printing keeps every card at its intended size. */
export function cardSheetPages(cards: CardData[]) {
  if (!cards.length) return [];
  const ratio = Math.max(...cards.map((card) => cardDimensions(card).height / cardDimensions(card).width));
  const columns = cards.some((card) => cardDimensions(card).width > cardDimensions(card).height) ? 1 : 2;
  const cardWidth = columns === 1 ? 714 : 347;
  const perPage = Math.max(1, columns * Math.floor((1123 - 80 + 20) / (cardWidth * ratio + 20)));
  return Array.from({ length: Math.ceil(cards.length / perPage) }, (_, index) =>
    cardSheetSvg(cards.slice(index * perPage, (index + 1) * perPage)),
  );
}
