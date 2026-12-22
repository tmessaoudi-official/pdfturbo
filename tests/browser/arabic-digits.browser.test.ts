/**
 * Numbers in an exported Arabic line (real Chrome): Arabic-Indic (U+0660…) and Persian (U+06F0…) digits read left to
 * right inside right-to-left text (UAX#9), in a font that has them.
 *
 * Two defects this pins. A line with no Latin letter and no Western digit was shaped as ONE right-to-left fontkit run,
 * which wrote ١٢٥ (125) as ٥٢١; and a digit run in a segmented line went to Helvetica, for which pdf-lib substitutes
 * `?` instead of throwing, so ٢٠٢٦/١٢/٢١ came out ????/??/??.
 *
 * Two oracles: what pdf.js reads back, and the ink against Chrome's own render of the same string in the same font.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { drawArabicLine, measureArabicLine } from '../../src/export/arabicOverlay';
import { undrawnChars } from '../../src/export/undrawn';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const SIZE = 32, SCALE = 3, W = 500, H = 80, RIGHT = 480;

async function draw(text: string) {
  const { PDFDocument } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const pg = doc.addPage([W, H]);
  await drawArabicLine(doc, pg, { text, x: 20, y: 30, right: RIGHT, size: SIZE, color: { r: 0, g: 0, b: 0 } });
  const pdf = await pdfjsLib.getDocument({ data: await doc.save() }).promise;
  const page = await pdf.getPage(1);
  const items = ((await page.getTextContent()).items as Array<{ str?: string; transform?: number[] }>)
    .filter(item => item.str && item.transform)
    .map(item => ({ str: item.str as string, x: (item.transform as number[])[4] }))
    .sort((a, b) => a.x - b.x);
  const vp = page.getViewport({ scale: SCALE });
  const canvas = document.createElement('canvas');
  canvas.width = vp.width; canvas.height = vp.height;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport: vp }).promise;
  return { items, canvas, undrawn: undrawnChars(doc) };
}

let _face: Promise<string> | null = null;
function notoFace(): Promise<string> {
  return _face ??= (async () => {
    const url = (await import('../../src/assets/fonts/NotoNaskhArabic-Regular.ttf?url')).default;
    const face = new FontFace('NotoNaskhDigits', `url(${url})`);
    await face.load();
    document.fonts.add(face);
    return 'NotoNaskhDigits';
  })();
}

/** The same string drawn by Chrome, right-aligned at the same place. */
async function reference(text: string): Promise<HTMLCanvasElement> {
  const family = await notoFace();
  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE; canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  ctx.font = `${SIZE * SCALE}px ${family}`;
  ctx.direction = 'rtl'; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, RIGHT * SCALE, (H - 30) * SCALE);
  return canvas;
}

/** Intersection over union of the ink of two same-size canvases. */
function inkOverlap(a: HTMLCanvasElement, b: HTMLCanvasElement): number {
  const px = (c: HTMLCanvasElement) => (c.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, c.width, c.height).data;
  const da = px(a), db = px(b);
  let both = 0, any = 0;
  for (let i = 0; i < da.length; i += 4) {
    const x = da[i] < 128, y = db[i] < 128;
    if (x && y) both++;
    if (x || y) any++;
  }
  return any ? both / any : 0;
}

const joined = (items: Array<{ str: string }>) => items.map(i => i.str).join('');

describe('numbers in an exported Arabic line', () => {
  const PURE: Array<[string, string]> = [
    ['المبلغ ١٢٥ ريال', '١٢٥'],
    ['السعر ١٢٣٫٤٥ ريال', '١٢٣٫٤٥'],
    ['٠١٢٣٤٥٦٧٨٩', '٠١٢٣٤٥٦٧٨٩'],
    ['۱۲۳ تومان', '۱۲۳'],
  ];
  for (const [text, number] of PURE) {
    it(`${text} keeps its number in reading order`, async () => {
      const d = await draw(text);
      expect(joined(d.items)).toContain(number);
      const iou = inkOverlap(d.canvas, await reference(text));
      expect(iou, `ink overlap with Chrome ${iou}`).toBeGreaterThan(0.9);
      expect(d.undrawn).toEqual([]);
    });
  }

  const MIXED: Array<[string, string[]]> = [
    ['٢٠٢٦/١٢/٢١', ['٢٠٢٦', '/', '١٢', '/', '٢١']],
    ['PDF رقم ١٢٣', ['PDF', '١٢٣']],
    ['(١٢٥) ريال', ['(', '١٢٥', ')']],
    ['غرفة 12 طابق ٣٤', ['٣٤', '12']],
    ['a١٢b', ['a', '١٢', 'b']],
  ];
  for (const [text, inOrder] of MIXED) {
    it(`${text} draws its digits, not question marks`, async () => {
      const d = await draw(text);
      const all = joined(d.items);
      expect(all).not.toContain('?');
      expect(all).not.toContain('\u0000');
      // Left to right on the page, in this order.
      let from = 0;
      for (const part of inOrder) {
        const at = all.indexOf(part, from);
        expect(at, `${part} in "${all}" from ${from}`).toBeGreaterThanOrEqual(0);
        from = at + part.length;
      }
      expect(d.undrawn).toEqual([]);
    });
  }

  it('is measured as wide as it is drawn (the redaction drop trusts this number)', async () => {
    const { PDFDocument } = await import('@cantoo/pdf-lib');
    for (const text of ['٠١٢٣٤٥٦٧٨٩', '٢٠٢٦/١٢/٢١', 'PDF رقم ١٢٣']) {
      const w = await measureArabicLine(await PDFDocument.create(), { text, size: SIZE });
      const d = await draw(text);
      expect(d.items[0].x).toBeCloseTo(RIGHT - w, 1);
    }
  });

  it('drops an invisible direction mark instead of printing a question mark', async () => {
    const d = await draw('\u202bالمبلغ ١٢٥\u202c');
    expect(joined(d.items)).not.toContain('?');
    expect(joined(d.items)).not.toContain('\u0000');
    expect(d.undrawn).toEqual([]);
  });

  it('records the characters no font here can draw', async () => {
    expect((await draw('محمد Łódź')).undrawn).toEqual(['Ł', 'ź']);
  });

  it('CONTROL: Arabic with no number is drawn as before, one run', async () => {
    const text = 'مرحبا بالعالم';
    expect(inkOverlap((await draw(text)).canvas, await reference(text))).toBeGreaterThan(0.9);
  });
});
