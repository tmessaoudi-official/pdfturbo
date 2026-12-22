/**
 * OCR into text boxes takes seconds, and its dialog can be closed meanwhile (Escape). What it read belongs to the page it
 * started on: written into another document it put the first one's text there, and on a page turned meanwhile every word
 * landed off its place. The real app and the real page render; only the engine is a stand-in, held until the test lets go.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { setTesseractLoader, type TesseractLike } from '../../src/ocr/ocrEngine';
import { clearState } from '../../src/infra/storage';
import type { SourcePdf } from '../../src/core/documentModel';
import { boot, byId, pdfFile, until } from './_appHarness';
import { makeContentPdf } from '../utils/_contentPdfFixture';

const CHANGED = 'The page changed during text recognition';

async function pdf(pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([300, 200]);
  return doc.save();
}

let app: PDFTurboApp;
let release: () => void;
const pages = (): { rotatePage(i: string, d: number): unknown; deletePage(i: string): unknown; goToPageIndex(n: number): unknown } =>
  (app as unknown as { _pageService: ReturnType<typeof pages> })._pageService;
let reading: Promise<void>;
let restoreEngine: (() => Promise<TesseractLike>) | undefined;

beforeEach(async () => {
  let started!: () => void;
  reading = new Promise(r => { started = r; });
  const held = new Promise<void>(r => { release = r; });
  const words = [{ text: 'SECRET', bbox: { x0: 40, y0: 40, x1: 160, y1: 70 }, confidence: 95 }];
  restoreEngine = setTesseractLoader(() => Promise.resolve({
    createWorker: () => Promise.resolve({
      recognize: async () => {
        started();
        await held;
        return { data: { text: 'SECRET', confidence: 95, blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } };
      },
      terminate: () => Promise.resolve(undefined),
    }),
  } as unknown as TesseractLike));
  await clearState();
  app = await boot();
  await app._loadDocumentFiles([pdfFile(await pdf(2), 'a.pdf')]);
  byId<HTMLSelectElement>('ocrModeSelect').value = 'visible';
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (restoreEngine) setTesseractLoader(restoreEngine);
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

/** Start OCR, do `meanwhile` while the engine reads, then let it finish. */
async function ocrDuring(meanwhile: () => unknown): Promise<string> {
  const run = app.runOcr();
  await reading;
  await meanwhile();
  release();
  await run;
  await until('the message', () => byId('toast').textContent);
  return byId('toast').textContent ?? '';
}

const texts = (): string[] => app.elements.map(e => (e as unknown as { text: string }).text);

describe('text recognition that ends after its page changed', () => {
  it('writes nothing into a document opened meanwhile, and says so', async () => {
    const other = pdfFile(await pdf(), 'b.pdf');
    const message = await ocrDuring(async () => { app._closeDocument(); await app._loadDocumentFiles([other]); });
    expect(texts()).toEqual([]);
    expect(app.historyManager.canUndo()).toBe(false);
    expect(message).toContain(CHANGED);
  });

  it('writes nothing on a page turned meanwhile, and says so', async () => {
    const id = app.documentModel.pages[0].id;
    const message = await ocrDuring(() => pages().rotatePage(id, 90));
    expect(texts()).toEqual([]);
    expect(message).toContain(CHANGED);
  });

  it('writes nothing for a page deleted meanwhile, and says so', async () => {
    const id = app.documentModel.pages[0].id;
    const message = await ocrDuring(() => { pages().deletePage(id); });
    expect(texts()).toEqual([]);
    expect(message).toContain(CHANGED);
  });

  // The other three outputs. "Searchable" told the user the NEW document has no text; "Copy text" and "Word" gave the first
  // document's text the second one's file name.
  for (const mode of ['searchable', 'text', 'docx']) {
    it(`gives nothing for a document replaced meanwhile, and says so (${mode})`, async () => {
      byId<HTMLSelectElement>('ocrModeSelect').value = mode;
      const saved: string[] = [];
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
      const other = pdfFile(await pdf(), 'b.pdf');
      const message = await ocrDuring(async () => { app._closeDocument(); await app._loadDocumentFiles([other]); });
      click.mockRestore();
      expect(saved).toEqual([]);
      expect(app.historyManager.canUndo()).toBe(false);
      expect(message).toContain(CHANGED);
    });
  }

  // The words were read from the picture as it was: a line deleted meanwhile came back in the file, as text or as a box.
  for (const mode of ['searchable', 'visible', 'text', 'docx']) {
    const textPage = async (): Promise<{ src: SourcePdf; deleted: Uint8Array; change: () => Promise<boolean>; saved: string[] }> => {
      app._closeDocument();
      await app._loadDocumentFiles([pdfFile(await makeContentPdf('BT /F1 14 Tf 60 700 Td (First line) Tj ET'), 'c.pdf')]);
      byId<HTMLSelectElement>('ocrModeSelect').value = mode;
      const src = [...app.documentModel.sourcePdfs.values()][0];
      const first = src.bytes;
      const deleted = await makeContentPdf('');
      const saved: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
      return { src, deleted, saved, change: () => app._applySourcePdfEdit(src, deleted, app.documentModel.pages[0].id, first) };
    };

    it(`gives nothing when text of the page is deleted meanwhile, and says so (${mode})`, async () => {
      const { src, deleted, change, saved } = await textPage();
      expect(await ocrDuring(change)).toContain(CHANGED);
      expect([texts(), saved, src.bytes === deleted]).toEqual([[], [], true]);
    });

    it(`waits for a text edit that is still being written, then reads the page (${mode})`, async () => {
      const { src, deleted, change, saved } = await textPage();
      const handler = (app as unknown as { _textEditHandler: { finishEdit: () => Promise<void> | null } })._textEditHandler;
      let writing: Promise<void> | null = change().then(() => { writing = null; });
      handler.finishEdit = () => writing;
      expect(await ocrDuring(() => undefined)).not.toContain(CHANGED);
      expect([app.elements.length, saved.length, src.bytes === deleted]).toEqual({
        searchable: [0, 0, false], visible: [1, 0, true], text: [0, 1, true], docx: [0, 1, true],
      }[mode]);
    });
  }

  it('control: the text of a page turned meanwhile is still copied, under its own document\'s name', async () => {
    byId<HTMLSelectElement>('ocrModeSelect').value = 'text';
    const saved: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
    const id = app.documentModel.pages[0].id;
    await ocrDuring(() => pages().rotatePage(id, 90));
    click.mockRestore();
    expect(saved).toEqual(['a.txt']);
  });

  it('control: turning to another page keeps the words, on the page they were read from', async () => {
    const id = app.documentModel.pages[0].id;
    const message = await ocrDuring(() => pages().goToPageIndex(1));
    expect(texts()).toEqual(['SECRET']);
    expect(app.elements[0].pageId).toBe(id);
    expect(message).toContain('Text recognized');
  });
});
