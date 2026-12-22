/**
 * The visible signature box as a reader sees it (signing-5, signing-7, signing-8): real PdfSigner output rasterised by
 * pdf.js. The rotation oracle is the unrotated page's own box — the same signature must look the same on screen whatever
 * the page's /Rotate.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument, degrees } from '@cantoo/pdf-lib';
import { PdfSigner } from '../../src/signing/pdfSigner';
import { generateSelfSignedP12 } from '../../src/signing/certGen';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const PAGE = 420, SCALE = 2;
/** The box as displayed, the same on every page: y down from the top left. */
const BOX = { x: 60, y: 280, w: 200, h: 80 };
let p12: Uint8Array;
beforeAll(async () => { p12 = (await generateSelfSignedP12({ commonName: 'Tester' }, 'pw')).p12; }, 60_000);
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T22:32:57Z') }); });
afterEach(() => { vi.useRealTimers(); });

/** Page space rect of BOX on a square page shown turned `r`° clockwise. */
function pageRect(r: number) {
  const { x, y, w, h } = BOX;
  if (r === 90) return { x: y, y: x, width: h, height: w };
  if (r === 180) return { x: PAGE - x - w, y, width: w, height: h };
  if (r === 270) return { x: PAGE - y - h, y: PAGE - x - w, width: h, height: w };
  return { x, y: PAGE - y - h, width: w, height: h };
}

/** A drawn signature nobody can confuse with its own turned copy: a black "L". */
function drawnPng(): Uint8Array {
  const c = document.createElement('canvas');
  c.width = 120; c.height = 60;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillRect(10, 5, 8, 50);
  ctx.fillRect(10, 47, 90, 8);
  return Uint8Array.from(atob(c.toDataURL().split(',')[1]), (ch) => ch.charCodeAt(0));
}

interface Shown { data: Uint8ClampedArray; w: number; h: number; text: string }

async function signAndShow(r: number, opts: { name?: string; reason?: string; location?: string; image?: boolean }): Promise<Shown> {
  const doc = await PDFDocument.create();
  doc.addPage([PAGE, PAGE]).setRotation(degrees(r));
  const { bytes } = await new PdfSigner().sign(await doc.save({ useObjectStreams: false }), {
    p12: p12.slice(), passphrase: 'pw', page: 0, rect: pageRect(r),
    name: opts.name, reason: opts.reason, location: opts.location, appearanceImage: opts.image ? drawnPng() : undefined,
  });
  const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
  try {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    await page.render({ canvas, canvasContext: ctx, viewport, annotationMode: pdfjsLib.AnnotationMode.DISABLE }).promise;
    const w = BOX.w * SCALE, h = BOX.h * SCALE;
    const items = (await page.getTextContent()).items as Array<{ str: string }>;
    return { data: ctx.getImageData(BOX.x * SCALE, BOX.y * SCALE, w, h).data, w, h, text: items.map((i) => i.str).join('|') };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Dark (text or drawing) pixels, the 1 pt border left out. */
function ink(s: Shown): boolean[] {
  const out: boolean[] = [];
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
    const i = (y * s.w + x) * 4;
    out.push(x > 4 && y > 4 && x < s.w - 5 && y < s.h - 5 && s.data[i] + s.data[i + 1] + s.data[i + 2] < 420);
  }
  return out;
}

/** Runs of consecutive pixel rows holding ink: one per text row when no two rows touch. */
function bands(s: Shown): Array<{ from: number; to: number; right: number }> {
  const dark = ink(s);
  const out: Array<{ from: number; to: number; right: number }> = [];
  let open = false;
  for (let y = 0; y < s.h; y++) {
    const right = dark.slice(y * s.w, (y + 1) * s.w).lastIndexOf(true);
    if (right >= 0) {
      const last = out[out.length - 1];
      if (open) { last.to = y; last.right = Math.max(last.right, right); } else out.push({ from: y, to: y, right });
    }
    open = right >= 0;
  }
  return out;
}

const LONG = { name: 'Jean Dupont', reason: 'I have reviewed this contract and approve all its terms', location: 'Paris, FR' };

describe('the visible signature box', () => {
  it('a reason wider than the box takes rows of its own: five separate rows, none printed over another', async () => {
    const rows = bands(await signAndShow(0, LONG));
    expect(rows).toHaveLength(5);
    for (const r of rows) expect(r.to - r.from).toBeLessThan(13 * SCALE);
  });

  it.each([90, 180, 270])('on a /Rotate %i page it looks as on an upright one, the drawn signature included', async (r) => {
    for (const opts of [LONG, { ...LONG, name: 'محمد علي' }, { ...LONG, name: 'Paweł', image: true }]) {
      const upright = ink(await signAndShow(0, opts));
      const turned = ink(await signAndShow(r, opts));
      const total = upright.filter(Boolean).length;
      expect(total).toBeGreaterThan(1500);
      // Glyph edges are anti-aliased differently in each direction; sideways text agrees on under a fifth of the ink.
      const both = upright.filter((v, i) => v && turned[i]).length;
      expect(both / total, opts.name).toBeGreaterThan(0.75);
    }
  });

  it('an Arabic name and reason are drawn as shaped text, never as question marks', async () => {
    const s = await signAndShow(0, { name: 'محمد علي', reason: 'أوافق على العقد', location: 'Paris' });
    expect(s.text).not.toContain('?');
    expect(s.text.normalize('NFKC')).toMatch(/[\u0600-\u06FF]{2}/);
  });

  it.each(['Paweł Łukasz', 'Ελλάδα Нина', '山田太郎', 'محمد Łukasz'])('%s, which no bundled font covers, is drawn as the screen shows it', async (name) => {
    const s = await signAndShow(0, { name });
    expect(s.text).not.toContain('?');
    const ctx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
    ctx.font = '100px Helvetica, Arial, sans-serif';
    const expected = (4 + (ctx.measureText(`Signed by: ${name}`).width * 11) / 100) * SCALE;
    expect(Math.abs(bands(s)[0].right - expected)).toBeLessThan(4 * SCALE);
  });

  // The Arabic pen hands every left-to-right run to Helvetica, which has no Arabic-Indic digit, and it orders a line
  // only after mirroring its brackets. The oracle is the browser drawing the same line on a canvas.
  it.each([
    'العقد رقم ٢٠٢٦', 'قرارداد ۱۴۰۵', 'أوافق (نعم)', 'العقد (الملحق ١)', 'أوافق،', 'أوافق [نعم] ١٢٫٥٪',
  ])('%s: its numbers and brackets are drawn, and where the screen shows them', async (name) => {
    const s = await signAndShow(0, { name });
    expect(s.text).not.toContain('?');
    const shown = ink(s);
    const canvas = document.createElement('canvas');
    canvas.width = s.w; canvas.height = s.h;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, s.w, s.h);
    ctx.fillStyle = '#000';
    ctx.font = `${11 * SCALE}px Helvetica, Arial, sans-serif`;
    ctx.direction = 'ltr';
    ctx.fillText(`Signed by: ${name}`, 4 * SCALE, (4 + 11) * SCALE);
    const screen = ink({ ...s, data: ctx.getImageData(0, 0, s.w, s.h).data });
    const near = (px: boolean[], i: number) => [-s.w - 1, -s.w, -s.w + 1, -1, 0, 1, s.w - 1, s.w, s.w + 1].some((d) => px[i + d]);
    const total = screen.filter(Boolean).length;
    expect(total).toBeGreaterThan(300);
    expect(screen.filter((v, i) => v && near(shown, i)).length / total).toBeGreaterThan(0.95);
  });

  it('a reason wrapped over several rows keeps each row in the order the whole line has', async () => {
    const s = await signAndShow(0, { name: 'Tester', reason: 'لقد راجعت هذا العقد بالكامل وأوافق على جميع شروطه وأحكامه version ٢ (final) دون أي تحفظ ١٤٤٨' });
    expect(s.text).not.toContain('?');
    expect(s.text).not.toContain('٨٤٤١'); // a row the Arabic font shapes whole had its number written backwards
    expect(s.text.normalize('NFKC')).toContain('لقد راجعت'); // plain rows stay text
  });
});
