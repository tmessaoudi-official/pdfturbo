/**
 * Pure, DOM-free helpers for validating signing inputs and computing the
 * visible signature appearance geometry. No crypto, no pdf-lib — these are the
 * functions that CAN be exercised fully in jsdom.
 */

import { SignError, type SignOptions, type SignatureRect } from './types';

/**
 * A page's media box in points.
 *
 * `x`/`y` are the box's ORIGIN and default to 0. They exist because a `/Rect` is in ABSOLUTE
 * user space: on a page whose MediaBox origin is non-zero, bounding an absolute rectangle
 * against bare width/height rejects legitimate placements near the far edge. `getSize()`
 * returns dimensions only, so a caller that has the real box should pass `getMediaBox()`.
 */
export interface PageSize {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

/**
 * Validate a {@link SignatureRect} against a page size.
 *
 * Rules: width/height must be finite and > 0; the rectangle must lie fully
 * within the page media box (with a small epsilon tolerance for float noise).
 *
 * @throws {SignError} code `INVALID_RECT` on any violation.
 */
export function validateRect(rect: SignatureRect, page: PageSize): void {
  const eps = 0.01;
  const finite = (n: number): boolean => typeof n === 'number' && Number.isFinite(n);

  if (!finite(rect.x) || !finite(rect.y) || !finite(rect.width) || !finite(rect.height)) {
    throw new SignError('INVALID_RECT', 'Signature rectangle has non-finite coordinates.');
  }
  if (rect.width <= 0 || rect.height <= 0) {
    throw new SignError('INVALID_RECT', 'Signature rectangle width and height must be positive.');
  }
  const originX = page.x ?? 0;
  const originY = page.y ?? 0;
  if (rect.x < originX - eps || rect.y < originY - eps) {
    throw new SignError('INVALID_RECT', 'Signature rectangle starts off the page (negative origin).');
  }
  if (rect.x + rect.width > originX + page.width + eps
    || rect.y + rect.height > originY + page.height + eps) {
    throw new SignError(
      'INVALID_RECT',
      `Signature rectangle (${rect.x},${rect.y} ${rect.width}x${rect.height}) exceeds page ` +
        `bounds (${page.width}x${page.height}).`,
    );
  }
}

/**
 * Convert a {@link SignatureRect} (x, y, width, height) to the PDF `/Rect`
 * array form `[llx, lly, urx, ury]` used by annotation dictionaries.
 */
export function rectToPdfArray(rect: SignatureRect): [number, number, number, number] {
  return [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
}

/**
 * Build the multi-line appearance text shown inside the visible signature box.
 * Empty/whitespace-only fields are dropped. Returns at least the signer line.
 */
export function buildAppearanceLines(opts: {
  name?: string;
  reason?: string;
  location?: string;
  date?: Date;
}): string[] {
  const lines: string[] = [];
  const name = (opts.name ?? '').trim();
  lines.push(name ? `Signed by: ${name}` : 'Digitally signed');

  const reason = (opts.reason ?? '').trim();
  if (reason) lines.push(`Reason: ${reason}`);

  const location = (opts.location ?? '').trim();
  if (location) lines.push(`Location: ${location}`);

  const date = opts.date ?? new Date();
  lines.push(`Date: ${formatSignDate(date)}`);

  return lines;
}

/**
 * Split a signature-appearance rect height between the embedded image (top) and the caption
 * text band (bottom). Naively reserving 60% for the image (#QA-2026-06-23 P3 #24) could shrink
 * the text band to ~0 on a short rect, silently dropping the signer/date lines. This clamps the
 * image band so the text band keeps at least the room a minimum-size font needs for every line
 * (signer/date legibility wins over image size); on a rect too small for even that, the image
 * band collapses to 0 and the text gets the whole rect.
 */
export function appearanceImageBandHeight(rectHeight: number, padding: number, lineCount: number): number {
  const imgBand = rectHeight * 0.6;
  if (lineCount <= 0) return imgBand;
  const minLineH = 6 * 1.25; // minimum font size × line gap
  const minTextBand = padding + lineCount * minLineH;
  return Math.max(0, Math.min(imgBand, rectHeight - minTextBand));
}

/**
 * The box as it is DISPLAYED on a page carrying `/Rotate`. `/Rect` and page content live in unrotated page space, so on a
 * page shown at 90, 180 or 270° the box is in the right place but anything drawn along the page's own axes is turned.
 *
 * `width`/`height` are the box's displayed size, `toPage(u, v)` maps a point measured from its displayed bottom-left
 * corner (u right, v up) to page space, and `angle` is the direction of displayed "right" there, degrees CCW.
 */
export function uprightFrame(rect: SignatureRect, pageRotation: number): {
  width: number; height: number; angle: number; toPage(u: number, v: number): { x: number; y: number };
} {
  const { x, y, width: w, height: h } = rect;
  const angle = ((Math.round(pageRotation / 90) * 90) % 360 + 360) % 360;
  switch (angle) {
    case 90: return { width: h, height: w, angle, toPage: (u, v) => ({ x: x + w - v, y: y + u }) };
    case 180: return { width: w, height: h, angle, toPage: (u, v) => ({ x: x + w - u, y: y + h - v }) };
    case 270: return { width: h, height: w, angle, toPage: (u, v) => ({ x: x + v, y: y + h - u }) };
    default: return { width: w, height: h, angle: 0, toPage: (u, v) => ({ x: x + u, y: y + v }) };
  }
}

const MAX_FONT = 11;
const MIN_FONT = 6;
const LINE_GAP = 1.25;

/** One drawn row: a piece of `lines[line]`. */
export interface AppearanceRow { line: number; text: string }

/**
 * Lay the lines out in a `width` × `height` area at the largest size (11 down to 6 pt) at which all of them fit, each
 * wrapped to the width. When 6 pt is still too large, every line keeps its first row — then the earlier lines take the
 * rows left over — and a line cut short ends in an ellipsis. An area too short even for one row per line shows the first
 * ones. `measure` gives the width of a piece of a line at 1 pt.
 */
export async function layoutAppearanceText(
  lines: string[], width: number, height: number, measure: (line: number, text: string) => number | Promise<number>,
): Promise<{ size: number; gap: number; rows: AppearanceRow[] }> {
  const widths = new Map<string, number>();
  const fits = async (line: number, text: string, size: number): Promise<boolean> => {
    const key = `${line}:${text}`;
    let w = widths.get(key);
    if (w === undefined) widths.set(key, w = await measure(line, text));
    return w * size <= width;
  };
  const wrapAll = (size: number) => Promise.all(lines.map((text, i) => wrapWords(text, (t) => fits(i, t, size))));
  const capacity = (size: number) => Math.floor(height / (size * LINE_GAP) + 1e-6);
  const result = (size: number, wrapped: string[][]) => ({
    size, gap: size * LINE_GAP, rows: wrapped.flatMap((rows, line) => rows.map((text) => ({ line, text }))),
  });

  for (let size = MAX_FONT; size >= MIN_FONT; size -= 0.5) {
    const wrapped = await wrapAll(size);
    if (wrapped.reduce((n, rows) => n + rows.length, 0) <= capacity(size)) return result(size, wrapped);
  }

  const wrapped = (await wrapAll(MIN_FONT)).slice(0, capacity(MIN_FONT));
  let spare = capacity(MIN_FONT) - wrapped.length;
  for (let i = 0; i < wrapped.length; i++) {
    const rows = wrapped[i];
    const keep = Math.min(rows.length, 1 + spare);
    spare -= keep - 1;
    if (keep === rows.length) continue;
    let last = rows[keep - 1];
    while (last && !(await fits(i, `${last}…`, MIN_FONT))) last = Array.from(last).slice(0, -1).join('').trimEnd();
    wrapped[i] = [...rows.slice(0, keep - 1), `${last}…`];
  }
  return result(MIN_FONT, wrapped);
}

/** Greedy word wrap; a word wider than a whole row is broken between characters. */
async function wrapWords(text: string, fits: (text: string) => Promise<boolean>): Promise<string[]> {
  const rows: string[] = [];
  let row = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = row ? `${row} ${word}` : word;
    if (await fits(joined)) { row = joined; continue; }
    if (row) rows.push(row);
    row = '';
    for (const ch of word) {
      if (row && !(await fits(row + ch))) { rows.push(row); row = ''; }
      row += ch;
    }
  }
  if (row) rows.push(row);
  return rows;
}

/**
 * Format a date as a PDF date string `D:YYYYMMDDHHmmSS±HH'mm'` (ISO 32000 §7.9.4).
 * Used for the signature dictionary `/M` entry.
 */
export function formatPdfDate(date: Date): string {
  const pad = (n: number, w = 2): string => String(Math.abs(n)).padStart(w, '0');
  const y = pad(date.getFullYear(), 4);
  const mo = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const s = pad(date.getSeconds());

  const offMin = -date.getTimezoneOffset(); // minutes east of UTC
  const sign = offMin >= 0 ? '+' : '-';
  const offH = pad(Math.trunc(Math.abs(offMin) / 60));
  const offM = pad(Math.abs(offMin) % 60);

  return `D:${y}${mo}${d}${h}${mi}${s}${sign}${offH}'${offM}'`;
}

/** Human-readable date for the visible appearance box. */
export function formatSignDate(date: Date): string {
  const iso = date.toISOString().replace('T', ' ').slice(0, 19);
  return `${iso} UTC`;
}

/**
 * Validate the page index against a page count.
 * @throws {SignError} code `INVALID_PAGE` if out of range.
 */
export function validatePageIndex(page: number, pageCount: number): void {
  if (!Number.isInteger(page) || page < 0 || page >= pageCount) {
    throw new SignError(
      'INVALID_PAGE',
      `Page index ${page} is out of range (document has ${pageCount} page(s)).`,
    );
  }
}

/**
 * Validate the high-level {@link SignOptions} that can be checked without
 * touching the PDF or the certificate (cheap pre-flight). Page/rect bounds that
 * depend on the document are validated later by {@link validatePageIndex} /
 * {@link validateRect}.
 *
 * @throws {SignError} on any structurally-invalid option.
 */
export function validateSignOptionsShape(opts: SignOptions): void {
  if (!(opts.p12 instanceof Uint8Array) || opts.p12.byteLength === 0) {
    throw new SignError('INVALID_P12', 'A non-empty PKCS#12 (.p12) byte array is required.');
  }
  if (typeof opts.passphrase !== 'string') {
    throw new SignError('WRONG_PASSPHRASE', 'Passphrase must be a string (use "" for none).');
  }
  if (!Number.isInteger(opts.page) || opts.page < 0) {
    throw new SignError('INVALID_PAGE', 'Page index must be a non-negative integer.');
  }
  if (!opts.rect || typeof opts.rect !== 'object') {
    throw new SignError('INVALID_RECT', 'A signature appearance rectangle is required.');
  }
}
