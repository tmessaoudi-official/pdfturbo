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
