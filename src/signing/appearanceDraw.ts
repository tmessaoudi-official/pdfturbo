/**
 * Draws the visible signature box: border, optional drawn signature, and the text lines — upright as the page is
 * DISPLAYED (signing-8), wrapped to the box (signing-7), in whatever script the signer typed (signing-5).
 */

import { mirrorForDisplay, visualRuns } from '../shared-kernel/text/bidi';
import { isArabicText } from '../shared-kernel/text/script';
import { hasNonWinAnsi } from '../utils/contentStreamEditor';
import { appearanceImageBandHeight, layoutAppearanceText, uprightFrame } from './appearance';
import type { SignatureRect } from './types';

type PdfLib = typeof import('@cantoo/pdf-lib');
type PDFDocument = import('@cantoo/pdf-lib').PDFDocument;
type PDFPage = import('@cantoo/pdf-lib').PDFPage;

const INK = 0.1;

/** How one line of the box is measured and drawn; (x, y) is its left end on the baseline, `angle` its direction. */
interface LinePen {
  /** Width at a 1 pt font. */
  measure(text: string): number | Promise<number>;
  draw(text: string, x: number, y: number, size: number, angle: number): void | Promise<void>;
}

export async function drawSignatureAppearance(
  pdfLib: PdfLib,
  doc: PDFDocument,
  page: PDFPage,
  opts: { rect: SignatureRect; lines: string[]; image?: Uint8Array },
): Promise<void> {
  const { rect, lines } = opts;

  // Border + faint background.
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    borderColor: pdfLib.rgb(0.1, 0.2, 0.5),
    borderWidth: 1,
    color: pdfLib.rgb(0.94, 0.96, 1),
    opacity: 0.6,
    borderOpacity: 0.9,
  });

  // From here on: the box as the reader sees it, `width` × `height`, origin at its displayed bottom-left corner.
  const { width, height, angle, toPage } = uprightFrame(rect, page.getRotation().angle);
  const rotate = pdfLib.degrees(angle);
  const padding = Math.min(4, width * 0.05);

  // F-C: when a drawn-signature PNG is supplied, embed it in the TOP portion of
  // the box (aspect-preserved, centred) and shrink the text area to the bottom.
  // A decode failure must never abort signing — fall back to text-only.
  let textTop = height;
  const imgBandH = opts.image?.length ? appearanceImageBandHeight(height, padding, lines.length) : 0;
  const png = opts.image && imgBandH > padding ? await doc.embedPng(opts.image).catch(() => null) : null;
  if (png) {
    const scale = Math.min((width - padding * 2) / png.width, (imgBandH - padding) / png.height, 1);
    const drawW = png.width * scale;
    const drawH = png.height * scale;
    page.drawImage(png, { ...toPage((width - drawW) / 2, height - padding - drawH), width: drawW, height: drawH, rotate });
    textTop = height - imgBandH;
  }

  const pens = await Promise.all(lines.map((line) => penFor(pdfLib, doc, page, line)));
  const { size, gap, rows } = await layoutAppearanceText(
    lines, width - padding * 2, textTop - padding, (line, text) => pens[line].measure(text),
  );
  let v = textTop - padding - size;
  for (const row of rows) {
    const at = toPage(padding, v);
    await pens[row.line].draw(row.text, at.x, at.y, size, angle);
    v -= gap;
  }
}

/**
 * Helvetica for what it can encode; the export's Arabic pen for the Arabic it draws right (shaped, still text); and a
 * picture of the text for everything else. pdf-lib writes '?' for a character its font lacks, so nothing may reach a
 * font that cannot draw it. Chosen per piece of the line: which one is right depends on where the line was wrapped.
 */
async function penFor(pdfLib: PdfLib, doc: PDFDocument, page: PDFPage, line: string): Promise<LinePen> {
  if (!hasNonWinAnsi(line)) return helveticaPen(pdfLib, doc, page);
  const picture = picturePen(pdfLib, doc, page);
  const arabic = isArabicText(line) ? await arabicPen(doc, page) : null;
  if (!arabic) return picture;
  const pick = (text: string): LinePen => (arabic.canDraw(text) ? arabic : picture);
  return {
    measure: (text) => pick(text).measure(text),
    draw: (text, x, y, size, angle) => pick(text).draw(text, x, y, size, angle),
  };
}

/**
 * The export's Arabic pen, or null when its font cannot be loaded: the font is not precached, so before its first online
 * use it is out of reach offline (fetch rejects), and the picture pen draws the same line with the fonts of the device.
 */
async function arabicPen(doc: PDFDocument, page: PDFPage): Promise<(LinePen & { canDraw(text: string): boolean }) | null> {
  const arabic = await import('../export/arabicOverlay');
  const font = await arabic.getArabicFont(doc).catch(() => null);
  if (!font) return null;
  const covered = new Set(font.getCharacterSet());
  return {
    // The pen gives left-to-right runs to Helvetica (an Arabic-Indic number is one), takes the direction of each piece
    // from its first letter while the box reads left to right, and orders a line only after mirroring its brackets.
    canDraw: (text) => {
      const runs = visualRuns(text);
      const read = visualRuns(text, 'ltr');
      return mirrorForDisplay(text) === text
        && runs.length === read.length && runs.every((r, i) => r.rtl === read[i].rtl && r.text === read[i].text)
        && runs.every((r) => r.rtl || !hasNonWinAnsi(r.text))
        && Array.from(text).every((ch) => covered.has(ch.codePointAt(0) ?? 0) || !hasNonWinAnsi(ch));
    },
    measure: (text) => arabic.measureArabicLine(doc, { text, size: 1 }),
    // `right: x` leaves no room to right-align in, so the line starts at x like the others.
    draw: async (text, x, y, size, angle) => {
      await arabic.drawArabicLine(doc, page, {
        text, x, y, right: x, size, color: { r: INK, g: INK, b: INK }, ...(angle ? { rotate: angle } : {}),
      });
    },
  };
}

async function helveticaPen(pdfLib: PdfLib, doc: PDFDocument, page: PDFPage): Promise<LinePen> {
  const font = await doc.embedFont(pdfLib.StandardFonts.Helvetica);
  return {
    measure: (text) => font.widthOfTextAtSize(text, 1),
    draw: (text, x, y, size, angle) => {
      page.drawText(text, { x, y, size, font, color: pdfLib.rgb(INK, INK, INK), rotate: pdfLib.degrees(angle) });
    },
  };
}

/** Pixels per point of a pictured line: sharp at 400% zoom and in print. */
const PICTURE_SCALE = 6;
/** A pictured line's height above and below its baseline, in ems: room for stacked accents and deep descenders. */
const PICTURE_ASCENT = 1.1;
const PICTURE_DESCENT = 0.4;

/** The line painted by the browser, whose font fallback covers every script the user can see on screen. */
function picturePen(pdfLib: PdfLib, doc: PDFDocument, page: PDFPage): LinePen {
  const paper = document.createElement('canvas');
  const context = (px: number): CanvasRenderingContext2D => {
    const ctx = paper.getContext('2d') as CanvasRenderingContext2D;
    ctx.font = `${px}px Helvetica, Arial, sans-serif`;
    ctx.direction = 'ltr'; // the box's labels are; the default follows the page, and right-to-left starts at the right
    ctx.fillStyle = `rgb(${INK * 100}% ${INK * 100}% ${INK * 100}%)`;
    return ctx;
  };
  return {
    measure: (text) => context(100).measureText(text).width / 100,
    draw: async (text, x, y, size, angle) => {
      const px = size * PICTURE_SCALE;
      paper.width = Math.max(1, Math.ceil(context(px).measureText(text).width));
      paper.height = Math.ceil(px * (PICTURE_ASCENT + PICTURE_DESCENT));
      const below = px * PICTURE_DESCENT;
      context(px).fillText(text, 0, paper.height - below); // re-made: sizing the canvas reset its context
      const png = await doc.embedPng(paper.toDataURL('image/png'));
      // (x, y) is on the baseline; the picture's corner is `below` under it, across the line's direction.
      const drop = below / PICTURE_SCALE;
      const a = (angle * Math.PI) / 180;
      page.drawImage(png, {
        x: x + drop * Math.sin(a),
        y: y - drop * Math.cos(a),
        width: paper.width / PICTURE_SCALE,
        height: paper.height / PICTURE_SCALE,
        rotate: pdfLib.degrees(angle),
      });
    },
  };
}
