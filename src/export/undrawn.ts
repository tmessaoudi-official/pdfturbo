/**
 * Characters the export could not draw — kept per output document, so one export says it once.
 *
 * The base-14 fonts are WinAnsi and @cantoo/pdf-lib does NOT throw on anything else: `StandardFontEmbedder` writes the
 * code for `?` instead. So a Polish, Cyrillic or CJK character typed into a box, a note, a caption, a form field or the
 * watermark is drawn as `?` with nothing said. The renderers record what they could not draw here and the export warns
 * with it (`toast.charsNotDrawn`).
 */
import type { PDFDocument } from '@cantoo/pdf-lib';
import { hasNonWinAnsi } from '../utils/contentStreamEditor';

const _undrawn = new WeakMap<PDFDocument, Set<string>>();

// Zero-width and direction controls (ZWSP, ZWNJ, LRM, embeddings, variation selectors, BOM …): they have no ink, and
// drawing them as `?` would invent a character. U+00AD is WinAnsi and is left to the font.
const INVISIBLE = /(?!\u00ad)\p{Default_Ignorable_Code_Point}/gu;

/** `text` without the characters that never have ink. */
export function dropInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}

/** True for a character Helvetica (WinAnsi) can draw. */
export function isWinAnsi(ch: string): boolean {
  return !hasNonWinAnsi(ch);
}

/** Record every character of `text` that `covered` (default: WinAnsi) rejects. */
export function noteUndrawn(doc: PDFDocument, text: string, covered: (ch: string) => boolean = isWinAnsi): void {
  for (const ch of dropInvisible(text)) {
    if (/[\b\v\u0085\u2028\u2029]/.test(ch) || covered(ch)) continue; // drawText strips or spaces these itself
    let set = _undrawn.get(doc);
    if (!set) { set = new Set(); _undrawn.set(doc, set); }
    set.add(ch);
  }
}

/** The characters recorded for `doc`, in the order they were met. */
export function undrawnChars(doc: PDFDocument): string[] {
  return [...(_undrawn.get(doc) ?? [])];
}

/** A page built in a throwaway document (the redaction raster) reports to the document it ends up in. */
export function carryUndrawn(from: PDFDocument, to: PDFDocument): void {
  noteUndrawn(to, undrawnChars(from).join(''), () => false);
}
