/**
 * The page strip follows the page. A thumbnail was made once and kept until the page was turned, cropped or zoomed, so
 * after a redaction the strip still showed the covered words, and after an undo it still showed the undone box.
 * Pixels, in the real app: the drawn tile is decoded and the redacted spot is read back.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PDFDocument, rgb } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { RedactionElement } from '../../src/elements/redactionElement';
import { AddElementCmd, MoveResizeCmd } from '../../src/core/historyManager';
import { clearState } from '../../src/infra/storage';
import { boot, pdfFile, until } from './_appHarness';

type Colour = 'red' | 'black' | 'white' | 'other';
const W = 400, H = 300;
let app: PDFTurboApp;

beforeEach(async () => {
  await clearState();
  app = await boot();
  const doc = await PDFDocument.create();
  for (let i = 0; i < 2; i++) doc.addPage([W, H]).drawRectangle({ x: 50, y: 150, width: 100, height: 100, color: rgb(1, 0, 0) });
  await app._loadDocumentFiles([pdfFile(await doc.save(), 'a.pdf')]);
  await until('the first thumbnails', async () => await tileColour(0) === 'red' && await tileColour(1) === 'red');
});
afterEach(async () => {
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

const tile = (i: number): HTMLImageElement => document.querySelectorAll<HTMLImageElement>('.thumb-item img.thumb-img')[i];

/** The colour the tile shows at a page point (default: the middle of the red square; display points, y down). */
async function tileColour(i: number, x = 100, y = 100): Promise<Colour> {
  const img = new Image();
  img.src = tile(i).src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  cx.drawImage(img, 0, 0);
  const [r, g, b] = cx.getImageData(Math.floor(x / W * c.width), Math.floor(y / H * c.height), 1, 1).data;
  if (r > 200 && g < 60 && b < 60) return 'red';
  if (r < 50 && g < 50 && b < 50) return 'black';
  return r > 220 && g > 220 && b > 220 ? 'white' : 'other';
}

function redact(page = 0): RedactionElement {
  const el = new RedactionElement(50, 50, 100, 100, app.documentModel.pages[page].id);
  app.historyManager.execute(new AddElementCmd(app.elements, el)); // what the redaction tool does at the end of its drag
  app.autosave();
  return el;
}

describe('a thumbnail follows an edit of its page', () => {
  it('a redaction blacks it out, its undo brings the page back, its redo covers it again', async () => {
    const other = tile(1).src, node = tile(0);
    redact();
    await until('the covered thumbnail', async () => await tileColour(0) === 'black');
    expect(tile(1).src).toBe(other); // the untouched page keeps its image
    expect(tile(0)).toBe(node); // in place: the strip was not rebuilt under the user
    app.undo();
    await until('the uncovered thumbnail', async () => await tileColour(0) === 'red');
    app.redo();
    await until('the covered thumbnail again', async () => await tileColour(0) === 'black');
  });

  it('moving an element moves it there too', async () => {
    const el = redact();
    await until('the covered thumbnail', async () => await tileColour(0) === 'black');
    const at = (x: number) => ({ x, y: 50, width: 100, height: 100, rotation: 0 });
    app.historyManager.execute(new MoveResizeCmd(app.elements, el, at(50), at(250)));
    app.autosave();
    await until('the moved box', async () => await tileColour(0) === 'red' && await tileColour(0, 300) === 'black');
  });

  it('ink shows, and goes with its undo', async () => {
    const id = app.documentModel.pages[0].id;
    app.inkLayer.addStroke(id, { type: 'ink', points: [{ x: 200, y: 250 }, { x: 390, y: 250 }], width: 30, color: '#000000' });
    app.autosave();
    await until('the ink', async () => await tileColour(0, 300, 250) === 'black');
    app.inkLayer.removeLastStroke(id);
    app.autosave();
    await until('the ink gone', async () => await tileColour(0, 300, 250) === 'white');
  });

  it('an edit made while the thumbnail is being drawn is not lost to the older image', async () => {
    const el = redact();
    await new Promise(r => { setTimeout(r, 270); }); // the redraw for the redaction has started
    app.elements.splice(app.elements.indexOf(el), 1);
    app.autosave();
    await new Promise(r => { setTimeout(r, 2500); });
    expect(await tileColour(0)).toBe('red');
    app._thumbnailPanel?.updateActive();
    await app.renderThumbnails(); // served from what was kept
    await until('the strip', async () => await tileColour(0) === 'red');
  });
});
