/**
 * core-14 and core-24 in real pdf.js and a real canvas. pdf.js paints a heavy page in slices, so moving on to a blank
 * page while one is still painting let its remaining slices land on the blank page (the canvas is shared). And a
 * blank page turned with the rotate button is judged where it ships: the thumbnail and the exported PDF.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFRenderer } from '../../src/infra/pdfRenderer';
import { DocumentModel } from '../../src/core/documentModel';
import { HistoryManager } from '../../src/core/historyManager';
import { PageService, type IPageContext } from '../../src/core/pageService';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { InkLayer } from '../../src/infra/inkLayer';
import { RedactionElement } from '../../src/elements/redactionElement';
import type { PDFElement } from '../../src/elements/annotationElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl;

/** Red over the whole page, `rects` times: enough operators that pdf.js needs many slices. */
async function redPdf(rects: number): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  for (let i = 0; i < rects; i++) page.drawRectangle({ x: 0, y: 0, width: 600, height: 800, color: rgb(1, 0, 0) });
  return doc.save();
}

function pixel(canvas: HTMLCanvasElement, x: number, y: number): number[] {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return Array.from((ctx as CanvasRenderingContext2D).getImageData(x, y, 1, 1).data);
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > 20_000) throw new Error(`never: ${what}`);
    await new Promise(res => { setTimeout(res, 1); });
  }
}

const WHITE = [255, 255, 255, 255];

describe('a blank page opened while the previous page is still painting (core-14)', () => {
  it('ends up white, at its own size, and so does its caller\'s promise', async () => {
    const bytes = await redPdf(12000);
    const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
    const model = new DocumentModel();
    model.addPagesFrom(model.addSourcePdf(doc, bytes, 'a.pdf').id);
    model.addBlankPage(300, 400);
    const canvas = document.createElement('canvas');
    const renderer = new PDFRenderer(canvas);
    renderer.setModel(model);

    let slowDone = false;
    const slow = renderer.renderPageAtIndex(0).then(() => { slowDone = true; });
    await until(() => canvas.width === 600, 'the slow page starts painting');
    const blank = renderer.renderPageAtIndex(1);
    expect(slowDone).toBe(false); // or the case proves nothing
    await blank;
    expect([canvas.width, canvas.height]).toEqual([300, 400]);
    expect(pixel(canvas, 10, 10)).toEqual(WHITE);
    await slow;
    await new Promise(res => { setTimeout(res, 100); });
    expect([canvas.width, canvas.height]).toEqual([300, 400]);
    expect(pixel(canvas, 10, 10)).toEqual(WHITE);
    expect(pixel(canvas, 290, 390)).toEqual(WHITE);
    await doc.loadingTask.destroy();
  }, 60_000);

  it('a PDF page queued behind the slow one does not paint over a blank page asked for after it', async () => {
    const bytes = await redPdf(12000);
    const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
    const model = new DocumentModel();
    const src = model.addSourcePdf(doc, bytes, 'a.pdf');
    model.addPagesFrom(src.id);
    model.addPagesFrom(src.id);
    model.addBlankPage(300, 400);
    const canvas = document.createElement('canvas');
    const renderer = new PDFRenderer(canvas);
    renderer.setModel(model);
    const all = [renderer.renderPageAtIndex(0), renderer.renderPageAtIndex(1), renderer.renderPageAtIndex(2)];
    await Promise.all(all);
    expect([canvas.width, canvas.height]).toEqual([300, 400]);
    expect(pixel(canvas, 10, 10)).toEqual(WHITE);
    await doc.loadingTask.destroy();
  }, 60_000);
});

describe('a blank page still waiting for the canvas when its document is closed (core-14)', () => {
  it('is not painted on the canvas the close has just cleared', async () => {
    const bytes = await redPdf(12000);
    const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
    const model = new DocumentModel();
    model.addPagesFrom(model.addSourcePdf(doc, bytes, 'a.pdf').id);
    model.addBlankPage(300, 400);
    const canvas = document.createElement('canvas');
    const renderer = new PDFRenderer(canvas);
    renderer.setModel(model);
    let slowDone = false;
    const slow = renderer.renderPageAtIndex(0).then(() => { slowDone = true; });
    await until(() => canvas.width === 600, 'the slow page starts painting');
    const blank = renderer.renderPageAtIndex(1);
    expect(slowDone).toBe(false); // or the case proves nothing
    // What closing a document does: switch the model, release its pdf.js documents, clear the canvas.
    renderer.setModel(new DocumentModel());
    const released = doc.loadingTask.destroy();
    (canvas.getContext('2d') as CanvasRenderingContext2D).clearRect(0, 0, canvas.width, canvas.height);
    await Promise.all([slow, blank, released]); // both settle quietly
    await new Promise(res => { setTimeout(res, 100); });
    expect(pixel(canvas, 10, 10)).toEqual([0, 0, 0, 0]);
  }, 60_000);
});

describe('a turned blank page (core-24)', () => {
  it('exports and previews turned, with its annotation turned with it', async () => {
    const model = new DocumentModel();
    const page = model.addBlankPage(300, 400);
    const elements: PDFElement[] = [new RedactionElement(20, 30, 100, 40, page.id, '#000000')];
    const ctx = {
      documentModel: model, elements, historyManager: new HistoryManager(50, () => {}), inkLayer: new InkLayer(),
      reportError: { info() {}, warn() {}, error(k: string, e: unknown) { throw e ?? new Error(k); }, silent() {} },
      renderInkLayer() {}, invalidateThumbnail() {}, onPageStructureChange: () => Promise.resolve(),
    };
    await new PageService(ctx as unknown as IPageContext).rotatePage(page.id, 90);

    const renderer = new PDFRenderer(document.createElement('canvas'));
    renderer.setModel(model);
    const thumb = new Image();
    thumb.src = await renderer.generateThumbnail(0, 1);
    await thumb.decode();
    expect([thumb.width, thumb.height]).toEqual([400, 300]);

    const bytes = await new ExportService({
      ...ctx, renderer, formValues: {}, exportPassword: null, currentFilename: 'a.pdf', cleanEmptyTextElements() {},
      progress: { begin: () => ({ done() {}, failed() {}, update() {} }) },
    } as unknown as IExportContext).assemblePdfBytes();
    const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
    const out = await doc.getPage(1);
    const viewport = out.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    await out.render({ canvas, viewport }).promise;
    expect([canvas.width, canvas.height]).toEqual([400, 300]);
    // The box 20..120 × 30..70 of a 300×400 page, turned 90° clockwise: (x, y) → (400 − y, x) = 330..370 × 20..120.
    const black = [0, 0, 0, 255];
    for (const [x, y] of [[332, 22], [368, 118], [350, 70]]) expect(pixel(canvas, x, y)).toEqual(black);
    for (const [x, y] of [[327, 70], [373, 70], [350, 17], [350, 123], [60, 50]]) expect(pixel(canvas, x, y)).toEqual(WHITE);
    await doc.loadingTask.destroy();
  }, 60_000);
});
