/**
 * The layered render of a redacted page (`src/export/redactionLayers.ts`), in real Chrome.
 *
 * 1. PARITY — on an ordinary page it must show what one page holding everything showed: source content,
 *    then the overlays in stacking order, then the source annotations, blend modes included. The oracle is
 *    that one page, built here from the same exported bake and rendered by pdf.js.
 * 2. An annotation that paints outside its /Rect (pdf.js moves the rectangle of an Ink, Line, PolyLine or
 *    Polygon with no appearance onto its strokes) escapes the /Rect test and must still not show over the burn.
 * 3. FAIL CLOSED — a burn that was not painted gives an error and no file, on every kind of output.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { PDFDocument, PDFName, PDFPage, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { buildPageOverlays, getPageCropBox, stripRedactedAnnotations } from '../../src/export/exportPipeline';
import { RedactionElement } from '../../src/elements/redactionElement';
import { HighlightElement } from '../../src/elements/highlightElement';
import { TextElement } from '../../src/elements/textElement';
import type { PDFElement } from '../../src/elements/annotationElement';
import type { DocumentPage } from '../../src/core/documentModel';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const W = 300, H = 400;
const WATERMARK = { enabled: true, text: 'DRAFT', opacity: 0.25, angle: -45, color: '#c00000', fontSize: 30, density: 3 };
const BATES = { enabled: true, prefix: 'P', startNumber: 1, digits: 4, position: 'bottom-right', fontSize: 10, color: '#000000', mode: 'bates' };

interface Opts { rotate?: number; annots?: string; blend?: boolean }

/** Black text, a colour block, and annotations: a Multiply highlight over the text, an opaque box, or `annots`. */
async function build(o: Opts = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([W, H]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  for (let i = 0; i < 12; i++) page.drawText(`Line ${i} of ordinary body text, measured`, { x: 22, y: 370 - i * 27, size: 13, font });
  page.drawRectangle({ x: 200, y: 40, width: 61, height: 47, color: rgb(0.1, 0.6, 0.3), ...(o.blend ? { blendMode: 'Multiply' as never } : {}) });
  if (o.rotate) page.setRotation(degrees(o.rotate));
  const stamp = (rect: number[], fill: string, blend: string) => ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Highlight', Rect: rect, F: 4,
    // pdf.js shows no Highlight without /QuadPoints: until they were added, the parity below compared pages with neither.
    QuadPoints: [rect[0], rect[3], rect[2], rect[3], rect[0], rect[1], rect[2], rect[1]],
    AP: { N: ctx.register(ctx.stream(`/G gs ${fill} rg 0 0 ${rect[2] - rect[0]} ${rect[3] - rect[1]} re f`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]],
      Resources: { ExtGState: { G: { Type: 'ExtGState', BM: blend } } },
    })) },
  }));
  const list = o.annots
    ? [ctx.register(ctx.obj({ Type: 'Annot', F: 4, C: [1, 0, 0], BS: { W: 6 }, ...STROKED[o.annots] }))]
    : [stamp([20, 362, 180, 384], '1 0.9 0', 'Multiply'), stamp([24, 254, 74, 276], '0 0.7 0.9', 'Normal')];
  page.node.set(PDFName.of('Annots'), ctx.obj(list));
  return doc.save({ useObjectStreams: false });
}

/** Strokes crossing the redaction, with a /Rect that says nothing about them. */
const STROKED: Record<string, Record<string, never>> = {
  'Ink, empty /Rect': { Subtype: 'Ink', Rect: [0, 0, 0, 0], InkList: [[70, 200, 230, 200]] },
  'Ink, far /Rect': { Subtype: 'Ink', Rect: [5, 5, 20, 20], InkList: [[70, 200, 230, 200]] },
  'Line': { Subtype: 'Line', Rect: [0, 0, 0, 0], L: [70, 200, 230, 200] },
  'PolyLine': { Subtype: 'PolyLine', Rect: [0, 0, 0, 0], Vertices: [70, 200, 150, 205, 230, 200] },
  'Polygon': { Subtype: 'Polygon', Rect: [0, 0, 0, 0], Vertices: [70, 195, 150, 215, 230, 195] },
} as never;

const text = (t: string, x: number, y: number): PDFElement =>
  Object.assign(new TextElement(x, y, 'p1'), { text: t, fontSize: 18, color: '#d02020' }) as unknown as PDFElement;
const redaction = (x: number, y: number, w: number, h: number, rotation = 0): PDFElement =>
  Object.assign(new RedactionElement(x, y, w, h, 'p1', '#202020'), { rotation }) as unknown as PDFElement;

async function service(bytes: Uint8Array, elements: PDFElement[], page: Partial<DocumentPage> = {}, marks = false) {
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  const errors: string[] = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const strokes = marks ? [{ type: 'ink', width: 4, color: '#0040ff', points: [{ x: 30, y: 180 }, { x: 260, y: 230 }] }] : [];
  const ctx = {
    documentModel: {
      pageCount: 1, currentPageIndex: 0,
      pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0, ...page }],
      sourcePdfs: new Map([['s1', { bytes, doc }]]),
      watermark: marks ? WATERMARK : { enabled: false }, bates: marks ? BATES : { enabled: false },
    },
    elements, formValues: {}, currentFilename: 'x.pdf', exportPassword: null,
    inkLayer: { getStrokes: () => strokes },
    reportError: { info() {}, warn(k: string) { errors.push(k); }, silent() {}, error(k: string) { errors.push(k); } },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext;
  return { svc: new ExportService(ctx), ctx, errors };
}

type Picker = typeof globalThis & { showSaveFilePicker?: unknown };
const ORIGINAL_PICKER = (globalThis as Picker).showSaveFilePicker;
afterEach(() => { (globalThis as Picker).showSaveFilePicker = ORIGINAL_PICKER; vi.restoreAllMocks(); });

/** Run one export; the blob it saved, or null once it reported an error instead. */
async function saved(errors: string[], run: () => Promise<void>): Promise<Blob | null> {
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
  return out ?? null;
}

async function pixels(src: Blob | HTMLCanvasElement): Promise<ImageData> {
  const img = src instanceof Blob ? await createImageBitmap(src) : src;
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  cx.drawImage(img, 0, 0);
  return cx.getImageData(0, 0, c.width, c.height);
}

/** Everything on ONE page, the way every export used to bake it. */
async function onePage(bytes: Uint8Array, ctx: IExportContext, scale: number): Promise<ImageData> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(0);
  const docPage = ctx.documentModel.pages[0];
  const sourceRot = page.getRotation().angle, userRot = docPage.rotation ?? 0;
  await stripRedactedAnnotations(page, ctx.elements, 'p1', getPageCropBox(page), (sourceRot + userRot) % 360);
  await buildPageOverlays({
    pdfDoc: doc, page, docPage, elements: ctx.elements, pdfLib: { rgb, degrees, StandardFonts } as never, userRot, sourceRot,
    watermark: ctx.documentModel.watermark, inkLayer: ctx.inkLayer, reportError: ctx.reportError,
    bates: ctx.documentModel.bates, pageNumber: 1, pageCount: 1,
  });
  const pdf = await pdfjsLib.getDocument({ data: await doc.save({ useObjectStreams: false }) }).promise;
  const pg = await pdf.getPage(1);
  const vp = pg.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  c.getContext('2d');
  await pg.render({ canvas: c, viewport: vp }).promise;
  return pixels(c);
}

function worstDiff(a: ImageData, b: ImageData): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
  return worst;
}

const red = (d: ImageData): number => {
  let n = 0;
  for (let i = 0; i < d.data.length; i += 4) if (d.data[i] > 150 && d.data[i + 1] < 110 && d.data[i + 2] < 110) n++;
  return n;
};

const yellow = (d: ImageData): number => {
  let n = 0;
  for (let i = 0; i < d.data.length; i += 4) if (d.data[i] > 200 && d.data[i + 1] > 180 && d.data[i + 2] < 60) n++;
  return n;
};

describe('an ordinary redacted page keeps its pixels and its stacking order', () => {
  const CASES: Array<[string, Opts, Partial<DocumentPage>, number]> = [
    ['upright', {}, {}, 2],
    ['upright, at a fractional scale', {}, {}, 1.37],
    ['a page whose own content blends', { blend: true }, {}, 2],
    ['/Rotate 90', { rotate: 90 }, {}, 2],
    ['turned by the user', {}, { rotation: 270 }, 2],
    ['cropped', {}, { crop: { x: 15, y: 10, width: 250.5, height: 330.25 } }, 2],
    ['/Rotate 180 and cropped', { rotate: 180 }, { crop: { x: 15, y: 10, width: 250, height: 330 } }, 2],
  ];
  for (const [name, opts, page, scale] of CASES) {
    it(name, async () => {
      const bytes = await build(opts);
      // Under the burn, the burn, over the burn, and a translucent highlight across a source annotation.
      const elements = [
        text('BELOW', 70, 150), redaction(60, 145, 170, 50), redaction(90, 260, 70, 30, 25), text('ABOVE', 80, 160),
        new HighlightElement(15, 118, 90, 40, 'p1', '#ff00ff', 0.4) as unknown as PDFElement,
      ];
      const { svc, ctx, errors } = await service(bytes, elements, page, true);
      const blob = await saved(errors, () => svc.downloadPageAsImage(0, { scale, format: 'png' }));
      expect(errors).toEqual([]);
      const now = await pixels(blob as Blob);
      // The text over the burn is there (red ink on the dark box), so the parity is not of two empty boxes.
      expect(red(now)).toBeGreaterThan(50);
      expect(yellow(now), 'the source highlight').toBeGreaterThan(300);
      expect(worstDiff(now, await onePage(bytes, ctx, scale))).toBeLessThanOrEqual(3);
    });
  }
});

// An opaque canvas gets subpixel text smoothing where the system uses it, and the coloured fringes would be saved into
// the file. pdf.js makes a canvas opaque unless it already has a context, so this pins the cause: the fringes themselves
// show only on such a system (CI's Google Chrome, 2026-12-22; here with fontconfig rgba=rgb).
it('every layer is drawn on a canvas that is not opaque, so the text gets no coloured fringes', async () => {
  const bytes = await build();
  const proto = Object.getPrototypeOf(await (await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise).getPage(1)) as pdfjsLib.PDFPageProxy;
  const render = vi.spyOn(proto, 'render');
  const { svc, errors } = await service(bytes, [redaction(60, 145, 170, 50)]);
  await saved(errors, () => svc.downloadPageAsImage(0, { scale: 2, format: 'png' }));
  expect(errors).toEqual([]);
  const opaque = render.mock.calls.map(([o]) => (o.canvas as HTMLCanvasElement).getContext('2d')?.getContextAttributes().alpha === false);
  expect(opaque).toEqual([false, false, false]); // content, overlays, annotations
});

describe('an annotation painted outside its /Rect does not show over the burn', () => {
  for (const kind of Object.keys(STROKED)) {
    it(kind, async () => {
      const bytes = await build({ annots: kind });
      // Without a redaction pdf.js does paint it, across the area the redaction will cover.
      const bare = await service(bytes, [text('x', 5, 380)]);
      const plain = await saved(bare.errors, () => bare.svc.downloadPageAsImage(0, { scale: 2, format: 'png' }));
      expect(red(await pixels(plain as Blob))).toBeGreaterThan(300);

      const { svc, errors } = await service(bytes, [redaction(50, 170, 200, 60)]);
      const image = await saved(errors, () => svc.downloadPageAsImage(0, { scale: 2, format: 'png' }));
      expect(errors).toEqual([]);
      expect(red(await pixels(image as Blob))).toBe(0);
      const pdf = await saved(errors, () => svc.downloadPage(0));
      const out = await pdfjsLib.getDocument({ data: new Uint8Array(await (pdf as Blob).arrayBuffer()) }).promise;
      const pg = await out.getPage(1);
      const c = document.createElement('canvas');
      c.width = W * 2; c.height = H * 2;
      await pg.render({ canvas: c, viewport: pg.getViewport({ scale: 2 }) }).promise;
      expect(red(await pixels(c))).toBe(0);
    });
  }
});

describe('a burn that is not there stops the export', () => {
  const RUNS: Record<string, (s: ExportService) => Promise<void>> = {
    'Download': s => s.downloadPDF(),
    'Download page': s => s.downloadPage(0),
    'Flatten': s => s.downloadFlattened(),
    'Sanitize': s => s.sanitizeAndDownload(),
    'Compress': s => s.compressAndDownload({ mode: 'lossless' }),
    'Page as image': s => s.downloadPageAsImage(0),
  };
  for (const [name, run] of Object.entries(RUNS)) {
    it(`${name}: no file, and a message that says why`, async () => {
      const { svc, errors } = await service(await build(), [redaction(60, 145, 170, 50)]);
      vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(() => {});
      expect(await saved(errors, () => run(svc))).toBeNull();
      expect(errors).toEqual(['toast.redactionNotCovered']);
    });
  }

  it('the thumbnail rejects, so the panel shows "preview unavailable" and not the bare page', async () => {
    const { svc } = await service(await build(), [redaction(60, 145, 170, 50)]);
    vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(() => {});
    await expect(svc.renderThumbnailWithOverlays(0)).rejects.toThrow(/redacted page 1/);
  });

  const BOXES: Record<string, PDFElement[]> = {
    'turned, off the edge, off the page': [redaction(60.3, 145.7, 170.2, 50.9, 33), redaction(-20, -20, 60, 45, 10), redaction(280, 350, 100, 100), redaction(500, 500, 20, 20)],
    'no width, one point': [redaction(100, 100, 0, 20), redaction(150, 90, 1, 1)],
    'dragged up and to the left': [redaction(200, 200, -60, -30), redaction(100, 300, -50, 40, 25)],
  };
  for (const [name, boxes] of Object.entries(BOXES)) {
    it(`CONTROL: a box is not mistaken for a missing burn — ${name}`, async () => {
      for (const rotation of [0, 90, 180, 270]) {
        const { svc, errors } = await service(await build(), boxes, { rotation });
        expect(await saved(errors, () => svc.downloadPageAsImage(0, { scale: 2 }))).not.toBeNull();
        expect(await svc.renderThumbnailWithOverlays(0)).toMatch(/^data:image\/jpeg/);
        expect(errors).toEqual([]);
      }
    });
  }
});
