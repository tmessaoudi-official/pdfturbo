/**
 * Sanitize-and-download end-to-end (real Chrome): a real pdf-lib assemble
 * (ExportService.assemblePdfBytes) → sanitizePdf (dynamically imported) → Blob
 * download. jsdom covers sanitizePdf's catalog-level stripping against a crafted
 * dirty PDF (pdfSanitizer.test.ts); this asserts the WIRED export path works in
 * the bundled browser — the lazy chunk loads, the download fires with the right
 * name, the bytes are a valid PDF, and pdf-lib's own /Info Producer stamp on the
 * assembled document is gone (proving the scrub actually ran on real output).
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { ExportService, type IExportContext } from '../../src/export/exportService';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

/** A source PDF carrying identifying metadata + an OpenAction (JS) on the catalog. */
async function makeDirtySourceBytes(): Promise<Uint8Array> {
  const { PDFDocument, PDFName } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  doc.addPage([420, 595]);
  doc.setTitle('Confidential Source');
  doc.setAuthor('Jane Doe');
  doc.catalog.set(PDFName.of('OpenAction'), doc.context.register(doc.context.obj({ S: 'JavaScript', JS: 'app.alert(1)' })));
  return doc.save({ useObjectStreams: false });
}

interface Probe {
  svc: ExportService;
  infos: string[];
  errors: string[];
  downloaded: { blob: Blob; filename: string }[];
}

function buildProbe(srcBytes: Uint8Array): Probe {
  const infos: string[] = [];
  const errors: string[] = [];
  const downloaded: { blob: Blob; filename: string }[] = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 1,
      pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 }],
      sourcePdfs: new Map([['s1', { bytes: srcBytes }]]),
      watermark: { enabled: false },
    },
    elements: [],
    formValues: {},
    currentFilename: 'secret.pdf',
    exportPassword: null,
    inkLayer: { getStrokes: () => [] },
    reportError: {
      info: (k: string) => infos.push(k),
      warn: () => {},
      error: (k: string, e?: unknown) => errors.push(`${k}: ${e instanceof Error ? e.message : String(e)}`),
    },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {},
    renderCurrentPage: () => Promise.resolve(),
    rebuildElementLayer() {},
  } as unknown as IExportContext;
  const svc = new ExportService(ctx);
  (svc as unknown as { _downloadBlob: (b: Blob, f: string) => void })._downloadBlob = (blob, filename) =>
    downloaded.push({ blob, filename });
  return { svc, infos, errors, downloaded };
}

describe('sanitizeAndDownload (real Chrome)', () => {
  it('assembles, sanitizes, and downloads a clean PDF', async () => {
    const { PDFDocument } = await import('@cantoo/pdf-lib');
    const probe = buildProbe(await makeDirtySourceBytes());

    await probe.svc.sanitizeAndDownload();

    expect(probe.errors).toEqual([]);
    expect(probe.infos).toContain('toast.sanitized');
    expect(probe.downloaded).toHaveLength(1);
    expect(probe.downloaded[0].filename).toBe('secret-sanitized.pdf');

    const buf = new Uint8Array(await probe.downloaded[0].blob.arrayBuffer());
    expect(String.fromCharCode(buf[0], buf[1], buf[2], buf[3])).toBe('%PDF');

    // The scrub ran on the assembled output: pdf-lib's Producer stamp is gone.
    const re = await PDFDocument.load(buf, { updateMetadata: false });
    expect(re.getProducer()).toBeUndefined();
    expect(re.getTitle()).toBeUndefined();
    expect(re.getPageCount()).toBe(1);
  });
});

describe('a photo with EXIF (real Chrome)', () => {
  const SECRET = 'GPS-SECRET-48.8584N-Jane-Doe';
  const QUAD = ['#dc2828', '#28b43c', '#2846dc', '#e6d228']; // top left, top right, bottom left, bottom right

  /** A 160 × 80 quadrant JPEG whose EXIF says "turn 90° to display" (Orientation 6) and names a place and a person. */
  async function phonePhoto(): Promise<Uint8Array> {
    const c = document.createElement('canvas');
    c.width = 160; c.height = 80;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    QUAD.forEach((color, i) => { g.fillStyle = color; g.fillRect((i % 2) * 80, Math.floor(i / 2) * 40, 80, 40); });
    const blob = await new Promise<Blob>(res => { c.toBlob(b => res(b as Blob), 'image/jpeg', 0.95); });
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
    const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, ...new TextEncoder().encode(SECRET)];
    const len = payload.length + 2;
    return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...payload, ...jpeg.slice(2)]);
  }

  async function pixels(bytes: Uint8Array): Promise<{ data: Uint8ClampedArray; at: (x: number, y: number) => number[] }> {
    const task = pdfjsLib.getDocument({ data: bytes.slice() });
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    const g = canvas.getContext('2d') as CanvasRenderingContext2D;
    await page.render({ canvas, canvasContext: g, viewport }).promise;
    const { data } = g.getImageData(0, 0, canvas.width, canvas.height);
    await task.destroy();
    return { data, at: (x, y) => Array.from(data.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3)) };
  }

  it('leaves the sanitized copy without the EXIF, and the picture is drawn exactly as before, unturned', async () => {
    const { PDFDocument } = await import('@cantoo/pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 120]);
    page.drawImage(await doc.embedJpg(await phonePhoto()), { x: 20, y: 20, width: 160, height: 80 });
    const src = await doc.save({ useObjectStreams: false });
    const latin = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
    expect(latin(src)).toContain(SECRET);

    const probe = buildProbe(src);
    await probe.svc.sanitizeAndDownload();
    expect(probe.errors).toEqual([]);
    const out = new Uint8Array(await probe.downloaded[0].blob.arrayBuffer());
    expect(latin(out)).not.toContain(SECRET);

    const [before, after] = [await pixels(src), await pixels(out)];
    expect(after.data).toEqual(before.data);
    QUAD.forEach((color, i) => {
      const got = after.at(60 + (i % 2) * 80, 40 + Math.floor(i / 2) * 40);
      [1, 3, 5].forEach((o, c) => expect(Math.abs(got[c] - parseInt(color.slice(o, o + 2), 16)), `quadrant ${i}: ${got}`).toBeLessThan(12));
    });
  });
});
