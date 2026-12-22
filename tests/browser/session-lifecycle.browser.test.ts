/**
 * What a close, an open and a restore leave behind — on the real app, the real IndexedDB and a really encrypted PDF.
 *
 *  - Closing (or Reset session, which promises the work is "permanently cleared") kept the typed form values and the page's
 *    text in the page, and the next autosave wrote the values into the new session.
 *  - Opening another PDF without closing the first carried its ink into the new session.
 *  - A password-protected PDF could be opened and annotated but never restored: the restore opened it with no password and
 *    no question, failed, and the work was gone.
 *  - A "Lock PDF" password set for one document stayed armed and locked the next one with it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { RedactionElement } from '../../src/elements/redactionElement';
import { AddElementCmd } from '../../src/core/historyManager';
import { encryptPdf } from '../../src/export/encryption';
import { clearState, loadState } from '../../src/infra/storage';
import { boot, byId, pdfFile, savedWhen, until } from './_appHarness';

const SSN = '123-45-6789', PASSWORD = 'correct horse 42';

async function formPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  page.drawText('CONFIDENTIAL', { x: 40, y: 240, size: 20, font: await doc.embedFont(StandardFonts.Helvetica) });
  doc.getForm().createTextField('ssn').addToPage(page, { x: 40, y: 150, width: 200, height: 24 });
  return doc.save();
}

async function plainPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  return doc.save();
}

async function lockedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]).drawText('locked', { x: 40, y: 200, size: 20 });
  await encryptPdf(doc, { userPassword: PASSWORD, ownerPassword: 'owner-secret' });
  return doc.save();
}

let app: PDFTurboApp;
const field = (): HTMLInputElement | null => document.querySelector('.form-field-overlay');
const shown = (id: string): boolean => getComputedStyle(byId(id)).display !== 'none';
const typeInto = (el: HTMLInputElement, v: string): void => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };

beforeEach(async () => { await clearState(); app = await boot(); });
afterEach(async () => {
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); }); // a pending autosave (800 ms) must not write into the next test
});

/** Type the password into the app's own dialog and press Unlock. */
async function unlock(pw: string): Promise<void> {
  await until('the password dialog', () => shown('pdfPasswordModal'));
  byId<HTMLInputElement>('pdfPasswordInput').value = pw;
  byId('pdfPasswordSubmitBtn').click();
}

describe('closing a document', () => {
  for (const [name, close] of [['Close', () => app._closeDocument()], ['Reset session', () => app._clearSave()]] as const) {
    it(`${name} leaves no typed value and no page text, in the page or in the next session`, async () => {
      await app._loadDocumentFiles([pdfFile(await formPdf(), 'form.pdf')]);
      const input = field();
      if (!input) throw new Error('the form field was not drawn');
      typeInto(input, SSN);
      await savedWhen('the typed value to be saved', s => JSON.stringify(s.formValues ?? {}).includes(SSN)); // control
      expect(document.body.textContent).toContain('CONFIDENTIAL'); // control: the text layer is there

      close();
      expect(field()).toBeNull();
      expect(document.body.textContent).not.toContain('CONFIDENTIAL');

      app._insertBlankPage();
      const next = await savedWhen('the new session to be saved', s => s.pages.length === 1 && s.sourcePdfs.length === 0);
      expect(JSON.stringify(next.formValues ?? {})).not.toContain(SSN);
    });
  }
});

describe('closing a document within half a second of an edit', () => {
  // Typing becomes an undo step after a 500 ms idle, and that idle ran on: the value of the closed document became the
  // first step of the next one, and undo then redo wrote it back.
  it('leaves no undo step, so undo and redo cannot bring the typed value into the next document', async () => {
    await app._loadDocumentFiles([pdfFile(await formPdf(), 'form.pdf')]);
    typeInto(field() as HTMLInputElement, SSN);
    app._closeDocument();
    await new Promise(r => { setTimeout(r, 700); });
    expect(app.historyManager.canUndo()).toBe(false);
    app._insertBlankPage();
    app.undo(); app.undo(); app.redo(); app.redo();
    const next = await savedWhen('the new session to be saved', s => s.pages.length === 1);
    expect(JSON.stringify(next.formValues ?? {})).not.toContain(SSN);
  });
});

describe('closing a document that has a Lock PDF password', () => {
  for (const [name, close] of [['Close', () => app._closeDocument()], ['Reset session', () => app._clearSave()]] as const) {
    it(`${name} forgets the password and says so`, async () => {
      await app._loadDocumentFiles([pdfFile(await plainPdf(), 'a.pdf')]);
      byId<HTMLInputElement>('lockUserPassword').value = PASSWORD;
      byId('lockPdfApplyBtn').click();
      close();
      expect(app.exportPassword).toBeNull();
      expect(byId('toast').textContent).toContain('Password lock removed');
    });
  }

  it('control: without a lock, the message is about the document', async () => {
    await app._loadDocumentFiles([pdfFile(await plainPdf(), 'a.pdf')]);
    app._closeDocument();
    expect(byId('toast').textContent).toContain('Document closed');
  });
});

describe('opening a document over another', () => {
  it('does not carry the first one\'s ink into the new session', async () => {
    await app._loadDocumentFiles([pdfFile(await plainPdf(), 'a.pdf')]);
    app.inkLayer.addStroke(app.documentModel.pages[0].id, { type: 'ink', points: [{ x: 1, y: 1 }, { x: 9, y: 9 }], width: 3, color: '#000' });
    await app._loadDocumentFiles([pdfFile(await plainPdf(), 'b.pdf')]);
    expect(app.inkLayer.hasAnyContent()).toBe(false);
    const saved = await savedWhen('b.pdf to be saved', s => s.sourcePdfs[0]?.name === 'b.pdf');
    expect(saved.inkData ?? {}).toEqual({});
  });

  it('forgets a Lock PDF password set for the first one, and says so', async () => {
    await app._loadDocumentFiles([pdfFile(await plainPdf(), 'a.pdf')]);
    byId<HTMLInputElement>('lockUserPassword').value = PASSWORD;
    byId('lockPdfApplyBtn').click();
    expect(app.exportPassword?.user).toBe(PASSWORD); // control
    await app._loadDocumentFiles([pdfFile(await plainPdf(), 'b.pdf')]);
    expect(app.exportPassword).toBeNull();
    await until('the notice', () => byId('toast').textContent?.includes('Password lock removed'));
  });

  it('keeps a lock set before any document was open: "locked on next export" means the first one opened', async () => {
    byId<HTMLInputElement>('lockUserPassword').value = PASSWORD;
    byId('lockPdfApplyBtn').click();
    await app._loadDocumentFiles([pdfFile(await plainPdf(), 'a.pdf')]);
    expect(app.exportPassword?.user).toBe(PASSWORD);
  });
});

describe('restoring the session of a password-protected PDF', () => {
  let original: Uint8Array;

  /** Open it with its password, cover something, wait for the autosave, then "reload" and choose Restore. */
  async function annotateAndReload(): Promise<void> {
    original = await lockedPdf();
    const loading = app._loadDocumentFiles([pdfFile(original, 'locked.pdf')]);
    await unlock(PASSWORD);
    await loading;
    expect(app.documentModel.pageCount).toBe(1);
    app.historyManager.execute(new AddElementCmd(app.elements, new RedactionElement(30, 80, 90, 30, app.documentModel.pages[0].id)));
    app.autosave();
    await savedWhen('the redaction to be saved', s => s.elements.length === 1);
    app = await boot();
    await until('the restore question', () => shown('restoreDialog'));
    byId('restoreYesBtn').click();
  }

  it('asks for the password again, takes a second try, and brings the work back', async () => {
    await annotateAndReload();
    await unlock('wrong password');
    await until('the wrong-password message', () => shown('pdfPasswordModal') && shown('pdfPasswordError'));
    await unlock(PASSWORD);
    await until('the restored session', () => app.elements.length === 1 && !app.isLoading);
    expect(app.documentModel.pageCount).toBe(1);
    expect(app.elements[0].type).toBe('redaction');
    expect(app.renderer.canvas.width).toBeGreaterThan(100);
  });

  it('stores neither the password nor the opened file', async () => {
    await annotateAndReload();
    await unlock(PASSWORD);
    await until('the restored session', () => app.elements.length === 1 && !app.isLoading);
    app.autosave();
    await new Promise(r => { setTimeout(r, 1200); });
    const saved = await loadState();
    expect([...(saved?.sourcePdfs[0].bytes ?? [])]).toEqual([...original]); // still the encrypted file, byte for byte
    expect(byId<HTMLInputElement>('pdfPasswordInput').value).toBe('');
    const { sourcePdfs, ...rest } = saved as NonNullable<typeof saved>;
    expect(JSON.stringify({ ...rest, names: sourcePdfs.map(({ bytes: _b, ...s }) => s) })).not.toContain(PASSWORD);
  });

  it('cancelling the question opens nothing, says why, and keeps the saved work for the next reload', async () => {
    await annotateAndReload();
    await until('the password dialog', () => shown('pdfPasswordModal'));
    byId('pdfPasswordCancelBtn').click();
    await until('the restore to end', () => !app.isLoading);
    expect([app.documentModel.pageCount, app.elements.length]).toEqual([0, 0]);
    await until('the notice', () => byId('toast').textContent?.includes('password'));
    expect((await loadState())?.elements).toHaveLength(1);
  });
});
