/**
 * An export takes seconds, and the document can be closed or replaced meanwhile (by keyboard: the progress overlay stops the
 * pointer only). Both forget the Lock PDF password and the ink of the document they leave, and the export read each of them
 * late — so a locked file was written with NO password, and the pages not yet built lost their ink, under "PDF downloaded!".
 * The watermark and the page numbers were read page by page too, so the last pages came out without them.
 * The real app and the real download; the file is read back.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { clearState } from '../../src/infra/storage';
import { boot, byId, pdfFile } from './_appHarness';

const PASSWORD = 'correct horse 42', PAGES = 120;

async function pdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([300, 200]).drawText(`page ${i + 1}`, { x: 20, y: 150, size: 14 });
  return doc.save();
}

let app: PDFTurboApp;
let files: Blob[];

beforeEach(async () => {
  files = [];
  (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  const real = URL.createObjectURL.bind(URL);
  vi.spyOn(URL, 'createObjectURL').mockImplementation(b => { if (b instanceof Blob && b.type === 'application/pdf') files.push(b); return real(b); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await clearState();
  app = await boot();
  await app._loadDocumentFiles([pdfFile(await pdf(PAGES), 'a.pdf')]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

const other = pdf(1);
const LEAVE: Array<[string, () => unknown]> = [
  ['closed', () => app._closeDocument()],
  ['replaced by another PDF', async () => app._loadDocumentFiles([pdfFile(await other, 'b.pdf')])],
];

/** Download the document, `leave` it while the file is being built, and give the file back. */
async function downloadWhile(leave?: () => unknown): Promise<Uint8Array> {
  await other;
  const running = app.downloadPDF();
  await new Promise(r => { setTimeout(r, 0); });
  expect(files, 'the export must still be running').toHaveLength(0);
  await leave?.();
  await running;
  expect(files).toHaveLength(1);
  return new Uint8Array(await files[0].arrayBuffer());
}

/** Red pixels on the last page. */
async function redOnLastPage(bytes: Uint8Array): Promise<number> {
  const task = pdfjsLib.getDocument({ data: bytes.slice(0) });
  const doc = await task.promise;
  expect(doc.numPages).toBe(PAGES);
  const page = await doc.getPage(PAGES);
  const viewport = page.getViewport({ scale: 1 });
  const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
  await page.render({ canvas, viewport }).promise;
  const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height);
  await task.destroy();
  let red = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] < 80) red++;
  return red;
}

describe.each(LEAVE)('a document %s while it is exported', (_name, leave) => {
  it('still comes out locked with its Lock PDF password', async () => {
    byId<HTMLInputElement>('lockUserPassword').value = PASSWORD;
    byId('lockPdfApplyBtn').click();
    const bytes = await downloadWhile(leave);
    const without = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise.then(() => 'opened', (e: Error) => e.name);
    expect(without).toBe('PasswordException');
    const task = pdfjsLib.getDocument({ data: bytes.slice(0), password: PASSWORD });
    expect((await task.promise).numPages).toBe(PAGES);
    await task.destroy();
  });

  it('still has the ink of its last page', async () => {
    app.inkLayer.addStroke(app.documentModel.pages[PAGES - 1].id, { type: 'ink', points: [{ x: 20, y: 100 }, { x: 280, y: 100 }], width: 10, color: '#ff0000' });
    expect(await redOnLastPage(await downloadWhile(leave))).toBeGreaterThan(1500);
  });

  it('still has the watermark on its last page', async () => {
    app.setWatermark({ enabled: true, text: 'DRAFT', color: '#ff0000', fontSize: 60, opacity: 1, angle: 0, density: 1 });
    expect(await redOnLastPage(await downloadWhile(leave))).toBeGreaterThan(1500);
  });

  it('still has the page number on its last page', async () => {
    app.setBates({ ...app.documentModel.bates, enabled: true, mode: 'bates', prefix: 'ACME', color: '#ff0000', fontSize: 24 });
    expect(await redOnLastPage(await downloadWhile(leave))).toBeGreaterThan(200);
  });
});

it('control: left alone, the export has the ink and no password', async () => {
  app.inkLayer.addStroke(app.documentModel.pages[PAGES - 1].id, { type: 'ink', points: [{ x: 20, y: 100 }, { x: 280, y: 100 }], width: 10, color: '#ff0000' });
  expect(await redOnLastPage(await downloadWhile())).toBeGreaterThan(1500);
});
