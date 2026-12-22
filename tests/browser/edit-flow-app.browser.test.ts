/**
 * Work that was lost, or landed in the wrong place, between two steps a person takes without waiting — on the real app:
 *
 *  - a second line edited by clicking straight from the first: the second edit was computed from the bytes the first one
 *    was still replacing, and was dropped without a word;
 *  - saving or undoing right after typing, while the edit was still being written;
 *  - typing right after placing a comment, which ran the letters as tool shortcuts;
 *  - text on a turned page, which could only be selected on the blank paper where it would stand unturned;
 *  - a phone's text and fields after "Restore session", drawn 8 px off the page;
 *  - the certificate file of the e-Sign dialog, which had no visible control.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { CommentElement } from '../../src/elements/commentElement';
import { PhoneShell } from '../../src/ui/phone/phoneShell';
import { setPhoneUi } from '../../src/utils/compactViewport';
import { clearState } from '../../src/infra/storage';
import { boot, byId, pdfFile, until } from './_appHarness';
import { makeContentPdf, shownText, type ContentPdfOptions } from '../utils/_contentPdfFixture';

const LINES = 'BT /F1 14 Tf 60 700 Td (First line) Tj ET BT /F1 14 Tf 60 640 Td (Second line) Tj ET';
const [width0, height0] = [window.innerWidth, window.innerHeight];
let app: PDFTurboApp;

beforeEach(async () => { await clearState(); });
afterEach(async () => {
  document.querySelectorAll('.true-edit-input').forEach(el => { el.remove(); });
  app._closeDocument();
  await page.viewport(width0, height0);
  await new Promise(r => { setTimeout(r, 900); }); // the autosave of the closed document
});

async function open(content = LINES, o: ContentPdfOptions = {}): Promise<void> {
  app = await boot();
  await app._loadDocumentFiles([pdfFile(await makeContentPdf(content, o), 'a.pdf')]);
  await until('the page to show', () => app.ui.canvas.offsetWidth > 0 && document.querySelector('.textLayer span'));
}

/** Click a page point (y up), as a mouse does: the press takes the focus away from an open editor first. */
function clickAt(x: number, y: number): void {
  const r = app.ui.canvas.getBoundingClientRect();
  (document.activeElement as HTMLElement | null)?.blur();
  app.ui.canvas.dispatchEvent(new MouseEvent('click', {
    bubbles: true, clientX: r.left + x * app.zoomScale, clientY: r.top + (792 - y) * app.zoomScale,
  }));
}
const editor = (): HTMLInputElement | null => document.querySelector('.true-edit-input');
async function editing(text: string): Promise<HTMLInputElement> {
  await until(`the editor on "${text}"`, () => editor()?.value === text);
  return editor() as HTMLInputElement;
}
const ids = (): string[] => app.documentModel.pages.map(p => p.id);
/** The text page and two blank ones, with an edit of the first line still open. */
async function threePages(): Promise<string[]> {
  app._insertBlankPage();
  app._insertBlankPage();
  await until('three pages', () => app.documentModel.pageCount === 3);
  await app._goToPageIndex(0);
  app.setMode('editText');
  clickAt(70, 703);
  (await editing('First line')).value = 'First ONE';
  return ids();
}
const texts = async (): Promise<string[]> => (await shownText([...app.documentModel.sourcePdfs.values()][0].bytes)).map(i => i.str);

describe('a text edit that is still being written', () => {
  beforeEach(async () => { await open(); app.setMode('editText'); });

  it('is kept when the next line is clicked at once, and so is that line', async () => {
    clickAt(70, 703);
    (await editing('First line')).value = 'First ONE';
    clickAt(70, 643);
    (await editing('Second line')).value = 'Second TWO';
    editor()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until('both edits', async () => (await texts()).join() === 'First ONE,Second TWO', 5000).catch(() => undefined);
    expect(await texts()).toEqual(['First ONE', 'Second TWO']);
  });

  it('is in a file made at once, with the editor left or still open', async () => {
    clickAt(70, 703);
    const input = await editing('First line');
    input.value = 'First ONE';
    input.blur();
    expect((await shownText(await app.assemblePdfBytes())).map(i => i.str)).toEqual(['First ONE', 'Second line']);
    clickAt(70, 643);
    (await editing('Second line')).value = 'Second TWO';
    expect((await shownText(await app.assemblePdfBytes())).map(i => i.str)).toEqual(['First ONE', 'Second TWO']);
  });

  it('is kept when a slower click, made before it was typed, opens the other line', async () => {
    const src = [...app.documentModel.sourcePdfs.values()][0];
    const { doc } = src;
    const getPage = doc.getPage.bind(doc);
    let late!: () => void;
    const held = new Promise<void>(r => { late = r; });
    doc.getPage = async (n: number) => { doc.getPage = getPage; await held; return getPage(n); };
    clickAt(70, 643); // the second line, whose page is slow to come
    clickAt(70, 703);
    (await editing('First line')).value = 'First ONE';
    late();
    (await editing('Second line')).value = 'Second TWO';
    editor()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until('both edits', async () => (await texts()).join() === 'First ONE,Second TWO', 5000).catch(() => undefined);
    expect(await texts()).toEqual(['First ONE', 'Second TWO']);
  });

  it('is waited for by every export', async () => {
    const inner = app as unknown as { _exportService: Record<string, unknown>; _textEditHandler: { finishEdit: () => Promise<void> | null } };
    const RUN: Record<string, () => unknown> = {
      downloadPDF: () => app.downloadPDF(), downloadPage: () => app.downloadPage(0), downloadPageRange: () => app.downloadPageRange([0]),
      exportTableCsv: () => app.exportTableCsv(), exportTableXlsx: () => app.exportTableXlsx(), downloadPageAsImage: () => app.downloadPageAsImage(),
      exportAsDocx: () => app.exportAsDocx(), exportAsMarkdown: () => app.exportAsMarkdown(), sanitizeAndDownload: () => app.sanitizeAndDownload(),
      downloadFlattened: () => app.downloadFlattened(), exportXfdf: () => app.exportXfdf(), compressAndDownload: () => app.compress({ mode: 'lossless' } as never),
      assemblePdfBytes: () => app.assemblePdfBytes(),
    };
    for (const [name, run] of Object.entries(RUN)) {
      const order: string[] = [];
      inner._exportService[name] = () => { order.push('export'); return Promise.resolve(); };
      inner._textEditHandler.finishEdit = () => new Promise(r => { setTimeout(() => { order.push('edit'); r(); }, 5); });
      run();
      await until(name, () => order.length === 2);
      expect([name, ...order]).toEqual([name, 'edit', 'export']);
    }
  });

  for (const [why, moved] of [['the file changed under it', true], ['the page cannot be drawn again', false]] as const) {
    it(`is said, once, to be lost when ${why}`, async () => {
      const src = [...app.documentModel.sourcePdfs.values()][0];
      const said: string[] = [];
      app.reportError.warn = key => { said.push(key); };
      app.reportError.error = key => { said.push(key); };
      clickAt(70, 703);
      (await editing('First line')).value = 'First ONE';
      if (moved) src.bytes = src.bytes.slice();
      else {
        const drawn = app as unknown as { _renderCurrentPage: () => Promise<void> };
        const draw = drawn._renderCurrentPage;
        drawn._renderCurrentPage = () => { drawn._renderCurrentPage = draw; return Promise.reject(new Error('no picture')); };
      }
      editor()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await until('the message', () => said.length);
      await new Promise(r => { setTimeout(r, 300); });
      expect(said).toEqual(['toast.trueEditFailed']);
      expect((await texts())[0]).toBe('First line');
    });
  }

  it('is waited for without changing which page is saved', async () => {
    app._insertBlankPage();
    await until('a second page', () => app.documentModel.pageCount === 2);
    await app._goToPageIndex(0);
    app.setMode('editText');
    clickAt(70, 703);
    (await editing('First line')).value = 'First ONE';
    const asked: (number | undefined)[] = [];
    (app as unknown as { _exportService: { downloadPageAsImage: (i?: number) => Promise<void> } })._exportService
      .downloadPageAsImage = i => { asked.push(i); return Promise.resolve(); };
    const saving = app.downloadPageAsImage();
    app.documentModel.currentPageIndex = 1;
    await saving;
    expect(asked).toEqual([0]);
  });

  it('comes before deleting its page, so one Undo brings the page back', async () => {
    app._insertBlankPage();
    await until('a second page', () => app.documentModel.pageCount === 2);
    await app._goToPageIndex(0);
    app.setMode('editText');
    clickAt(70, 703);
    (await editing('First line')).value = 'First ONE';
    app._deletePage(app.documentModel.pages[0].id);
    await until('the page to go', () => app.documentModel.pageCount === 1);
    await new Promise(r => { setTimeout(r, 600); });
    app.undo();
    await new Promise(r => { setTimeout(r, 300); });
    expect(app.documentModel.pageCount).toBe(2);
    expect(await texts()).toEqual(['First ONE', 'Second line']);
  });

  it('comes before two page moves made at once, and both happen', async () => {
    const [first, b, c] = await threePages();
    // As the page list builds them: the order it shows at that moment, with one page moved.
    app._reorderPages([b, c, first]);
    app._reorderPages([first, c, b]);
    await app.finishTextEdit();
    expect(ids()).toEqual([c, b, first]);
  });

  it('comes before a page is deleted and another moved: both happen, and each is one Undo', async () => {
    const [first, b, c] = await threePages();
    app._deletePage(c);
    app._reorderPages([b, first, c]);
    await app.finishTextEdit();
    expect(ids()).toEqual([b, first]);
    app.undo();
    expect(ids()).toEqual([first, b]);
    app.undo();
    expect(ids()).toEqual([first, b, c]);
  });

  it('is dropped with a document closed meanwhile, and so is what waited for it; a download says so', async () => {
    await threePages();
    const said: string[] = [];
    app.reportError.warn = key => { said.push(key); };
    let exported = 0;
    (app as unknown as { _exportService: { downloadPDF: () => Promise<void> } })._exportService.downloadPDF = () => { exported++; return Promise.resolve(); };
    app._insertBlankPage();
    const saving = app.downloadPDF();
    app._closeDocument();
    await saving;
    expect([app.documentModel.pageCount, exported, said]).toEqual([0, 0, ['toast.exportFailed']]);
  });

  it('does not open the next editor once another tool is chosen', async () => {
    clickAt(70, 703);
    (await editing('First line')).value = 'First ONE';
    clickAt(70, 643);
    app.setMode('select');
    await until('the first edit', async () => (await texts())[0] === 'First ONE');
    await new Promise(r => { setTimeout(r, 600); });
    expect(editor()).toBeNull();
  });

  it('is what Undo takes back, not the step before it', async () => {
    clickAt(70, 703);
    (await editing('First line')).value = 'First ONE';
    clickAt(70, 643);
    const input = await editing('Second line');
    input.value = 'Second TWO';
    input.blur();
    app.undo();
    await new Promise(r => { setTimeout(r, 1500); });
    expect(await texts()).toEqual(['First ONE', 'Second line']);
    app.redo();
    await new Promise(r => { setTimeout(r, 500); });
    expect(await texts()).toEqual(['First ONE', 'Second TWO']);
  });
});

it('what is typed right after placing a comment goes into the comment', async () => {
  await open();
  app.setMode('addComment');
  app._commitPlacement('addComment', 50, 50, 0, 0);
  await userEvent.keyboard('Note');
  expect(app.elements.map(e => e instanceof CommentElement && e.text)).toEqual(['Note']);
  expect(app.mode).toBe('select');
});

describe('text on a turned page is selected where it is drawn', () => {
  // The middle of "First line" (60..120, baseline 700) as the page shows it, in points from its top left corner.
  it.each([[90, 705, 85], [180, 612 - 85, 705], [270, 792 - 705, 612 - 85]])('turned %i degrees', async (rotate, x, y) => {
    await open(LINES, { rotate });
    app.setMode('select');
    const c = app.ui.canvas.getBoundingClientRect();
    const span = [...document.querySelectorAll('.textLayer span')].find(s => s.textContent === 'First line') as HTMLElement;
    const r = span.getBoundingClientRect();
    const [px, py] = [c.left + x * app.zoomScale, c.top + y * app.zoomScale];
    expect(r.left < px && px < r.right && r.top < py && py < r.bottom, JSON.stringify([px, py, r])).toBe(true);
  });
});

it('a phone draws the text layer on the page even while its start screen still hides the page', async () => {
  await page.viewport(390, 760);
  app = await boot();
  const shell = new PhoneShell(app, { state: () => 'installed', prompt: () => Promise.resolve(false), onChange: () => { /* never */ } } as never);
  shell.enter(); // nothing tells it to look again, as during a restore
  try {
    await app._loadDocumentFiles([pdfFile(await makeContentPdf(LINES), 'a.pdf')]);
    await until('the text layer', () => document.querySelector('.textLayer span'));
    expect(document.documentElement.classList.contains('phone-has-doc')).toBe(false);
    shell.refresh();
    const c = app.ui.canvas.getBoundingClientRect();
    const t = (document.querySelector('.textLayer') as HTMLElement).getBoundingClientRect();
    expect([t.left - c.left, t.top - c.top]).toEqual([0, 0]);
  } finally {
    shell.leave();
    setPhoneUi(false);
  }
});

it('the e-Sign dialog shows where to choose the certificate, and the keyboard reaches it', async () => {
  await open();
  byId('signModal').classList.add('active');
  byId('signModal').style.display = 'flex';
  const input = byId<HTMLInputElement>('signCertInput');
  expect(input.offsetHeight).toBeGreaterThan(20);
  input.focus();
  expect(document.activeElement).toBe(input);
});

it('closing a document that was scrolled shows the start screen from its top left corner', async () => {
  await page.viewport(390, 760);
  await open();
  await app.applyZoom(3);
  const area = document.querySelector('.canvas-container') as HTMLElement;
  area.scrollTo(400, 500);
  expect([area.scrollLeft, area.scrollTop]).toEqual([400, 500]);
  app._closeDocument();
  const [start, frame] = [byId('emptyState').getBoundingClientRect(), area.getBoundingClientRect()];
  expect([start.left - frame.left, start.top - frame.top].map(Math.round)).toEqual([0, 0]);
});
