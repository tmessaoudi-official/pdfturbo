/**
 * A redaction must cover a form field or an annotation that the export draws INTO the page (real Chrome).
 *
 * Typing in a form, and "Flatten & download", make the export write field values and annotation appearances
 * as page content before the page is split into layers (`redactionLayers.ts`). They were appended to the
 * source page's own stream, so whatever that stream left open moved them away from the burn: a typed number
 * under a redaction was exported in clear, at half size, elsewhere on the page. The same goes for one
 * appearance leaving a state behind for the next.
 *
 * 1. Every path, on a balanced page and on two that leave a scale or a clip open: no secret pixel anywhere,
 *    the burn where it was drawn, and a field clear of the redaction still shown in its own place.
 * 2. Parity: away from the redaction, the page is the one exported without it, blend modes included.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { PDFDocument, PDFName, StandardFonts, rgb, type PDFRef } from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { RedactionElement } from '../../src/elements/redactionElement';
import type { PDFElement } from '../../src/elements/annotationElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const W = 300, H = 400;
/** User space, y up. Off both centre lines, and clear of each other's half- and quarter-size images. */
const SECRET = { x: 140, y: 250, w: 130, h: 26 };
const CLEAR = { x: 30, y: 60, w: 90, h: 24 };

/** Page contents drawing the same black line; the last two leave a state open. */
const CONTENT: Record<string, string> = {
  'balanced': 'q 0 g 20 370 200 4 re f Q',
  'a scale, then a q never closed': '0.5 0 0 0.5 0 0 cm q 0 g 40 740 400 8 re f',
  'a clip under a q never closed': 'q 0 g 20 370 200 4 re f Q 0 200 300 200 re W n q',
};

interface Fixture {
  content: string;
  /** What lies under the redaction, and (in blue) clear of it. */
  kind: 'field' | 'stamp';
  /** Content of an appearance drawn before the others. */
  first?: string;
  blend?: boolean;
}

/** The covered item paints red; the clear one paints blue. */
async function build({ content, kind, first, blend }: Fixture): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([W, H]);
  const ctx = doc.context;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
  const appearance = (ops: string, w: number, h: number, extra = {}): PDFRef => ctx.register(ctx.stream(ops, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], ...extra,
  }));
  const annots: PDFRef[] = [];
  const add = (r: typeof SECRET, n: PDFRef, subtype = 'Stamp') => {
    const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];
    // pdf.js shows no Highlight that has no /QuadPoints.
    const quads = subtype === 'Highlight' ? { QuadPoints: [x0, y1, x1, y1, x0, y0, x1, y0] } : {};
    annots.push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: subtype, Rect: [x0, y0, x1, y1], F: 4, AP: { N: n }, ...quads })));
  };
  if (first !== undefined) add({ x: 5, y: 5, w: 20, h: 20 }, appearance(first, 20, 20));
  if (kind === 'stamp') {
    add(SECRET, appearance(`1 0 0 rg 0 0 ${SECRET.w} ${SECRET.h} re f`, SECRET.w, SECRET.h));
    add(CLEAR, appearance(`0 0 1 rg 0 0 ${CLEAR.w} ${CLEAR.h} re f`, CLEAR.w, CLEAR.h));
  }
  if (blend) {
    // A yellow Multiply highlight over the black line and a translucent box: both must see the page under them.
    const gs = (BM: string, ca: number) => ({ Resources: { ExtGState: { G: { Type: 'ExtGState', BM, ca } } } });
    add({ x: 40, y: 362, w: 100, h: 20 }, appearance('/G gs 1 0.9 0 rg 0 0 100 20 re f', 100, 20, gs('Multiply', 1)), 'Highlight');
    add({ x: 150, y: 355, w: 30, h: 30 }, appearance('/G gs 0 0.6 0 rg 0 0 30 30 re f', 30, 30, gs('Normal', 0.4)));
  }
  if (annots.length) page.node.set(PDFName.of('Annots'), ctx.obj(annots));
  if (kind === 'field') {
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    for (const [name, r, color] of [['secret', SECRET, rgb(1, 0, 0)], ['clear', CLEAR, rgb(0, 0, 1)]] as const) {
      const field = doc.getForm().createTextField(name);
      field.setText('ORIGINAL');
      field.addToPage(page, { x: r.x, y: r.y, width: r.w, height: r.h, borderWidth: 0, textColor: color, font });
    }
  }
  return doc.save({ useObjectStreams: false });
}

const TYPED = { s1: { secret: '123-45-6789', clear: 'SHOWN' } };
/** Display space (y down), 5 pt larger than the secret on every side. */
const cover = (): PDFElement => new RedactionElement(
  SECRET.x - 5, H - SECRET.y - SECRET.h - 5, SECRET.w + 10, SECRET.h + 10, 'p1', '#000000',
) as unknown as PDFElement;

async function service(bytes: Uint8Array, elements: PDFElement[], formValues: Record<string, Record<string, string>>) {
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
    elements, formValues, currentFilename: 'x.pdf', exportPassword: null,
    inkLayer: { getStrokes: () => [] },
    reportError: { info() {}, warn(k: string) { errors.push(k); }, silent(_: unknown, m?: string) { errors.push(m ?? 'silent'); }, error(k: string, e?: unknown) { errors.push(`${k} ${String(e)}`); } },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext;
  return { svc: new ExportService(ctx), errors };
}

type Picker = typeof globalThis & { showSaveFilePicker?: unknown };
const ORIGINAL_PICKER = (globalThis as Picker).showSaveFilePicker;
afterEach(() => { (globalThis as Picker).showSaveFilePicker = ORIGINAL_PICKER; });

/** What one export saved, as pixels at 2 per point. */
async function exported(
  bytes: Uint8Array, elements: PDFElement[], formValues: Record<string, Record<string, string>>, run: (s: ExportService) => Promise<void>,
): Promise<ImageData> {
  const { svc, errors } = await service(bytes, elements, formValues);
  let out: Blob | undefined;
  (globalThis as Picker).showSaveFilePicker = () => Promise.resolve({
    name: 'out',
    createWritable: () => Promise.resolve({
      write: (d: Blob | ArrayBuffer) => { out = d instanceof Blob ? d : new Blob([d]); return Promise.resolve(); },
      close: () => Promise.resolve(),
    }),
  });
  await run(svc);
  await expect.poll(() => out !== undefined || errors.length > 0, { timeout: 20_000 }).toBe(true);
  expect(errors).toEqual([]);
  const blob = out as Blob;
  const c = document.createElement('canvas');
  c.width = W * 2; c.height = H * 2;
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  if (blob.type.startsWith('image/')) {
    cx.drawImage(await createImageBitmap(blob), 0, 0);
  } else {
    const pg = await (await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise).getPage(1);
    await pg.render({ canvas: c, viewport: pg.getViewport({ scale: 2 }) }).promise;
  }
  return cx.getImageData(0, 0, c.width, c.height);
}

/** Pixels of one colour, on the whole page or inside a user-space rect. */
function count(d: ImageData, colour: 'red' | 'blue' | 'black', r = { x: 0, y: 0, w: W, h: H }): number {
  let n = 0;
  for (let y = (H - r.y - r.h) * 2; y < (H - r.y) * 2; y++) {
    for (let x = r.x * 2; x < (r.x + r.w) * 2; x++) {
      const i = (y * d.width + x) * 4, [R, G, B] = [d.data[i], d.data[i + 1], d.data[i + 2]];
      if (colour === 'red' ? R > 150 && G < 130 && B < 130 : colour === 'blue' ? B > 150 && R < 130 && G < 130 : R + G + B < 90) n++;
    }
  }
  return n;
}

function expectCovered(d: ImageData): void {
  expect(count(d, 'red'), 'secret pixels anywhere in the output').toBe(0);
  expect(count(d, 'black', SECRET), 'the burn over the secret').toBe(SECRET.w * SECRET.h * 4);
  const shown = count(d, 'blue', CLEAR);
  expect(shown, 'the item clear of the redaction, in its place').toBeGreaterThan(200);
  expect(count(d, 'blue'), 'and nowhere else').toBe(shown);
}

const flatten = (s: ExportService) => s.downloadFlattened();
const PATHS: Record<string, (s: ExportService) => Promise<void>> = {
  'Download': s => s.downloadPDF(),
  'Extract pages': s => s.downloadPageRange([0]),
  'Export page': s => s.downloadPage(0),
  'Page as image': s => s.downloadPageAsImage(0, { scale: 2, format: 'png' }),
  'Flatten': flatten,
  'Sanitize': s => s.sanitizeAndDownload(),
  'Compress, lossless': s => s.compressAndDownload({ mode: 'lossless' }),
  'Compress to images': s => s.compressAndDownload({ mode: 'lossy', dpi: 144, quality: 0.95 }),
};

describe('a value typed in a covered form field is not in any export', () => {
  for (const [shape, content] of Object.entries(CONTENT)) {
    for (const [name, run] of Object.entries(PATHS)) {
      it(`${name} — ${shape}`, async () => {
        const bytes = await build({ content, kind: 'field' });
        // The value is on the page without the redaction, so the count below is not of an empty field.
        if (shape === 'balanced') expect(count(await exported(bytes, [], TYPED, run), 'red', SECRET)).toBeGreaterThan(200);
        expectCovered(await exported(bytes, [cover()], TYPED, run));
      });
    }
  }
});

describe('a page with no redaction shows what was drawn into it in its place', () => {
  for (const [shape, content] of Object.entries(CONTENT)) {
    for (const [name, run, kind] of [['a typed field', PATHS['Export page'], 'field'], ['a flattened annotation', flatten, 'stamp']] as const) {
      it(`${name} — ${shape}`, async () => {
        const d = await exported(await build({ content, kind }), [], kind === 'field' ? TYPED : {}, run);
        for (const [colour, r] of [['red', SECRET], ['blue', CLEAR]] as const) {
          const shown = count(d, colour, r);
          expect(shown).toBeGreaterThan(200);
          expect(count(d, colour), 'and nowhere else').toBe(shown);
        }
      });
    }
  }
});

describe('Flatten keeps a covered field or annotation under the burn', () => {
  for (const [shape, content] of Object.entries(CONTENT)) {
    it(`a field nobody typed in — ${shape}`, async () => {
      expectCovered(await exported(await build({ content, kind: 'field' }), [cover()], {}, flatten));
    });
    it(`an annotation — ${shape}`, async () => {
      expectCovered(await exported(await build({ content, kind: 'stamp' }), [cover()], {}, flatten));
    });
  }

  // The appearance is the file's too: pdf.js lets it close the states around it and move what follows.
  it('after an annotation whose own drawing closes too many states', async () => {
    const bytes = await build({ content: CONTENT.balanced, kind: 'stamp', first: 'Q Q Q Q 0.5 0 0 0.5 0 0 cm' });
    expectCovered(await exported(bytes, [cover()], {}, flatten));
  });
});

describe('an ordinary redacted page keeps the pixels of what was flattened into it', () => {
  for (const [name, run, formValues, kind] of [
    ['typed fields', PATHS['Export page'], TYPED, 'field'],
    ['typed fields, as an image', PATHS['Page as image'], TYPED, 'field'],
    ['every annotation and field', flatten, {}, 'field'],
    ['every annotation', flatten, {}, 'stamp'],
  ] as const) {
    it(name, async () => {
      const bytes = await build({ content: CONTENT.balanced, kind, blend: true });
      const box = cover();
      const [now, bare] = [await exported(bytes, [box], formValues, run), await exported(bytes, [], formValues, run)];
      let worst = 0;
      for (let y = 0; y < now.height; y++) {
        for (let x = 0; x < now.width; x++) {
          if (x >= box.x * 2 - 1 && x <= (box.x + box.width) * 2 + 1 && y >= box.y * 2 - 1 && y <= (box.y + box.height) * 2 + 1) continue;
          const i = (y * now.width + x) * 4;
          for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(now.data[i + k] - bare.data[i + k]));
        }
      }
      // The highlight is there, over the line: yellow beside it, black where the two cross.
      const at = (x: number, y: number) => [...now.data.slice((((H - y) * 2) * now.width + x * 2) * 4).slice(0, 3)];
      expect(at(60, 378)[2]).toBeLessThan(60);
      expect(Math.max(...at(60, 372))).toBeLessThan(40);
      expect(worst).toBeLessThanOrEqual(3);
    });
  }
});
