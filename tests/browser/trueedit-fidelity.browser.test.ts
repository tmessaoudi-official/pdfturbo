/**
 * What the page LOOKS like after a true edit. Each case edits one stream and compares it, pixel for pixel, with a page
 * written with the wanted text from the start: the fonts are the same base-14 ones, so a faithful edit draws the same
 * picture. The last case edits a real Chrome print and asks that nothing outside the edited word changes.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from '@cantoo/pdf-lib';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { replaceTextAt, changeSizeAt, changeColorAt } from '../../src/utils/contentStreamEditor';
import { makeContentPdf, loadContentPdf } from '../utils/_contentPdfFixture';
import chromeUrl from '../fixtures/corpus-public/arabic-allcases.pdf?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const SCALE = 2;

async function render(bytes: Uint8Array): Promise<ImageData> {
  const task = pdfjsLib.getDocument({ data: bytes.slice(0) });
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no ctx');
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    await task.destroy();
  }
}

/** Pixels that differ clearly, and the box they fill in points from the page's bottom left. */
function difference(a: ImageData, b: ImageData): { count: number; x0: number; y0: number; x1: number; y1: number } {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let count = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.max(...[0, 1, 2].map(k => Math.abs(a.data[i + k] - b.data[i + k]))) <= 60) continue;
    const x = (i / 4) % a.width, y = Math.floor(i / 4 / a.width);
    count++;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { count, x0: x0 / SCALE, x1: x1 / SCALE, y0: (a.height - y1) / SCALE, y1: (a.height - y0) / SCALE };
}

const REDRAW = { bold: false };
type Edit = (d: PDFDocument) => Promise<unknown>;
const replace = (x: number, y: number, text: string, style?: { bold?: boolean; fontSize?: number }): Edit => d => replaceTextAt(d, 0, { x, y }, text, 5, style);
const CHROME = (t: string) => `.24 0 0 -.24 0 792 cm q BT /F1 100 Tf 1 0 0 -1 400 1000 Tm (${t}) Tj ET Q`;

describe('a true edit draws what a page written with the new text draws', () => {
  it.each<[string, string, Edit, string]>([
    ['trueedit-2: a page-wide cm left open', CHROME('Hello'), replace(96, 552, 'Howdy', REDRAW), CHROME('Howdy')],
    ['trueedit-6: a line drawn as three shows', 'BT /F1 24 Tf 72 700 Td (Total: ) Tj /F2 24 Tf (42 euros) Tj /F1 24 Tf ( only) Tj ET',
      replace(72, 700, 'Somme totale : ', REDRAW), 'BT /F1 24 Tf 72 700 Td (Somme totale : ) Tj /F2 24 Tf (42 euros) Tj /F1 24 Tf ( only) Tj ET'],
    ['trueedit-9: words spaced by TJ numbers', 'BT /F1 24 Tf 72 700 Td [(The)-333(resuls)-333(are)-333(clear)]TJ ET',
      replace(72, 700, 'The results are clear'), 'BT /F1 24 Tf 72 700 Td [(The)-333(results)-333(are)-333(clear)]TJ ET'],
    ['trueedit-12: a size carried by the matrix', 'BT /F1 1 Tf 24 0 0 24 72 700 Tm (Hello) Tj ET',
      async d => changeSizeAt(d, 0, { x: 72, y: 700 }, 40), 'BT /F1 40 Tf 72 700 Td (Hello) Tj ET'],
    ['trueedit-13: one line of a coloured block', '0 0 1 rg BT /F1 24 Tf 40 TL 72 700 Td (One) Tj T* (Two) Tj T* (Three) Tj ET 72 500 90 30 re f',
      async d => changeColorAt(d, 0, { x: 72, y: 660 }, { r: 1, g: 0, b: 0 }),
      'BT /F1 24 Tf 0 0 1 rg 72 700 Td (One) Tj 1 0 0 rg 0 -40 Td (Two) Tj 0 0 1 rg 0 -40 Td (Three) Tj ET 72 500 90 30 re f'],
    ['trueedit-14: black text after a grey box', 'q 0.9 g 60 680 300 50 re f Q BT /F1 24 Tf 72 700 Td (Hello world) Tj ET',
      replace(72, 700, 'Hello there', REDRAW), 'q 0.9 g 60 680 300 50 re f Q BT /F1 24 Tf 72 700 Td (Hello there) Tj ET'],
  ])('%s', async (_name, source, edit, wanted) => {
    const doc = await loadContentPdf(source);
    expect(await edit(doc)).toBe(true);
    const [before, after, expected] = [await render(await makeContentPdf(source)), await render(await doc.save()), await render(await makeContentPdf(wanted))];
    expect(difference(before, expected).count).toBeGreaterThan(100); // the case does ask for a visible change
    expect(difference(after, expected).count).toBeLessThan(20);
  });

  it('trueedit-2: on a real Chrome print, only the edited word changes', async () => {
    const bytes = new Uint8Array(await (await fetch(chromeUrl)).arrayBuffer());
    const task = pdfjsLib.getDocument({ data: bytes.slice(0) });
    const { items } = await (await (await task.promise).getPage(1)).getTextContent();
    await task.destroy();
    const word = (items as { str: string; transform: number[]; width: number; height: number }[]).find(i => i.str.includes('table'));
    if (!word) throw new Error('fixture');
    const [, , , , x, y] = word.transform;
    const doc = await PDFDocument.load(bytes.slice(0), { updateMetadata: false });
    expect(await replaceTextAt(doc, 0, { x, y }, 'lable', 5, REDRAW)).toBeTruthy();
    const d = difference(await render(bytes), await render(await doc.save()));
    expect(d.count).toBeGreaterThan(5);
    expect(d.x0).toBeGreaterThan(x - 2);
    expect(d.x1).toBeLessThan(x + word.width * 1.3 + 2);
    expect(d.y0).toBeGreaterThan(y - word.height * 0.4);
    expect(d.y1).toBeLessThan(y + word.height * 1.2);
  });
});
