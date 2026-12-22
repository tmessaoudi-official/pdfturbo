/**
 * A redaction must cover its content whatever the page's own content stream does (real Chrome).
 *
 * The burn used to be appended to the source page's stream, behind one `q … Q`. A stream that leaves a
 * graphics state open (a `cm` or a clip under an unclosed `q`), closes one too many, stops inside a
 * string, a hex string, an array, a dictionary or an inline image, leaves a hidden layer open, or
 * carries enough malformed path operators to end the page moved the burn, clipped it, hid it or
 * swallowed it — and the covered content was exported in clear, with no warning, by every path.
 *
 * Each shape draws the same red "secret" where the editor shows it, plus a blue marker clear of every
 * redaction: `red === 0` alone would pass on an empty page, so the burn's own pixels and the marker
 * are both demanded. `every path` drives the two worst shapes through the eight real exports.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { RedactionElement } from '../../src/elements/redactionElement';
import { HighlightElement } from '../../src/elements/highlightElement';
import type { PDFElement } from '../../src/elements/annotationElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

/** Non-square, everything off both centre lines. User space, y up. */
const W = 300, H = 400;
const SECRET = { x: 120, y: 90, w: 120, h: 30 };
const MARK = { x: 30, y: 330, w: 60, h: 20 };
/** Display space (y down), 5 pt larger than the secret on every side. */
const COVER = { x: SECRET.x - 5, y: H - SECRET.y - SECRET.h - 5, w: SECRET.w + 10, h: SECRET.h + 10 };

const box = (r: { x: number; y: number; w: number; h: number }, s = 1): string =>
  `${r.x / s} ${r.y / s} ${r.w / s} ${r.h / s} re f`;
const DRAW = `0 0 1 rg ${box(MARK)} 1 0 0 rg ${box(SECRET)}`;
const SCALED = `0 0 1 rg ${box(MARK, 0.25)} 1 0 0 rg ${box(SECRET, 0.25)}`;
const flip = (r: { x: number; y: number; w: number; h: number }): string => `${r.x} ${H - r.y - r.h} ${r.w} ${r.h} re f`;

const SHAPES: Record<string, string> = {
  'CONTROL — balanced': `q ${DRAW} Q`,
  'a scale, then a q never closed': `0.25 0 0 0.25 0 0 cm q ${SCALED}`,
  'a flip, then a q never closed': `1 0 0 -1 0 ${H} cm q 0 0 1 rg ${flip(MARK)} 1 0 0 rg ${flip(SECRET)}`,
  'one Q too many, then a scale': `Q 0.25 0 0 0.25 0 0 cm ${SCALED}`,
  'three Q too many, then a scale': `Q Q Q 0.25 0 0 0.25 0 0 cm ${SCALED}`,
  'a clip under a q never closed': `${DRAW} 0 0 20 20 re W n q`,
  'cut inside a string': `${DRAW} BT /F1 12 Tf 50 50 Td (Hello wor`,
  'cut inside a hex string': `${DRAW} BT /F1 12 Tf 50 50 Td <48656c6c`,
  'cut inside an array': `${DRAW} BT /F1 12 Tf 50 50 Td [(Hel) 20 (lo)`,
  'cut inside a dictionary': `${DRAW} /Span << /ActualText (x) /MCID`,
  'an inline image with no EI': `${DRAW} BI /W 8 /H 8 /BPC 8 /CS /RGB ID abcdefgh`,
  'a hidden layer never closed': `${DRAW} /OC /MC0 BDC`,
  'twelve malformed path operators': `${DRAW} ${'1 l '.repeat(12)}`,
};

async function build(content: string): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFArray, StandardFonts } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const page = doc.addPage([W, H]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: 'hidden' }));
  const off = PDFArray.withContext(ctx);
  off.push(ocg);
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocg], D: { OFF: off } }));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font.ref }, Properties: { MC0: ocg } }));
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
  return doc.save({ useObjectStreams: false });
}

const cover = (color = '#000000'): PDFElement =>
  new RedactionElement(COVER.x, COVER.y, COVER.w, COVER.h, 'p1', color) as unknown as PDFElement;

async function service(content: string, elements: PDFElement[]): Promise<{ svc: ExportService; errors: string[] }> {
  const bytes = await build(content);
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  const errors: string[] = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 1, currentPageIndex: 0,
      pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 }],
      sourcePdfs: new Map([['s1', { bytes, doc }]]),
      watermark: { enabled: false }, bates: { enabled: false },
    },
    elements, formValues: {}, currentFilename: 'x.pdf', exportPassword: null,
    inkLayer: { getStrokes: () => [] },
    reportError: {
      info() {}, warn() {},
      silent(e: unknown, m?: string) { errors.push(`silent ${m ?? ''} ${String(e)}`); },
      error(key: string, e?: unknown) { errors.push(`${key} ${String(e ?? '')}`); },
    },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext;
  return { svc: new ExportService(ctx), errors };
}

type Picker = typeof globalThis & { showSaveFilePicker?: unknown };
const ORIGINAL_PICKER = (globalThis as Picker).showSaveFilePicker;
afterEach(() => { (globalThis as Picker).showSaveFilePicker = ORIGINAL_PICKER; });

/** Run one export and return what it saved. The image export saves inside a `toBlob` callback it does not await. */
async function saved(errors: string[], run: () => Promise<void>): Promise<Blob> {
  let out: Blob | undefined;
  (globalThis as Picker).showSaveFilePicker = () => Promise.resolve({
    name: 'out',
    createWritable: () => Promise.resolve({
      write: (d: Blob | ArrayBuffer) => { out = d instanceof Blob ? d : new Blob([d]); return Promise.resolve(); },
      close: () => Promise.resolve(),
    }),
  });
  await run();
  await expect.poll(() => out !== undefined || errors.length > 0, { timeout: 20_000 }).toBe(true);
  if (!out) throw new Error(`nothing was saved: ${errors.join('; ')}`);
  return out;
}

interface Count { red: number; black: number; blue: number; perPoint: number }

function count(cx: CanvasRenderingContext2D, w: number, h: number, scale: number): Count {
  const d = cx.getImageData(0, 0, w, h).data;
  let red = 0, black = 0, blue = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 110) red++;
    else if (d[i] < 70 && d[i + 1] < 70 && d[i + 2] < 70) black++;
    else if (d[i] < 110 && d[i + 1] < 110 && d[i + 2] > 150) blue++;
  }
  return { red, black, blue, perPoint: scale * scale };
}

async function countPdf(blob: Blob): Promise<Count> {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const pg = await pdf.getPage(1);
  const vp = pg.getViewport({ scale: 2 });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  await pg.render({ canvas: c, viewport: vp }).promise;
  return count(cx, c.width, c.height, 2);
}

async function countImage(src: Blob | string, scale: number): Promise<Count> {
  const bmp = await createImageBitmap(typeof src === 'string' ? await (await fetch(src)).blob() : src);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  cx.drawImage(bmp, 0, 0);
  return count(cx, c.width, c.height, scale);
}

function expectCovered(n: Count): void {
  expect(n.red, 'secret pixels left in the output').toBe(0);
  expect(n.black / n.perPoint, 'the burn, in square points').toBeGreaterThan(COVER.w * COVER.h * 0.95);
  expect(n.black / n.perPoint, 'one burn, where it was drawn').toBeLessThan(COVER.w * COVER.h * 1.05);
  expect(n.blue / n.perPoint, 'the marker clear of the redaction').toBeGreaterThan(MARK.w * MARK.h * 0.9);
}

describe('the burn lands on its content whatever the source stream leaves behind', () => {
  for (const [name, content] of Object.entries(SHAPES)) {
    it(name, async () => {
      // The fixture is what it claims: without the redaction, the secret is plainly on the page.
      const shown = await countPdf(new Blob([(await build(content)) as BlobPart]));
      expect(shown.red / shown.perPoint).toBeGreaterThan(SECRET.w * SECRET.h * 0.95);

      const { svc, errors } = await service(content, [cover()]);
      expectCovered(await countPdf(await saved(errors, () => svc.downloadPage(0))));
      expect(errors).toEqual([]);
    });
  }
});

describe('every export path covers it', () => {
  const PATHS: Record<string, (svc: ExportService) => Promise<void>> = {
    'Download': s => s.downloadPDF(),
    'Extract pages': s => s.downloadPageRange([0]),
    'Flatten': s => s.downloadFlattened(),
    'Sanitize': s => s.sanitizeAndDownload(),
    'Compress, lossless': s => s.compressAndDownload({ mode: 'lossless' }),
    'Compress to images': s => s.compressAndDownload({ mode: 'lossy', dpi: 144, quality: 0.95 }),
  };
  for (const shape of ['a scale, then a q never closed', 'cut inside a string']) {
    for (const [name, run] of Object.entries(PATHS)) {
      it(`${name} — ${shape}`, async () => {
        const { svc, errors } = await service(SHAPES[shape], [cover()]);
        expectCovered(await countPdf(await saved(errors, () => run(svc))));
      });
    }
    it(`Page as image — ${shape}`, async () => {
      const { svc, errors } = await service(SHAPES[shape], [cover()]);
      expectCovered(await countImage(await saved(errors, () => svc.downloadPageAsImage(0, { scale: 2, format: 'png' })), 2));
    });
    it(`Thumbnail — ${shape}`, async () => {
      const { svc } = await service(SHAPES[shape], [cover()]);
      expectCovered(await countImage(await svc.renderThumbnailWithOverlays(0, 1) as string, 1));
    });
  }
});

describe('the other overlays of a redacted page land where they were drawn too', () => {
  it('a highlight clear of the redaction keeps its size and place', async () => {
    const hl = Object.assign(new HighlightElement(40, 120, 110, 40, 'p1'), { color: '#0000ff', opacity: 1 }) as unknown as PDFElement;
    const { svc, errors } = await service(SHAPES['a scale, then a q never closed'], [hl, cover()]);
    const n = await countPdf(await saved(errors, () => svc.downloadPage(0)));
    expect(n.red).toBe(0);
    expect(n.blue / n.perPoint).toBeGreaterThan((110 * 40 + MARK.w * MARK.h) * 0.95);
  });
});

// The same streams displaced every overlay of a page that has NO redaction, and that page is exported as a page, not
// as an image: the highlight came out small, clipped, hidden or not at all.
describe('an overlay on a page with no redaction lands where it was drawn', () => {
  const highlight = (): PDFElement =>
    Object.assign(new HighlightElement(150, 60, 110, 40, 'p1'), { color: '#0000ff', opacity: 1 }) as unknown as PDFElement;
  for (const [name, content] of Object.entries(SHAPES)) {
    // pdf.js drops the rest of the page there, ours included; nothing written after it can be read.
    const run = name === 'twelve malformed path operators' ? it.fails : it;
    run(name, async () => {
      for (const go of [(s: ExportService) => s.downloadPDF(), (s: ExportService) => s.downloadPage(0)]) {
        const { svc, errors } = await service(content, [highlight()]);
        const n = await countPdf(await saved(errors, () => go(svc)));
        expect(errors).toEqual([]);
        expect(n.red / n.perPoint, 'the page keeps its own content').toBeGreaterThan(SECRET.w * SECRET.h * 0.95);
        expect(n.blue / n.perPoint).toBeGreaterThan((110 * 40 + MARK.w * MARK.h) * 0.95);
        expect(n.blue / n.perPoint).toBeLessThan((110 * 40 + MARK.w * MARK.h) * 1.05);
      }
    });
  }
});
