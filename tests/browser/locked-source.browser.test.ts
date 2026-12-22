/**
 * A PDF that was locked when it was opened (ruled 2026-12-22), on the real app. It opened and could be annotated, then every
 * export failed: pdf.js had the password, and pdf-lib was never given it. A file with an owner password only, which opens
 * without a question, failed the same way.
 *
 *  - Every export works, and says that the copy has no password unless Lock PDF gives it one.
 *  - What is stored in the browser stays locked, after an edit of the PDF's own text too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { TextElement } from '../../src/elements/textElement';
import { encryptPdf } from '../../src/export/encryption';
import { clearState } from '../../src/infra/storage';
import { boot, byId, pdfFile, savedWhen, until } from './_appHarness';

const PASSWORD = 'correct horse 42';
const TELLS = 'without a password';

/** Text, a link, a note, a form value and a second page, locked. */
async function lockedPdf(password: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  page.drawText('Account 12345', { x: 40, y: 300, size: 20, font: await doc.embedFont(StandardFonts.Helvetica) });
  const { context } = doc;
  page.node.set(PDFName.of('Annots'), context.obj([
    context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, 200, 140, 220], A: { S: 'URI', URI: PDFString.of('https://bank.example/a') } })),
    context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [40, 160, 60, 180], Contents: PDFHexString.fromText('a private note') })),
  ]) as PDFArray);
  const field = doc.getForm().createTextField('iban');
  field.addToPage(page, { x: 40, y: 100, width: 200, height: 24 });
  field.setText('FR76 1234');
  doc.addPage([400, 400]);
  await encryptPdf(doc, { userPassword: password, ownerPassword: 'owner-secret' });
  return doc.save({ useObjectStreams: true });
}

interface Read { text: string; url: string; note: string; value: unknown }
/** The file as a reader sees it with `password`; throws when it is locked against it. */
async function read(bytes: Uint8Array, password?: string): Promise<Read> {
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), password, verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const annots = await page.getAnnotations() as Array<{ url?: string; contentsObj?: { str: string }; fieldValue?: unknown }>;
  const out = {
    text: (await page.getTextContent()).items.map(i => ('str' in i ? i.str : '')).join(' ').trim(),
    url: annots.map(a => a.url ?? '').join(''), note: annots.map(a => a.contentsObj?.str ?? '').join(''),
    value: annots.map(a => a.fieldValue).find(Boolean),
  };
  await doc.loadingTask.destroy();
  return out;
}

let app: PDFTurboApp;
let files: Blob[];
let said: string[];

beforeEach(async () => {
  await clearState();
  app = await boot();
  files = []; said = [];
  (app as unknown as { _exportService: { _downloadBlob: (b: Blob) => void } })._exportService._downloadBlob = b => { files = [...files, b]; };
  const warn = app.reportError.warn.bind(app.reportError);
  app.reportError.warn = (key, params) => { said = [...said, key]; warn(key, params); };
  vi.stubGlobal('showSaveFilePicker', undefined);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

async function answer(password: string): Promise<void> {
  if (!password) return;
  await until('the password dialog', () => getComputedStyle(byId('pdfPasswordModal')).display !== 'none');
  byId<HTMLInputElement>('pdfPasswordInput').value = password;
  byId('pdfPasswordSubmitBtn').click();
}
async function open(password: string): Promise<Uint8Array> {
  const bytes = await lockedPdf(password);
  const loading = app._loadDocumentFiles([pdfFile(bytes, 'statement.pdf')]);
  await answer(password);
  await loading;
  expect(app.documentModel.pageCount).toBe(2);
  return bytes;
}
const lastFile = async (): Promise<Uint8Array> => new Uint8Array(await (files.at(-1) as Blob).arrayBuffer());

describe.each([['a password to open', PASSWORD], ['an owner password only', '']])('a PDF with %s', (_name, password) => {
  it('is downloaded with everything in it, and the message says the copy is open', async () => {
    await open(password);
    const note = new TextElement(40, 20, app.documentModel.pages[0].id);
    note.text = 'my note';
    app.elements.push(note);
    await app.downloadPDF();
    expect(files).toHaveLength(1);
    const copy = await read(await lastFile());
    expect(copy).toMatchObject({ url: 'https://bank.example/a', note: 'a private note', value: 'FR76 1234' });
    expect(copy.text).toContain('Account 12345');
    expect(copy.text).toContain('my note');
    expect(said).toEqual(['toast.savedWithoutPassword']);
    expect(byId('toast').textContent).toContain(TELLS);
  });

  it('goes through every other export', async () => {
    await open(password);
    const RUN: Record<string, () => unknown> = {
      page: () => app.downloadPage(0), range: () => app.downloadPageRange([0]), sanitize: () => app.sanitizeAndDownload(),
      flatten: () => app.downloadFlattened(), compress: () => { app.compress({ mode: 'lossless' } as never); },
      word: () => app.exportAsDocx(), markdown: () => app.exportAsMarkdown(), image: () => app.downloadPageAsImage(),
    };
    for (const [name, run] of Object.entries(RUN)) {
      const before = files.length;
      await run();
      await until(`the file of ${name}`, () => files.length > before).catch(() => undefined);
      expect([name, files.length - before]).toEqual([name, 1]);
    }
    expect((await read(await app.assemblePdfBytes())).text).toContain('Account 12345'); // what e-Sign signs
  });

  it('is stored locked, as it was opened', async () => {
    const original = await open(password);
    const saved = await savedWhen('the document', s => s.sourcePdfs.length === 1);
    expect(saved.sourcePdfs[0].bytes).toEqual(original);
    expect(JSON.stringify({ ...saved, sourcePdfs: [] })).not.toContain(PASSWORD);
  });
});

describe('a PDF with a password to open', () => {
  it('is stored locked after an edit of its own text, and is restored with the edit', async () => {
    const opened = await open(PASSWORD);
    app.setMode('editText');
    await until('the text layer', () => document.querySelector('.textLayer span'));
    const r = app.ui.canvas.getBoundingClientRect();
    app.ui.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + 60 * app.zoomScale, clientY: r.top + 94 * app.zoomScale }));
    await until('the editor', () => document.querySelector('.true-edit-input'));
    const input = document.querySelector('.true-edit-input') as HTMLInputElement;
    expect(input.value).toBe('Account 12345');
    input.value = 'Account 99999';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const saved = await savedWhen('the edit', s => s.sourcePdfs.length === 1 && s.sourcePdfs[0].bytes.length !== opened.length);
    const { bytes } = saved.sourcePdfs[0];
    await expect(read(bytes)).rejects.toThrow(/password/i);
    expect((await read(bytes, PASSWORD)).text).toContain('Account 99999');

    app = await boot();
    await until('the restore question', () => getComputedStyle(byId('restoreDialog')).display !== 'none');
    byId('restoreYesBtn').click();
    await answer(PASSWORD);
    await until('the restored document', () => app.documentModel.pageCount === 2);
    expect((await read(await app.assemblePdfBytes())).text).toContain('Account 99999');
  });

  it('says nothing about the copy when Lock PDF gives it a password', async () => {
    await open(PASSWORD);
    byId<HTMLInputElement>('lockUserPassword').value = 'another long one';
    byId('lockPdfApplyBtn').click();
    await app.downloadPDF();
    await expect(read(await lastFile())).rejects.toThrow(/password/i);
    expect(said).toEqual([]);
  });

  it('asks for the password when its pages are inserted into another document, and that document is exported', async () => {
    app._insertBlankPage();
    const input = document.createElement('input');
    input.type = 'file';
    const data = new DataTransfer();
    data.items.add(pdfFile(await lockedPdf(PASSWORD), 'statement.pdf'));
    input.files = data.files;
    const adding = app._handleAddPdfUpload({ target: input } as unknown as Event);
    await answer(PASSWORD);
    await adding;
    expect(app.documentModel.pageCount).toBe(3);
    await app.downloadPDF();
    expect(files).toHaveLength(1);
  });
});

it('control: a PDF that was never locked is saved without that message', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  await app._loadDocumentFiles([pdfFile(await doc.save(), 'a.pdf')]);
  await app.downloadPDF();
  expect([files.length, said]).toEqual([1, []]);
});
