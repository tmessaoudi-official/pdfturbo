/**
 * The edit-text tool with a real page picture and a real pointer. The box that covers the old text is laid out by the
 * browser the way the editor lays out an element, and must sit on the pixels pdf.js drew; the toolbar is clicked, so
 * focus moves as it does for a user (a synthetic click moves none).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { userEvent } from 'vitest/browser';
import { PDFDict, PDFName } from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { TextSearchHandler } from '../../src/handlers/textSearchHandler';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { openTextEdit } from '../handlers/_textEditHarness';
import { makeContentPdf, shownText, pageStream, type ContentPdfOptions } from '../utils/_contentPdfFixture';

pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

let page: Awaited<ReturnType<typeof openTextEdit>> | undefined;

afterEach(async () => {
  localStorage.clear();
  await page?.close();
  page = undefined;
});

async function open(content: string, o: ContentPdfOptions = {}, rotation = 0) {
  const bytes = await makeContentPdf(content, o);
  const p = page = await openTextEdit(bytes, rotation);
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const pdfPage = await (await task.promise).getPage(1);
    const viewport = pdfPage.getViewport({ scale: 1, rotation: (pdfPage.rotate + rotation) % 360 });
    p.ui.canvas.width = viewport.width;
    p.ui.canvas.height = viewport.height;
    await pdfPage.render({ canvas: p.ui.canvas, viewport }).promise;
  } finally {
    await task.destroy();
  }
  return p;
}

type Box = { left: number; top: number; right: number; bottom: number };

function inkBox(canvas: HTMLCanvasElement): Box {
  const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!data) throw new Error('no ctx');
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] + data[i + 1] + data[i + 2] > 500) continue;
    const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
    box.left = Math.min(box.left, x); box.right = Math.max(box.right, x + 1);
    box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y + 1);
  }
  return box;
}

/** Where the browser puts an element: its box, turned about its centre. */
function laidOut(e: { x: number; y: number; width: number; height: number; rotation?: number }): Box {
  const div = document.createElement('div');
  div.style.cssText = `position:absolute;left:${e.x}px;top:${e.y}px;width:${e.width}px;height:${e.height}px;transform:rotate(${e.rotation ?? 0}deg)`;
  const layer = document.createElement('div');
  layer.style.cssText = 'position:absolute;left:0;top:0';
  layer.appendChild(div);
  document.body.appendChild(layer);
  const [r, o] = [div.getBoundingClientRect(), layer.getBoundingClientRect()];
  layer.remove();
  return { left: r.left - o.left, top: r.top - o.top, right: r.right - o.left, bottom: r.bottom - o.top };
}

/** A one-page file as it is displayed. */
async function displayed(bytes: Uint8Array, rotation = 0) {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const pdfPage = await (await task.promise).getPage(1);
    const viewport = pdfPage.getViewport({ scale: 1, rotation: (pdfPage.rotate + rotation) % 360 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await pdfPage.render({ canvas, viewport }).promise;
    return canvas;
  } finally {
    await task.destroy();
  }
}

/** How far the middle of the ink lies from the middle of its box: which end of "MMM....." is the heavy one. */
function lean(canvas: HTMLCanvasElement): [number, number] {
  const box = inkBox(canvas);
  const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height);
  let [n, sx, sy] = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] + data[i + 1] + data[i + 2] > 500) continue;
    n++; sx += (i / 4) % canvas.width; sy += Math.floor(i / 4 / canvas.width);
  }
  return [sx / n - (box.left + box.right) / 2, sy / n - (box.top + box.bottom) / 2];
}

async function exported(bytes: Uint8Array, elements: unknown[], rotation: number): Promise<Uint8Array> {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const handle = { done() { /* no bar */ }, failed() { /* no bar */ }, update() { /* no bar */ }, setFraction() { /* no bar */ } };
  try {
    const src = { id: 's1', bytes, doc: await task.promise };
    return await new ExportService({
      documentModel: {
        pageCount: 1, currentPageIndex: 0, pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation }],
        sourcePdfs: new Map([['s1', src]]), watermark: { enabled: false }, bates: { enabled: false },
      },
      elements, formValues: {}, currentFilename: 'x.pdf', exportPassword: null,
      inkLayer: { getStrokes: () => [] },
      reportError: { info() { /* quiet */ }, warn() { /* quiet */ }, silent() { /* quiet */ }, error(k: string, e?: unknown) { throw new Error(`export error ${k}: ${String(e)}`); } },
      progress: { begin: () => handle },
      cleanEmptyTextElements() { /* none */ }, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() { /* none */ },
    } as unknown as IExportContext).assemblePdfBytes();
  } finally {
    await task.destroy();
  }
}

const FRAMES: [string, ContentPdfOptions, number][] = [
  ['an ordinary page', {}, 0],
  ['a cropped page', { cropBox: [100, 200, 512, 792] }, 0],
  ['a page turned 90', { rotate: 90 }, 0],
  ['a page turned 180', { rotate: 180 }, 0],
  ['a page turned 270', { rotate: 270 }, 0],
  ['a cropped page the user turned', { cropBox: [100, 200, 512, 792] }, 90],
];

describe('the exported file shows the fallback text where the old text was (trueedit-7)', () => {
  it.each(FRAMES)('on %s', async (_n, o, rotation) => {
    localStorage.setItem('pdfturbo.feature.trueEdit', 'off');
    const bytes = await makeContentPdf('BT /F1 24 Tf 150 650 Td (MMM.......) Tj ET', o);
    const before = await displayed(bytes, rotation);
    const ink = inkBox(before);
    const p = await open('BT /F1 24 Tf 150 650 Td (MMM.......) Tj ET', o, rotation);
    await p.click((ink.left + ink.right) / 2, (ink.top + ink.bottom) / 2);
    const [cover, text] = await p.overlay();
    // The cover by itself leaves nothing of the old word, so the ink below is the new one's.
    expect(inkBox(await displayed(await exported(bytes, [cover], rotation))).left).toBe(Infinity);
    const after = await displayed(await exported(bytes, [cover, text], rotation));
    expect([after.width, after.height]).toEqual([before.width, before.height]);
    // The same word, the same way up, within 5 pt of where it was.
    const now = inkBox(after);
    for (const side of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(now[side] - ink[side])).toBeLessThan(5);
    const [was, is] = [lean(before), lean(after)];
    expect(Math.hypot(...was)).toBeGreaterThan(15);
    expect(Math.hypot(is[0] - was[0], is[1] - was[1])).toBeLessThan(5);
  });
});

describe('the fallback box covers the ink it replaces (trueedit-7)', () => {
  it.each(FRAMES)('on %s', async (_n, o, rotation) => {
    localStorage.setItem('pdfturbo.feature.trueEdit', 'off');
    const p = await open('BT /F1 24 Tf 150 650 Td (Heading) Tj ET', o, rotation);
    const ink = inkBox(p.ui.canvas);
    expect(ink.right).toBeGreaterThan(ink.left);
    await p.click((ink.left + ink.right) / 2, (ink.top + ink.bottom) / 2);
    const [cover, text] = await p.overlay();
    for (const box of [laidOut(cover), laidOut(text)]) {
      // The box stands on the baseline, 2 pt out: the tail of the "g" hangs below it, as it always has.
      expect(box.left).toBeLessThanOrEqual(ink.left + 5);
      expect(box.top).toBeLessThanOrEqual(ink.top + 5);
      expect(box.right).toBeGreaterThanOrEqual(ink.right - 5);
      expect(box.bottom).toBeGreaterThanOrEqual(ink.bottom - 5);
      expect((box.right - box.left) * (box.bottom - box.top)).toBeLessThan(2 * (ink.right - ink.left) * (ink.bottom - ink.top));
    }
  });
});

describe('a Find match sits on the letters it found (trueedit-16)', () => {
  // The words before the match are drawn in white: the only ink is the match.
  const LEVEL = 'BT /F1 24 Tf 1 g 150 600 Td (Hello ) Tj 0 g (MATCH) Tj ET';
  const UPWARDS = 'BT /F1 24 Tf 1 g 0 1 -1 0 300 300 Tm (Hello ) Tj 0 g (MATCH) Tj ET';
  it.each<[string, string, number]>([
    ['a level page', LEVEL, 0], ['a page turned 90', LEVEL, 90], ['a page turned 180', LEVEL, 180], ['a page turned 270', LEVEL, 270],
    ['text that runs up the page', UPWARDS, 0], ['text that runs up a page turned 90', UPWARDS, 90],
  ])('on %s', async (_n, content, rotation) => {
    const p = await open(content, {}, rotation);
    const ink = inkBox(p.ui.canvas);
    const task = pdfjs.getDocument({ data: await makeContentPdf(content) });
    try {
      const pdfPage = await (await task.promise).getPage(1);
      const handler = new TextSearchHandler();
      await handler.buildIndex(pdfPage, 'p1');
      const [m] = handler.search('MATCH', 'p1', pdfPage.getViewport({ scale: 1, rotation }), 1);
      // Letter widths are averaged over the item, so an end may be a letter off; the sides may not.
      const slack = 14;
      expect(Math.abs((m.x + m.width / 2) - (ink.left + ink.right) / 2)).toBeLessThan(slack);
      expect(Math.abs((m.y + m.height / 2) - (ink.top + ink.bottom) / 2)).toBeLessThan(slack);
      expect(m.width > m.height).toBe(ink.right - ink.left > ink.bottom - ink.top);
    } finally {
      await task.destroy();
    }
  });
});

describe('the toolbar works while text is being edited (trueedit-8)', () => {
  const TEXT = 'BT /F1 24 Tf 72 700 Td (Hello) Tj ET';
  const edit = async (content = TEXT) => {
    const p = await open(content);
    // Out of the way: the page picture would lie over the controls.
    p.ui.canvas.style.display = 'none';
    const input = await p.click(90, 792 - 706);
    if (!input) throw new Error('no editor');
    input.style.position = 'static';
    return { p, input };
  };

  it('Bold, then Enter, redraws the word in bold', async () => {
    const { p, input } = await edit();
    await userEvent.click(p.ui.boldBtn);
    expect(p.editor()).toBe(input);
    expect(p.ui.boldBtn.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(input);
    await userEvent.keyboard('{Enter}');
    const fonts = (await p.edited()).getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
    expect(fonts?.keys().map(k => fonts.lookup(k, PDFDict).get(PDFName.of('BaseFont'))?.toString())).toContain('/Helvetica-Bold');
    expect(p.toasts).toEqual(['toast.trueTextEdited']);
  });

  it('a size typed in the size field and Enter changes the size', async () => {
    const { p, input } = await edit();
    await userEvent.fill(p.ui.fontSizeInput, '36');
    expect(p.editor()).toBe(input);
    await userEvent.keyboard('{Enter}');
    expect((await shownText(await p.edited())).map(t => [t.str, t.size])).toEqual([['Hello', 36]]);
  });

  it('leaving the size field for the page commits it', async () => {
    const { p } = await edit();
    await userEvent.click(p.ui.fontSizeInput);
    await userEvent.fill(p.ui.fontSizeInput, '36');
    await userEvent.click(p.outside);
    expect((await shownText(await p.edited())).map(t => [t.str, t.size])).toEqual([['Hello', 36]]);
    expect(p.editor()).toBeNull();
  });

  it('a typed word and a new size are applied together', async () => {
    const { p, input } = await edit();
    await userEvent.fill(input, 'Howdy');
    await userEvent.fill(p.ui.fontSizeInput, '36');
    await userEvent.keyboard('{Enter}');
    expect((await shownText(await p.edited())).map(t => [t.str, t.size])).toEqual([['Howdy', 36]]);
  });

  it('a colour swatch recolours black text that sets no colour', async () => {
    const { p, input } = await edit();
    expect(p.ui.colorInput.value).toBe('#000000');
    await userEvent.click(p.swatch);
    expect(p.editor()).toBe(input);
    await userEvent.keyboard('{Enter}');
    expect(pageStream(await p.edited())).toMatch(/\b1 0 0 rg\b/);
  });

  it('Underline is a click away', async () => {
    const { p } = await edit();
    await userEvent.click(p.ui.underlineBtn);
    await userEvent.keyboard('{Enter}');
    await p.edited();
    expect(p.toasts).toEqual(['toast.trueTextEdited']);
  });

  it('a font picked from the list goes back to the text, and Enter applies it', async () => {
    const { p, input } = await edit();
    p.ui.fontFamily.focus();
    await userEvent.selectOptions(p.ui.fontFamily, 'Courier New');
    expect(p.editor()).toBe(input);
    expect(document.activeElement).toBe(input);
    await userEvent.keyboard('{Enter}');
    const fonts = (await p.edited()).getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
    expect(fonts?.keys().map(k => fonts.lookup(k, PDFDict).get(PDFName.of('BaseFont'))?.toString())).toContain('/Courier');
  });

  it('Escape in the size field leaves the text alone', async () => {
    const { p } = await edit();
    await userEvent.fill(p.ui.fontSizeInput, '36');
    await userEvent.keyboard('{Escape}');
    expect(p.editor()).toBeNull();
    expect(p.unchanged()).toBe(true);
  });

  it('control: a click elsewhere commits the typed text', async () => {
    const { p, input } = await edit();
    await userEvent.fill(input, 'Howdy');
    await userEvent.click(p.outside);
    expect((await shownText(await p.edited())).map(t => t.str)).toEqual(['Howdy']);
  });

  it('control: opening and leaving without a change writes nothing', async () => {
    const { p } = await edit();
    await userEvent.click(p.outside);
    expect(p.editor()).toBeNull();
    expect(p.unchanged()).toBe(true);
  });
});
