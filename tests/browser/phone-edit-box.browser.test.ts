/**
 * Editing a word of the page on a phone: the edit box stays on the screen. It was laid over the word at the word's own
 * place and length, so a long line, a word near the right margin or a zoomed page put its right end past the screen
 * edge, and the browser does not bring it back: the box is fixed, nothing around it scrolls.
 *
 * The real app and phone shell, at phone sizes, on a dense screen (three canvas pixels per CSS pixel).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { PhoneShell } from '../../src/ui/phone/phoneShell';
import { setPhoneUi } from '../../src/utils/compactViewport';
import { clearState } from '../../src/infra/storage';
import { boot, pdfFile, until } from './_appHarness';
import { makeContentPdf, shownText, type ContentPdfOptions } from '../utils/_contentPdfFixture';

const LONG = 'The quick brown fox jumps over the lazy dog and then runs back again to the end';
const LATIN = `BT /F1 12 Tf 60 700 Td (${LONG}) Tj ET BT /F1 12 Tf 500 600 Td (Total 42) Tj ET BT /F1 12 Tf 20 500 Td (Left) Tj ET`;
/** Page points (y up) on each text. */
const ON_LONG = { x: 100, y: 703 }, ON_RIGHT = { x: 520, y: 603 }, ON_LEFT = { x: 30, y: 503 };

const density = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
const [width0, height0] = [window.innerWidth, window.innerHeight];
let app: PDFTurboApp;
let shell: PhoneShell | undefined;

beforeEach(async () => {
  await clearState();
  Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true });
});
afterEach(async () => {
  await userEvent.keyboard('{Escape}');
  shell?.leave();
  shell = undefined;
  setPhoneUi(false);
  app._closeDocument();
  document.documentElement.dir = 'ltr';
  if (density) Object.defineProperty(window, 'devicePixelRatio', density);
  await page.viewport(width0, height0);
  await new Promise(r => { setTimeout(r, 900); }); // the autosave of the closed document
});

interface Screen { width: number; height?: number; rotation?: number; zoom?: number; phone?: boolean }

async function open(content: string, { width, height = 760, rotation = 0, zoom, phone = true }: Screen, o: ContentPdfOptions = {}): Promise<void> {
  await page.viewport(width, height);
  app = await boot();
  if (phone) {
    // Not `start()`: its listeners on the screen size would outlive this app and build a second shell over the next one.
    const s = shell = new PhoneShell(app, { state: () => 'installed', prompt: () => Promise.resolve(false), onChange: () => { /* never */ } } as never);
    s.enter();
    app.uiController.onChange(() => { if (s.active) s.refresh(); });
  }
  await app._loadDocumentFiles([pdfFile(await makeContentPdf(content, o), 'a.pdf')]);
  app.documentModel.pages[0].rotation = rotation;
  if (zoom) await app.applyZoom(zoom); else await app.fitToWidth();
  await until('the page to show', () => app.ui.canvas.offsetWidth > 0); // the shell hides it while there is no document
  app.setMode('editText');
}

/** Bring a point of the page near the right edge of the screen, then tap it. Returns where the tap landed. */
async function tap({ x, y }: { x: number; y: number }): Promise<number> {
  const src = [...app.documentModel.sourcePdfs.values()][0];
  const viewport = (await src.doc.getPage(1)).getViewport({ scale: app.zoomScale, rotation: app.documentModel.pages[0].rotation });
  const [px, py] = viewport.convertToViewportPoint(x, y);
  const { canvas, container } = app.ui;
  container.scrollLeft = px - (window.innerWidth - 60);
  container.scrollTop = py - 200;
  const r = canvas.getBoundingClientRect();
  canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + px, clientY: r.top + py }));
  await until('the edit box', () => document.querySelector('.true-edit-input, .text-element textarea'));
  return r.left + px;
}

const box = (): HTMLInputElement => document.querySelector('.true-edit-input') as HTMLInputElement;

/** The whole box is on the screen, clear of both edges, and there is room in it to type. */
function expectOnScreen(): void {
  const r = box().getBoundingClientRect();
  expect(r.left).toBeGreaterThanOrEqual(7.5);
  expect(r.right).toBeLessThanOrEqual(window.innerWidth - 7.5);
  expect(r.top).toBeGreaterThanOrEqual(0);
  expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(r.width).toBeGreaterThanOrEqual(160);
}

describe.each([360, 390])('at %i px wide', (width) => {
  describe.each([['an upright page', 0], ['a turned page', 90]])('on %s', (_n, rotation) => {
    it.each([
      ['a long line, page fitted', ON_LONG, undefined],
      ['a long line, page zoomed', ON_LONG, 2],
      ['a word at the right margin, page fitted', ON_RIGHT, undefined],
      ['a word at the right margin, page zoomed', ON_RIGHT, 2],
    ])('%s', async (_c, at, zoom) => {
      await open(LATIN, { width, rotation, zoom });
      await tap(at);
      expect(app.ui.canvas.width).toBeGreaterThan(app.ui.canvas.offsetWidth); // the dense case really is one
      expectOnScreen();
      // Text typed at its end keeps the caret in view: the box itself does not grow or move.
      const before = box().getBoundingClientRect();
      await userEvent.keyboard('{End} and a few more words, the last of which is what the user looks at');
      expect(box().getBoundingClientRect()).toEqual(before);
      expect(box().scrollLeft + box().clientWidth).toBeGreaterThanOrEqual(box().scrollWidth - 2);
    });
  });

  it('with the interface in Arabic, and Arabic typed into it', async () => {
    await open(LATIN, { width, zoom: 2 });
    document.documentElement.dir = 'rtl';
    await tap(ON_LONG);
    expectOnScreen();
    await userEvent.keyboard('\u0645\u0631\u062D\u0628\u0627 \u0628\u0643\u0645');
    expect(box().value).toBe('\u0645\u0631\u062D\u0628\u0627 \u0628\u0643\u0645');
    expectOnScreen();
  });
});

it('a box that fits stays on its word', async () => {
  await open(LATIN, { width: 390 });
  await tap(ON_LEFT);
  const page0 = app.ui.canvas.getBoundingClientRect().left;
  expect(box().getBoundingClientRect().left).toBeCloseTo(page0 + 20 * app.zoomScale, 0);
});

it('turning the phone upright while editing keeps the box on the screen', async () => {
  await open(LATIN, { width: 844, height: 390, zoom: 1 });
  await tap(ON_RIGHT);
  expect(box().getBoundingClientRect().left).toBeGreaterThan(390); // else the turn proves nothing
  await page.viewport(390, 844);
  expectOnScreen();
});

it('the text is at least 16 px, under which an iPhone zooms into the field and moves its end off the screen', async () => {
  await open(LATIN, { width: 390 });
  await tap(ON_LONG);
  expect(12 * app.zoomScale).toBeLessThan(10);
  expect(parseFloat(getComputedStyle(box()).fontSize)).toBe(16);
});

it('what is written to the file keeps its size and place', async () => {
  await open(LATIN, { width: 390 });
  await tap(ON_RIGHT);
  await userEvent.keyboard('{End}7{Enter}');
  const src = [...app.documentModel.sourcePdfs.values()][0];
  const first = src.bytes;
  await until('the edit', () => src.bytes !== first);
  expect((await shownText(src.bytes)).find(i => i.str.startsWith('Total'))).toMatchObject({ str: 'Total 427', x: 500, y: 600, size: 12 });
});

describe('control: the desktop box is what it was', () => {
  it('over its word, as long as its text, at the size of the page text', async () => {
    await open(LATIN, { width: 1280, zoom: 1, phone: false });
    await tap(ON_LONG);
    const left = app.ui.canvas.getBoundingClientRect().left + 60;
    expect([box().style.minWidth, box().style.width, box().style.fontSize]).toEqual([`${Math.round(LONG.length * 12 * 0.6)}px`, '', '12px']);
    expect(box().getBoundingClientRect().left).toBeCloseTo(left, 1);
  });
});

/**
 * Arabic on the page is not edited in that box: it gets a text box ON the page, which scrolls with it, and the browser
 * scrolls the page to the caret. Pinned, because a zoomed Arabic line is as long as a Latin one.
 */
describe('control: the box over an Arabic line shows the end being typed at', () => {
  const F3 = { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', FirstChar: 65, LastChar: 72, Widths: Array(8).fill(500) as number[],
    Encoding: { Type: 'Encoding', Differences: [65, ...[57415, 57416, 57418, 57444, 57445, 57446, 57427, 57425].map(n => `afii${n}`)] } };
  it.each([[360, 0], [390, 0], [360, 90], [390, 90]])('at %i px wide, page turned %i', async (width, rotation) => {
    await open(`BT /F3 14 Tf 60 700 Td (${'ABCD EFGH '.repeat(6).trim()}) Tj ET`, { width, rotation, zoom: 2 }, { fonts: { F3 } });
    await tap({ x: 380, y: 703 });
    const input = document.querySelector('.text-element textarea') as HTMLTextAreaElement;
    expect([input.dir, input.selectionStart]).toEqual(['rtl', input.value.length]);
    const view = app.ui.container.getBoundingClientRect();
    // The end of the line: its left on an upright page, its top on a page turned clockwise.
    const end = (): boolean => {
      const r = input.getBoundingClientRect();
      const at = rotation ? r.top - view.top : r.left - view.left;
      return at >= 0 && at < (rotation ? view.height : view.width) - 40;
    };
    expect(rotation ? input.getBoundingClientRect().height : input.getBoundingClientRect().width).toBeGreaterThan(width);
    await until('the end of the line in view', end, 3000);
  });
});
