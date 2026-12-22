/**
 * Where each line of an overlay text box is drawn — the ONE layout shared by the export bake
 * (`renderText`) and the redaction drop's drawn-extent test (`textExtent.ts`).
 *
 * A text box has a fixed height and the bake never clips. A long line continues on the next row at the
 * box's width, as in the editor's textarea, so rows can be drawn below the stored box; a box holding one
 * line only (`multiline` off: a recognised word, a line replaced on the page) runs past its right edge
 * instead. The drop must therefore test where the rows ARE drawn, and a
 * leak filter whose safety depends on a second copy of this arithmetic agreeing with the first is
 * this repo's most-repeated defect shape — hence one function, called by both.
 */
import type { TextElement } from '../elements/textElement';
import { applyListMarkers, LIST_GUTTER_EM } from '../utils/listMarkers';
import { isArabicText } from '../shared-kernel/text/script';
import { baseDirection } from '../shared-kernel/text/bidi';
import { wrapLine } from './lineWrap';
import { effectiveLineWidth, justifyWordSpacing } from './styledText';
import { drawable } from './undrawn';

export type LineAlign = 'left' | 'center' | 'right';

/**
 * Where a line of `width` starts in the box [`x`, `right`]: never left of the box, so a line too long for it overflows
 * to the right. Shared by the Arabic bake and the redaction drop's footprint.
 */
export function alignedStart(x: number, right: number, width: number, align: LineAlign = 'right'): number {
  if (align === 'left') return x;
  if (align === 'center') return Math.max(x, x + (right - x - width) / 2);
  return Math.max(x, right - width);
}

/**
 * The alignment of an Arabic line: the box's own, as the editor shows it. Two are right-aligned instead — `justify`,
 * which the Arabic path does not stretch, and a left-aligned LIST, whose markers the editor puts in a right-hand gutter.
 */
export function arabicAlign(te: Pick<TextElement, 'align' | 'list'>): LineAlign {
  if (te.align === 'center') return 'center';
  return te.align === 'left' && !te.list ? 'left' : 'right';
}

/** Anything that measures a string at a size — a pdf-lib `PDFFont` or a `StandardFontEmbedder`. */
export interface WidthMeasurer {
  widthOfTextAtSize(text: string, size: number): number;
}

export type TextLayoutInput = Pick<TextElement,
  'text' | 'multiline' | 'x' | 'y' | 'width' | 'fontSize' | 'lineHeight' | 'align' | 'list' | 'charSpacing' | 'horizontalScale' | 'baselineShift'>;

/** Measures an Arabic (or mixed) line as `drawArabicLine` draws it (`arabicMeasurer`). */
export type ArabicWidth = (text: string, size: number, charSpacing?: number, horizontalScale?: number) => number;

/** An Arabic row is placed by `drawArabicLine`, in the box less `left` and `right` (the room of its list marker). */
export interface ArabicLaidLine { index: number; line: string; baseY: number; arabic: true; left: number; right: number }
export interface LatinLaidLine {
  index: number; line: string; baseY: number; arabic: false;
  /** Offset from the box's left edge (alignment, a list's hanging indent). Never negative. */
  off: number;
  /** Natural width of the line at the size it is drawn at. */
  lineW: number;
  /** Tw for a justified row the box's width ended; 0 otherwise. When > 0 the row is stretched to `boxW`. */
  wordSpacing: number;
  /** The width the row is aligned in: the box less a hanging indent. */
  boxW: number;
}
export type LaidLine = ArabicLaidLine | LatinLaidLine;

/**
 * A row of a cut Arabic paragraph, ordered in the PARAGRAPH's direction: a row that starts with a Latin word would
 * otherwise read left to right on its own. The marks have no ink.
 */
function inDirection(row: string, base: 'rtl' | 'ltr'): string {
  return baseDirection(row) === base ? row : (base === 'rtl' ? '\u200f' : '\u200e') + row;
}

/**
 * Lay out every non-empty row. `advanced` is the bake's own switch (`hasAdvancedText(te) && !rotation`):
 * it decides whether a row is measured at the sub/superscript size with Tc/Tz, and whether justify
 * applies. An empty line still advances the index, so the rows after it keep their positions.
 *
 * `arabicWidth` is needed to cut an Arabic line. Without it such a line is one row: a caller that cannot measure must
 * not take the result for where the text is (`textDrawnFootprint` then counts everything below as reached).
 */
export function layoutTextLines(te: TextLayoutInput, font: WidthMeasurer, advanced: boolean, arabicWidth?: ArabicWidth): LaidLine[] {
  const lineHeight = te.fontSize * (te.lineHeight ?? 1.2);
  const drawSize = te.baselineShift ? te.fontSize * 0.65 : te.fontSize;
  // Measure width using the effective size (drawSize accounts for sub/superscript shrink).
  const measureSize = advanced ? drawSize : te.fontSize;
  const cs = advanced ? te.charSpacing ?? 0 : 0;
  const hs = advanced ? te.horizontalScale ?? 100 : 100;
  const latinW = (s: string) => effectiveLineWidth(font, s, measureSize, cs, hs);
  // A row is cut by the width it is DRAWN at, each letter's own: `widthOfTextAtSize` tightens pairs of letters, which the
  // drawing does not, so a row could end past the box. It is also what the editor measures, but for a few pairs (« To »).
  const own = new Map<string, number>();
  const drawnW = (s: string) => {
    let w = 0;
    for (const ch of s) {
      let one = own.get(ch);
      if (one === undefined) own.set(ch, one = font.widthOfTextAtSize(ch, measureSize));
      w += one + cs;
    }
    return w * hs / 100;
  };
  const arabicW = arabicWidth && ((s: string) => arabicWidth(s, te.fontSize, te.charSpacing, te.horizontalScale));
  // The editor reserves a column for the markers, so the text of a list has that much less room.
  const room = te.multiline ? (te.width || 0) - (te.list ? LIST_GUTTER_EM[te.list] * measureSize : 0) : 0;
  const typed = te.text.split('\n');
  const marked = te.list ? applyListMarkers(te.text, te.list) : typed;
  const out: LaidLine[] = [];
  let index = 0;
  for (let i = 0; i < typed.length; i++) {
    const arabic = isArabicText(typed[i]);
    const marker = marked[i].slice(0, marked[i].length - typed[i].length);
    // An Arabic line keeps its invisible characters: they order and join it.
    const text = arabic ? typed[i] : drawable(typed[i]);
    const widthOf = arabic ? arabicW : latinW;
    const cutBy = arabic ? arabicW : drawnW;
    const rows = cutBy ? wrapLine(text, room, cutBy) : [text];
    const base = arabic ? baseDirection(typed[i]) : 'ltr';
    rows.forEach((row, r) => {
      const at = index++;
      // 0.9 = measured Arial fontBoundingBoxAscent/fontSize ratio (avg across 8–72px);
      // aligns PDF baseline with the browser's CSS text baseline. Max residual error < 0.6pt.
      const baseY = te.y + te.fontSize * 0.9 + at * lineHeight;
      const first = r === 0, last = r === rows.length - 1;
      if (!row && !(first && marker)) return;
      // A cut row starts under the text of the first one, not under its marker.
      const hang = first || !marker || !widthOf ? 0 : widthOf(marker) + (arabic ? 0 : cs * hs / 100);
      if (arabic) {
        const line = (first ? marker : '') + (rows.length > 1 ? inDirection(row, base) : row);
        out.push({ index: at, line, baseY, arabic: true, left: base === 'ltr' ? hang : 0, right: base === 'rtl' ? hang : 0 });
        return;
      }
      const stretch = advanced && te.align === 'justify' && !last;
      // Tw widens every space (code 32); a no-break one keeps the marker's distance on a stretched row.
      const line = first ? (stretch ? marker.replace(/ $/, '\u00a0') : marker) + row : row;
      const lineW = latinW(line);
      const boxW = te.width ? Math.max(0, te.width - hang) : lineW;
      let wordSpacing = 0;
      let off = hang;
      if (stretch) {
        const spaces = (line.match(/ /g) ?? []).length;
        // PDF spec §9.4.4: the Tw word-spacing displacement is scaled by Tz/100 at render
        // time, so to fill the on-page gap we must divide by the horizontal-scale factor.
        wordSpacing = justifyWordSpacing(boxW, lineW, spaces, hs);
      } else {
        off += te.align === 'center' ? Math.max(0, (boxW - lineW) / 2)
          : te.align === 'right' ? Math.max(0, boxW - lineW) : 0;
      }
      out.push({ index: at, line, baseY, arabic: false, off, lineW, wordSpacing, boxW });
    });
  }
  return out;
}
