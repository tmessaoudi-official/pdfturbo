/**
 * contentStreamEditor — true PDF text editing via content-stream operator surgery.
 *
 * Locates text-showing operators (Tj, TJ, ', ") by tracking the text matrix
 * through the page's content stream, then blanks or replaces them in place.
 * Unlike the overlay approach, the original text is genuinely removed from
 * the document (no longer extractable, no longer under a cover rectangle).
 *
 * Strategy for replacement:
 *   1. For ASCII literal-string Tj/TJ ops: replace the string operand in-place,
 *      preserving the original font/size/color entirely (in-stream path).
 *   2. For hex-encoded strings (typical TrueType/CID fonts): blank the op then
 *      append a new drawText command using the detected color and size with a
 *      standard fallback font (fallback path).
 *
 * In both cases, all show ops within SHADOW_RADIUS points of the primary target
 * are also blanked to eliminate shadow/outline text effects.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  StandardFontEmbedder,
  StandardFonts,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';

import type { CsToken, CsOp, TextOpInfo, DecorationRule } from '../types/contentStream';
import { isArabicText, classifyRuleAsUnderline } from './flowDoc';
import { applyMatrixToPoint, multiplyMatrix, type Matrix } from '../shared-kernel/geometry/matrix';
export { applyMatrixToPoint, multiplyMatrix, type Matrix } from '../shared-kernel/geometry/matrix';
import { glyphNameToUnicode, MAC_ROMAN_NAMES, STANDARD_NAMES, WIN_ANSI_NAMES } from './glyphNames';
export type { CsToken, CsOp, TextOpInfo, DecorationRule } from '../types/contentStream';

/**
 * Max distance (PDF points) at which a secondary show op is treated as belonging
 * to the SAME logical target as the primary — i.e. a drop-shadow / outline pass
 * drawn at (essentially) the same baseline origin. Kept sub-point so it never
 * sweeps up a DISTINCT neighbour word that merely sits a few points away (BUG A2):
 * a genuine shadow is rendered at the same origin (offset, if any, comes from a
 * sub-pixel CTM nudge), whereas a separate word has a clearly different origin.
 */
const SHADOW_RADIUS = 0.5;

const WHITESPACE = new Set([' ', '\t', '\r', '\n', '\f', '\0']);
const DELIMITERS = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

function isRegular(ch: string): boolean {
  return !WHITESPACE.has(ch) && !DELIMITERS.has(ch);
}

/** Tokenize a decoded PDF content stream. */
// CP1252 (WinAnsi) codepoints that live above 0xFF — the standard-font redraw
// (font.encodeText) can encode these even though they're not Latin-1.
const _WINANSI_HIGH = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160,
  0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

/**
 * True if `text` contains any character NOT representable in WinAnsi (CP1252).
 * The Path-3 standard-font redraw paints through a WinAnsi-encoded base-14 font;
 * non-WinAnsi codepoints (CJK, Cyrillic, emoji, …) would be substituted with '?'.
 * Such edits must REFUSE true-edit and fall back to the overlay (B-3) — never
 * paint a wrong glyph. Arabic is already refused separately (overlay with shaping).
 */
export function hasNonWinAnsi(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? -1;
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) continue; // tab/newline
    if (cp >= 0x20 && cp <= 0x7e) continue;                  // ASCII printable
    if (cp >= 0xa0 && cp <= 0xff) continue;                  // Latin-1 printable
    if (_WINANSI_HIGH.has(cp)) continue;                     // CP1252 high range
    return true;
  }
  return false;
}

/**
 * Locate the end (exclusive, just past `EI`) of an inline image whose `BI` was just
 * consumed, with the scanner at `from`. Per PDF spec §8.9.7 the `EI` terminator is
 * WHITESPACE-DELIMITED; a naive `indexOf('EI')` matches the byte pair "EI" occurring
 * inside the binary image data and truncates the image early, mis-tokenizing the rest
 * of the page (F7). Scan from after the `ID` data marker for an `EI` that is preceded
 * by whitespace AND followed by whitespace / a delimiter / EOF. Falls back to the first
 * bare `EI` (legacy behaviour), or the stream end, so it is never worse than before.
 */
function findInlineImageEnd(src: string, from: number): number {
  // Image data starts after the `ID` marker + a single whitespace byte.
  let dataStart = from;
  const idIdx = src.indexOf('ID', from);
  if (idIdx !== -1) {
    dataStart = idIdx + 2;
    if (WHITESPACE.has(src[dataStart])) dataStart++;
  }
  for (let k = dataStart; k < src.length; ) {
    const ei = src.indexOf('EI', k);
    if (ei === -1) break;
    const prevWs = ei === 0 || WHITESPACE.has(src[ei - 1]);
    const after = src[ei + 2];
    const afterOk = after === undefined || WHITESPACE.has(after) || DELIMITERS.has(after);
    if (prevWs && afterOk) return ei + 2;
    k = ei + 2;
  }
  const bare = src.indexOf('EI', from);
  return bare === -1 ? src.length : bare + 2;
}

export function tokenizeContentStream(src: string): CsToken[] {
  const tokens: CsToken[] = [];
  let i = 0;

  // Advance `i` over a number body: mantissa [0-9.] then an optional, WELL-FORMED
  // exponent (`e`/`E` + optional sign + ≥1 digit). Keeping `1e-3` as ONE number
  // token preserves content-stream meaning on round-trip; a lone `e` not followed
  // by a valid exponent is left for the operator scanner (B-1).
  const consumeNumberBody = (): void => {
    while (i < src.length && /[0-9.]/.test(src[i])) i++;
    if (src[i] === 'e' || src[i] === 'E') {
      let j = i + 1;
      if (src[j] === '+' || src[j] === '-') j++;
      if (j < src.length && /[0-9]/.test(src[j])) {
        j++;
        while (j < src.length && /[0-9]/.test(src[j])) j++;
        i = j;
      }
    }
  };

  const readLiteralString = (): string => {
    const start = i;
    i++; // consume '('
    let depth = 1;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      if (ch === '\\') i += 2;
      else {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        i++;
      }
    }
    return src.slice(start, i);
  };

  const readUntilBalanced = (open: string, close: string): string => {
    const start = i;
    let depth = 0;
    while (i < src.length) {
      if (src.startsWith(open, i)) {
        depth++;
        i += open.length;
      } else if (src.startsWith(close, i)) {
        depth--;
        i += close.length;
        if (depth === 0) break;
      } else if (src[i] === '(') {
        readLiteralString();
      } else if (src[i] === '<') {
        // A hex string, skipped whole: its `>` must not count towards a `>>` close — InDesign writes
        // `/Span<</ActualText<FEFF0009>>> BDC`, which left a stray `>` (M1 round 3 panel).
        const end = src.indexOf('>', i + 1);
        i = end === -1 ? src.length : end + 1;
      } else if (src[i] === '%') {
        // A comment runs to the end of its line; a `>>` inside it closes nothing (M1 round 7, R7-C-6).
        while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      } else {
        i++;
      }
    }
    return src.slice(start, i);
  };

  while (i < src.length) {
    const ch = src[i];

    if (WHITESPACE.has(ch)) {
      i++;
      continue;
    }

    if (ch === '%') {
      const start = i;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      tokens.push({ type: 'comment', raw: src.slice(start, i), byteStart: start, byteEnd: i });
      continue;
    }

    if (ch === '(') {
      const s = i;
      tokens.push({ type: 'string', raw: readLiteralString(), byteStart: s, byteEnd: i });
      continue;
    }

    if (ch === '<') {
      if (src[i + 1] === '<') {
        const s = i;
        tokens.push({ type: 'dict', raw: readUntilBalanced('<<', '>>'), byteStart: s, byteEnd: i });
      } else {
        const start = i;
        while (i < src.length && src[i] !== '>') i++;
        i++; // consume '>'
        tokens.push({ type: 'hexstring', raw: src.slice(start, i), byteStart: start, byteEnd: i });
      }
      continue;
    }

    if (ch === '[') {
      const arrStart = i;
      i++; // consume '['
      const items: CsToken[] = [];
      // Recursive parse until matching ']' at this level
      while (i < src.length && src[i] !== ']') {
        if (WHITESPACE.has(src[i])) {
          i++;
          continue;
        }
        const inner = tokenizeOne();
        if (inner) items.push(inner);
      }
      i++; // consume ']'
      tokens.push({
        type: 'array',
        raw: `[${items.map(t => t.raw).join(' ')}]`,
        items,
        byteStart: arrStart,
        byteEnd: i,
      });
      continue;
    }

    if (ch === '/') {
      const start = i;
      i++;
      while (i < src.length && isRegular(src[i])) i++;
      tokens.push({ type: 'name', raw: src.slice(start, i), byteStart: start, byteEnd: i });
      continue;
    }

    if (/[0-9+\-.]/.test(ch)) {
      const start = i;
      i++;
      consumeNumberBody();
      const raw = src.slice(start, i);
      tokens.push({ type: 'number', raw, value: parseFloat(raw), byteStart: start, byteEnd: i });
      continue;
    }

    // Regular-character run → operator (or inline image)
    const start = i;
    while (i < src.length && isRegular(src[i])) i++;
    const word = src.slice(start, i);
    // A delimiter no branch above consumes (a top-level `)` `]` `>` `{` `}`) would leave `i` where it is and loop
    // forever pushing empty tokens — a frozen tab on any export that reads the page (M1 round 2, R2-5).
    if (word === '') throw new Error(`Content stream: stray '${src[i]}' at byte ${i}`);
    if (word === 'BI') {
      // Inline image: pass through raw up to and including the whitespace-delimited
      // 'EI' terminator (F7 — a bare indexOf would match "EI" inside binary data).
      const end = findInlineImageEnd(src, i);
      tokens.push({ type: 'inline-image', raw: src.slice(start, end), byteStart: start, byteEnd: end });
      i = end;
    } else {
      tokens.push({ type: 'operator', raw: word, byteStart: start, byteEnd: i });
    }
  }

  // Inner single-token parser used by array parsing (shares `i` via closure)
  function tokenizeOne(): CsToken | null {
    const c = src[i];
    if (c === '(') {
      const s = i;
      const raw = readLiteralString();
      return { type: 'string', raw, byteStart: s, byteEnd: i };
    }
    if (c === '<') {
      const start = i;
      while (i < src.length && src[i] !== '>') i++;
      i++;
      return { type: 'hexstring', raw: src.slice(start, i), byteStart: start, byteEnd: i };
    }
    if (c === '/') {
      const start = i;
      i++;
      while (i < src.length && isRegular(src[i])) i++;
      return { type: 'name', raw: src.slice(start, i), byteStart: start, byteEnd: i };
    }
    if (/[0-9+\-.]/.test(c)) {
      const start = i;
      i++;
      consumeNumberBody();
      const raw = src.slice(start, i);
      return { type: 'number', raw, value: parseFloat(raw), byteStart: start, byteEnd: i };
    }
    // operator-like word inside an array (rare) — consume to stay safe
    const start = i;
    i++;
    while (i < src.length && isRegular(src[i])) i++;
    return { type: 'operator', raw: src.slice(start, i), byteStart: start, byteEnd: i };
  }

  return tokens;
}

/** Serialize tokens back into a content stream (whitespace-normalized). */
export function serializeTokens(tokens: CsToken[]): string {
  return tokens.map(t => t.raw).join(' ');
}

/** Group a token list into operator + operands records. */
export function groupOps(tokens: CsToken[]): CsOp[] {
  const ops: CsOp[] = [];
  let operands: CsToken[] = [];
  let spanStart: number | undefined;
  for (const tok of tokens) {
    if (tok.type === 'operator') {
      ops.push({
        operator: tok.raw,
        operands,
        byteStart: operands.length ? spanStart : tok.byteStart,
        byteEnd: tok.byteEnd,
      });
      operands = [];
      spanStart = undefined;
    } else if (tok.type === 'inline-image') {
      ops.push({ operator: 'INLINE_IMAGE', operands: [tok], byteStart: tok.byteStart, byteEnd: tok.byteEnd });
      operands = [];
      spanStart = undefined;
    } else if (tok.type !== 'comment') {
      if (operands.length === 0) spanStart = tok.byteStart;
      operands.push(tok);
    }
  }
  return ops;
}

/** One operator `scanNamedOps` reports: its first and last operands where they are names (raw, slash included). */
export interface NamedOp { operator: string; first?: string; last?: string; operands: number }

/** Character classes of `isRegular`, by code: 0 regular, 1 whitespace, 2 delimiter. */
const CHAR_CLASS = (() => {
  const t = new Uint8Array(256);
  for (const c of WHITESPACE) t[c.charCodeAt(0)] = 1;
  for (const c of DELIMITERS) t[c.charCodeAt(0)] = 2;
  return t;
})();

/**
 * pdf.js's content-stream operators (`EvaluatorPreprocessor.opMap`, 6.5.438; re-derived from the installed worker by a test): name → [operand count, variable count].
 * `null` marks a prefix pdf.js lists only so that its lexer reads on to a longer operator (`BD` → `BDC`, `fals` →
 * `false`). `tests/utils/scanNamedOpsPdfjs.test.ts` re-derives the table from the installed `pdf.worker.mjs`.
 */
export const PDFJS_OPERATORS: ReadonlyMap<string, readonly [number, boolean] | null> = (() => {
  const m = new Map<string, readonly [number, boolean] | null>();
  const fixed: [number, string][] = [
    [0, 'q Q h S s f F f* B B* b b* n W W* BT ET T* BI ID EMC BX EX'],
    [1, "w J j M ri i gs Tc Tw Tz TL Tr Ts Tj TJ ' CS cs G g sh EI Do MP BMC"],
    [2, 'd m l Tf Td TD d0 DP BDC'],
    [3, '" RG rg'],
    [4, 'v y re K k'],
    [6, 'cm c Tm d1'],
  ];
  for (const [count, names] of fixed) for (const name of names.split(' ')) m.set(name, [count, false]);
  for (const [name, count] of [['SC', 4], ['SCN', 33], ['sc', 4], ['scn', 33]] as const) m.set(name, [count, true]);
  for (const name of 'BM BD true fa fal fals false nu nul null'.split(' ')) m.set(name, null);
  return m;
})();

/** pdf.js's `isWhiteSpace`: four bytes, not NUL or form feed (those are whitespace to its lexer only). */
const isPdfjsSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a;
const hexValue = (c: number): number =>
  c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
const charClass = (c: number): number => (c < 0 || c > 255 ? 0 : CHAR_CLASS[c]);

/**
 * Where the operator pdf.js's lexer reads at `p` ends (`Lexer.getObj`): a control or non-ASCII byte followed by a
 * printable one stands alone; otherwise the run of regular bytes up to `wordEnd`, cut where a known operator would grow
 * into an unknown one — so `qBI` is `q` then `BI`, and `DoQ` is `Do` then `Q`. `limit` is where the lexer's input ends.
 * Throws where pdf.js does, on an operator past 128 bytes.
 */
function pdfjsWordEnd(src: string, p: number, wordEnd: number, limit: number): number {
  const c0 = src.charCodeAt(p);
  if (c0 < 0x20 || c0 > 0x7f) {
    const c1 = p + 1 < limit ? src.charCodeAt(p + 1) : -1;
    if (c1 >= 0x20 && c1 <= 0x7f) return p + 1;
  }
  let q = p + 1;
  let known = PDFJS_OPERATORS.has(src[p]);
  while (q < wordEnd) {
    if (known && !PDFJS_OPERATORS.has(src.slice(p, q + 1))) break;
    if (q - p === 128) throw new Error(`Content stream: an operator past 128 bytes at byte ${p}`);
    q++;
    known = PDFJS_OPERATORS.has(src.slice(p, q));
  }
  return q;
}

type PdfjsToken =
  | { k: 'eof' } | { k: 'str' } | { k: 'lit'; v: string }
  | { k: 'num'; v: number } | { k: 'name'; v: string } | { k: 'cmd'; v: string };

/** The next token of pdf.js's `Lexer.getObj` from `p`, with input ending at `end`, and the index after it. */
function pdfjsToken(src: string, p: number, end: number): { tok: PdfjsToken; at: number } {
  const code = (k: number): number => (k < end ? src.charCodeAt(k) : -1);
  let c = code(p);
  for (let comment = false; ; c = code(++p)) {
    if (c < 0) return { tok: { k: 'eof' }, at: p };
    if (comment) { if (c === 0x0a || c === 0x0d) comment = false; }
    else if (c === 0x25) comment = true;
    else if (charClass(c) !== 1) break;
  }
  if ((c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e) {
    // `Lexer.getNumber`: no exponent, a second leading `-` and line breaks after the sign are skipped, a `-` inside is
    // read past, and `1.` or `1.0` is the integer 1.
    let k = p, sign = 1, divideBy = 0;
    if (c === 0x2d) { sign = -1; c = code(++k); if (c === 0x2d) c = code(++k); }
    else if (c === 0x2b) c = code(++k);
    while (c === 0x0a || c === 0x0d) c = code(++k);
    if (c === 0x2e) { divideBy = 10; c = code(++k); }
    if (c < 0x30 || c > 0x39) {
      if (isPdfjsSpace(c) || c === 0x28 || c === 0x3c || c === -1) return { tok: { k: 'num', v: 0 }, at: k };
      throw new Error(`Content stream: pdf.js reads no number at byte ${p}`);
    }
    let base = c - 0x30;
    for (c = code(++k); c >= 0; c = code(++k)) {
      if (c >= 0x30 && c <= 0x39) { if (divideBy !== 0) divideBy *= 10; base = base * 10 + c - 0x30; }
      else if (c === 0x2e) { if (divideBy === 0) divideBy = 1; else break; }
      else if (c !== 0x2d) break;
    }
    return { tok: { k: 'num', v: sign * (divideBy !== 0 ? base / divideBy : base) }, at: k };
  }
  switch (c) {
    case 0x28: {
      let k = p + 1;
      for (let depth = 1; k < end; ) {
        const d = src.charCodeAt(k);
        if (d === 0x5c) { k += 2; continue; }
        k++;
        if (d === 0x28) depth++;
        else if (d === 0x29 && --depth === 0) break;
      }
      return { tok: { k: 'str' }, at: Math.min(k, end) };
    }
    case 0x2f: {
      // `Lexer.getName`: `#hh` is a byte; a `#` without two hex digits stays as written.
      let k = p + 1, v = '';
      while (k < end && charClass(code(k)) === 0) {
        const d = code(k);
        if (d !== 0x23) { v += src[k]; k++; continue; }
        const d1 = code(k + 1);
        if (d1 < 0 || charClass(d1) !== 0) { v += '#'; k++; break; }
        const x1 = hexValue(d1);
        if (x1 === -1) { v += '#' + src[k + 1]; k += 2; continue; }
        const d2 = code(k + 2);
        const x2 = hexValue(d2);
        if (x2 !== -1) { v += String.fromCharCode((x1 << 4) | x2); k += 3; continue; }
        v += '#' + src[k + 1];
        if (d2 < 0 || charClass(d2) !== 0) { k += 2; break; }
        v += src[k + 2];
        k += 3;
      }
      return { tok: { k: 'name', v }, at: k };
    }
    case 0x5b: case 0x5d: case 0x7b: case 0x7d:
      return { tok: { k: 'cmd', v: src[p] }, at: p + 1 };
    case 0x3c: {
      if (code(p + 1) === 0x3c) return { tok: { k: 'cmd', v: '<<' }, at: p + 2 };
      let k = p + 1;
      while (k < end && src.charCodeAt(k) !== 0x3e) k++;
      return { tok: { k: 'str' }, at: Math.min(k + 1, end) };
    }
    case 0x3e:
      return code(p + 1) === 0x3e ? { tok: { k: 'cmd', v: '>>' }, at: p + 2 } : { tok: { k: 'cmd', v: '>' }, at: p + 1 };
    case 0x29:
      throw new Error(`Content stream: stray ')' at byte ${p}`);
  }
  let w = p;
  while (w < end && charClass(code(w)) === 0) w++;
  // A whole word that is a known operator is never cut (each known prefix of one grows into the next), so it skips
  // the split.
  const q = w - p <= 5 && PDFJS_OPERATORS.has(src.slice(p, w)) ? w : pdfjsWordEnd(src, p, w, end);
  const word = src.slice(p, q);
  return { tok: word === 'true' || word === 'false' || word === 'null' ? { k: 'lit', v: word } : { k: 'cmd', v: word }, at: q };
}

/**
 * Does a known operator with its operand count follow `from`, within `end`? pdf.js's test for an `EI` that ends an
 * unfiltered inline image (`findDefaultInlineStreamEnd`, a 75-byte look-ahead with a fresh lexer); its throws are ours.
 */
function pdfjsOperatorFollows(src: string, from: number, end: number): boolean {
  let p = from, args = 0;
  for (;;) {
    const { tok, at } = pdfjsToken(src, p, end);
    p = at;
    if (tok.k === 'eof') return false;
    if (tok.k !== 'cmd') { args++; continue; }
    const spec = PDFJS_OPERATORS.get(tok.v);
    if (!spec) return false;
    if (spec[1] ? args <= spec[0] : args === spec[0]) return true;
    args = 0;
  }
}

/** The JPEG markers pdf.js's DCT search skips by their length field. */
const DCT_LENGTH_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf, 0xc4, 0xcc,
  0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf, 0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xeb, 0xec,
  0xed, 0xee, 0xef, 0xfe,
]);

/**
 * Where pdf.js resumes reading after the data of an inline image that starts at `start` (`Parser.makeInlineImage`):
 * by its first filter — DCT at the JPEG end marker, ASCII85 at its first `~`, ASCIIHex at `>`, each
 * then past the next `EI` and one more byte, and each falling back to the unfiltered rule when its end is missing; the
 * unfiltered rule takes the first `EI` + whitespace whose next 15 bytes are printable (a NUL alone is allowed) and lex as
 * a known operator with its operand count, else the last such `EI` once the stream ends.
 */
function pdfjsImageDataEnd(src: string, start: number, filter: string | undefined): number {
  const n = src.length;
  let pos = start;
  const getByte = (): number => (pos < n ? src.charCodeAt(pos++) : -1);
  const at = (k: number): number => (k < n ? src.charCodeAt(k) : -1);
  const skipEI = (): void => {
    for (let c = getByte(), state = 0; c !== -1; c = getByte()) {
      if (state === 2) break;
      state = state === 0 ? (c === 0x45 ? 1 : 0) : c === 0x49 ? 2 : 0;
    }
  };
  const unfiltered = (): number => {
    pos = start;
    let state = 0, c = 0, maybe = -1;
    while ((c = getByte()) !== -1) {
      if (state === 0) state = c === 0x45 ? 1 : 0;
      else if (state === 1) state = c === 0x49 ? 2 : 0;
      else if (c === 0x20 || c === 0x0a || c === 0x0d) {
        maybe = pos;
        const ahead = Math.min(n, pos + 15) - pos;
        if (ahead <= 0) break;
        for (let k = 0; k < ahead; k++) {
          c = at(pos + k);
          if (c === 0 && (k + 1 < ahead ? at(pos + k + 1) : -1) !== 0) continue;
          if (c !== 0x0a && c !== 0x0d && (c < 0x20 || c > 0x7f)) { state = 0; break; }
        }
        if (state !== 2) continue;
        if (pdfjsOperatorFollows(src, pos, Math.min(n, pos + 75))) break;
        state = 0;
      } else state = 0;
    }
    if (c === -1 && maybe >= 0) pos = maybe;
    return pos;
  };
  switch (filter) {
    case 'DCT': case 'DCTDecode': {
      for (let b = getByte(); b !== -1; b = getByte()) {
        if (b !== 0xff) continue;
        const m = getByte();
        if (m === 0xd9) { skipEI(); return pos; }
        if (m === 0xff) pos--;
        else if (DCT_LENGTH_MARKERS.has(m)) {
          const afterMarker = pos;
          const hi = getByte(), lo = getByte();
          const length = hi === -1 || lo === -1 ? -1 : (hi << 8) + lo;
          if (length > 2) pos += length - 2;
          // A marker at the very end: pdf.js steps back onto it and reads it again, for ever.
          else if (length === -1 && afterMarker >= n) throw new Error('Content stream: pdf.js never ends this inline image');
          else pos -= 2;
        }
      }
      return unfiltered();
    }
    case 'A85': case 'ASCII85Decode': {
      // pdf.js 6.5 `findASCII85DecodeInlineStreamEnd`: the data ends at the FIRST `~`, whatever follows it (6.3 also
      // wanted whitespace then `>` or `EI`, and read on to the next `~` without them — dependency-upgrade-2026-11 P3).
      let c = 0;
      while ((c = getByte()) !== -1 && c !== 0x7e) { /* to the first `~` */ }
      if (c === -1) return unfiltered();
      skipEI();
      return pos;
    }
    case 'AHx': case 'ASCIIHexDecode': {
      let c = 0;
      while ((c = getByte()) !== -1 && c !== 0x3e) { /* to the first `>` */ }
      if (c === -1) return unfiltered();
      skipEI();
      return pos;
    }
    default:
      return unfiltered();
  }
}

type PdfjsValue = PdfjsToken | PdfjsValue[] | { k: 'ref' } | { k: 'dict' } | { k: 'image' };

/**
 * pdf.js's `Parser` over `src` from `from`: tokens on demand (`peek`/`take`), and `getObj`'s arrays, dictionaries and
 * `int int R` references. A dictionary skips a key that is not a name and takes whatever follows a key as its value —
 * a `>>` there is a value, not the end — and the end of the stream inside either throws (`ParserEOFException`). An `ID`
 * or a `BI` inside one is refused: pdf.js's parser shifts around an `ID` and parses a `BI` there as an image, neither
 * mirrored. `where` names the context in those errors.
 */
function pdfjsParser(src: string, from: number) {
  const n = src.length;
  let p = from;
  // Read-ahead tokens from `head`; at most three are ever pending (a reference's `int int R`).
  let queue: { tok: PdfjsToken; at: number }[] = [];
  let head = 0;
  const peek = (k = 0): PdfjsToken => {
    while (queue.length - head <= k) { const r = pdfjsToken(src, p, n); p = r.at; queue.push(r); }
    return queue[head + k].tok;
  };
  const take = (): { tok: PdfjsToken; at: number } => {
    peek(0);
    const r = queue[head++];
    if (head === queue.length) { queue = []; head = 0; }
    return r;
  };
  const isCmd = (t: PdfjsToken, v: string): boolean => t.k === 'cmd' && t.v === v;
  let end = from;
  const getObj = (where: string, depth: number): PdfjsValue => {
    const { tok, at } = take();
    end = at;
    const refuse = (what: string): Error => new Error(`Content stream: ${where} ${what}`);
    if (tok.k === 'cmd') {
      if (depth > 0 && tok.v === 'ID') throw refuse('holds ID as a value');
      if (depth > 0 && tok.v === 'BI') throw refuse('holds an inline image');
      if (tok.v === '[') {
        const items: PdfjsValue[] = [];
        for (;;) {
          const u = peek(0);
          if (isCmd(u, ']')) { take(); return items; }
          if (u.k === 'eof') throw refuse('ends inside an array');
          items.push(getObj(where, depth + 1));
        }
      }
      if (tok.v === '<<') {
        for (;;) {
          const u = peek(0);
          if (isCmd(u, '>>')) { take(); return { k: 'dict' }; }
          if (u.k === 'eof') throw refuse('ends inside a dictionary');
          if (isCmd(u, 'ID') || isCmd(u, 'BI')) throw refuse('holds ID or BI as a key');
          take();
          if (u.k !== 'name') continue;
          if (peek(0).k === 'eof') throw refuse('ends inside a dictionary');
          getObj(where, depth + 1);
        }
      }
      return tok;
    }
    if (tok.k === 'num' && Number.isInteger(tok.v)) {
      const second = peek(0);
      if (second.k === 'num' && Number.isInteger(second.v) && isCmd(peek(1), 'R')) { take(); take(); return { k: 'ref' }; }
    }
    return tok;
  };
  /** Continue from `at`, dropping what was read ahead (the caller has parsed past it). */
  const resume = (at: number): void => { queue = []; head = 0; p = at; };
  return { peek, take, getObj, resume, isCmd, endOfLast: () => end };
}

/**
 * Where pdf.js resumes reading after the inline image whose `BI` ends at `from`: its dictionary parsed the way
 * `Parser.makeInlineImage` does it (`/F` before `/Filter`, an array's first filter), its data from the byte after
 * the one following `ID`, its end by `pdfjsImageDataEnd`. Throws where pdf.js stops reading the stream (a key that is
 * not a name, a non-name filter in an array) and on shapes this cannot follow: `ID` anywhere but in a key's place, a
 * filter given by reference, and a byte after `ID` that is not whitespace (pdf.js lexes it again after the data).
 */
function pdfjsInlineImageEnd(src: string, from: number): number {
  const n = src.length;
  const { peek, take, getObj, isCmd } = pdfjsParser(src, from);
  const cannotFollow = (what: string): Error => new Error(`Content stream: an inline image ${what}`);
  const dict = new Map<string, PdfjsValue>();
  let idEnd: number;
  for (;;) {
    const { tok, at } = take();
    if (isCmd(tok, 'ID')) { idEnd = at; break; }
    if (tok.k === 'eof') return n;
    if (tok.k !== 'name') throw cannotFollow('key is not a name');
    if (peek(0).k === 'eof') return n;
    if (isCmd(peek(0), 'ID')) throw cannotFollow('dictionary holds ID as a value');
    dict.set(tok.v, getObj('an inline image dictionary', 1));
  }
  if (idEnd >= n) return n;
  if (charClass(src.charCodeAt(idEnd)) !== 1) throw cannotFollow('data does not start after whitespace');

  const f = dict.has('F') ? dict.get('F') : dict.get('Filter');
  let filter: string | undefined;
  const isName = (v: PdfjsValue | undefined): v is { k: 'name'; v: string } => !Array.isArray(v) && v?.k === 'name';
  if (isName(f)) filter = f.v;
  else if (Array.isArray(f)) {
    if (!f.every(isName)) throw cannotFollow('filter array holds something other than a name');
    filter = f[0]?.v;
  } else if (!Array.isArray(f) && f?.k === 'ref') throw cannotFollow('filter is given by reference');
  return pdfjsImageDataEnd(src, idEnd + 1, filter);
}

/** pdf.js's path-construction and path-painting operators (`OPS.moveTo` … `OPS.endPath`), for its invalid-path limit. */
const PDFJS_PATH_OPERATORS = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're', 'S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);

/**
 * The operand types PDF 32000 gives each operator (Table A.1 with §8–§9), one letter per operand: `n` number, `s`
 * string, `m` name, `a` array of numbers and strings (`TJ`), `d` array of numbers (`d`), `p` name or dictionary
 * (`BDC`/`DP` properties), `i` an inline image. A variable-count operator takes numbers, then (`SCN`/`scn`) an optional
 * name. pdf.js's evaluator stops reading the page on some operands of the wrong type (`5 TJ`, a bare `EI`, a
 * dictionary `Tf` size — row 10 round 3, R3S-1) and tolerates others; the scan refuses them all, the safe side.
 */
const PDFJS_OPERAND_TYPES: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  const groups: [string, string][] = [
    ['n', 'w J j M i Tc Tw Tz TL Tr Ts G g'], ['m', 'ri gs CS cs sh Do MP BMC'], ['s', "Tj '"], ['a', 'TJ'],
    ['i', 'EI'], ['dn', 'd'], ['nn', 'm l Td TD d0'], ['mn', 'Tf'], ['mp', 'DP BDC'], ['nns', '"'],
    ['nnn', 'RG rg'], ['nnnn', 'v y re K k'], ['nnnnnn', 'cm c Tm d1'],
  ];
  for (const [types, names] of groups) for (const name of names.split(' ')) m.set(name, types);
  return m;
})();

/** Whether `v` is of operand type `t` (see `PDFJS_OPERAND_TYPES`). */
function operandIs(v: PdfjsValue, t: string): boolean {
  if (Array.isArray(v)) {
    return (t === 'a' || t === 'd') && v.every(e => !Array.isArray(e) && (e.k === 'num' || (t === 'a' && e.k === 'str')));
  }
  switch (t) {
    case 'n': return v.k === 'num';
    case 's': return v.k === 'str';
    case 'm': return v.k === 'name';
    case 'p': return v.k === 'name' || v.k === 'dict';
    case 'i': return v.k === 'image';
    default: return false;
  }
}

/** A decoded name as content-stream text that `#hh`-decodes back to it. */
const nameText = (v: string): string =>
  '/' + v.replace(/[^\x21-\x7e]|[#()<>[\]{}/%]/g, c => '#' + c.charCodeAt(0).toString(16).padStart(2, '0'));

/**
 * `scanNamedOps(…, { pdfjs: true })`: the whole stream read as pdf.js's `EvaluatorPreprocessor.read` reads it — every
 * object through `pdfjsParser`, an inline image as one operand (then its `EI`), `null` dropped, an unknown operator
 * skipped with its operands kept for the next one, a known one taking exactly its count (the extra ones before them
 * are set aside, and a later operator short of operands takes them back), one short of operands skipped, more than
 * 33 operands or more than 10 invalid path operators in a row a stop. It throws where pdf.js's lexer, parser or
 * operator reader stop, and on an operand not of its specification type — a superset of where pdf.js's evaluator stops
 * on a malformed operand (`5 TJ`, a bare `EI`; row 10 round 3), audited, not mirrored. A pattern name pdf.js cannot
 * resolve is refused by the caller, which has the resources. Where pdf.js stops on what a well-typed operand RESOLVES
 * to (a `/Font` that is not a dictionary, an inline image's `/OC`, …) this reads on: a stated bound (round 4, row 35).
 */
function scanPdfjs(src: string, wanted: ReadonlySet<string>): NamedOp[] {
  const out: NamedOp[] = [];
  const parser = pdfjsParser(src, 0);
  let args: PdfjsValue[] = [];
  const setAside: PdfjsValue[] = [];
  let pathOp = false, invalidPath = 0;
  const textOf = (v: PdfjsValue | undefined): string | undefined =>
    v !== undefined && !Array.isArray(v) && v.k === 'name' ? nameText(v.v) : undefined;
  const command = (cmd: string): void => {
    const spec = PDFJS_OPERATORS.get(cmd);
    if (!spec) return;
    const [numArgs, variable] = spec;
    if (!pathOp) invalidPath = 0;
    pathOp = PDFJS_PATH_OPERATORS.has(cmd);
    if (!variable) {
      while (args.length > numArgs) setAside.push(args.shift() as PdfjsValue);
      while (args.length < numArgs && setAside.length > 0) args.unshift(setAside.pop() as PdfjsValue);
      if (args.length < numArgs) {
        if (pathOp && ++invalidPath > 10) throw new Error(`Content stream: pdf.js stops at too many invalid path operators (${cmd})`);
        args = [];
        return;
      }
    }
    const types = PDFJS_OPERAND_TYPES.get(cmd);
    const typed = types !== undefined
      ? args.every((v, k) => operandIs(v, types[k]))
      : args.every((v, k) => operandIs(v, 'n') || (k === args.length - 1 && (cmd === 'scn' || cmd === 'SCN') && operandIs(v, 'm')));
    if (!typed) throw new Error(`Content stream: an operand of ${cmd} is not of the type the PDF specification gives it`);
    if (wanted.has(cmd)) out.push({ operator: cmd, operands: args.length, first: textOf(args[0]), last: textOf(args[args.length - 1]) });
    args = [];
  };
  const operand = (v: PdfjsValue): void => {
    args.push(v);
    if (args.length > 33) throw new Error('Content stream: pdf.js stops at more than 33 operands');
  };
  for (;;) {
    const obj = parser.getObj('an operand', 0);
    if (Array.isArray(obj)) { operand(obj); continue; }
    if (obj.k === 'eof') return out;
    if (obj.k === 'cmd' && obj.v === 'BI') {
      // A `BI` at the top level is a whole token (only a number reads ahead, and never past a command).
      const end = pdfjsInlineImageEnd(src, parser.endOfLast());
      if (end >= src.length) return out;
      parser.resume(end);
      operand({ k: 'image' });
      command('EI');
      continue;
    }
    if (obj.k === 'cmd') command(obj.v);
    else if (obj.k !== 'lit' || obj.v !== 'null') operand(obj);
  }
}

/** `scanNamedOps` options. */
export interface ScanOptions {
  /**
   * Read the way pdf.js reads (review-remediation row 10, rounds 1–5): its lexer (a run of letters split into known
   * operators, `qBI` is `q` then `BI`), its parser (arrays, dictionaries as key/value pairs, references, an inline image
   * ended by its filter and pdf.js's `EI` rules) and its operator reader (`scanPdfjs`: arity, set-aside operands, `null`
   * dropped, its stops), and refuse any operand not of its specification type (`PDFJS_OPERAND_TYPES`), on which pdf.js's
   * evaluator can stop reading the page. The SEC-1 prune's reading agrees with pdf.js's lexer, parser and preprocessor;
   * where pdf.js's evaluator stops on what a well-typed operand resolves to, it reads on — a stated bound (developer
   * ruling 2026-10-17, plan row 35). Without the option the scan stays equal to `groupOps(tokenizeContentStream(src))`.
   */
  readonly pdfjs?: boolean;
}

/**
 * The operators of `src` that are in `wanted`, each with its name operands and operand count — what
 * `groupOps(tokenizeContentStream(src))` gives for them, token boundaries and the throw on a stray delimiter included,
 * without building a token for every number, string and array. The SEC-1 prune reads every kept page that shares a
 * resource with a removed one, and the full tokenizer was half its time (review-remediation row 10). Any lexing
 * change goes into both: `tests/utils/scanNamedOps.test.ts` compares them. `opts.pdfjs` departs from the tokenizer
 * where pdf.js does (see `ScanOptions`), pinned against pdf.js itself by `tests/export/inlineImagePdfjs.test.ts` and
 * `tests/export/prunePdfjsDifferential.test.ts`.
 */
export function scanNamedOps(src: string, wanted: ReadonlySet<string>, opts: ScanOptions = {}): NamedOp[] {
  if (opts.pdfjs === true) return scanPdfjs(src, wanted);
  const out: NamedOp[] = [];
  const n = src.length;
  let longest = 2;
  for (const w of wanted) longest = Math.max(longest, w.length);
  const cls =(k: number): number => { const c = src.charCodeAt(k); return c > 255 ? 0 : CHAR_CLASS[c]; };
  const isNumberStart = (c: number): boolean => (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46;
  const isDigitOrDot = (c: number): boolean => (c >= 48 && c <= 57) || c === 46;
  let i = 0;
  let count = 0;
  let firstAt = -1, firstEnd = -1, lastAt = -1, lastEnd = -1;
  const operand = (start: number, isName: boolean): void => {
    if (count === 0) { firstAt = isName ? start : -1; firstEnd = i; }
    lastAt = isName ? start : -1; lastEnd = i;
    count++;
  };
  const reset = (): void => { count = 0; firstAt = lastAt = -1; };
  const skipNumber = (): void => {
    i++;
    while (i < n && isDigitOrDot(src.charCodeAt(i))) i++;
    const e = src.charCodeAt(i);
    if (e === 101 || e === 69) {
      let j = i + 1;
      if (src[j] === '+' || src[j] === '-') j++;
      const d = src.charCodeAt(j);
      if (j < n && d >= 48 && d <= 57) {
        j++;
        while (j < n && src.charCodeAt(j) >= 48 && src.charCodeAt(j) <= 57) j++;
        i = j;
      }
    }
  };
  const skipLiteral = (): void => {
    i++;
    let depth = 1;
    while (i < n && depth > 0) {
      const ch = src[i];
      if (ch === '\\') i += 2;
      else { if (ch === '(') depth++; else if (ch === ')') depth--; i++; }
    }
  };
  const skipHex = (): void => { while (i < n && src[i] !== '>') i++; i++; };
  const skipRegular = (): void => { while (i < n && cls(i) === 0) i++; };
  const skipToEol = (): void => { while (i < n && src[i] !== '\n' && src[i] !== '\r') i++; };
  const skipDict = (): void => {
    let depth = 0;
    while (i < n) {
      if (src.startsWith('<<', i)) { depth++; i += 2; }
      else if (src.startsWith('>>', i)) { depth--; i += 2; if (depth === 0) break; }
      else if (src[i] === '(') skipLiteral();
      else if (src[i] === '<') { const end = src.indexOf('>', i + 1); i = end === -1 ? n : end + 1; }
      else if (src[i] === '%') skipToEol();
      else i++;
    }
  };

  while (i < n) {
    const k = cls(i);
    const ch = src[i];
    const start = i;
    if (k === 1) { i++; continue; }
    if (ch === '%') { skipToEol(); continue; }
    if (ch === '(') { skipLiteral(); operand(start, false); continue; }
    if (ch === '<') {
      if (src[i + 1] === '<') skipDict(); else skipHex();
      operand(start, false);
      continue;
    }
    if (ch === '[') {
      // The tokenizer's array parse, item by item, up to the first `]` at any depth.
      i++;
      while (i < n && src[i] !== ']') {
        const c = src[i];
        if (cls(i) === 1) i++;
        else if (c === '(') skipLiteral();
        else if (c === '<') skipHex();
        else if (c === '/') { i++; skipRegular(); }
        else if (isNumberStart(src.charCodeAt(i))) skipNumber();
        else { i++; skipRegular(); }
      }
      i++;
      operand(start, false);
      continue;
    }
    if (ch === '/') { i++; skipRegular(); operand(start, true); continue; }
    if (isNumberStart(src.charCodeAt(i))) { skipNumber(); operand(start, false); continue; }
    skipRegular();
    if (i === start) throw new Error(`Content stream: stray '${src[i]}' at byte ${i}`);
    if (i - start === 2 && src.startsWith('BI', start)) { i = findInlineImageEnd(src, i); reset(); continue; }
    operator(start, i);
  }
  return out;

  function operator(from: number, to: number): void {
    // A word longer than every wanted operator only ends the operands: not sliced.
    const word = to - from <= longest ? src.slice(from, to) : '';
    if (wanted.has(word)) {
      out.push({
        operator: word, operands: count,
        first: firstAt >= 0 ? src.slice(firstAt, firstEnd) : undefined,
        last: lastAt >= 0 ? src.slice(lastAt, lastEnd) : undefined,
      });
    }
    reset();
  }
}

/** Serialize a single grouped op back to a content-stream fragment. */
export function serializeOp(op: CsOp): string {
  const own = op.operator === 'INLINE_IMAGE'
    ? op.operands[0].raw
    : [...op.operands.map(t => t.raw), op.operator].join(' ');
  return [op.before, own, op.after].filter(part => part !== undefined).join(' ');
}

/** Serialize a grouped ops list back to a content stream string. */
export function serializeOps(ops: CsOp[]): string {
  return ops.map(serializeOp).join('\n');
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function translateMatrix(tx: number, ty: number, m: Matrix): Matrix {
  return [
    m[0],
    m[1],
    m[2],
    m[3],
    tx * m[0] + ty * m[2] + m[4],
    tx * m[1] + ty * m[3] + m[5],
  ];
}

const SHOW_OPS = new Set(['Tj', 'TJ', "'", '"']);
/** Operators that set the text position without regard to what was shown before them. */
const POSITIONING_OPS = new Set(['BT', 'Td', 'TD', 'Tm', 'T*', "'", '"']);

/** The graphics state `q` saves and `Q` restores, as far as an edit needs it. */
interface GraphicsState {
  ctm: Matrix;
  fontKey: string;
  fontSize: number;
  leading: number;
  renderMode: number;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  textRise: number;
  fillColor?: string;
  /** The space of the last `cs`, until a device colour operator replaces it. */
  fillSpace?: string;
  strokeColor?: string;
  /** The space of the last `CS`, until a device stroke colour operator replaces it. */
  strokeSpace?: string;
  lineWidth?: number;
  extGStateName?: string;
  dashPattern?: string;
  lineCap?: number;
  lineJoin?: number;
  tfOpIndex?: number;
  /** A clip path is in force. */
  clipped?: true;
}

const INITIAL_STATE: GraphicsState = {
  ctm: IDENTITY, fontKey: '', fontSize: 0, leading: 0, renderMode: 0, charSpacing: 0, wordSpacing: 0, hScale: 100, textRise: 0,
};

/** What a stream leaves behind it: the state after its last op, the `q`s still open, the `Q`s that had none to close. */
interface StreamEnd { state: GraphicsState; openQ: number; strayQ: number[] }

/** How far a show op moves the text position, in text space, or null when the font's widths cannot be read. */
type AdvanceReader = (op: CsOp, s: Pick<GraphicsState, 'fontKey' | 'fontSize' | 'charSpacing' | 'wordSpacing' | 'hScale'>) => number | null;

/**
 * Walk ops tracking PDF text state (including CTM via q/Q/cm).
 * Returns every text-showing op with its origin and fill color.
 * Origin is reported in page user space (CTM-transformed).
 * Without a document there are no glyph widths, so a show that follows another with no positioning operator between
 * them is reported at the FIRST one's origin; the edit API reads the widths (`fontAdvances`) and places it.
 */
export function locateTextOps(ops: CsOp[]): TextOpInfo[] {
  return walkTextOps(ops).found;
}

function walkTextOps(ops: CsOp[], advanceOf?: AdvanceReader): { found: TextOpInfo[]; end: StreamEnd } {
  const found: TextOpInfo[] = [];
  let textMatrix: Matrix = [...IDENTITY];
  let lineMatrix: Matrix = [...IDENTITY];
  // False after a show whose advance is unknown, until an operator sets the text position again.
  let placed = true;
  // The whole state is saved and restored, not the CTM alone: a grey `g` inside a closed `q … Q` box is not the colour
  // of the text after it. Every write below replaces a field, so a shallow copy is a full save.
  let st: GraphicsState = { ...INITIAL_STATE };
  const stack: GraphicsState[] = [];
  const strayQ: number[] = [];

  const num = (t: CsToken | undefined): number => t?.value ?? 0;
  const rawOp = (op: CsOp): string => [...op.operands.map(t => t.raw), op.operator].join(' ');

  ops.forEach((op, opIndex) => {
    if (POSITIONING_OPS.has(op.operator)) placed = true;
    switch (op.operator) {
      case 'q':
        stack.push({ ...st });
        break;
      case 'Q': {
        const saved = stack.pop();
        if (saved) st = saved;
        else strayQ.push(opIndex);
        break;
      }
      case 'cm':
        st.ctm = multiplyMatrix(op.operands.slice(0, 6).map(num) as Matrix, st.ctm);
        break;
      case 'W':
      case 'W*':
        st.clipped = true;
        break;
      case 'BT':
        textMatrix = [...IDENTITY];
        lineMatrix = [...IDENTITY];
        break;
      case 'gs':
        // A2: remember the active ExtGState resource so a Path-3 redraw can recover its fill/stroke alpha.
        st.extGStateName = op.operands[0]?.raw?.replace(/^\//, '') || undefined;
        break;
      case 'd': {
        // A6a: dash array + phase for outline text. An EMPTY array ('[]') is the
        // solid default → leave undefined so plain text stays byte-identical.
        const arr = op.operands[0]?.raw ?? '';
        st.dashPattern = arr.replace(/\s/g, '') === '[]' ? undefined : op.operands.map(t => t.raw).join(' ');
        break;
      }
      case 'J':
        st.lineCap = num(op.operands[0]) || undefined; // cap 0 (butt) is the default
        break;
      case 'j':
        st.lineJoin = num(op.operands[0]) || undefined; // join 0 (miter) is the default
        break;
      case 'Tf':
        st.fontKey = op.operands[0]?.raw ?? '';
        st.fontSize = num(op.operands[1]);
        st.tfOpIndex = opIndex;
        break;
      case 'TL':
        st.leading = num(op.operands[0]);
        break;
      case 'Tr':
        st.renderMode = num(op.operands[0]);
        break;
      case 'Tc':
        st.charSpacing = num(op.operands[0]);
        break;
      case 'Tw':
        st.wordSpacing = num(op.operands[0]);
        break;
      case 'Tz':
        st.hScale = num(op.operands[0]);
        break;
      case 'Ts':
        st.textRise = num(op.operands[0]);
        break;
      case 'TD':
      case 'Td':
        if (op.operator === 'TD') st.leading = -num(op.operands[1]);
        lineMatrix = translateMatrix(num(op.operands[0]), num(op.operands[1]), lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      case 'Tm':
        lineMatrix = op.operands.slice(0, 6).map(num) as Matrix;
        textMatrix = [...lineMatrix];
        break;
      case 'T*':
        lineMatrix = translateMatrix(0, -st.leading, lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      // Fill color operators — tracked so replacement can preserve text color
      case 'rg':
      case 'g':
      case 'k':
      case 'sc':
      case 'scn':
        st.fillColor = rawOp(op);
        if (!op.operator.startsWith('sc')) st.fillSpace = undefined;
        break;
      case 'cs':
        st.fillSpace = rawOp(op);
        // Color space change — color value no longer reliable; reset.
        st.fillColor = undefined;
        break;
      // Stroke color operators (uppercase) — tracked so a Path-3 redraw of
      // stroked/outline text keeps its stroke color (F2).
      case 'RG':
      case 'G':
      case 'K':
      case 'SC':
      case 'SCN':
        st.strokeColor = rawOp(op);
        if (!op.operator.startsWith('SC')) st.strokeSpace = undefined;
        break;
      case 'CS':
        st.strokeSpace = rawOp(op);
        // Stroke color space change — stroke color no longer reliable; reset.
        st.strokeColor = undefined;
        break;
      case 'w':
        // Line width — re-emitted by a Path-3 redraw so stroked text keeps weight.
        st.lineWidth = num(op.operands[0]);
        break;
      default:
        break;
    }

    if (SHOW_OPS.has(op.operator)) {
      if (op.operator === "'" || op.operator === '"') {
        lineMatrix = translateMatrix(0, -st.leading, lineMatrix);
        textMatrix = [...lineMatrix];
        // The `"` op (aw ac string ") sets word + char spacing as PERSISTENT graphics
        // state — spec: `"` ≡ `aw Tw ac Tc string '`. Capture them so a later Path-3
        // redraw of this run uses the correct spacing (F8); previously ignored.
        if (op.operator === '"') {
          st.wordSpacing = num(op.operands[0]);
          st.charSpacing = num(op.operands[1]);
        }
      }
      // Combined text→user linear transform (textMatrix × CTM). For upright,
      // uniformly-scaled text the off-diagonals are ~0 and the horizontal scale
      // (after dividing out the Tz hScale) matches the vertical scale; anything
      // else means a scalar axis-aligned underline would be mis-placed → tilted.
      const trm = multiplyMatrix(textMatrix, st.ctm);
      const sxRaw = Math.hypot(trm[0], trm[1]);
      const sx = sxRaw / (st.hScale / 100 || 1);
      const sy = Math.hypot(trm[2], trm[3]);
      const tilted =
        Math.abs(trm[1]) > 1e-3 ||
        Math.abs(trm[2]) > 1e-3 ||
        (sy > 1e-6 && Math.abs(sx - sy) > 0.02 * sy);
      // A1: capture the full text→user linear part [a,b,c,d] when it is NOT an
      // upright unit matrix, so a Path-3 redraw can reproduce the orientation. The
      // raw Tf size (pre-scale) is kept as `baseFontSize` — the redraw
      // must use it when emitting the matrix, or the scale double-applies.
      const matrixIsIdentity =
        Math.abs(trm[0] - 1) < 1e-3 && Math.abs(trm[1]) < 1e-3 &&
        Math.abs(trm[2]) < 1e-3 && Math.abs(trm[3] - 1) < 1e-3;
      const tx = placed && advanceOf ? advanceOf(op, st) : null;
      found.push({
        opIndex,
        operator: op.operator,
        origin: applyMatrixToPoint(st.ctm, textMatrix[4], textMatrix[5]),
        fontKey: st.fontKey,
        fontSize: Math.abs(st.fontSize) * (sy || 1),
        fillColor: st.fillColor,
        tfOpIndex: st.tfOpIndex,
        renderMode: st.renderMode,
        // Only carry non-default graphics state (keeps unaffected ops byte-identical).
        ...(st.charSpacing !== 0 ? { charSpacing: st.charSpacing } : {}),
        ...(st.wordSpacing !== 0 ? { wordSpacing: st.wordSpacing } : {}),
        ...(st.hScale !== 100 ? { hScale: st.hScale } : {}),
        ...(st.textRise !== 0 ? { textRise: st.textRise } : {}),
        ...(st.fillSpace !== undefined ? { fillSpace: st.fillSpace } : {}),
        ...(st.strokeColor !== undefined ? { strokeColor: st.strokeColor } : {}),
        ...(st.strokeSpace !== undefined ? { strokeSpace: st.strokeSpace } : {}),
        ...(st.lineWidth !== undefined ? { lineWidth: st.lineWidth } : {}),
        ...(tilted ? { tilted: true as const } : {}),
        ...(st.extGStateName !== undefined ? { extGStateName: st.extGStateName } : {}),
        baseFontSize: st.fontSize,
        ...(matrixIsIdentity ? {} : { textMatrix: [trm[0], trm[1], trm[2], trm[3]] as [number, number, number, number] }),
        ...(st.dashPattern !== undefined ? { dashPattern: st.dashPattern } : {}),
        ...(st.lineCap !== undefined ? { lineCap: st.lineCap } : {}),
        ...(st.lineJoin !== undefined ? { lineJoin: st.lineJoin } : {}),
        ...(tx !== null ? { length: tx * sxRaw } : {}),
        ...(placed ? {} : { unplaced: true as const }),
      });
      if (tx !== null) textMatrix = translateMatrix(tx, 0, textMatrix);
      else if (advanceOf) placed = false;
    }
  });

  return { found, end: { state: st, openQ: stack.length, strayQ } };
}

// ── Decoration rules (underline / strikethrough) ────────────────────────────────

const FILL_PAINTERS = new Set(['f', 'F', 'f*', 'b', 'b*', 'B', 'B*']);
const PATH_PAINTERS = new Set([...FILL_PAINTERS, 'S', 's', 'n']);

/**
 * Locate thin FILLED rectangles (`x y w h re` + a fill painter) in the same content
 * stream, CTM-transformed into PDF user space. These are underline/strikethrough
 * decoration candidates. The stroked-line form (`m … l … S`) carries no width
 * operand and is deliberately NOT collected — it is refused (left unchanged). A rect
 * under a rotated/sheared CTM (b or c ≠ 0) is omitted: its width operand can't be
 * rewritten by a simple scalar. Pure → jsdom-unit-testable.
 */
export function locateDecorationRects(ops: CsOp[]): DecorationRule[] {
  const out: DecorationRule[] = [];
  let ctm: Matrix = [...IDENTITY];
  const ctmStack: Matrix[] = [];
  const num = (t: CsToken | undefined): number => t?.value ?? 0;
  const skewed = (): boolean => Math.abs(ctm[1]) > 1e-6 || Math.abs(ctm[2]) > 1e-6;
  // A mirror / negative-scale CTM (flip-X `-1 0 0 1`, flip-Y `1 0 0 -1`, 180° `-1 0 0 -1`)
  // can't be width-resized by a positive scalar; refuse rather than resize the wrong way (F5).
  const mirrored = (): boolean => ctm[0] < 0 || ctm[3] < 0;
  // Pending `re` rectangles awaiting their painter op (a single painter can close
  // several preceding `re` ops; we only adjust a rect that is the SOLE pending one).
  let pending: { reOpIndex: number; x: number; y: number; w: number; h: number; scaleX: number }[] = [];
  // Pending `m`/`l` subpath segments awaiting a stroke painter. A simple horizontal
  // underline is EXACTLY one `m` then one `l`; a polyline (≥2 `l`) or multi-subpath
  // (≥2 `m`) is ambiguous → refused.
  let mList: { localX: number; userX: number; userY: number; scaleX: number; skewed: boolean; mirrored: boolean }[] = [];
  let lList: { opIndex: number; userX: number; userY: number }[] = [];
  // True when a curve op (c/v/y/h) precedes the painter: it would share the paint, so
  // resizing/removing the rect or line would touch unrelated geometry — refuse.
  let sawOtherPath = false;
  // Current stroke line width (`w`), graphics state — sets a stroked line's thickness.
  let lineWidthLocal = 1;

  const reset = (): void => { pending = []; mList = []; lList = []; sawOtherPath = false; };

  ops.forEach((op, opIndex) => {
    switch (op.operator) {
      case 'q':
        ctmStack.push([...ctm]);
        break;
      case 'Q': {
        const saved = ctmStack.pop();
        if (saved) ctm = saved;
        break;
      }
      case 'cm':
        ctm = multiplyMatrix([
          num(op.operands[0]), num(op.operands[1]), num(op.operands[2]),
          num(op.operands[3]), num(op.operands[4]), num(op.operands[5]),
        ], ctm);
        break;
      case 'w':
        lineWidthLocal = num(op.operands[0]);
        break;
      case 're': {
        // Refuse sheared/rotated or mirror/negative-scale CTM — a scalar width
        // rewrite would be wrong (or flip direction). (F5 adds the mirror case.)
        if (skewed() || mirrored()) break;
        const lx = num(op.operands[0]);
        const ly = num(op.operands[1]);
        const lw = num(op.operands[2]);
        const lh = num(op.operands[3]);
        const p = applyMatrixToPoint(ctm, lx, ly);
        pending.push({ reOpIndex: opIndex, x: p.x, y: p.y, w: lw * ctm[0], h: lh * ctm[3], scaleX: ctm[0] });
        break;
      }
      case 'm': {
        const lxm = num(op.operands[0]);
        const p = applyMatrixToPoint(ctm, lxm, num(op.operands[1]));
        mList.push({ localX: lxm, userX: p.x, userY: p.y, scaleX: ctm[0], skewed: skewed(), mirrored: mirrored() });
        break;
      }
      case 'l': {
        const p = applyMatrixToPoint(ctm, num(op.operands[0]), num(op.operands[1]));
        lList.push({ opIndex, userX: p.x, userY: p.y });
        break;
      }
      case 'c': case 'v': case 'y': case 'h':
        sawOtherPath = true;
        break;
      default:
        if (PATH_PAINTERS.has(op.operator)) {
          // A SINGLE pending rect, closed by a FILL painter, with NO other subpath
          // sharing that painter, is an unambiguous filled-rect decoration.
          if (
            FILL_PAINTERS.has(op.operator) &&
            pending.length === 1 && mList.length === 0 && lList.length === 0 && !sawOtherPath
          ) {
            const r = pending[0];
            // Normalize the vertical extent to the TRUE bounding box. PDF `re` allows a
            // NEGATIVE height (e.g. iText/JasperReports draw filled bands top-down as
            // `x y w -h re`); a signed height would defeat the classifier's "too tall to
            // be a decoration" guard (`-h > 0.18*size` is false), letting a full background
            // fill be mistaken for an underline/strike and resized (#bg-fill). A genuine
            // thin underline drawn top-down normalizes to a thin positive height and still
            // classifies. Width keeps its sign — a negative-width rect is already rejected
            // by the classifier, so the width-operand resize never touches it.
            const y0 = r.h < 0 ? r.y + r.h : r.y;
            out.push({
              x: r.x, y: y0, width: r.w, height: Math.abs(r.h),
              reOpIndex: r.reOpIndex, widthOperandIndex: 2, painterOpIndex: opIndex,
              ctmScaleX: r.scaleX, kind: 'rect',
            });
          }
          // A SINGLE horizontal `m`→`l` segment, closed by a plain STROKE `S`, with no
          // rect, no curve and no extra subpath, is a stroked-line decoration (the
          // Word/LibreOffice underline form). `s` (closepath+stroke) is refused — its
          // implicit closing segment makes the geometry ambiguous.
          if (
            op.operator === 'S' &&
            pending.length === 0 && mList.length === 1 && lList.length === 1 && !sawOtherPath
          ) {
            const m = mList[0];
            const l = lList[0];
            if (!m.skewed && !m.mirrored && Math.abs(m.userY - l.userY) <= 1e-3) {
              const strokeUser = lineWidthLocal * Math.abs(ctm[3]);
              out.push({
                x: Math.min(m.userX, l.userX),
                y: m.userY - strokeUser / 2,
                width: Math.abs(l.userX - m.userX),
                height: strokeUser,
                lineOpIndex: l.opIndex, endpointOperandIndex: 0, anchorLocalX: m.localX,
                painterOpIndex: opIndex, ctmScaleX: m.scaleX, kind: 'line',
              });
            }
          }
          reset();
        }
        break;
    }
  });

  return out;
}

/**
 * True if any `Q` operator pops an empty graphics-state stack (unbalanced q/Q).
 * When true, the CTM is stale from that point on, so CTM-dependent decoration
 * geometry on the stream is unreliable and a resize is refused (F13). Pure.
 */
export function ctmStackUnderflows(ops: CsOp[]): boolean {
  let depth = 0;
  for (const op of ops) {
    if (op.operator === 'q') depth++;
    else if (op.operator === 'Q') {
      if (depth === 0) return true;
      depth--;
    }
  }
  return false;
}

/**
 * Pick the SINGLE decoration rule that belongs to a text op (origin = baseline,
 * extent = [origin.x, origin.x + textWidth]). Reuses the export-path classifier so
 * the baseline-band + ≥50%-overlap thresholds match exactly. Returns null when
 * there is no match OR more than one candidate (ambiguous → refuse, never guess).
 */
export function matchDecorationForText(
  rules: DecorationRule[],
  target: { origin: { x: number; y: number }; fontSize: number },
  textWidth: number,
): { rule: DecorationRule; kind: 'underline' | 'strikethrough' } | null {
  const run = { x: target.origin.x, y: target.origin.y, width: textWidth, size: target.fontSize };
  const hits: { rule: DecorationRule; kind: 'underline' | 'strikethrough' }[] = [];
  for (const rule of rules) {
    const kind = classifyRuleAsUnderline(rule, run);
    if (!kind) continue;
    // SYMMETRIC overlap (#bg-fill F1/F2): classifyRuleAsUnderline only checks that the rule
    // covers ≥50% of the TEXT — a thin full-width table border / footer separator / band edge
    // that merely crosses the baseline passes (a 500pt rule fully covers a 28pt word), and we
    // would then RESIZE pre-existing page geometry. A genuine underline/strike is ~text-width,
    // so also require the TEXT to cover ≥50% of the RULE. (classifyRuleAsUnderline is shared with
    // the read-only export path, where rejecting a multi-word-spanning underline for one word
    // would lose the mark — so this destructive-edit-only guard lives here, not in the classifier.)
    const rw = Math.abs(rule.width);
    const overlap = Math.min(rule.x + rw, run.x + run.width) - Math.max(rule.x, run.x);
    if (overlap < 0.5 * rw) continue;
    hits.push({ rule, kind });
  }
  return hits.length === 1 ? hits[0] : null;
}

/**
 * New decoration-rule width after a text-length change: scale the old rule width by
 * the new/old text-width ratio (both measured in the SAME proxy font → path- and
 * scale-independent). Returns null when the old text width is ~0 (div-by-zero guard).
 */
export function adjustedRuleWidth(oldLocalWidth: number, oldTextWidth: number, newTextWidth: number): number | null {
  if (!(oldTextWidth > 1e-3)) return null;
  return oldLocalWidth * (newTextWidth / oldTextWidth);
}

// ── Color helpers ──────────────────────────────────────────────────────────────

/**
 * Extract the PostScript name from a pdf.js internal font id.
 * pdf.js ids look like 'g_d0_ABCDEF+Arial-BoldMT'; the part after '+' is the real name.
 * Returns the raw id unchanged when no '+' is present.
 */
export function extractPsName(internalId: string): string {
  const m = internalId.match(/\+(.+)$/);
  return m ? m[1] : internalId;
}

export interface Rgb { r: number; g: number; b: number }

/**
 * Decide the RGB the Path-3 redraw should paint, in precedence order:
 *   1. an explicit style color (toolbar override),
 *   2. a parseable in-stream fill (rg / g / k),
 *   3. a canvas-sampled fallback (for scn/Separation/spot, whose true color the
 *      stream parser cannot resolve but the rendered page already shows),
 *   4. black.
 * Pure — unit-testable without a PDFDocument.
 */
export function resolveRedrawColor(
  styleColor: Rgb | undefined,
  fillColorRaw: string | undefined,
  fallbackColor?: Rgb
): Rgb {
  if (styleColor) return styleColor;
  const parsed = fillColorRaw ? parseFillColorToRgb(fillColorRaw) : null;
  if (parsed) return parsed;
  if (fallbackColor) return fallbackColor;
  return { r: 0, g: 0, b: 0 };
}

function parseFillColorToRgb(raw: string): Rgb | null {
  const rgMatch = raw.match(/^([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+[rR][gG]$/);
  if (rgMatch) {
    return { r: parseFloat(rgMatch[1]), g: parseFloat(rgMatch[2]), b: parseFloat(rgMatch[3]) };
  }
  const gMatch = raw.match(/^([\d.]+)\s+g$/i);
  if (gMatch) {
    const v = parseFloat(gMatch[1]);
    return { r: v, g: v, b: v };
  }
  const kMatch = raw.match(/^([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+[kK]$/);
  if (kMatch) {
    const c = parseFloat(kMatch[1]);
    const m2 = parseFloat(kMatch[2]);
    const y = parseFloat(kMatch[3]);
    const k = parseFloat(kMatch[4]);
    return { r: (1 - c) * (1 - k), g: (1 - m2) * (1 - k), b: (1 - y) * (1 - k) };
  }
  return null;
}

/**
 * Convert a raw PDF fill color ops string to a 6-char uppercase hex string.
 * Returns undefined for unsupported or unrecognised color formats.
 */
export function fillColorToHex(raw: string): string | undefined {
  const c = parseFillColorToRgb(raw);
  if (!c) return undefined;
  const toHex = (v: number): string =>
    Math.round(Math.max(0, Math.min(255, v * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return toHex(c.r) + toHex(c.g) + toHex(c.b);
}

// ── In-stream replacement helpers ─────────────────────────────────────────────

/** Write bytes as a literal string: ASCII as itself, anything else as an octal escape. */
function encodeLiteralBytes(bytes: number[]): string {
  return `(${bytes.map(b => {
    const ch = String.fromCharCode(b);
    if (b < 32 || b > 126) return `\\${b.toString(8).padStart(3, '0')}`;
    return ch === '\\' || ch === '(' || ch === ')' ? `\\${ch}` : ch;
  }).join('')})`;
}

/** How a font's codes read as text and are written back. `write` takes one character. */
interface TextCodec {
  size: 1 | 2;
  read: (code: number) => string | undefined;
  write: (ch: string) => number | undefined;
  /** Rewritten strings are hex tokens; literal ones otherwise. */
  hex: boolean;
}

const ASCII_CODEC: TextCodec = {
  size: 1, hex: false,
  read: code => String.fromCharCode(code),
  write: ch => (ch >= ' ' && ch <= '~' ? ch.charCodeAt(0) : undefined),
};

/**
 * A TJ number this far below zero (thousandths of the font size) between two words draws the space between them: LaTeX
 * and others write no space character. Letter kerning stays well above it, a word space well below.
 */
const WORD_GAP = -200;

/** One piece of a shown string: a code with the text it reads as, or a TJ number (`text` is a space for a word gap). */
type ShownPiece = { text: string; code: number; tok: number } | { text: string; num: CsToken };
const isGap = (p: ShownPiece): boolean => 'num' in p && p.text === ' ';
/** Whether a piece separates two words by about a space: a space character, or a gap narrower than the font size. */
const isWordSpace = (p: ShownPiece): boolean => p.text === ' ' && (!('num' in p) || (p.num.value ?? 0) > -1000);
/** The gap to write for a space when neither the op nor the font has one to reuse. */
const NEW_WORD_GAP: ShownPiece = { text: ' ', num: { type: 'number', raw: '-300', value: -300 } };

/** Read string and number tokens as text, word gaps included. Null for a code the codec cannot read, when `strict`. */
function shownPieces(items: CsToken[], codec: Pick<TextCodec, 'size' | 'read'>, gaps: boolean, strict = false): ShownPiece[] | null {
  const pieces: ShownPiece[] = [];
  for (const [tok, item] of items.entries()) {
    if (item.type === 'number') { pieces.push({ text: '', num: item }); continue; }
    const bytes = tokenBytes(item);
    for (let i = 0; i + codec.size <= bytes.length; i += codec.size) {
      const code = codec.size === 1 ? bytes[i] : (bytes[i] << 8) | bytes[i + 1];
      const text = codec.read(code);
      if (text === undefined && strict) return null;
      pieces.push({ text: text ?? '', code, tok });
    }
  }
  if (!gaps) return pieces;
  let before = '';
  for (const [i, p] of pieces.entries()) {
    if ('num' in p && (p.num.value ?? 0) <= WORD_GAP && /\S$/.test(before)) {
      const after = pieces.slice(i + 1).find(q => q.text !== '')?.text ?? '';
      if (/^\S/.test(after)) p.text = ' ';
    }
    if (p.text !== '') before = p.text;
  }
  return pieces;
}

/**
 * Write `newText` over a show op's string and number tokens, changing only what differs: the pieces both texts start
 * and end with keep their codes and their kerning. In between, the words of an op that separates words by gaps are
 * separated by what separated the old ones, in order: a column gap stays the column's. A space more than there were
 * takes the word space nearest to it. In any other op the new characters fill the old strings by their old lengths, the
 * last one taking what is left, so the kerning numbers stay where they were. Null when a new character has no code.
 */
function rewriteShown(items: CsToken[], newText: string, codec: TextCodec, gaps: boolean): CsToken[] | null {
  const old = shownPieces(items, codec, gaps) ?? [];
  let start = 0, from = 0;
  while (start < old.length && newText.startsWith(old[start].text, from)) from += old[start++].text.length;
  while (start > 0 && old[start - 1].text === '') start--; // a kerning number at the edge goes with what follows it
  let end = old.length, to = newText.length;
  while (end > start && to - old[end - 1].text.length >= from && newText.endsWith(old[end - 1].text, to)) to -= old[--end].text.length;
  const middle = old.slice(start, end);
  const text = newText.slice(from, to);

  const encode = (t: string): ShownPiece[] | null => {
    const out: ShownPiece[] = [];
    for (const ch of t) {
      const code = codec.write(ch);
      if (code === undefined) return null;
      out.push({ text: ch, code, tok: -1 });
    }
    return out;
  };
  const written: ShownPiece[] = [];
  if (old.some(isGap) && (middle.some(isGap) || text.includes(' '))) {
    const reused = (p: ShownPiece): ShownPiece => ('num' in p ? p : { ...p, tok: -1 });
    const spaces = middle.filter(p => p.text === ' ').map(reused);
    const away = (i: number): number => (i < end ? end - 1 - i : i - end);
    const near = [...old.keys()].filter(i => isWordSpace(old[i])).sort((a, b) => away(a) - away(b)).at(0);
    const extra = near !== undefined ? reused(old[near]) : encode(' ')?.[0] ?? NEW_WORD_GAP;
    for (const [i, word] of text.split(' ').entries()) {
      const codes = encode(word);
      if (!codes) return null;
      written.push(...(i > 0 ? [spaces[i - 1] ?? extra] : []), ...codes);
    }
  } else {
    const codes = encode(text);
    if (!codes) return null;
    for (const p of middle) {
      if ('num' in p) written.push(p);
      else written.push(...codes.splice(0, 1));
    }
    written.push(...codes);
  }

  // Back to tokens: a string ends at a number, and one whose codes are all still there keeps its bytes.
  const tokens: CsToken[] = [];
  let run: number[] = [], runToks = new Set<number>();
  const flush = (): void => {
    if (run.length === 0) return;
    const [tok] = runToks;
    const kept = runToks.size === 1 && tok >= 0 && old.filter(p => 'tok' in p && p.tok === tok).length === run.length;
    const bytes = codec.size === 1 ? run : run.flatMap(c => [c >> 8, c & 0xff]);
    if (kept) tokens.push(items[tok]);
    else if (codec.hex) tokens.push({ type: 'hexstring', raw: `<${bytes.map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('')}>` });
    else tokens.push({ type: 'string', raw: encodeLiteralBytes(bytes) });
    run = [];
    runToks = new Set();
  };
  for (const p of [...old.slice(0, start), ...written, ...old.slice(end)]) {
    if ('num' in p) { flush(); tokens.push(p.num); }
    else { run.push(p.code); runToks.add(p.tok); }
  }
  flush();
  return tokens;
}

/** Give a TJ op a new array. */
function setTjItems(arr: CsToken, items: CsToken[]): void {
  arr.items = items;
  arr.raw = `[${items.map(t => t.raw).join(' ')}]`;
}

/**
 * Decode a PDF literal-string raw token `(...)` into its logical characters.
 * Handles the escapes `encodeLiteralString` emits (`\\`, `\(`, `\)`) plus the
 * standard PDF backslash escapes (`\n \r \t \b \f`, octal `\ddd`, and a
 * line-continuation `\` at EOL). Used only to MEASURE each TJ segment's length
 * so a multi-segment kerned array can be split proportionally — exactness of the
 * decoded text isn't required, only its character count.
 */
export function decodeLiteralString(raw: string): string {
  let s = raw;
  if (s.startsWith('(')) s = s.slice(1);
  if (s.endsWith(')')) s = s.slice(0, -1);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[i + 1];
    if (n === undefined) break;
    if (n >= '0' && n <= '7') {
      let oct = n;
      i++;
      for (let k = 0; k < 2 && s[i + 1] >= '0' && s[i + 1] <= '7'; k++) oct += s[++i];
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else if (n === '\n' || n === '\r') {
      i++; // line continuation: backslash-newline collapses to nothing
    } else {
      const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
      out += map[n] ?? n;
      i++;
    }
  }
  return out;
}

/**
 * Try to replace the string payload of a show op in-place.
 * Only succeeds when the operand is a literal string `(...)` (or a TJ array holding one: its hex segments are then
 * rewritten too, limits row 49) and `codec` can write every new character; anything else is left unchanged.
 * Returns true on success (stream modified); false when the fallback path is needed.
 */
export function replaceShowOpInPlace(op: CsOp, newText: string, codec: TextCodec = ASCII_CODEC): boolean {
  const last = op.operands[op.operands.length - 1];
  const items = op.operator === 'TJ' ? last?.items : last && [last];
  if (!items?.some(t => t.type === 'string')) return false;
  const written = rewriteShown(items, newText, codec, op.operator === 'TJ');
  if (!written) return false;
  if (op.operator === 'TJ') setTjItems(last, written);
  else last.raw = written[0]?.raw ?? '()';
  return true;
}

// ── Page content I/O ───────────────────────────────────────────────────────────

/** Decode and concatenate all content streams of a page. */
function getPageContent(doc: PDFDocument, pageIndex: number): string {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  if (!contents) return '';

  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFRawStream) {
    streams.push(contents);
  } else if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const resolved = doc.context.lookup(contents.get(i));
      if (resolved instanceof PDFRawStream) streams.push(resolved);
    }
  }

  let out = '';
  for (const s of streams) {
    const bytes = decodePDFRawStream(s).decode();
    let chunk = '';
    for (let i = 0; i < bytes.length; i++) chunk += String.fromCharCode(bytes[i]);
    out += chunk + '\n';
  }
  return out;
}

/**
 * Pack a raw-byte content string into bytes. A PDF content stream is a BYTE string — every char
 * here is built via `String.fromCharCode(byte)`, so each code point must be 0–255. A code point
 * >0xFF means a Unicode char leaked into the stream (a builder that forgot to byte-encode); the
 * `& 0xff` mask would then silently corrupt it. Lossless today, but the mask is a latent footgun
 * (#QA-2026-06-23 P3 #9) — so we surface the first offending code point instead of truncating in
 * silence. (One pass, no extra cost — the check rides the existing copy loop.)
 */
export function stringToContentBytes(content: string): Uint8Array {
  const bytes = new Uint8Array(content.length);
  let high = -1;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    if (c > 0xff && high < 0) high = c;
    bytes[i] = c & 0xff;
  }
  if (high >= 0) {
    // eslint-disable-next-line no-console -- surface latent content-stream corruption (no reporter here)
    console.warn(`[contentStreamEditor] content stream contained code point U+${high.toString(16).toUpperCase().padStart(4, '0')} (>0xFF) — truncated to a byte; the stream must be a raw byte string`);
  }
  return bytes;
}

/** Replace the page's Contents with a single new uncompressed stream. */
function setPageContent(doc: PDFDocument, pageIndex: number, content: string): void {
  const page = doc.getPage(pageIndex);
  const bytes = stringToContentBytes(content);
  const stream = doc.context.stream(bytes);
  const ref = doc.context.register(stream);
  page.node.set(PDFName.of('Contents'), ref);
}

/**
 * Replace a Form XObject's content stream with new uncompressed content.
 * Preserves the XObject's /BBox, /Resources, /Matrix, and other metadata.
 * Returns whether the stream was written: every caller reports this as the edit's outcome, so a write that fails
 * sends the editor to its overlay fallback instead of recording an edit the file never received (TEST-2).
 */
function setFormXObjectContent(
  doc: PDFDocument,
  pageIndex: number,
  xobjName: string,
  content: string,
): boolean {
  try {
    const page = doc.getPage(pageIndex);
    const name = xobjName.replace(/^\//, '');
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const resources = doc.context.lookup((page.node as any).Resources()) as any;
    if (!resources?.get) return false;
    const xobjDictRaw = resources.get(PDFName.of('XObject'));
    if (!xobjDictRaw) return false;
    const xobjDict = doc.context.lookup(xobjDictRaw) as PDFDict;
    if (!xobjDict?.get) return false;
    const streamRef = xobjDict.get(PDFName.of(name));
    if (!streamRef) return false;
    const oldStream = doc.context.lookup(streamRef);
    if (!(oldStream instanceof PDFRawStream)) return false;

    const bytes = stringToContentBytes(content);

    // Build new dict: copy all entries except /Filter, /DecodeParms (now uncompressed), update /Length
    const newDict = PDFDict.fromMapWithContext(new Map(), doc.context);
    for (const [k, v] of oldStream.dict.entries()) {
      const kStr = k.toString();
      if (kStr !== '/Filter' && kStr !== '/DecodeParms') newDict.set(k, v);
    }
    newDict.set(PDFName.of('Length'), doc.context.obj(bytes.length));

    const newStream = PDFRawStream.of(newDict, bytes);
    if (streamRef instanceof PDFRef) {
      doc.context.assign(streamRef, newStream);
    } else {
      const newRef = doc.context.register(newStream);
      xobjDict.set(PDFName.of(name), newRef);
    }
    return true;
  } catch {
    return false; // the caller reports false → overlay fallback, original text untouched
  }
}

/** Blank the string payload of a show op in place (keeps state side-effects like T*). */
function blankShowOp(op: CsOp): void {
  if (op.operator === 'TJ') {
    const arr = op.operands[0];
    if (arr && arr.type === 'array') {
      arr.raw = '[]';
      arr.items = [];
    }
    return;
  }
  // Tj, ', " — the string is the last operand
  const str = op.operands[op.operands.length - 1];
  if (str && (str.type === 'string' || str.type === 'hexstring')) {
    str.raw = '()';
    str.type = 'string';
  }
}

/**
 * Extract a show op's shown-text payload as a comparable string: the
 * concatenation of all its string/hexstring operands (raw, brackets stripped).
 * Used to tell a genuine shadow/outline duplicate (identical payload) apart from
 * a DISTINCT neighbour that merely shares the origin.
 */
function showOpPayload(op: CsOp): string {
  const parts: CsToken[] =
    op.operator === 'TJ'
      ? (op.operands[0]?.items ?? []).filter(t => t.type === 'string' || t.type === 'hexstring')
      : [op.operands[op.operands.length - 1]].filter(
          (t): t is CsToken => !!t && (t.type === 'string' || t.type === 'hexstring')
        );
  return parts.map(t => t.raw.replace(/^[(<]|[)>]$/g, '')).join('');
}

/**
 * Blank the target's duplicates (`isDuplicate`); the target op itself is handled by the caller. `newLength` is the
 * length of the text the edit leaves there (null when it is not known, or when the text is deleted).
 */
function blankAllNearby(found: EditTarget, targetPayload: string, newLength: number | null): void {
  const { ops, textOps, target } = found;
  for (const t of textOps) {
    if (!isDuplicate(ops, t, target, targetPayload)) continue;
    blankShowOp(ops[t.opIndex]);
    if (newLength !== null) holdPlace(ops, t, newLength);
  }
}

/**
 * Whether `t` is a genuine shadow/outline DUPLICATE of the target: within SHADOW_RADIUS of its origin AND sharing its
 * font key, font size and shown-text payload. Proximity alone is NOT enough — a distinct neighbour word sharing the
 * origin must survive (BUG A4).
 */
function isDuplicate(ops: CsOp[], t: TextOpInfo, target: TextOpInfo, targetPayload: string): boolean {
  return t.opIndex !== target.opIndex && !t.unplaced &&
    Math.hypot(t.origin.x - target.origin.x, t.origin.y - target.origin.y) <= SHADOW_RADIUS &&
    t.fontKey === target.fontKey && Math.abs(t.fontSize - target.fontSize) <= 0.01 &&
    showOpPayload(ops[t.opIndex]) === targetPayload;
}

/**
 * The show ops that follow the one at `from` with no positioning operator between: they move when it changes length.
 * An emptied one counts, because it marks where on the line the text it lost is now drawn (see `redrawsOf`).
 */
function restOfLine(ops: CsOp[], from: number): number[] {
  const out: number[] = [];
  for (let i = from + 1; i < ops.length; i++) {
    const { operator } = ops[i];
    if (operator === 'ET' || POSITIONING_OPS.has(operator)) break;
    if (SHOW_OPS.has(operator)) out.push(i);
  }
  return out;
}

/**
 * After a show op was blanked because its text is now drawn elsewhere: keep the shows that follow it on the line where
 * the new text ends, with a TJ that draws nothing and moves by `length` (stream user space). Nothing is added when no
 * show follows, so the usual `() Tj` stays as it was.
 */
function holdPlace(ops: CsOp[], info: TextOpInfo, length: number): void {
  const m = info.textMatrix;
  const unit = (info.baseFontSize ?? 0) * ((info.hScale ?? 100) / 100) * (m ? Math.hypot(m[0], m[1]) : 1);
  if (!unit || restOfLine(ops, info.opIndex).length === 0) return;
  ops[info.opIndex].after = `[${fmtNum((-length * 1000) / unit)}] TJ`;
}

/** The name, before its number, of the fonts a redraw is written in. */
const REDRAW_FONT = 'GSEdit';

/** Whether an op draws text a former edit redrew at the end of the stream (`buildPath3Redraw`), told by its font's name. */
const isRedraw = (t: TextOpInfo): boolean => t.fontKey.startsWith(`/${REDRAW_FONT}`);

/** Whether `t` is an emptied op at the place of `of`, whose text was redrawn there. A redraw is written to three decimals. */
function isPlaceOf(ops: CsOp[], t: TextOpInfo, of: TextOpInfo): boolean {
  return t.opIndex !== of.opIndex && !t.unplaced && showOpPayload(ops[t.opIndex]) === '' && Math.hypot(t.origin.x - of.origin.x, t.origin.y - of.origin.y) <= 0.05;
}

/**
 * The target's text gets a new length (0 when it is deleted; both in the stream's user space): keep the rest of its line
 * right after it. The shows of the stream that follow it move by themselves, but not the two things a former redraw
 * left. A target that is a redraw stands outside its line, where a TJ of one number holds its place: that one takes the
 * new length. And a run further along that was redrawn is drawn at a point of its own: that point moves as the line does.
 */
function moveRestOfLine({ ops, textOps, target }: EditTarget, newLength: number): void {
  const places = isRedraw(target)
    ? textOps.filter(t => isPlaceOf(ops, t, target) && !restOfLine(ops, t.opIndex).includes(target.opIndex))
    : [];
  const [a, b] = target.textMatrix ?? [1, 0];
  const by = (newLength - (target.length ?? newLength)) / (Math.hypot(a, b) || 1);
  const after = new Set([target, ...places].flatMap(t => restOfLine(ops, t.opIndex)));
  const emptied = textOps.filter(t => after.has(t.opIndex) && showOpPayload(ops[t.opIndex]) === '');
  for (const r of textOps) {
    if (r.opIndex === target.opIndex || !isRedraw(r) || showOpPayload(ops[r.opIndex]) === '' || !emptied.some(t => isPlaceOf(ops, t, r))) continue;
    let i = r.opIndex;
    while (i > 0 && ops[i].operator !== 'Tm' && ops[i].operator !== 'BT') i--;
    const { operator, operands: [, , , , x, y] } = ops[i];
    // The matrix is the place itself unless something scales it, which nothing does to a block the engine wrote.
    if (operator !== 'Tm' || !(Math.hypot((x?.value ?? NaN) - r.origin.x, (y?.value ?? NaN) - r.origin.y) <= 0.05)) continue;
    x.raw = fmtNum(r.origin.x + a * by);
    y.raw = fmtNum(r.origin.y + b * by);
  }
  for (const t of places) {
    const op = ops[t.opIndex];
    const items = op.operator === 'TJ' ? op.operands[0]?.items : undefined;
    if (items?.length !== 1 || items[0].type !== 'number') continue;
    holdPlace(ops, t, newLength);
    op.operands[0].raw = '[]';
  }
}

// ── Public edit API ────────────────────────────────────────────────────────────

interface EditTarget {
  ops: CsOp[];
  target: TextOpInfo;
  textOps: TextOpInfo[];
  /** Set when the target lives inside a Form XObject rather than the page stream. */
  xObjectName?: string;
  /** The ORIGINAL decoded stream the ops were parsed from (F3 byte-splice source). */
  source: string;
  /** serializeOp(op) for each op, captured BEFORE any mutation — the diff baseline. */
  origSerialized: string[];
  /** The transform from the stream's user space to the page's: a form's placement, identity for the page stream. */
  toPage: Matrix;
  /** For a target in a form: the page stream that draws it, and the index of its `Do` there. */
  host?: Pick<EditTarget, 'ops' | 'source' | 'origSerialized'> & { doIndex: number };
  /** The widths of this stream's fonts, to measure the target again once its string changed. */
  advanceOf?: AdvanceReader;
}

/** The length of the target as its op reads now, in the stream's user space; null when its widths are unknown. */
function currentLength({ ops, target, advanceOf }: EditTarget, fontSize = target.baseFontSize ?? 0): number | null {
  const m = target.textMatrix;
  const tx = advanceOf?.(ops[target.opIndex], {
    fontKey: target.fontKey, fontSize,
    charSpacing: target.charSpacing ?? 0, wordSpacing: target.wordSpacing ?? 0, hScale: target.hScale ?? 100,
  }) ?? null;
  return tx === null ? null : tx * (m ? Math.hypot(m[0], m[1]) : 1);
}

/** The target with the stretch of baseline it covers on the page, when its length is known. */
function withSpan(t: TextOpInfo, toPage: Matrix): TextOpInfo {
  if (t.length === undefined) return t;
  const [a, b] = t.textMatrix ?? [1, 0];
  const k = t.length / (Math.hypot(a, b) || 1);
  return { ...t, span: {
    from: applyMatrixToPoint(toPage, t.origin.x, t.origin.y),
    to: applyMatrixToPoint(toPage, t.origin.x + a * k, t.origin.y + b * k),
  } };
}

/**
 * Compute the new content stream for a write-back. Hybrid byte-splice (F3):
 *  - exactly ONE op changed (vs the pre-mutation snapshot) with a valid byte span →
 *    splice that op's bytes in the ORIGINAL source, keep every other byte verbatim;
 *  - ZERO ops changed but an appended tail (addDecorationAt) → keep source verbatim;
 *  - otherwise → today's full re-serialize (`serializeOps`), zero regression.
 * `appendedTail` (the Path-3 redraw / decoration block) is always concatenated last, and is written in the page's own
 * frame: a stream that ends with state still on (Chrome leaves its page-wide `cm` open) is closed first, see
 * {@link isolateLeftoverState}.
 * Preserves inline images and any byte the tokenizer mis-models, for the common edit.
 */
export function buildStreamContent(found: Pick<EditTarget, 'ops' | 'source' | 'origSerialized'>, appendedTail = ''): string {
  const { ops, source, origSerialized } = found;
  const [open, close] = appendedTail ? isolateLeftoverState(ops) : ['', ''];
  const tail = close + appendedTail;
  const changed: number[] = [];
  for (let k = 0; k < ops.length; k++) {
    if (serializeOp(ops[k]) !== origSerialized[k]) changed.push(k);
  }
  if (changed.length === 1) {
    const op = ops[changed[0]];
    if (
      typeof op.byteStart === 'number' && typeof op.byteEnd === 'number' &&
      op.byteStart >= 0 && op.byteEnd <= source.length && op.byteStart <= op.byteEnd
    ) {
      return open + source.slice(0, op.byteStart) + serializeOp(op) + source.slice(op.byteEnd) + tail;
    }
  }
  if (changed.length === 0 && appendedTail) return open + source + tail;
  return open + serializeOps(ops) + tail;
}

/**
 * The `q` and `Q`s to put around a stream so that what is appended after it starts from a clean state, or two empty
 * strings when the stream already ends clean (the ordinary case: its bytes stay as they are). Without them the appended
 * block is transformed a second time by a leftover `cm`, cut by a leftover clip, or spaced by a leftover `Tc`. A fill
 * colour, font or leading left on does not count: every appended block sets its own. A `Q` that closes nothing draws
 * nothing today, but inside the new `q` it would close that one, so it is emptied (`ops` is changed).
 */
function isolateLeftoverState(ops: CsOp[]): [string, string] {
  const { state: s, openQ, strayQ } = walkTextOps(ops).end;
  const leftover = openQ > 0 || s.clipped || s.ctm.some((v, i) => Math.abs(v - IDENTITY[i]) > 1e-6) ||
    s.charSpacing !== 0 || s.wordSpacing !== 0 || s.textRise !== 0 || s.hScale !== 100 || s.renderMode !== 0 ||
    (s.lineWidth ?? 1) !== 1 || s.dashPattern !== undefined || !!s.lineCap || !!s.lineJoin || s.extGStateName !== undefined;
  if (!leftover) return ['', ''];
  for (const i of strayQ) ops[i].operator = '';
  return ['q\n', '\nQ'.repeat(openQ + 1)];
}

/**
 * Write modified ops, then `appendedTail`, back to either the page stream or an XObject stream; false when the form
 * write failed. The page stream around an edited form is written only when it changed too.
 */
function writeBack(doc: PDFDocument, pageIndex: number, found: EditTarget, appendedTail = ''): boolean {
  const content = buildStreamContent(found, appendedTail);
  if (!found.xObjectName) {
    setPageContent(doc, pageIndex, content);
    return true;
  }
  if (!setFormXObjectContent(doc, pageIndex, found.xObjectName, content)) return false;
  const { host } = found;
  if (host?.ops.some((op, i) => serializeOp(op) !== host.origSerialized[i])) setPageContent(doc, pageIndex, buildStreamContent(host));
  return true;
}

/** The entries of a marked-content property list, or of a structure element, that repeat in clear the text it encloses. */
const REPLACEMENT_TEXT_KEYS = new Set(['/ActualText', '/Alt', '/E']);
const isReplacementTextKey = (raw: string): boolean =>
  REPLACEMENT_TEXT_KEYS.has(raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));

/**
 * Drop /ActualText, /Alt and /E from every marked-content list around text the edit changed, and from the elements of
 * the structure tree that hold it. A reader copies and reads aloud that entry in place of the glyphs, so deleted text
 * stayed in the file and replaced text still read as before. The rest (the /MCID that ties the two, /Lang …) stays.
 * Call it once the ops are final.
 */
function dropReplacementText(doc: PDFDocument, pageIndex: number, found: EditTarget): void {
  const { ops, origSerialized, textOps, host, xObjectName } = found;
  const changed = textOps.filter(t => serializeOp(ops[t.opIndex]) !== origSerialized[t.opIndex]).map(t => t.opIndex);
  dropAround(ops, changed, xObjectName);
  if (host) dropAround(host.ops, [host.doIndex]);

  function dropAround(stream: CsOp[], indices: number[], form?: string): void {
    const around = new Set<CsOp>();
    const open: CsOp[] = [];
    stream.forEach((op, i) => {
      if (op.operator === 'BDC' || op.operator === 'BMC') open.push(op);
      else if (op.operator === 'EMC') open.pop();
      if (indices.includes(i)) for (const mark of open) around.add(mark);
    });
    const mcids: number[] = [];
    for (const { operands: [, props] } of around) {
      if (props?.type === 'dict') {
        const tokens = tokenizeContentStream(props.raw.slice(2, -2));
        const kept: string[] = [];
        for (let i = 0; i < tokens.length; i += 2) {
          if (tokens[i].raw === '/MCID') mcids.push(tokens[i + 1]?.value ?? -1);
          if (!isReplacementTextKey(tokens[i].raw)) kept.push(...tokens.slice(i, i + 2).map(t => t.raw));
        }
        if (kept.length < tokens.length) props.raw = `<<${kept.join(' ')}>>`;
      } else if (props?.type === 'name') {
        const lists = getStreamResources(doc, pageIndex, form)?.lookup(PDFName.of('Properties'));
        const list = lists instanceof PDFDict ? lists.lookup(PDFName.of(props.raw.slice(1))) : undefined;
        if (!(list instanceof PDFDict)) continue;
        const mcid = list.lookup(PDFName.of('MCID'));
        if (mcid instanceof PDFNumber) mcids.push(mcid.asNumber());
        deleteReplacementText(list);
      }
    }
    const content = form ? getFormStream(doc, pageIndex, form)?.dict : doc.getPage(pageIndex).node;
    if (content) for (const element of structureElements(doc, content, mcids)) deleteReplacementText(element);
  }
}

function deleteReplacementText(dict: PDFDict): void {
  for (const key of dict.keys()) if (isReplacementTextKey(key.asString())) dict.delete(key);
}

/**
 * The structure elements that hold the marked content `mcids` of a page, or of a form (`content` is the dictionary with
 * the /StructParents), found through the /ParentTree, and every element above them: its text is part of theirs.
 */
function structureElements(doc: PDFDocument, content: PDFDict, mcids: number[]): Set<PDFDict> {
  const out = new Set<PDFDict>();
  const root = doc.catalog.lookup(PDFName.of('StructTreeRoot'));
  const key = content.lookup(PDFName.of('StructParents'));
  if (mcids.length === 0 || !(root instanceof PDFDict) || !(key instanceof PDFNumber)) return out;
  const parents = numberTreeEntry(root.lookup(PDFName.of('ParentTree')), key.asNumber());
  if (!(parents instanceof PDFArray)) return out;
  for (const mcid of mcids) {
    let element = Number.isInteger(mcid) && mcid >= 0 && mcid < parents.size() ? parents.lookup(mcid) : undefined;
    while (element instanceof PDFDict && element !== root && !out.has(element)) {
      out.add(element);
      element = element.lookup(PDFName.of('P'));
    }
  }
  return out;
}

/** The value a number tree (PDF 32000 §7.9.7) holds for `key`. */
function numberTreeEntry(tree: PDFObject | undefined, key: number): PDFObject | undefined {
  const nodes = new Set([tree]); // a set: a tree that names a node twice, or itself, is read once
  for (const node of nodes) {
    if (!(node instanceof PDFDict)) continue;
    const nums = node.lookup(PDFName.of('Nums'));
    for (let i = 0; nums instanceof PDFArray && i + 1 < nums.size(); i += 2) {
      const n = nums.lookup(i);
      if (n instanceof PDFNumber && n.asNumber() === key) return nums.lookup(i + 1);
    }
    const kids = node.lookup(PDFName.of('Kids'));
    for (let i = 0; kids instanceof PDFArray && i < kids.size(); i++) nodes.add(kids.lookup(i));
  }
  return undefined;
}

/** The resources a page's stream, or a form's, resolves its names in. A form without its own uses the page's. */
function getStreamResources(doc: PDFDocument, pageIndex: number, xObjectName?: string): PDFDict | undefined {
  const own = xObjectName ? getFormStream(doc, pageIndex, xObjectName)?.dict.lookup(PDFName.of('Resources')) : undefined;
  return own instanceof PDFDict ? own : doc.getPage(pageIndex).node.Resources();
}

/** The form XObject a page's resources name. */
function getFormStream(doc: PDFDocument, pageIndex: number, xObjectName: string): PDFRawStream | undefined {
  const forms = doc.getPage(pageIndex).node.Resources()?.lookup(PDFName.of('XObject'));
  const form = forms instanceof PDFDict ? forms.lookup(PDFName.of(xObjectName)) : undefined;
  return form instanceof PDFRawStream ? form : undefined;
}

/** How far a text op is from a point on the page. */
type TextDistance = (t: TextOpInfo, toPage: Matrix, point: { x: number; y: number }) => number;

const distanceToOrigin: TextDistance = (t, toPage, point) => {
  const o = applyMatrixToPoint(toPage, t.origin.x, t.origin.y);
  return Math.hypot(o.x - point.x, o.y - point.y);
};

/** The distance to the stretch of baseline the op covers; out of reach when its end is unknown. */
const distanceToBaseline: TextDistance = (t, toPage, point) => {
  const { span } = withSpan(t, toPage);
  if (!span) return Infinity;
  const [dx, dy] = [span.to.x - span.from.x, span.to.y - span.from.y];
  const [px, py] = [point.x - span.from.x, point.y - span.from.y];
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return Infinity;
  const along = (px * dx + py * dy) / length;
  return Math.hypot(Math.max(-along, 0, along - length), (px * dy - py * dx) / length);
};

function findTarget(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  tolerance: number,
  distance: TextDistance = distanceToOrigin
): EditTarget | null {
  const pageContent = getPageContent(doc, pageIndex);
  if (!pageContent) return null;
  const pageOps = groupOps(tokenizeContentStream(pageContent));
  const advanceOf = fontAdvances(doc, pageIndex);
  const directTextOps = walkTextOps(pageOps, advanceOf).found;

  let best: TextOpInfo | null = null;
  let bestDist = Infinity;
  for (const t of directTextOps) {
    // Skip blanked/empty show ops. Path 3 (standard-font redraw) blanks the
    // original op in place — `()Tj` / `[]TJ` — and appends a live redraw at the
    // end of the stream. Both sit at the same origin, so a later edit would tie
    // on distance and the ghost (lower opIndex) would win, leaving the live
    // redraw untouched while the new text overlays it (the "second edit resets /
    // text on top of each other" bug). An empty op shows nothing, so it is never
    // a legitimate edit target regardless.
    if (t.unplaced || showOpPayload(pageOps[t.opIndex]).trim() === '') continue;
    const dist = distance(t, IDENTITY, point);
    if (dist <= tolerance && dist < bestDist) { bestDist = dist; best = t; }
  }
  if (best) {
    return {
      ops: pageOps, target: withSpan(best, IDENTITY), textOps: directTextOps,
      source: pageContent, origSerialized: pageOps.map(serializeOp), advanceOf, toPage: IDENTITY,
    };
  }

  // Fall back: search Form XObjects referenced by Do operators in the page stream. A form's text reaches the page
  // through its /Matrix and then the page CTM at the `Do` (limits row 48 — the CTM used to be left out, so a form
  // placed with `cm` hit-tested at its unplaced position). An edit writes the form's ONE stream, so a form drawn
  // more than once, or named by another page, is not a target: editing it would change text the user did not click.
  interface XCandidate { dist: number; target: TextOpInfo; ops: CsOp[]; textOps: TextOpInfo[]; xObjectName: string; source: string; advanceOf: AdvanceReader; doIndex: number; toPage: Matrix }
  let bestX: XCandidate | null = null;
  const placements = formPlacements(pageOps);
  // Count placements by the STREAM drawn, not the name: two names for one stream are two placements.
  const keys = placements.map(pl => formStreamKey(doc, pageIndex, pl.name));
  for (const [i, { name: raw, ctm, opIndex: doIndex }] of placements.entries()) {
    if (keys.filter(k => k === keys[i]).length > 1) continue;
    if (formDrawnByAnotherPage(doc, pageIndex, raw)) continue;
    const xContent = getFormXObjectContent(doc, pageIndex, raw);
    if (!xContent) continue;
    const xOps = groupOps(tokenizeContentStream(xContent));
    const xAdvanceOf = fontAdvances(doc, pageIndex, raw);
    const xTextOps = walkTextOps(xOps, xAdvanceOf).found;
    const toPage = multiplyMatrix(getFormXObjectMatrix(doc, pageIndex, raw), ctm);
    for (const t of xTextOps) {
      if (t.unplaced || showOpPayload(xOps[t.opIndex]).trim() === '') continue; // skip blanked ghosts
      const dist = distance(t, toPage, point);
      if (dist <= tolerance && dist < (bestX?.dist ?? Infinity)) {
        // Flag the target as XObject-sourced so callers (textEditHandler) can
        // treat it as not-truly-editable and fall back to an overlay (A1).
        const xObjectName = raw.replace(/^\//, '');
        bestX = { dist, target: { ...withSpan(t, toPage), inXObject: true, xObjectName }, ops: xOps, textOps: xTextOps, xObjectName, source: xContent, advanceOf: xAdvanceOf, doIndex, toPage };
      }
    }
  }
  if (bestX) {
    return {
      ops: bestX.ops, target: bestX.target, textOps: bestX.textOps,
      xObjectName: bestX.xObjectName, source: bestX.source,
      origSerialized: bestX.ops.map(serializeOp), advanceOf: bestX.advanceOf, toPage: bestX.toPage,
      host: { ops: pageOps, source: pageContent, origSerialized: pageOps.map(serializeOp), doIndex: bestX.doIndex },
    };
  }

  return null;
}

/**
 * Locate the text-show op nearest to `point` without modifying anything.
 * Lets callers test whether a true edit is possible before offering it.
 */
export function findTextOpAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  tolerance = 5
): TextOpInfo | null {
  return findTarget(doc, pageIndex, point, tolerance)?.target ?? null;
}

/**
 * Locate the text-show op whose baseline runs under `point`, at most `tolerance` away from it: the op that draws what
 * was clicked, wherever its own origin is. Its `span.from` is the point the other calls of this API take.
 */
export function findTextOpUnder(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  tolerance: number
): TextOpInfo | null {
  return findTarget(doc, pageIndex, point, tolerance, distanceToBaseline)?.target ?? null;
}

/**
 * The logical text a show op draws, read with the codec the edit writes back with, so the text the editor shows never
 * differs from the text `replaceTextAt` replaces. A TJ number wide enough to be a word gap reads as a space. '' when
 * the font cannot be read (`codec` null: a subset, CID or embedded font without a ToUnicode or a readable /Encoding,
 * whose bytes are glyph codes, not characters), or when `strict` and one code has no text.
 */
function decodeShowOpText(op: CsOp, codec: ReadCodec | null): string {
  if (!codec) return '';
  const last = op.operands[op.operands.length - 1];
  const items = op.operator === 'TJ' ? last?.items ?? [] : last ? [last] : [];
  return shownPieces(items, codec, op.operator === 'TJ', codec.strict)?.map(p => p.text).join('') ?? '';
}

/** How a show op is read. `strict`: a code without text makes the whole run unreadable. */
type ReadCodec = Pick<TextCodec, 'size' | 'read'> & { strict: boolean };

/** The codec of a page's (or form's) font: its ToUnicode or readable /Encoding, else its plain base encoding. */
function readCodec(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): ReadCodec | null {
  const map = getPageFontCodeMap(doc, pageIndex, fontKey, xObjectName);
  // A map read from the /Encoding (limits row 39) has no entry for a code it cannot name: reading the run without it
  // would pre-fill text the op does not show, and the edit would write the rest back without it.
  if (map) return { size: map.bytesPerCode, read: code => map.forward.get(code), strict: map.fromEncoding };
  if (isByteSwapUnsafeFont(doc, pageIndex, fontKey, xObjectName)) return null;
  return { ...plainCodec(doc, pageIndex, fontKey, xObjectName), strict: false };
}

/** The codec of a font whose bytes are the characters of its base encoding (Path 1). A character's first code is written. */
function plainCodec(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): TextCodec {
  const names = plainEncodingNames(doc, getPageFontEntry(doc, pageIndex, fontKey, xObjectName));
  const text = names.map(n => (n ? glyphNameToUnicode(n) ?? undefined : undefined));
  const codes = new Map<string, number>();
  text.forEach((t, code) => { if (t !== undefined && !codes.has(t)) codes.set(t, code); });
  return { size: 1, hex: false, read: code => text[code], write: ch => codes.get(ch) };
}

/** The bytes of a string token, literal or hex (an odd last hex digit is read with a 0 after it); none for any other token. */
function tokenBytes(tok: CsToken | undefined): number[] {
  if (tok?.type === 'string') return Array.from(decodeLiteralString(tok.raw), c => c.charCodeAt(0) & 0xff);
  if (tok?.type !== 'hexstring') return [];
  const clean = tok.raw.replace(/^</, '').replace(/>$/, '').replace(/\s+/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2).padEnd(2, '0'), 16));
  return bytes;
}

/** The codes a show op draws, literal and hex operands alike, `size` bytes each (one for a simple font — limits row 39). */
function showOpCodes(op: CsOp, size: 1 | 2 = 1): number[] {
  const toks = op.operator === 'TJ' ? (op.operands[0]?.items ?? []) : [op.operands[op.operands.length - 1]];
  return toks.flatMap(tok => {
    const bytes = tokenBytes(tok);
    if (size === 1) return bytes;
    const codes: number[] = [];
    for (let i = 0; i + 2 <= bytes.length; i += 2) codes.push((bytes[i] << 8) | bytes[i + 1]);
    return codes;
  });
}

/**
 * Decode the editable text of the show op nearest to `point`, for prefilling the
 * inline true-edit editor (G8). The prefill MUST equal what `replaceTextAt` will
 * later replace at the same origin: pdf.js splits a `Tj`/`TJ` word into one item
 * PER GLYPH, so `best.str` is often a single character while the matched op holds
 * the whole word — prefilling `best.str` then in-place-editing the whole op
 * corrupts the word down to that one glyph. Returning the matched op's OWN text
 * keeps prefill == replacement, so a single-`Tj` word shows and edits whole.
 *
 * Returns null when:
 *   - no show op lies within `tolerance` (off-text click);
 *   - the target lives inside a Form XObject (`inXObject`) — not editable in place,
 *     the caller falls back to an overlay; or
 *   - decoding is impossible / yields empty (e.g. a hex op with no ToUnicode) — the
 *     caller then keeps the clicked item's own string, which is always safe.
 *
 * Ceiling: this returns the SINGLE matched op's text. A word drawn across MULTIPLE
 * separate show ops is a structural limit — only the matched op is edited in place;
 * the whole-word path is the G7 clustered overlay.
 */
/**
 * A3a — true when an edit at this target could ONLY proceed via Path 3 (standard-font
 * redraw): the font is not Path-1-safe (byte-swap-unsafe) AND has no Path-2 code map to reuse
 * (its ToUnicode, or for a simple font without one, its /Encoding — limits row 39). Used to gate XObject editing: a Path-1/2-safe XObject target edits
 * in place, a Path-3-only one overlays (Path-3-in-XObject is refused until A3b).
 * `xObjectName` routes the font introspection into the XObject's own resources.
 */
export function isPath3OnlyTarget(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): boolean {
  const byteSwapUnsafe = isByteSwapUnsafeFont(doc, pageIndex, fontKey, xObjectName);
  const hasCodeMap = !!getPageFontCodeMap(doc, pageIndex, fontKey, xObjectName);
  return byteSwapUnsafe && !hasCodeMap;
}

export function getEditableTextAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  tolerance = 5,
): string | null {
  const found = findTarget(doc, pageIndex, point, tolerance);
  if (!found) return null;
  // A3a: an XObject target IS editable in place when the edit is Path-1/2-safe (a
  // byte==ASCII standard font → Path 1, or a ToUnicode subset → Path 2; both write
  // the XObject stream via writeBack→setFormXObjectContent). Only a Path-3-only
  // XObject font refuses here — Path-3-in-XObject is not yet supported (→ overlay).
  if ((found.xObjectName || found.target.inXObject) &&
      isPath3OnlyTarget(doc, pageIndex, found.target.fontKey, found.xObjectName)) {
    return null;
  }

  const op = found.ops[found.target.opIndex];
  if (!op) return null;

  const text = decodeShowOpText(op, readCodec(doc, pageIndex, found.target.fontKey, found.xObjectName));
  return text.length > 0 ? text : null;
}

/**
 * Truly delete the text op nearest to `point` (PDF coords, baseline origin).
 * Also blanks shadow ops within SHADOW_RADIUS of the target to remove outline effects.
 * Returns false when no show op lies within `tolerance`.
 */
export function deleteTextAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  tolerance = 5,
  opts?: { adjustDecorations?: boolean }
): boolean {
  const found = findTarget(doc, pageIndex, point, tolerance);
  if (!found) return false;

  const delPayload = showOpPayload(found.ops[found.target.opIndex]);
  blankShowOp(found.ops[found.target.opIndex]);
  blankAllNearby(found, delPayload, null);
  moveRestOfLine(found, 0);
  // Remove the orphaned underline/strike rule, if exactly one belongs to this text
  // (matched by its own width — no font metrics needed since we only neutralise it).
  if (opts?.adjustDecorations) removeDecorationForText(found.ops, found.target);
  dropReplacementText(doc, pageIndex, found);
  return writeBack(doc, pageIndex, found);
}

/**
 * Neutralise (set its fill painter to the no-op `n`) the SINGLE decoration rule that
 * sits under `target`'s baseline, so deleting underlined text doesn't leave a floating
 * rule. Matches each rule using its OWN width as the run extent — exact metrics are
 * unnecessary for removal. Ambiguous (≠1 candidate) → leaves the page unchanged.
 */
function removeDecorationForText(ops: CsOp[], target: TextOpInfo): void {
  const rules = locateDecorationRects(ops);
  const hits = rules.filter(r =>
    // NOTE: passing the rule's OWN width as the run extent makes classifyRuleAsUnderline's
    // overlap test pass trivially, so it would match ANY thin baseline-crossing rule —
    // including a full-width table border / band edge — and neutralise its paint on delete
    // (#bg-fill F1/F2, delete path). We have no text width here, but a genuine underline is
    // ANCHORED at the text's left edge, whereas a page-spanning separator/band starts far
    // left of the text. Require left-edge proximity so we only ever remove THIS text's rule.
    Math.abs(r.x - target.origin.x) <= 0.5 * target.fontSize &&
    classifyRuleAsUnderline(r, { x: target.origin.x, y: target.origin.y, width: r.width, size: target.fontSize })
  );
  if (hits.length !== 1) return;
  const painter = ops[hits[0].painterOpIndex];
  if (painter) {
    painter.operator = 'n';
    painter.operands = [];
  }
}

// ── Phase B: ToUnicode CMap parsing ───────────────────────────────────────────

/** Convert a hex string (without angle brackets) to its integer value. */
function hexToInt(hex: string): number {
  return parseInt(hex, 16);
}

/**
 * Decode a ToUnicode CMap destination hex value into a Unicode string.
 *
 * Per the PDF spec (9.10.3), a bfchar/bfrange dst value is a string of UTF-16BE
 * code units — i.e. 4 hex digits per 16-bit unit, with high+low surrogate pairs
 * combining into a single non-BMP code point. The previous parity heuristic
 * (guess 4 vs 2 from length) mis-decoded ligature and non-BMP values (BUG A3);
 * this decodes strictly as UTF-16BE.
 *
 * A lone/unpaired surrogate (malformed CMap) is skipped rather than emitted as a
 * broken code unit, so the result is always a valid string and never throws.
 */
function cmapHexToUnicodeStr(hex: string): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  let out = '';
  for (let i = 0; i + 4 <= clean.length; i += 4) {
    const unit = parseInt(clean.slice(i, i + 4), 16);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      // High surrogate — needs a following low surrogate to form a code point.
      const lo = i + 8 <= clean.length ? parseInt(clean.slice(i + 4, i + 8), 16) : NaN;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const cp = 0x10000 + ((unit - 0xd800) << 10) + (lo - 0xdc00);
        out += String.fromCodePoint(cp);
        i += 4; // consumed the low surrogate too
      }
      // else: lone high surrogate → skip (malformed)
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      // Lone low surrogate → skip (malformed)
    } else {
      out += String.fromCodePoint(unit);
    }
  }
  return out;
}

/**
 * Parse a ToUnicode CMap text into a Map of charCode → Unicode string.
 * Handles beginbfchar/endbfchar and beginbfrange/endbfrange sections.
 */
// Upper bound on entries from one ToUnicode CMap (M0 #2 — file-open DoS/OOM guard).
// Legitimate ToUnicode maps use 1- or 2-byte char codes → at most 65536 distinct
// codes. A crafted CMap can declare a sequential bfrange spanning billions of code
// points; without this bound the parser would allocate billions of Map entries
// (OOM) or throw a RangeError on an out-of-Unicode-range destination.
const MAX_CMAP_ENTRIES = 0x10000;
const MAX_CODE_POINT = 0x10ffff;

export function parseToUnicodeCMap(cmap: string): Map<number, string> {
  const result = new Map<number, string>();

  for (const section of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of section[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      if (result.size >= MAX_CMAP_ENTRIES) break;
      result.set(hexToInt(m[1]), cmapHexToUnicodeStr(m[2]));
    }
  }

  for (const section of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = section[1];
    // Array ranges: <from> <to> [<d1> <d2> ...] — already bounded by items.length.
    const processed = body.replace(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([^\]]*)\]/g,
      (_, from, to, dsts) => {
        const f = hexToInt(from), t = hexToInt(to);
        const items = [...dsts.matchAll(/<([0-9A-Fa-f]+)>/g)];
        for (let i = 0; i <= t - f && i < items.length; i++) {
          if (result.size >= MAX_CMAP_ENTRIES) break;
          result.set(f + i, cmapHexToUnicodeStr(items[i][1]));
        }
        return '';
      }
    );
    // Sequential ranges: <from> <to> <startDst>
    for (const m of processed.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = hexToInt(m[1]), to = hexToInt(m[2]), start = hexToInt(m[3]);
      const span = to - from;
      if (!Number.isFinite(span) || span < 0) continue; // inverted / NaN range — ignore
      // Clamp the span to the remaining entry budget.
      const limit = Math.min(span, MAX_CMAP_ENTRIES - result.size - 1);
      for (let i = 0; i <= limit; i++) {
        const cp = start + i;
        if (cp > MAX_CODE_POINT) break; // destination left the Unicode range — stop
        if (!result.has(from + i)) {
          result.set(from + i, String.fromCodePoint(cp));
        }
      }
    }
  }

  return result;
}

/**
 * Detect whether a ToUnicode CMap uses 1-byte or 2-byte char codes.
 * Returns 1 when the codespace range uses single-byte codes (e.g. <20> <FF>),
 * 2 otherwise (the common case for CID/TrueType fonts).
 */
export function detectCMapBytesPerCode(cmap: string): 1 | 2 {
  const m = cmap.match(/begincodespacerange\s*<([0-9A-Fa-f]+)>/);
  return m && m[1].length <= 2 ? 1 : 2;
}

/**
 * Encode `text` as a PDF hex string using the reverse unicode→charCode map.
 * Returns null if any character is missing from the map or text is empty.
 */
export function encodeWithSubset(
  text: string,
  reverseMap: Map<string, number>,
  bytesPerCode: 1 | 2
): string | null {
  if (!text) return null;
  let hex = '<';
  for (const ch of text) {
    const code = reverseMap.get(ch);
    if (code === undefined || code >= 256 ** bytesPerCode) return null;
    hex += code.toString(16).padStart(bytesPerCode * 2, '0').toUpperCase();
  }
  return hex + '>';
}

/**
 * Replace the string operand(s) of a show op with a new hex payload.
 * Returns true on success; false when the op carries no string operand.
 *
 * Limits row 38: a LITERAL operand is rewritten too — a hex token is a legal replacement for a literal one, and an
 * embedded simple font written as literals (pdfTeX's shape) otherwise went to the Path-3 base-14 redraw. Every
 * rewritten segment becomes a hexstring token (its `type` as well as its `raw`, so a later read decodes it as hex),
 * and a literal segment's length is measured in BYTES (escapes decoded), the unit a hex segment is measured in.
 *
 * A multi-segment TJ array (`[<h1> -50 <h2> …] TJ`) is rewritten by `rewriteShown`: every segment that changed is
 * written again, so no stale glyph is left (BUG A2), and the kerning numbers stay. It works on bytes here, with no
 * word gaps; Path 2 calls `rewriteShown` itself, with the font's own codec.
 */
export function replaceShowOpHex(op: CsOp, newHex: string): boolean {
  if (op.operator === 'TJ') {
    const arr = op.operands[0];
    if (!arr || arr.type !== 'array' || !arr.items) return false;
    const hexItems = arr.items.filter(t => t.type === 'hexstring' || t.type === 'string');
    if (hexItems.length === 0) return false;
    // One byte at a time, so a source segment of odd hex length never splits one across two segments.
    const bytes = String.fromCharCode(...tokenBytes({ type: 'hexstring', raw: newHex }));
    const written = rewriteShown(arr.items, bytes, { size: 1, hex: true, read: code => String.fromCharCode(code), write: ch => ch.charCodeAt(0) }, false);
    if (written) setTjItems(arr, written);
    return true;
  }
  const str = op.operands[op.operands.length - 1];
  if (!str || (str.type !== 'hexstring' && str.type !== 'string')) return false;
  str.raw = newHex;
  str.type = 'hexstring';
  return true;
}

// ── Phase B: font matching ─────────────────────────────────────────────────────

/**
 * Select the closest PDF standard font to `baseFontName`/`flags`.
 * Uses PostScript font name substrings and PDF FontDescriptor Flags bits:
 *   bit 0 (0x01) = FixedPitch (monospace)
 *   bit 1 (0x02) = Serif
 *   bit 6 (0x40) = Italic/Oblique
 *   bit 18 (0x40000) = ForceBold
 */
export function matchStandardFont(baseFontName: string, flags: number): StandardFonts {
  const n = baseFontName.toLowerCase();
  const isBold = n.includes('bold') || (flags & 0x40000) !== 0;
  const isItalic = n.includes('italic') || n.includes('oblique') || (flags & 0x40) !== 0;
  const isMono = (flags & 0x01) !== 0 || n.includes('mono') || n.includes('courier') || n.includes('typewriter');
  const isSerif = (flags & 0x02) !== 0 || n.includes('times') || n.includes('georgia') ||
    n.includes('garamond') || n.includes('palatino') || n.includes('serif');

  if (isMono) {
    if (isBold && isItalic) return StandardFonts.CourierBoldOblique;
    if (isBold) return StandardFonts.CourierBold;
    if (isItalic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (isSerif) {
    if (isBold && isItalic) return StandardFonts.TimesRomanBoldItalic;
    if (isBold) return StandardFonts.TimesRomanBold;
    if (isItalic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (isBold && isItalic) return StandardFonts.HelveticaBoldOblique;
  if (isBold) return StandardFonts.HelveticaBold;
  if (isItalic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

/**
 * Read the FontDescriptor for a font in a page's resource dict.
 * Returns { flags, name } or null when no descriptor is present.
 */
export function getPageFontDescriptor(
  doc: PDFDocument,
  pageIndex: number,
  fontKey: string,
  xObjectName?: string
): { flags: number; name: string } | null {
  try {
    const name = fontKey.replace(/^\//, '');
    const fontDict = getFontResourceDict(doc, pageIndex, xObjectName);
    if (!fontDict?.get) return null;
    const fontEntryRaw = fontDict.get(PDFName.of(name));
    if (!fontEntryRaw) return null;
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const fontEntry = doc.context.lookup(fontEntryRaw) as any;
    if (!fontEntry?.get) return null;
    const descRaw = fontEntry.get(PDFName.of('FontDescriptor'));
    if (!descRaw) return null;
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const desc = doc.context.lookup(descRaw) as any;
    if (!desc?.get) return null;
    const flags = desc.get(PDFName.of('Flags'))?.value() ?? 0;
    const rawName = desc.get(PDFName.of('FontName'))?.toString() ?? '';
    return { flags, name: rawName.replace(/^\//, '') };
  } catch {
    return null;
  }
}

/**
 * Read the raw ToUnicode CMap text for a font in a page's resource dict.
 * Returns null when no ToUnicode stream is present.
 */
export function getPageFontToUnicode(
  doc: PDFDocument,
  pageIndex: number,
  fontKey: string,
  xObjectName?: string
): string | null {
  try {
    const name = fontKey.replace(/^\//, '');
    const fontDict = getFontResourceDict(doc, pageIndex, xObjectName);
    if (!fontDict?.get) return null;
    const fontEntryRaw = fontDict.get(PDFName.of(name));
    if (!fontEntryRaw) return null;
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const fontEntry = doc.context.lookup(fontEntryRaw) as any;
    if (!fontEntry?.get) return null;
    const tuRaw = fontEntry.get(PDFName.of('ToUnicode'));
    if (!tuRaw) return null;
    const tuStream = doc.context.lookup(tuRaw);
    if (!(tuStream instanceof PDFRawStream)) return null;
    const bytes = decodePDFRawStream(tuStream).decode();
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  } catch {
    return null;
  }
}

/**
 * Truly replace the text op nearest to `point`.
 *
 * Three-path strategy (Phase B):
 *   1. ASCII literal strings → replace in-place (font/size/color preserved).
 *   2. Hex-encoded strings + ToUnicode CMap → encode with subset, replace in-place
 *      (font/size/color preserved; only works when all glyphs exist in the subset).
 *   3. Fallback → blank + redraw using font-matched standard font (serif/sans/mono
 *      + bold/italic detected from FontDescriptor flags and BaseFont name).
 * Shadow ops within SHADOW_RADIUS are always blanked regardless of path.
 */
export interface TextStyle {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  fontFamily?: string;
  color?: { r: number; g: number; b: number };
}

function buildEffectiveFontName(baseName: string, style: TextStyle): string {
  const family = style.fontFamily ?? '';
  const b = style.bold ?? /bold|black|heavy|semibold|demibold/i.test(baseName);
  const i = style.italic ?? /italic|oblique/i.test(baseName);
  const suffix = b && i ? '-BoldItalic' : b ? '-Bold' : i ? '-Italic' : '';
  if (family) return family + suffix;
  return baseName + suffix;
}

function buildEffectiveFlags(baseFlags: number, style: TextStyle): number {
  let f = baseFlags;
  if (style.bold !== undefined) {
    if (style.bold) f |= 0x40000; else f &= ~0x40000;
  }
  if (style.italic !== undefined) {
    if (style.italic) f |= 0x40; else f &= ~0x40;
  }
  return f;
}

/**
 * The `Tf` operand that draws the target at `size` points on the page. `1 Tf` under a `12 0 0 12` matrix is 12-point
 * text, so the wanted size is divided by the scale of the text matrix, the CTM and a form's placement. The sign of the
 * original stays: with a flipped matrix it is what keeps the glyphs upright.
 */
function tfSizeFor({ target, toPage }: EditTarget, size: number): number {
  const [a, b, c, d] = target.textMatrix ?? [1, 0, 0, 1];
  const m = multiplyMatrix([a, b, c, d, 0, 0], toPage);
  const scale = Math.hypot(m[2], m[3]) || 1;
  // Six digits, not `fmtNum`'s three decimals: a large scale makes for a small operand.
  return Number(((size / scale) * (Math.sign(target.baseFontSize ?? 1) || 1)).toPrecision(6));
}

/** The target and the duplicates drawn under it (a shadow, or a second pass that fakes bold). */
function targetAndDuplicates({ ops, textOps, target }: EditTarget): TextOpInfo[] {
  const payload = showOpPayload(ops[target.opIndex]);
  return textOps.filter(t => t.opIndex === target.opIndex || isDuplicate(ops, t, target, payload));
}

/**
 * Change only the font size of the text op nearest `point`, to `newSize` points on the page. The `Tf` in force may set
 * the size of a whole paragraph, so it is left alone: a new one is written right before the show, and the old one again
 * right after it. Returns false when no op is found, or when no `Tf` in this stream set its font.
 */
export function changeSizeAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  newSize: number,
  tolerance = 5
): boolean {
  const found = findTarget(doc, pageIndex, point, tolerance);
  if (!found) return false;
  const { ops, target } = found;
  const tf = target.tfOpIndex === undefined ? undefined : ops[target.tfOpIndex];
  if (tf?.operator !== 'Tf' || !tf.operands[1]) return false;
  const size = tfSizeFor(found, newSize);
  for (const t of targetAndDuplicates(found)) {
    ops[t.opIndex].before = `${target.fontKey} ${size} Tf`;
    ops[t.opIndex].after = serializeOp(tf);
  }
  const newLength = currentLength(found, size);
  if (newLength !== null) moveRestOfLine(found, newLength);
  return writeBack(doc, pageIndex, found);
}

function fmtColorComponent(v: number): string {
  const clamped = Math.max(0, Math.min(1, v));
  return clamped.toFixed(4).replace(/\.?0+$/, '') || '0';
}

/**
 * Change only the fill color of the text op nearest `point`: the new `rg` is written right before the show and the
 * colour in force right after it, so nothing else drawn with that colour changes. A page starts in black. Returns
 * false when no op is found, or inside a form that sets no colour of its own: it takes the colour of the page that
 * draws it, which the form's stream cannot name.
 */
export function changeColorAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  color: { r: number; g: number; b: number },
  tolerance = 5
): boolean {
  const found = findTarget(doc, pageIndex, point, tolerance);
  if (!found) return false;
  const { ops, target } = found;
  const inForce = [target.fillSpace, target.fillColor].filter(Boolean).join(' ');
  if (!inForce && found.xObjectName) return false;
  for (const t of targetAndDuplicates(found)) {
    // A shadow keeps its own colour.
    if (t.fillColor !== target.fillColor || t.fillSpace !== target.fillSpace) continue;
    ops[t.opIndex].before = `${[color.r, color.g, color.b].map(fmtColorComponent).join(' ')} rg`;
    ops[t.opIndex].after = inForce || '0 g';
  }
  return writeBack(doc, pageIndex, found);
}

/**
 * Build an isolated stroked horizontal line (`q <w> w <r> <g> <b> RG x0 y m x1 y l S Q`)
 * for a standalone underline / strikethrough. Drawn at end-of-stream in its own `q…Q`
 * block so it inherits the default graphics state and never disturbs prior content.
 * Pure → jsdom-unit-testable.
 */
export function buildStandaloneDecoration(p: {
  x0: number;
  x1: number;
  y: number;
  thickness: number;
  color: Rgb;
}): string {
  return (
    `\nq ${fmtNum(p.thickness)} w ` +
    `${fmtNum(p.color.r)} ${fmtNum(p.color.g)} ${fmtNum(p.color.b)} RG ` +
    `${fmtNum(p.x0)} ${fmtNum(p.y)} m ${fmtNum(p.x1)} ${fmtNum(p.y)} l S Q`
  );
}

/**
 * Add a NEW underline / strikethrough to the text op nearest `point`, KEEPING the
 * original text + font (no Path-3 substitution). The decoration is a standalone stroked
 * line appended to the content stream at the text baseline, its width measured in the
 * font's OWN advances (embedded-exact) with a standard-font proxy fallback.
 *
 * Refuses (returns false, leaves the PDF unchanged) when:
 *   - no editable text op is within `tolerance` of `point`;
 *   - the text is `tilted` (rotated / sheared / non-uniformly scaled) — a scalar
 *     axis-aligned line would be mis-placed (the cm-rotation ceiling);
 *   - the text is invisible (render mode 3 / 7 — an OCR layer over a scan);
 *   - the shown text can't be decoded (so its width can't be measured).
 */
export async function addDecorationAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  kind: 'underline' | 'strikethrough',
  tolerance = 5
): Promise<boolean> {
  const found = findTarget(doc, pageIndex, point, tolerance);
  if (!found) return false;
  const { ops, target } = found;
  if (target.tilted) return false;
  if (target.renderMode === 3 || target.renderMode === 7) return false;

  // Decode the shown text so we can measure its rendered width.
  const text = decodeShowOpText(ops[target.opIndex], readCodec(doc, pageIndex, target.fontKey, found.xObjectName));
  if (!text) return false;

  const forward = getPageFontCodeMap(doc, pageIndex, target.fontKey, found.xObjectName)?.forward;
  const size = target.fontSize || 12;

  // The length the page itself gives the run (its font's widths, spacing and kerning included); else measured in the
  // font's OWN advances when available, or a standard-font proxy.
  let width: number | null = target.length !== undefined ? target.length / ((target.hScale ?? 100) / 100) : null;
  const reverseMap = new Map<string, number>();
  if (forward) for (const [code, uni] of forward) if (!reverseMap.has(uni)) reverseMap.set(uni, code);
  const glyphWidths = getPageFontGlyphWidths(doc, pageIndex, target.fontKey, found.xObjectName);
  if (width === null && glyphWidths && reverseMap.size > 0) {
    const w = embeddedTextWidth(text, size, reverseMap, glyphWidths);
    if (w !== null && w > 1e-3) width = w;
  }
  if (width === null) {
    const baseName = getPageFontBaseName(doc, pageIndex, target.fontKey, found.xObjectName).replace(/^\//, '');
    const flags = getPageFontDescriptor(doc, pageIndex, target.fontKey, found.xObjectName)?.flags ?? 0;
    try {
      const proxy = await doc.embedFont(matchStandardFont(baseName, flags));
      width = proxy.widthOfTextAtSize(text, size);
    } catch {
      return false; // can't measure → refuse rather than draw a wrong-length line
    }
  }
  if (!(width > 0)) return false;

  const userWidth = width * ((target.hScale ?? 100) / 100);
  const x0 = target.origin.x;
  const x1 = x0 + userWidth;
  // Underline just below the baseline; strikethrough through the glyph body.
  const y = kind === 'underline' ? target.origin.y - size * 0.1 : target.origin.y + size * 0.28;
  const thickness = Math.max(0.4, size * 0.05);
  // Line colour = the text's own fill (else black) so the decoration matches the glyphs.
  const color = resolveRedrawColor(undefined, target.fillColor, undefined);

  const block = buildStandaloneDecoration({ x0, x1, y, thickness, color });
  // F3: no op is mutated (pure append) → buildStreamContent keeps the source verbatim
  // and appends the decoration (fast path B). `block` already starts with '\n'.
  return writeBack(doc, pageIndex, found, block);
}

export async function replaceTextAt(
  doc: PDFDocument,
  pageIndex: number,
  point: { x: number; y: number },
  newText: string,
  tolerance = 5,
  style?: TextStyle,
  // Canvas-sampled glyph color, used by the Path-3 redraw ONLY when the
  // in-stream fill can't be resolved (scn/Separation/spot) and no style color
  // was given — stops spot-colored text from being recolored black.
  fallbackColor?: Rgb,
  // When `adjustDecorations` is set, resize the underline/strikethrough rule that
  // belongs to the edited text so it tracks the new text length (#text-decoration).
  opts?: { adjustDecorations?: boolean }
): Promise<false | true | 'substituted'> {
  const found = findTarget(doc, pageIndex, point, tolerance);
  if (!found) return false;

  const { ops, target, textOps } = found;
  /** The target's string is final: blank its duplicates, keep the rest of the line and the rule under it with it, write. */
  const finishInPlace = async (): Promise<boolean> => {
    const newLength = currentLength(found);
    blankAllNearby(found, targetPayload, newLength);
    if (newLength !== null) moveRestOfLine(found, newLength);
    if (applyDeco) await applyDeco(newText, ops, newLength);
    dropReplacementText(doc, pageIndex, found);
    return writeBack(doc, pageIndex, found);
  };
  // Capture the original shown payload BEFORE any path mutates the op, so the
  // shadow-duplicate match in blankAllNearby compares against the real text (A4).
  const targetPayload = showOpPayload(ops[target.opIndex]);

  // A5: refuse cleanly (no blanking, no redraw) for text that cannot be faithfully
  // re-rendered. Returning false routes the caller to its overlay fallback rather
  // than producing garbage or painting over a scan. Only refuse on clear evidence
  // so normal horizontal visible edits are never blocked.
  //   (a) Type3 fonts — glyphs are content-stream procedures, not byte→glyph.
  //   (b) invisible text (Tr 3 / 7) — OCR layer over a scanned image.
  //   (c) vertical writing mode — a page-space horizontal redraw would misplace it.
  if (
    isType3Font(doc, pageIndex, target.fontKey, found.xObjectName) ||
    target.renderMode === 3 || target.renderMode === 7 ||
    isVerticalWritingFont(doc, pageIndex, target.fontKey, found.xObjectName)
  ) {
    return false;
  }

  // Subset / embedded / CID fonts carry only the glyphs the document originally
  // used and map byte codes to them through a custom encoding. Blindly
  // overwriting the bytes with new ASCII (Path 1) renders wrong/blank glyphs and
  // breaks text extraction — the heading "data loss" bug. For such fonts, skip
  // the literal byte-swap and rely on glyph reuse (Path 2) or a standard-font
  // redraw (Path 3).
  const byteSwapUnsafe = isByteSwapUnsafeFont(doc, pageIndex, target.fontKey, found.xObjectName);

  // F1: Path 1 (literal byte swap) and Path 2 (subset glyph reuse) mutate ONLY the
  // show-op payload — they cannot apply a restyle (bold/italic/family/color/size). When
  // the caller requests one, skip them and force the isolated Path-3 redraw, which DOES
  // apply `style` and emits its own color/font inside a q…Q block (so it never bleeds
  // onto neighbouring text the way an in-place color/Tf rewrite would). No style ⇒
  // Path 1/2 exactly as before (byte-identical).
  const wantsRestyle = !!style && (
    style.bold !== undefined || style.italic !== undefined ||
    style.fontFamily !== undefined || style.color !== undefined ||
    style.fontSize !== undefined
  );

  // Decoration prep (captures the ORIGINAL text width BEFORE Path 1/2 mutate the op);
  // the returned mutator resizes the matched underline/strike rule, applied just
  // before each path's writeBack so it rides the SAME atomic SourcePdf.bytes swap.
  const applyDeco = prepareDecorationResize(doc, pageIndex, found, opts?.adjustDecorations ?? false);

  // Path 1: literal in-stream replacement, in the font's base encoding (only safe for standard,
  // non-embedded fonts, whose bytes are that encoding's characters).
  if (!wantsRestyle && !byteSwapUnsafe &&
      replaceShowOpInPlace(ops[target.opIndex], newText, plainCodec(doc, pageIndex, target.fontKey, found.xObjectName))) {
    return finishInPlace();
  }

  // Path 2: Subset glyph reuse via the ToUnicode CMap — or, for an embedded simple font without one, its
  // /Encoding (limits row 39). A simple font's codes are one byte whatever its ToUnicode declares (PDF 32000
  // §9.6.6); only a Type0 font's code size comes from the CMap (limits row 38).
  const codeMap = getPageFontCodeMap(doc, pageIndex, target.fontKey, found.xObjectName);
  if (!wantsRestyle && codeMap) {
    const reverseMap = new Map<string, number>();
    if (codeMap.fromEncoding) {
      // An encoding names every code, including glyphs the subset dropped. A code the stream already DRAWS with
      // this font is proof its glyph is there; any other character goes to the standard-font redraw below.
      const drawn = new Set<number>();
      for (const t of textOps) if (t.fontKey === target.fontKey) for (const c of showOpCodes(ops[t.opIndex])) drawn.add(c);
      for (const [code, uni] of codeMap.forward) if (drawn.has(code) && !reverseMap.has(uni)) reverseMap.set(uni, code);
    } else {
      for (const [code, uni] of codeMap.forward) reverseMap.set(uni, code);
    }
    const op = ops[target.opIndex];
    let written = false;
    if (op.operator === 'TJ') {
      const { forward, bytesPerCode: size } = codeMap;
      const items = rewriteShown(op.operands[0]?.items ?? [], newText, {
        size, hex: true, read: code => forward.get(code),
        write: ch => { const code = reverseMap.get(ch); return code !== undefined && code < 256 ** size ? code : undefined; },
      }, true);
      if (items) setTjItems(op.operands[0], items);
      written = items !== null;
    } else {
      const hexEncoded = encodeWithSubset(newText, reverseMap, codeMap.bytesPerCode);
      written = hexEncoded !== null && replaceShowOpHex(op, hexEncoded);
    }
    if (written) {
      return finishInPlace();
    }
  }

  // Path 3: Font-matched fallback — blank the original and redraw with the best
  // standard font. The redraw is appended as explicit text operators to the SAME
  // page content stream and written back in a single pass. (Using pdf-lib's
  // page.drawText() here would orphan the redraw: writeBack/setPageContent has
  // already replaced the page /Contents, so pdf-lib's drawText appends to a
  // stream no longer referenced by the page — the new text renders nowhere and
  // is not even text-extractable. Verified on a real CID-font heading.)
  // A3b: a Path-3 redraw INSIDE a Form XObject is now supported. The target's
  // origin + textMatrix are XObject-LOCAL (locateTextOps ran over the XObject's own
  // ops from identity; the page-space transform is re-applied by the Do at render),
  // so the redraw is written into the XObject stream in its own coordinates with the
  // substitute font added to the XObject's /Resources. If the XObject's resource
  // dict can't be resolved (addPageFontResource → ''), we refuse below → overlay.

  // Arabic (and other complex scripts) cannot be faithfully redrawn here: the
  // standard Latin fallback font substitutes '?' per codepoint, and pdf-lib
  // drawText performs no contextual shaping or bidi. Path 2 above already handled
  // the faithful case (editing within an existing Arabic subset font); anything
  // reaching here would corrupt. Refuse WITHOUT blanking → the caller's overlay
  // path renders it with an embedded Arabic font + shaping + bidi (Phase C).
  if (isArabicText(newText)) {
    return false;
  }

  // B-3: any other non-WinAnsi text (CJK, Cyrillic, emoji, …) cannot be encoded
  // by the WinAnsi standard-font fallback — it would paint '?' glyphs. Refuse
  // WITHOUT blanking so the original stays; the caller renders it via overlay.
  if (hasNonWinAnsi(newText)) {
    return false;
  }

  // F9: build the redraw (and resize the decoration) BEFORE blanking the original.
  // The standard-font embed/encode can throw for a CP1252-high char whose base-14
  // AFM lacks a width (€/Œ); doing it AFTER blanking would destroy the original with
  // no replacement (silent data loss). On any failure, refuse cleanly (return false →
  // the caller's overlay fallback) with the original op untouched. On success the
  // emitted ops are identical to before — blank + appended redraw — so byte-output and
  // all existing Path-3 guards are unchanged.
  let redraw: string;
  let newLength: number;
  try {
    // Color precedence: style override > parseable in-stream fill > sampled
    // fallback (scn/Separation/spot) > black.
    const { r: cr, g: cg, b: cb } = resolveRedrawColor(style?.color, target.fillColor, fallbackColor);

    // Font: style bold/italic/fontFamily override font detection from PDF.
    // A3b: read the face from the XObject's own resources when the target is in one.
    const baseName = getPageFontBaseName(doc, pageIndex, target.fontKey, found.xObjectName).replace(/^\//, '');
    const descriptor = getPageFontDescriptor(doc, pageIndex, target.fontKey, found.xObjectName);
    const baseFlags = descriptor?.flags ?? 0;
    const effectiveName = style ? buildEffectiveFontName(baseName, style) : baseName;
    const effectiveFlags = style ? buildEffectiveFlags(baseFlags, style) : baseFlags;
    const stdFont = matchStandardFont(effectiveName, effectiveFlags);
    const font = await doc.embedFont(stdFont);
    // A3b: add the substitute font to the XObject's /Resources when editing inside one,
    // so the redraw's /resName resolves there. '' ⇒ the XObject dict was unresolvable →
    // refuse (overlay), never emit a redraw referencing a missing font.
    const resName = addPageFontResource(doc, pageIndex, font.ref, found.xObjectName);
    if (!resName) return false;
    // A1: a transformed run emits its full textMatrix as the redraw Tm, which already
    // carries the scale — so Tf must use the BASE size (raw Tf operand), or the scale
    // double-applies. A style fontSize override still wins: it is the new size on the page.
    const size = style?.fontSize !== undefined ? tfSizeFor(found, style.fontSize) : target.baseFontSize ?? target.fontSize;
    // Encode through the embedded font so its (WinAnsi) encoding is honoured —
    // handles accented Latin text, not just pure ASCII.
    const showOperand = font.encodeText(newText).toString();
    // A2: recover the original fill/stroke alpha from the active ExtGState so
    // semi-transparent (watermark/faded) text is not redrawn opaque. Only emit a
    // `gs` when alpha is actually < 1 → opaque/no-gs text stays byte-identical.
    let gsName: string | undefined;
    if (target.extGStateName) {
      const a = lookupExtGStateAlpha(doc, pageIndex, target.extGStateName);
      if ((a.ca !== undefined && a.ca < 1) || (a.CA !== undefined && a.CA < 1)) {
        gsName = addPageExtGStateResource(doc, pageIndex, { ca: a.ca, CA: a.CA }, found.xObjectName) || undefined;
      }
    }
    redraw = buildPath3Redraw({
      resName, size, color: { r: cr, g: cg, b: cb },
      originX: target.origin.x, originY: target.origin.y, showOperand,
      charSpacing: target.charSpacing, wordSpacing: target.wordSpacing,
      hScale: target.hScale, textRise: target.textRise,
      renderMode: target.renderMode, strokeColor: strokeColorOf(target, found.xObjectName !== undefined),
      lineWidth: target.lineWidth, gsName, textMatrix: target.textMatrix,
      dashPattern: target.dashPattern, lineCap: target.lineCap, lineJoin: target.lineJoin,
    });
    // Measured glyph by glyph: `encodeText` writes no kerning, which `widthOfTextAtSize` counts over a whole string.
    const glyphs = [...newText].reduce((sum, ch) => sum + font.widthOfTextAtSize(ch, size) +
      (target.charSpacing ?? 0) + (ch === ' ' ? target.wordSpacing ?? 0 : 0), 0);
    const m = target.textMatrix;
    newLength = glyphs * ((target.hScale ?? 100) / 100) * (m ? Math.hypot(m[0], m[1]) : 1);
    if (applyDeco) await applyDeco(newText, ops, newLength, true);
  } catch {
    return false; // overlay fallback — original text untouched
  }

  // Redraw is guaranteed; now it is safe to remove the original.
  blankShowOp(ops[target.opIndex]);
  holdPlace(ops, target, newLength);
  blankAllNearby(found, targetPayload, newLength);
  moveRestOfLine(found, newLength);
  dropReplacementText(doc, pageIndex, found);
  // F3: when only the target op was blanked (no shadow duplicates) the byte-splice
  // preserves the rest of the stream verbatim and appends the redraw; if blankAllNearby
  // touched more ops, buildStreamContent falls back to serializeOps (today's output).
  // `redraw` already starts with '\n'. A3b: write the XObject's own stream when the
  // target lives in one (origin/textMatrix are XObject-local + the font was added to
  // the XObject's /Resources); otherwise the page stream.
  // TEST-2: a failed form write is reported, never claimed. The redraw's font (and, for translucent text, its
  // ExtGState) was already added to the form's /Resources above; on this false it stays there, unused — harmless,
  // and the stream itself is unchanged.
  if (!writeBack(doc, pageIndex, found, redraw)) return false;

  // Slice B — honest substitution signal. Path 3 redraws in a base-14 standard
  // font. That is a genuine, lossy substitution ONLY when the ORIGINAL font was
  // non-standard (subset / CID / embedded FontFile / Differences-encoded) — i.e.
  // `byteSwapUnsafe`. When the original is already a plain standard font (e.g. a
  // base-14 Helvetica that merely couldn't be byte-swapped in place, or a
  // bold/italic restyle of one), it is redrawn in the SAME standard family, so
  // there is nothing to warn about → return plain `true`. Path 1/2 also return
  // `true` (original font kept); refuse paths return `false`.
  return byteSwapUnsafe ? 'substituted' : true;
}

/**
 * The operators that set the target's stroke colour again, its space first: a bare `1 SCN` is read in whatever space is
 * on, and that is DeviceGray at the start of a page. An outline that sets no colour is black on a page, whatever a
 * later line left on; in a form it takes the colour of the page that draws it, which the form's stream cannot name.
 */
function strokeColorOf(target: TextOpInfo, inForm: boolean): string | undefined {
  const set = [target.strokeSpace, target.strokeColor].filter(Boolean).join('\n');
  if (set) return set;
  return [1, 2, 5, 6].includes(target.renderMode ?? 0) && !inForm ? '0 G' : undefined;
}

/**
 * Build the Path-3 standard-font redraw block: an isolated `q … Q` text object at
 * the original baseline. Re-emits captured graphics state (`Tc`/`Tw`/`Tz`/`Ts`) when
 * present so condensed/spaced/super-subscript text keeps its metrics; omitted state
 * leaves the page defaults. Pure → jsdom-unit-testable.
 */
export function buildPath3Redraw(p: {
  resName: string;
  size: number;
  color: { r: number; g: number; b: number };
  originX: number;
  originY: number;
  showOperand: string;
  charSpacing?: number;
  wordSpacing?: number;
  hScale?: number;
  textRise?: number;
  // Stroked/outline text (F2): re-emit the render mode, stroke color (raw op string,
  // already suffixed with RG/G/K) and line width so a redraw keeps its outline.
  renderMode?: number;
  strokeColor?: string;
  lineWidth?: number;
  // A2: name of an ExtGState resource carrying the original fill/stroke alpha;
  // emitted first so the redraw inherits the same transparency. Absent → opaque.
  gsName?: string;
  // A1: the original text→user linear transform [a,b,c,d] (rotation/scale/shear).
  // When set, it is emitted as the redraw Tm so transformed text keeps its
  // orientation; absent → identity (upright). The `size` MUST be the base Tf size
  // (pre-scale) when this is set, or the scale double-applies.
  textMatrix?: [number, number, number, number];
  // A6a: stroke dash array+phase / cap / join for outline text; absent → solid.
  dashPattern?: string;
  lineCap?: number;
  lineJoin?: number;
}): string {
  const state =
    (p.gsName ? `/${p.gsName} gs\n` : '') +
    (p.dashPattern ? `${p.dashPattern} d\n` : '') +
    (p.lineCap ? `${fmtNum(p.lineCap)} J\n` : '') +
    (p.lineJoin ? `${fmtNum(p.lineJoin)} j\n` : '') +
    (p.charSpacing !== undefined ? `${fmtNum(p.charSpacing)} Tc\n` : '') +
    (p.wordSpacing !== undefined ? `${fmtNum(p.wordSpacing)} Tw\n` : '') +
    (p.hScale !== undefined ? `${fmtNum(p.hScale)} Tz\n` : '') +
    (p.textRise !== undefined ? `${fmtNum(p.textRise)} Ts\n` : '') +
    (p.renderMode ? `${p.renderMode} Tr\n` : '') +
    (p.strokeColor !== undefined ? `${p.strokeColor}\n` : '') +
    (p.lineWidth !== undefined ? `${fmtNum(p.lineWidth)} w\n` : '');
  const m = p.textMatrix;
  const tm = m
    ? `${fmtNum(m[0])} ${fmtNum(m[1])} ${fmtNum(m[2])} ${fmtNum(m[3])} ${fmtNum(p.originX)} ${fmtNum(p.originY)} Tm\n`
    : `1 0 0 1 ${fmtNum(p.originX)} ${fmtNum(p.originY)} Tm\n`;
  return (
    `\nq\n${fmtNum(p.color.r)} ${fmtNum(p.color.g)} ${fmtNum(p.color.b)} rg\nBT\n` +
    `/${p.resName} ${fmtNum(p.size)} Tf\n` +
    state +
    tm +
    `${p.showOperand} Tj\nET\nQ`
  );
}

/**
 * Capture the inputs needed to resize the decoration rule for an edit, returning an
 * async mutator (or null when there is nothing to do). The OLD text is decoded NOW,
 * before Path 1/2 mutate the show op; the proxy font is embedded lazily inside the
 * mutator so a later-refused edit never embeds an unused font. The mutator rewrites
 * the matched `re` op's width operand in place — applied just before writeBack.
 */
function prepareDecorationResize(
  doc: PDFDocument,
  pageIndex: number,
  found: EditTarget,
  adjust: boolean,
): null | ((newText: string, opsArr: CsOp[], newLength: number | null, redrawn?: boolean) => Promise<void>) {
  if (!adjust) return null;
  const { ops, target } = found;
  if (locateDecorationRects(ops).length === 0) return null;
  // F13: an unbalanced q/Q (a `Q` popping an empty stack) leaves the CTM stale, so
  // every decoration's user-space geometry on this stream is unreliable. Refuse the
  // resize (the text edit itself does not depend on the CTM-stack balance).
  if (ctmStackUnderflows(ops)) return null;
  // F6: a super/subscript run carries a text rise (Ts); its reported baseline
  // (origin.y, with no rise applied) makes the band-match low-confidence and could
  // match an unrelated nearby rule. Refuse to mutate geometry — leave the rule as-is
  // (safe no-op) rather than resize/erase the wrong one.
  if (target.textRise) return null;
  // F10: a sheared/rotated/non-uniformly-scaled text matrix (textMatrix × CTM) makes the
  // reported baseline + derived font size unreliable, so an axis-aligned decoration rule
  // would be mis-matched/mis-sized. Refuse to touch geometry (the text edit still
  // proceeds). Mirrors the F5 mirror + F6 text-rise gates; reuses the already-set
  // `tilted` flag (locateTextOps) that addDecorationAt already gates on.
  if (target.tilted) return null;
  // Decode the original text now (before any path mutates the op) to measure its width.
  const forward = getPageFontCodeMap(doc, pageIndex, target.fontKey, found.xObjectName)?.forward;
  const oldText = decodeShowOpText(ops[target.opIndex], readCodec(doc, pageIndex, target.fontKey, found.xObjectName));
  if (!oldText) return null;

  // Reverse the ToUnicode map (unicode→code) so we can measure with the font's OWN
  // glyph advances — exact for the embedded font Path 1/2 keep, unlike a proxy whose
  // per-glyph metrics differ (the trailing-underline bug). Scoped to fonts carrying a
  // ToUnicode map; without one (e.g. base-14 Helvetica) we keep the proxy estimate.
  const reverseMap = new Map<string, number>();
  if (forward) for (const [code, uni] of forward) if (!reverseMap.has(uni)) reverseMap.set(uni, code);
  const glyphWidths = getPageFontGlyphWidths(doc, pageIndex, target.fontKey, found.xObjectName);

  // `newLength` is the text's new length in the stream's user space, null when its font's widths are unknown.
  // `redrawn`: Path 3 drew the text in a STANDARD font, and always knows that length.
  return async (newText, opsArr, newLength, redrawn = false) => {
    const rules = locateDecorationRects(opsArr);
    if (rules.length === 0) return;
    const size = target.fontSize || 12;
    let oldW: number | undefined, newW: number | undefined;
    if (target.length !== undefined && target.length > 1e-3 && newLength !== null) {
      oldW = target.length;
      newW = newLength;
    } else if (!redrawn && glyphWidths && reverseMap.size > 0) {
      const eo = embeddedTextWidth(oldText, size, reverseMap, glyphWidths);
      const en = embeddedTextWidth(newText, size, reverseMap, glyphWidths);
      if (eo !== null && en !== null && eo > 1e-3) {
        oldW = eo;
        newW = en;
      }
    }
    if (oldW === undefined || newW === undefined) {
      // Fallback: proxy standard font (an approximation for an embedded font whose metrics
      // differ, but better than leaving the rule frozen).
      const baseName = getPageFontBaseName(doc, pageIndex, target.fontKey, found.xObjectName).replace(/^\//, '');
      const flags = getPageFontDescriptor(doc, pageIndex, target.fontKey, found.xObjectName)?.flags ?? 0;
      const proxy = await doc.embedFont(matchStandardFont(baseName, flags));
      try {
        oldW = proxy.widthOfTextAtSize(oldText, size);
        newW = proxy.widthOfTextAtSize(newText, size);
      } catch {
        return; // proxy can't encode the text → leave the decoration unchanged
      }
    }
    const match = matchDecorationForText(rules, target, oldW);
    if (!match) return;
    // redrawn ⇒ Path 3 redrew the WHOLE run in the proxy/standard font, starting at
    // the original left edge, so the underline must span the REDRAWN width — anchor to
    // the measured new length directly. Scaling R_old by the ratio OVERSHOOTS here: R_old came from the ORIGINAL
    // EMBEDDED font (R_old ≠ proxyWidth(oldText)), so R_old × proxyNew/proxyOld ≠ proxyNew
    // — the real-file trailing-underline bug on no-ToUnicode CID fonts. Path 1/2 keep the
    // embedded font (R_old = embedded oldW), where the ratio is correct, so leave them be.
    const newUserWidth = redrawn
      ? newLength
      : adjustedRuleWidth(match.rule.width, oldW, newW);
    if (newUserWidth === null) return;
    // Local segment length = user-space width divided out by the CTM x-scale.
    const newLocalWidth = newUserWidth / (match.rule.ctmScaleX || 1);
    if (match.rule.kind === 'rect') {
      const reOp = opsArr[match.rule.reOpIndex];
      const tok = reOp?.operands[match.rule.widthOperandIndex];
      if (reOp?.operator === 're' && tok) {
        tok.value = newLocalWidth;
        tok.raw = fmtNum(newLocalWidth);
      }
    } else {
      // Stroked line: move the `l` endpoint x relative to the fixed `m` anchor,
      // preserving the original draw direction (left→right or right→left).
      const lOp = opsArr[match.rule.lineOpIndex];
      const tok = lOp?.operands[match.rule.endpointOperandIndex];
      if (lOp?.operator === 'l' && tok) {
        const curEnd = tok.value ?? match.rule.anchorLocalX;
        const dir = Math.sign(curEnd - match.rule.anchorLocalX) || 1;
        const newEnd = match.rule.anchorLocalX + dir * newLocalWidth;
        tok.value = newEnd;
        tok.raw = fmtNum(newEnd);
      }
    }
  };
}

/** Format a number for a content stream (trim noise, no exponent). */
function fmtNum(n: number): string {
  return (Math.round(n * 1000) / 1000).toString();
}

/** The symbol fonts every viewer supplies: their codes draw signs, not the letters of a text encoding. */
const SYMBOL_FONT_NAME = /^\/?(Symbol(MT)?|ZapfDingbats|Wingdings\d?|Webdings)([,-]|$)/;

/** A subset font has a 6-uppercase-letter tag prefix, e.g. "ABCDEF+Arial". */
export function isSubsetFontName(baseName: string): boolean {
  return /^[A-Z]{6}\+/.test(baseName.replace(/^\//, ''));
}

/** Resolve a page's font resource entry dict for a given font key. */
/**
 * A3a — resolve the `/Font` resource dict to introspect. With `xObjectName`, read
 * the Form XObject's OWN `/Resources/Font` (where its fonts actually live), not the
 * page's — so font-safety checks (byte-swap, ToUnicode) see an XObject target's real
 * font instead of missing it and defaulting to "safe" (which would let Path-1
 * corrupt an XObject CID font). Returns null on any miss. Never throws.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped
function getFontResourceDict(doc: PDFDocument, pageIndex: number, xObjectName?: string): any | null {
  try {
    const page = doc.getPage(pageIndex);
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped
    let resources = doc.context.lookup((page.node as any).Resources()) as any;
    if (xObjectName) {
      // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped
      const xobjDict = doc.context.lookup(resources?.get?.(PDFName.of('XObject'))) as any;
      const xobj = xobjDict?.get
        ? doc.context.lookup(xobjDict.get(PDFName.of(xObjectName.replace(/^\//, ''))))
        : null;
      const xdict = xobj instanceof PDFRawStream ? xobj.dict : null;
      resources = xdict ? doc.context.lookup(xdict.get(PDFName.of('Resources'))) : null;
    }
    if (!resources?.get) return null;
    return doc.context.lookup(resources.get(PDFName.of('Font')));
  } catch {
    return null;
  }
}

/**
 * Bytes per show code for a font with the given ToUnicode text: a simple font is single-byte whatever its ToUnicode
 * declares (PDF 32000 §9.6.6 — the budget and census reports declare `<0000> <FFFF>`); only a Type0 font takes its
 * code size from the CMap. With no ToUnicode, 2 (the historical default; those callers decode only a byte==ASCII
 * font, where the size is not consulted). Limits rows 38 and 50.
 */
function showCodeSize(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName: string | undefined, cmapText: string | null): 1 | 2 {
  if (!isType0Font(doc, pageIndex, fontKey, xObjectName)) return 1;
  return cmapText ? detectCMapBytesPerCode(cmapText) : 2;
}

/** Where a font's codes get their text, and how wide they are. */
interface FontCodeMap { forward: Map<number, string>; bytesPerCode: 1 | 2; fromEncoding: boolean }

/**
 * The font's code → text map: its ToUnicode, or — for a byte-swap-unsafe SIMPLE font that has none — its /Encoding
 * read through glyph names (limits row 39). Null when neither can be read.
 */
function getPageFontCodeMap(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName: string | undefined): FontCodeMap | null {
  const cmapText = getPageFontToUnicode(doc, pageIndex, fontKey, xObjectName);
  if (cmapText) {
    return { forward: parseToUnicodeCMap(cmapText), bytesPerCode: showCodeSize(doc, pageIndex, fontKey, xObjectName, cmapText), fromEncoding: false };
  }
  if (!isByteSwapUnsafeFont(doc, pageIndex, fontKey, xObjectName)) return null;
  const entry = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  // Whatever /Encoding a supplied symbol font names, its codes draw its own signs.
  if (entry && SYMBOL_FONT_NAME.test(getPageFontBaseName(doc, pageIndex, fontKey, xObjectName)) &&
      !descriptorHasFontFile(doc.context.lookup(entry.get(PDFName.of('FontDescriptor'))))) return null;
  const forward = entry ? simpleEncodingMap(doc, entry) : null;
  return forward ? { forward, bytesPerCode: 1, fromEncoding: true } : null;
}

/**
 * A simple font's code → text map from its /Encoding: /WinAnsiEncoding as the base, then /Differences, each glyph
 * name read by `glyphNameToUnicode`. Every rule errs towards null, because a wrong character would be written back as
 * the wrong glyph:
 *  - Type1, MMType1 and TrueType only (Type3 draws glyph procedures, Type0 has its own code space);
 *  - a symbolic TrueType is drawn through its (3,0) cmap, not its /Encoding;
 *  - a symbolic Type1 takes /Differences over its built-in encoding, so a base encoding there is not the one drawn;
 *  - no /Encoding, or a base other than /WinAnsiEncoding (MacRoman, Standard: no corpus run uses one), is not read;
 *  - a code whose name is unknown has no entry, and the reader fails closed on it.
 */
function simpleEncodingMap(doc: PDFDocument, font: PDFDict): Map<number, string> | null {
  const ctx = doc.context;
  const sub = ctx.lookup(font.get(PDFName.of('Subtype')));
  if (!(sub instanceof PDFName) || !['/Type1', '/MMType1', '/TrueType'].includes(sub.asString())) return null;
  const desc = ctx.lookup(font.get(PDFName.of('FontDescriptor')));
  const flags = desc instanceof PDFDict ? ctx.lookup(desc.get(PDFName.of('Flags'))) : undefined;
  const symbolic = flags instanceof PDFNumber && (flags.asNumber() & 4) !== 0;
  if (symbolic && sub.asString() === '/TrueType') return null;
  const enc = ctx.lookup(font.get(PDFName.of('Encoding')));
  let base: string | undefined;
  let diffs: PDFArray | undefined;
  if (enc instanceof PDFName) {
    base = enc.asString();
  } else if (enc instanceof PDFDict) {
    const b = ctx.lookup(enc.get(PDFName.of('BaseEncoding')));
    const d = ctx.lookup(enc.get(PDFName.of('Differences')));
    if ((b !== undefined && !(b instanceof PDFName)) || (d !== undefined && !(d instanceof PDFArray))) return null;
    base = b?.asString();
    diffs = d;
  } else {
    return null;
  }
  if (base !== undefined && (base !== '/WinAnsiEncoding' || symbolic)) return null;
  const map = new Map<number, string>();
  if (base) {
    WIN_ANSI_NAMES.forEach((name, code) => {
      const text = name ? glyphNameToUnicode(name) : null;
      if (text) map.set(code, text);
    });
  }
  if (diffs) {
    let code = -1;
    for (let i = 0; i < diffs.size(); i++) {
      const item = ctx.lookup(diffs.get(i));
      if (item instanceof PDFNumber) {
        code = item.asNumber();
      } else if (item instanceof PDFName) {
        if (!Number.isInteger(code) || code < 0 || code > 255) return null;
        const text = glyphNameToUnicode(item.decodeText());
        if (text) map.set(code, text);
        else map.delete(code);
        code++;
      } else {
        return null;
      }
    }
  }
  return map.size > 0 ? map : null;
}

/** True when the font resource is a composite (Type0) font, whose codes may be wider than one byte. */
function isType0Font(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): boolean {
  const entry = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  // Through `lookup`: an indirect /Subtype read with `get` is a PDFRef and would count as a simple font.
  const sub = entry?.get ? doc.context.lookup(entry.get(PDFName.of('Subtype'))) : undefined;
  return sub instanceof PDFName && sub.asString() === '/Type0';
}

function getPageFontEntry(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): PDFDict | null {
  try {
    const name = fontKey.replace(/^\//, '');
    const fontDict = getFontResourceDict(doc, pageIndex, xObjectName);
    if (!fontDict?.get) return null;
    const entryRaw = fontDict.get(PDFName.of(name));
    if (!entryRaw) return null;
    return doc.context.lookup(entryRaw) as PDFDict;
  } catch {
    return null;
  }
}

// oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
function descriptorHasFontFile(desc: any): boolean {
  if (!desc?.get) return false;
  return ['FontFile', 'FontFile2', 'FontFile3'].some(k => !!desc.get(PDFName.of(k)));
}

/** A glyph-advance table for a page font, keyed by show-op code (glyph code unit). */
export interface GlyphWidths {
  /** Advance width in 1000-unit glyph space; falls back to the font default. */
  get(code: number): number;
}

/**
 * Read a page font's OWN glyph advances so the decoration resize can measure text in
 * the font that actually renders it — Path 1/2 keep the embedded font, whose metrics
 * (e.g. tabular digits ~25% wider than Helvetica) differ from any proxy standard font.
 * Using a proxy ratio mis-sizes the underline whenever an edit changes the character
 * mix (the trailing-underline bug). Returns null when no usable width table exists
 * (e.g. base-14 fonts with no /Widths → the proxy IS exact there) or for a non-Identity
 * CID encoding (where the show code is not the CID our /W table is keyed by).
 *   • Type0/CID: DescendantFonts[0] /W (+ /DW default 1000), Identity-H/V only.
 *   • Simple font: /Widths indexed by (code − /FirstChar); outside it the descriptor's /MissingWidth, 0 without one.
 */
export function getPageFontGlyphWidths(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): GlyphWidths | null {
  const entry = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  if (!entry?.get) return null;
  const ctx = doc.context;
  try {
    const subtype = entry.get(PDFName.of('Subtype'))?.toString() ?? '';
    if (subtype.includes('Type0')) {
      // Only Identity encodings guarantee show-code == CID (the /W key).
      const enc = entry.get(PDFName.of('Encoding'))?.toString() ?? '';
      if (!/Identity/.test(enc)) return null;
      // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dicts are untyped
      const desc = ctx.lookup(entry.get(PDFName.of('DescendantFonts'))) as any;
      const d0 = desc?.get ? ctx.lookup(desc.get(0)) : null;
      // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dicts are untyped
      const cid = d0 as any;
      if (!cid?.get) return null;
      const dwRaw = ctx.lookup(cid.get(PDFName.of('DW')));
      const defaultW = dwRaw instanceof PDFNumber ? dwRaw.asNumber() : 1000;
      const map = parseCidWArray(ctx, ctx.lookup(cid.get(PDFName.of('W'))));
      if (!map) return null;
      return { get: code => map.get(code) ?? defaultW };
    }
    // Simple font: /Widths array indexed by char code − /FirstChar.
    const widthsRaw = ctx.lookup(entry.get(PDFName.of('Widths')));
    const firstRaw = ctx.lookup(entry.get(PDFName.of('FirstChar')));
    if (!(widthsRaw instanceof PDFArray) || !(firstRaw instanceof PDFNumber)) return null;
    const first = firstRaw.asNumber();
    const arr = widthsRaw.asArray();
    const map = new Map<number, number>();
    for (let i = 0; i < arr.length; i++) {
      const w = ctx.lookup(arr[i]);
      if (w instanceof PDFNumber) map.set(first + i, w.asNumber());
    }
    const desc = ctx.lookup(entry.get(PDFName.of('FontDescriptor')));
    const missing = desc instanceof PDFDict ? ctx.lookup(desc.get(PDFName.of('MissingWidth'))) : undefined;
    const outside = missing instanceof PDFNumber ? missing.asNumber() : 0;
    return map.size > 0 ? { get: code => map.get(code) ?? outside } : null;
  } catch {
    return null;
  }
}

/** The base-14 families under the names producers give them. A name outside this list has no metrics we can vouch for. */
const BASE_14_NAME = /^(Helvetica|Arial(MT)?|Times(NewRoman)?(PS)?(MT)?|Courier(New)?(PS)?(MT)?)([-,](Roman|Bold|Italic|Oblique|BoldItalic|BoldOblique)(MT)?)?$/;

/**
 * The glyph names a NON-embedded simple font's codes draw when it has no /Differences, chosen as pdf.js chooses them:
 * the named encoding, else MacRoman for a symbolic font, WinAnsi for a TrueType not flagged nonsymbolic, else
 * Standard. A font without a descriptor counts as nonsymbolic. A name the resources lack reads as WinAnsi.
 */
function plainEncodingNames(doc: PDFDocument, font: PDFDict | null): readonly string[] {
  if (!font) return WIN_ANSI_NAMES;
  const ctx = doc.context;
  const enc = ctx.lookup(font.get(PDFName.of('Encoding')));
  const base = enc instanceof PDFDict ? ctx.lookup(enc.get(PDFName.of('BaseEncoding'))) : enc;
  const named = base instanceof PDFName ? base.asString() : '';
  if (named === '/WinAnsiEncoding') return WIN_ANSI_NAMES;
  if (named === '/MacRomanEncoding') return MAC_ROMAN_NAMES;
  if (named === '/StandardEncoding') return STANDARD_NAMES;
  const desc = ctx.lookup(font.get(PDFName.of('FontDescriptor')));
  const flagsRaw = desc instanceof PDFDict ? ctx.lookup(desc.get(PDFName.of('Flags'))) : undefined;
  const flags = desc instanceof PDFDict ? (flagsRaw instanceof PDFNumber ? flagsRaw.asNumber() : 0) : 32;
  if (flags & 4) return MAC_ROMAN_NAMES;
  const sub = ctx.lookup(font.get(PDFName.of('Subtype')));
  return sub instanceof PDFName && sub.asString() === '/TrueType' && !(flags & 32) ? WIN_ANSI_NAMES : STANDARD_NAMES;
}

/** A font's code size and glyph advances (in text space for a size of 1), as a viewer reads them. */
interface FontMetrics { size: 1 | 2; width: (code: number) => number | null }

/**
 * The metrics of a page's (or form's) font, or null when the file does not carry them: vertical writing, a CMap other
 * than Identity, an embedded font without /Widths, a non-embedded one that is not a base-14 face.
 */
function getFontMetrics(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): FontMetrics | null {
  const font = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  if (!(font instanceof PDFDict) || isVerticalWritingFont(doc, pageIndex, fontKey, xObjectName)) return null;
  const ctx = doc.context;
  const lookupIn = (d: PDFDict, key: string): PDFObject | undefined => ctx.lookup(d.get(PDFName.of(key)));
  const table = getPageFontGlyphWidths(doc, pageIndex, fontKey, xObjectName);
  if (isType0Font(doc, pageIndex, fontKey, xObjectName)) {
    if (table) return { size: 2, width: code => table.get(code) / 1000 };
    // Identity codes with no /W: every glyph has the default width.
    const enc = lookupIn(font, 'Encoding');
    const kids = lookupIn(font, 'DescendantFonts');
    const cid = kids instanceof PDFArray ? ctx.lookup(kids.get(0)) : undefined;
    if (!(enc instanceof PDFName) || !/Identity/.test(enc.asString()) || !(cid instanceof PDFDict) || lookupIn(cid, 'W')) return null;
    const dw = lookupIn(cid, 'DW');
    const width = dw instanceof PDFNumber ? dw.asNumber() / 1000 : 1;
    return { size: 2, width: () => width };
  }
  if (table) {
    const matrix = isType3Font(doc, pageIndex, fontKey, xObjectName) ? lookupIn(font, 'FontMatrix') : undefined;
    const sx = matrix instanceof PDFArray ? ctx.lookup(matrix.get(0)) : undefined;
    const unit = sx instanceof PDFNumber ? sx.asNumber() : 1 / 1000;
    return { size: 1, width: code => table.get(code) * unit };
  }
  const desc = lookupIn(font, 'FontDescriptor');
  const name = getPageFontBaseName(doc, pageIndex, fontKey, xObjectName).replace(/^\//, '');
  if (lookupIn(font, 'Widths') || descriptorHasFontFile(desc) || !BASE_14_NAME.test(name)) return null;
  const enc = lookupIn(font, 'Encoding');
  if (enc instanceof PDFDict && enc.get(PDFName.of('Differences'))) return null;
  const names = plainEncodingNames(doc, font);
  const face = StandardFontEmbedder.for(matchStandardFont(name, 0) as unknown as Parameters<typeof StandardFontEmbedder.for>[0]).font;
  return { size: 1, width: code => {
    const w = names[code] ? face.getWidthOfGlyph(names[code]) : undefined;
    return w === undefined ? null : w / 1000;
  } };
}

/** The advance of every show op of a page's stream, or of a form's (PDF 32000 §9.4.4). Fonts are read once each. */
function fontAdvances(doc: PDFDocument, pageIndex: number, xObjectName?: string): AdvanceReader {
  const fonts = new Map<string, FontMetrics | null>();
  return (op, s) => {
    let font = fonts.get(s.fontKey);
    if (font === undefined) fonts.set(s.fontKey, font = getFontMetrics(doc, pageIndex, s.fontKey, xObjectName));
    let tx = 0;
    for (const code of showOpCodes(op, font?.size)) {
      const w = font?.width(code) ?? null;
      if (!font || w === null) return null;
      tx += w * s.fontSize + s.charSpacing + (code === 32 && font.size === 1 ? s.wordSpacing : 0);
    }
    if (op.operator === 'TJ') for (const t of op.operands[0]?.items ?? []) if (t.type === 'number') tx -= ((t.value ?? 0) / 1000) * s.fontSize;
    return tx * (s.hScale / 100);
  };
}

/** Parse a CIDFont /W array (both `c [w …]` and `cFirst cLast w` forms) → CID→width map. */
function parseCidWArray(ctx: PDFDocument['context'], W: unknown): Map<number, number> | null {
  if (!(W instanceof PDFArray)) return null;
  const arr = W.asArray();
  const map = new Map<number, number>();
  let i = 0;
  while (i < arr.length) {
    const a = ctx.lookup(arr[i]);
    const next = ctx.lookup(arr[i + 1]);
    if (!(a instanceof PDFNumber)) break;
    if (next instanceof PDFArray) {
      const cFirst = a.asNumber();
      const ws = next.asArray();
      for (let j = 0; j < ws.length; j++) {
        const w = ctx.lookup(ws[j]);
        if (w instanceof PDFNumber) map.set(cFirst + j, w.asNumber());
      }
      i += 2;
    } else if (next instanceof PDFNumber) {
      const w = ctx.lookup(arr[i + 2]);
      if (w instanceof PDFNumber) for (let c = a.asNumber(); c <= next.asNumber(); c++) map.set(c, w.asNumber());
      i += 3;
    } else {
      break;
    }
  }
  return map.size > 0 ? map : null;
}

/**
 * Sum of glyph advances for `text` in text-space units at `size`, using a font's OWN
 * width table. Each char is mapped to its show code via `reverseMap` (unicode→code,
 * the same map Path 2 uses to re-encode). Returns null if any char is unmapped — the
 * caller then falls back to the proxy-font estimate. Pure.
 */
export function embeddedTextWidth(
  text: string,
  size: number,
  reverseMap: Map<string, number>,
  widths: GlyphWidths,
): number | null {
  let total = 0;
  for (const ch of text) {
    const code = reverseMap.get(ch);
    if (code === undefined) return null;
    total += widths.get(code);
  }
  return (total / 1000) * size;
}

/**
 * Whether overwriting a show op's bytes with new ASCII (the literal in-place
 * edit) would corrupt the glyphs. True for fonts that don't guarantee a plain
 * byte→ASCII mapping: subset-tagged fonts, CID/Type0 fonts, and any font with an
 * embedded program (its encoding may remap byte codes to arbitrary glyphs), and the
 * symbol fonts (`(a)` in Symbol draws an alpha).
 * Such fonts must be edited via glyph reuse or a standard-font redraw instead.
 */
export function isByteSwapUnsafeFont(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): boolean {
  const baseName = getPageFontBaseName(doc, pageIndex, fontKey, xObjectName);
  if (isSubsetFontName(baseName) || SYMBOL_FONT_NAME.test(baseName)) return true;
  const entry = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  if (!entry?.get) return false;
  const subtype = entry.get(PDFName.of('Subtype'))?.toString() ?? '';
  if (subtype.includes('Type0')) return true; // CID fonts never use plain byte=ASCII
  // F14: a non-standard byte→glyph map (`/Encoding << /Differences […] >>`) means the
  // byte code is NOT plain ASCII even WITHOUT an embedded program — e.g. a simple
  // TrueType/Type1 font relying on a system font but remapping codes via Differences.
  // Path-1 byte-swap assumes byte==ASCII and would paint the wrong glyphs for remapped
  // codes, so treat any Differences-bearing encoding as byte-swap-unsafe.
  const enc = doc.context.lookup(entry.get(PDFName.of('Encoding')));
  if (enc instanceof PDFDict && enc.get(PDFName.of('Differences'))) return true;
  // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
  const topDesc = doc.context.lookup(entry.get(PDFName.of('FontDescriptor'))) as any;
  if (descriptorHasFontFile(topDesc)) return true;
  // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
  const descendants = doc.context.lookup(entry.get(PDFName.of('DescendantFonts'))) as any;
  if (descendants?.get) {
    const d0 = doc.context.lookup(descendants.get(0));
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const dDesc = doc.context.lookup((d0 as any)?.get?.(PDFName.of('FontDescriptor'))) as any;
    if (descriptorHasFontFile(dDesc)) return true;
  }
  return false;
}

/**
 * Whether a font is a Type3 font. Type3 fonts define glyphs as content-stream
 * procedures (CharProcs) rather than a byte→glyph encoding, so neither a literal
 * byte-swap nor a standard-font redraw can faithfully edit them — the engine
 * must refuse a true edit and let the caller fall back to an overlay (A5).
 */
export function isType3Font(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): boolean {
  const entry = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  if (!entry?.get) return false;
  return (entry.get(PDFName.of('Subtype'))?.toString() ?? '') === '/Type3';
}

/**
 * Whether a font uses vertical writing mode (WMode 1). Detected from a Type0
 * font's /Encoding when it is a predefined vertical CMap name (ends in `-V`,
 * e.g. Identity-V, GBK-EUC-V). A page-space horizontal redraw would misplace
 * vertical text, so such ops are refused (A5). Conservative: only true on clear
 * evidence (a named vertical CMap); embedded-stream CMaps are not inspected.
 */
export function isVerticalWritingFont(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): boolean {
  const entry = getPageFontEntry(doc, pageIndex, fontKey, xObjectName);
  if (!entry?.get) return false;
  if ((entry.get(PDFName.of('Subtype'))?.toString() ?? '') !== '/Type0') return false;
  const enc = entry.get(PDFName.of('Encoding'));
  if (!enc) return false;
  // A name encoding serializes as "/Identity-V"; a stream CMap won't match.
  return /-V$/.test(enc.toString());
}

/**
 * Add a font ref to a page's /Resources/Font dict under a fresh name, creating
 * the Resources and Font dicts if absent. Returns the resource name (no slash).
 */
/**
 * A3b — the `/Resources` dict to add a Path-3 redraw resource into: the Form
 * XObject's own (so a redraw written INTO its content stream resolves `/F`/`/GS`),
 * or the page's. Creates the dict if absent. Returns null only when an XObject name
 * is given but the XObject can't be found (caller then refuses → overlay).
 */
function getResourcesDict(doc: PDFDocument, pageIndex: number, xObjectName?: string): PDFDict | null {
  const node = doc.getPage(pageIndex).node;
  const ensure = (host: { get(k: PDFName): PDFObject | undefined; set(k: PDFName, v: PDFObject): void }): PDFDict => {
    const r = host.get(PDFName.of('Resources'));
    if (r) return doc.context.lookup(r) as PDFDict;
    const d = PDFDict.fromMapWithContext(new Map(), doc.context);
    host.set(PDFName.of('Resources'), d);
    return d;
  };
  if (!xObjectName) return ensure(node);
  // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped
  const pageRes = doc.context.lookup(node.get(PDFName.of('Resources'))) as any;
  // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped
  const xobjDict = doc.context.lookup(pageRes?.get?.(PDFName.of('XObject'))) as any;
  const xobj = xobjDict?.get
    ? doc.context.lookup(xobjDict.get(PDFName.of(xObjectName.replace(/^\//, ''))))
    : null;
  const xdict = xobj instanceof PDFRawStream ? xobj.dict : null;
  return xdict ? ensure(xdict) : null;
}

/** Get-or-create a named sub-dict (`Font`/`ExtGState`) of a /Resources dict. */
function ensureResourceSubDict(doc: PDFDocument, resDict: PDFDict, subKey: string): PDFDict {
  const raw = resDict.get(PDFName.of(subKey));
  if (raw) return doc.context.lookup(raw) as PDFDict;
  const d = PDFDict.fromMapWithContext(new Map(), doc.context);
  resDict.set(PDFName.of(subKey), d);
  return d;
}

function addPageFontResource(doc: PDFDocument, pageIndex: number, fontRef: PDFRef, xObjectName?: string): string {
  const resDict = getResourcesDict(doc, pageIndex, xObjectName);
  if (!resDict) return '';
  const fontDict = ensureResourceSubDict(doc, resDict, 'Font');
  let i = 0;
  let name = `${REDRAW_FONT}${i}`;
  while (fontDict.get(PDFName.of(name))) name = `${REDRAW_FONT}${++i}`;
  fontDict.set(PDFName.of(name), fontRef);
  return name;
}

/**
 * A2 — add (or reuse) a page `/ExtGState` resource holding fill/stroke alpha and
 * return its name. Mirrors {@link addPageFontResource}'s resource-dict insertion so a
 * Path-3 redraw can re-apply the original text's transparency via `/<name> gs`.
 */
export function addPageExtGStateResource(
  doc: PDFDocument, pageIndex: number, alpha: { ca?: number; CA?: number }, xObjectName?: string,
): string {
  const resDict = getResourcesDict(doc, pageIndex, xObjectName);
  if (!resDict) return '';
  const egDict = ensureResourceSubDict(doc, resDict, 'ExtGState');
  let i = 0;
  let name = `GSAlpha${i}`;
  while (egDict.get(PDFName.of(name))) name = `GSAlpha${++i}`;
  const gs = PDFDict.fromMapWithContext(new Map(), doc.context);
  if (alpha.ca !== undefined) gs.set(PDFName.of('ca'), doc.context.obj(alpha.ca));
  if (alpha.CA !== undefined) gs.set(PDFName.of('CA'), doc.context.obj(alpha.CA));
  egDict.set(PDFName.of(name), gs);
  return name;
}

/**
 * A2 — read the fill (`ca`) / stroke (`CA`) alpha from a page's named ExtGState
 * resource. Returns `{}` on any miss (no resource, no such name, no alpha keys) so
 * the caller treats it as fully opaque. Pure read; never throws.
 */
export function lookupExtGStateAlpha(
  doc: PDFDocument, pageIndex: number, name: string,
): { ca?: number; CA?: number } {
  try {
    const node = doc.getPage(pageIndex).node;
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped here
    const resources = doc.context.lookup(node.get(PDFName.of('Resources'))) as any;
    if (!resources?.get) return {};
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped here
    const egDict = doc.context.lookup(resources.get(PDFName.of('ExtGState'))) as any;
    if (!egDict?.get) return {};
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib dict internals are untyped here
    const gs = doc.context.lookup(egDict.get(PDFName.of(name))) as any;
    if (!gs?.get) return {};
    const out: { ca?: number; CA?: number } = {};
    const ca = gs.get(PDFName.of('ca'))?.value?.();
    const CA = gs.get(PDFName.of('CA'))?.value?.();
    if (typeof ca === 'number') out.ca = ca;
    if (typeof CA === 'number') out.CA = CA;
    return out;
  } catch {
    return {};
  }
}

/**
 * Look up the /BaseFont name for a font resource in a page's /Resources/Font dict.
 * The BaseFont name (e.g. "/ABCDEF+MyriadPro-Bold") often contains the real font name
 * even when pdfjs assigns an opaque internal id. Returns empty string on any failure.
 */
export function getPageFontBaseName(doc: PDFDocument, pageIndex: number, fontKey: string, xObjectName?: string): string {
  try {
    const name = fontKey.replace(/^\//, '');
    const fontDict = getFontResourceDict(doc, pageIndex, xObjectName);
    if (!fontDict?.get) return '';
    const fontEntryRaw = fontDict.get(PDFName.of(name));
    if (!fontEntryRaw) return '';
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const fontEntry = doc.context.lookup(fontEntryRaw) as any;
    if (!fontEntry?.get) return '';
    return fontEntry.get(PDFName.of('BaseFont'))?.toString() ?? '';
  } catch {
    return '';
  }
}

// ── Phase C: page rotation + XObject-aware location ───────────────────────────

/**
 * Return the page rotation in degrees (0 / 90 / 180 / 270).
 * Returns 0 on any error or for pages without an explicit /Rotate entry.
 */
export function getPageRotation(doc: PDFDocument, pageIndex: number): 0 | 90 | 180 | 270 {
  try {
    const page = doc.getPage(pageIndex);
    const angle = ((page.getRotation().angle % 360) + 360) % 360;
    if (angle === 90 || angle === 180 || angle === 270) return angle;
    return 0;
  } catch {
    return 0;
  }
}

/**
 * Every `Do` in a stream with the CTM in effect at it, tracked through q/Q/cm in PDF order (a later `cm` applies
 * first — limits row 47). One entry per occurrence, so a form drawn twice yields two placements.
 */
function formPlacements(ops: CsOp[]): { name: string; ctm: Matrix; opIndex: number }[] {
  const out: { name: string; ctm: Matrix; opIndex: number }[] = [];
  let ctm: Matrix = [...IDENTITY];
  const stack: Matrix[] = [];
  const num = (t: CsToken | undefined): number => t?.value ?? 0;
  for (const [opIndex, op] of ops.entries()) {
    if (op.operator === 'q') stack.push([...ctm]);
    else if (op.operator === 'Q') ctm = stack.pop() ?? ctm;
    else if (op.operator === 'cm') {
      ctm = multiplyMatrix([
        num(op.operands[0]), num(op.operands[1]), num(op.operands[2]),
        num(op.operands[3]), num(op.operands[4]), num(op.operands[5]),
      ], ctm);
    } else if (op.operator === 'Do') {
      const name = op.operands[0]?.raw ?? '';
      if (name) out.push({ name, ctm: [...ctm], opIndex });
    }
  }
  return out;
}

/** The XObject a page's resources name, as stored (a reference when indirect). */
function pageXObjectEntry(doc: PDFDocument, pageIndex: number, xobjName: string): unknown {
  try {
    const res = doc.getPage(pageIndex).node.Resources();
    const xo = res ? doc.context.lookup(res.get(PDFName.of('XObject'))) : undefined;
    return xo instanceof PDFDict ? xo.get(PDFName.of(xobjName.replace(/^\//, ''))) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Identity of the stream a page's `name` draws: its object reference when indirect, else the name itself (a direct
 * stream belongs to that one resource dictionary).
 */
function formStreamKey(doc: PDFDocument, pageIndex: number, xobjName: string): string {
  const e = pageXObjectEntry(doc, pageIndex, xobjName);
  return e instanceof PDFRef ? `${e.objectNumber} ${e.generationNumber} R` : `name:${xobjName.replace(/^\//, '')}`;
}

/**
 * True when some OTHER page DRAWS the same form stream — an edit to it would change that page too. What counts is a
 * `Do` in that page's content whose name resolves to the same reference; merely NAMING it is not enough, because
 * /Resources inherited from the Pages node names every form on every page. A page whose resources do not hold the
 * reference is skipped without reading its content; the scan stops at the first page that draws it.
 */
function formDrawnByAnotherPage(doc: PDFDocument, pageIndex: number, xobjName: string): boolean {
  const mine = pageXObjectEntry(doc, pageIndex, xobjName);
  if (!(mine instanceof PDFRef)) return false;
  const key = `${mine.objectNumber} ${mine.generationNumber} R`;
  const count = doc.getPageCount();
  for (let i = 0; i < count; i++) {
    if (i === pageIndex) continue;
    // A page that cannot be read might draw the form without the user seeing the change: it counts as drawing it
    // (fail closed → the edit falls back to an overlay).
    let xo: unknown;
    try {
      const res = doc.getPage(i).node.Resources();
      xo = res ? doc.context.lookup(res.get(PDFName.of('XObject'))) : undefined;
    } catch {
      return true;
    }
    if (!(xo instanceof PDFDict)) continue;
    if (!xo.values().some(v => v instanceof PDFRef && v.objectNumber === mine.objectNumber && v.generationNumber === mine.generationNumber)) continue;
    let content: string;
    try {
      content = getPageContent(doc, i);
    } catch {
      return true;
    }
    if (!content) continue;
    if (formPlacements(groupOps(tokenizeContentStream(content))).some(pl => formStreamKey(doc, i, pl.name) === key)) return true;
  }
  return false;
}

/**
 * Decode a Form XObject's content stream.
 * Returns null when the name doesn't resolve to a Form XObject on the page.
 */
function getFormXObjectContent(
  doc: PDFDocument,
  pageIndex: number,
  xobjName: string
): string | null {
  try {
    const page = doc.getPage(pageIndex);
    const name = xobjName.replace(/^\//, '');
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const resources = doc.context.lookup((page.node as any).Resources()) as any;
    if (!resources?.get) return null;
    const xobjDictRaw = resources.get(PDFName.of('XObject'));
    if (!xobjDictRaw) return null;
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const xobjDict = doc.context.lookup(xobjDictRaw) as any;
    if (!xobjDict?.get) return null;
    const streamRef = xobjDict.get(PDFName.of(name));
    if (!streamRef) return null;
    const stream = doc.context.lookup(streamRef);
    if (!(stream instanceof PDFRawStream)) return null;
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const subtype = (stream.dict as any).get(PDFName.of('Subtype'));
    if (subtype?.toString() !== '/Form') return null;
    const bytes = decodePDFRawStream(stream).decode();
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  } catch {
    return null;
  }
}

/**
 * Read the /Matrix entry of a Form XObject (the 6-element transform array).
 * Returns the identity matrix when no /Matrix entry is present.
 */
function getFormXObjectMatrix(
  doc: PDFDocument,
  pageIndex: number,
  xobjName: string
): Matrix {
  try {
    const page = doc.getPage(pageIndex);
    const name = xobjName.replace(/^\//, '');
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const resources = doc.context.lookup((page.node as any).Resources()) as any;
    if (!resources?.get) return [...IDENTITY];
    const xobjDictRaw = resources.get(PDFName.of('XObject'));
    if (!xobjDictRaw) return [...IDENTITY];
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const xobjDict = doc.context.lookup(xobjDictRaw) as any;
    if (!xobjDict?.get) return [...IDENTITY];
    const streamRef = xobjDict.get(PDFName.of(name));
    if (!streamRef) return [...IDENTITY];
    const stream = doc.context.lookup(streamRef);
    if (!(stream instanceof PDFRawStream)) return [...IDENTITY];
    // oxlint-disable-next-line typescript/no-explicit-any -- pdf-lib internals (PDFDocument/PDFRef/dict objects) are untyped here
    const matrixVal = (stream.dict as any).get(PDFName.of('Matrix'));
    if (!matrixVal) return [...IDENTITY];
    const arr = doc.context.lookup(matrixVal);
    if (!(arr instanceof PDFArray)) return [...IDENTITY];
    const vals = [0,1,2,3,4,5].map(i => {
      const item = arr.get(i);
      return (item as { value?: () => number }).value?.() ?? (i === 0 || i === 3 ? 1 : 0);
    });
    return vals as Matrix;
  } catch {
    return [...IDENTITY];
  }
}

/**
 * Locate all text ops in a page including those inside Form XObjects.
 * XObject-sourced ops are flagged with `inXObject: true`.
 * XObject ops have opIndex = -1 (they cannot be directly edited via the page stream).
 */
export function locatePageTextOps(
  doc: PDFDocument,
  pageIndex: number
): TextOpInfo[] {
  const content = getPageContent(doc, pageIndex);
  if (!content) return [];

  const directOps = groupOps(tokenizeContentStream(content));
  const result: TextOpInfo[] = locateTextOps(directOps);

  // Recurse into Form XObjects (depth-limited to 5). Each form's text maps through its /Matrix, then the CTM at its
  // `Do` in the enclosing stream, then whatever placed that stream (`parent`) — PDF order, innermost first (row 48).
  // Bound: a nested form's name is resolved in the PAGE's resources, not the enclosing form's.
  function recurse(xOps: ReturnType<typeof groupOps>, depth: number, parent: Matrix): TextOpInfo[] {
    if (depth >= 5) return [];
    const xResults: TextOpInfo[] = [];
    for (const { name: xobjName, ctm } of formPlacements(xOps)) {
      const xContent = getFormXObjectContent(doc, pageIndex, xobjName);
      if (!xContent) continue;
      const toPage = multiplyMatrix(multiplyMatrix(getFormXObjectMatrix(doc, pageIndex, xobjName), ctm), parent);
      const innerOps = groupOps(tokenizeContentStream(xContent));
      const innerInfos = locateTextOps(innerOps);
      for (const info of innerInfos) {
        const transformed = applyMatrixToPoint(toPage, info.origin.x, info.origin.y);
        xResults.push({ ...info, origin: transformed, opIndex: -1, inXObject: true });
      }
      xResults.push(...recurse(innerOps, depth + 1, toPage));
    }
    return xResults;
  }

  result.push(...recurse(directOps, 0, [...IDENTITY]));
  return result;
}
