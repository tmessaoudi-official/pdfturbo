/**
 * A note's text stays inside its box in the export (real Chrome). The editor's note scrolls; the export used to keep
 * printing below the box, over the document, and a word wider than the box ran out of its side.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';
import { CommentElement } from '../../src/elements/commentElement';
import { renderElementToPdfLib } from '../../src/export/pdfElementRenderer';
import { carryUndrawn, cutNotes } from '../../src/export/undrawn';
import { bakeElementToPdf } from './_bakeHelper';
import { clearState } from '../../src/infra/storage';
import { boot, pdfFile } from './_appHarness';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const LONG = 'The quick brown fox jumps over the lazy dog near the river bank. '.repeat(7).trim(); // 454 characters

async function bake(text: string, box: { x?: number; y?: number; width?: number; height?: number; rotation?: number } = {}) {
  const el = new CommentElement(box.x ?? 100, box.y ?? 100, 'p', { text, width: box.width, height: box.height });
  el.rotation = box.rotation ?? 0;
  const page = await (await pdfjsLib.getDocument({ data: await bakeElementToPdf(el) }).promise).getPage(1);
  const text1 = ((await page.getTextContent()).items as Array<{ str?: string }>).map(i => i.str ?? '').join(' ');
  const S = 2, vp = page.getViewport({ scale: S });
  const canvas = document.createElement('canvas');
  canvas.width = vp.width; canvas.height = vp.height;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport: vp }).promise;
  const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
  // Every dark pixel, as an offset outside the box in the box's own frame (its border is 1pt, half outside).
  const cx = el.x + el.width / 2, cy = el.y + el.height / 2, a = (el.rotation * Math.PI) / 180;
  let outside = 0;
  for (let j = 0; j < canvas.height; j++) for (let i = 0; i < canvas.width; i++) {
    const o = (j * canvas.width + i) * 4;
    if (px[o] > 200 && px[o + 1] > 200) continue;
    const dx = (i + 0.5) / S - cx, dy = (j + 0.5) / S - cy;
    const u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(u) > el.width / 2 + 1.2 || Math.abs(v) > el.height / 2 + 1.2) outside++;
  }
  return { text: text1, outside };
}

describe('a note in the export', () => {
  it('says how many notes were cut, also from a page rebuilt for a redaction', async () => {
    const libs = { rgb, StandardFonts, degrees };
    const draw = async (doc: PDFDocument, text: string) => renderElementToPdfLib(new CommentElement(20, 20, 'p', { text }), {
      pdfDoc: doc, page: doc.addPage([400, 300]), libs, h: 300, w: 400, W_orig: 400, H_orig: 300, totalRot: 0, cropOriginX: 0, cropOriginY: 0,
    });
    const doc = await PDFDocument.create({ updateMetadata: false });
    await draw(doc, 'short');
    expect(cutNotes(doc)).toBe(0);
    await draw(doc, LONG);
    const other = await PDFDocument.create({ updateMetadata: false });
    await draw(other, LONG);
    carryUndrawn(other, doc);
    expect(cutNotes(doc)).toBe(2);
  });

  it('long text stops at the bottom of the box, with an ellipsis', async () => {
    const r = await bake(LONG);
    expect(r.outside).toBe(0);
    expect(r.text.trimEnd().endsWith('…')).toBe(true);
    expect(r.text).toContain('The quick brown fox');
  });

  it('whatever the words: the cut line is not wrapped a second time', async () => {
    // The cut line is measured whole (kerned) and drawText wraps by the sum of its words, a hair wider for 1 note in 16.
    const words = 'Tuesday please check the total on page two with Anna and Victor before you send the invoice to a customer. Yes, we have seen that, but why today? Take the file from the archive.'.split(' ');
    let seed = 7;
    const next = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const doc = await PDFDocument.create({ updateMetadata: false });
    const W = 400, H = 300, NOTES = 200;
    for (let i = 0; i < NOTES; i++) {
      const text = Array.from({ length: 90 }, () => words[next(words.length)]).join(' ');
      await renderElementToPdfLib(new CommentElement(20, 20, 'p', { text }), {
        pdfDoc: doc, page: doc.addPage([W, H]), libs: { rgb, StandardFonts, degrees },
        h: H, w: W, W_orig: W, H_orig: H, totalRot: 0, cropOriginX: 0, cropOriginY: 0,
      });
    }
    const pdf = await pdfjsLib.getDocument({ data: await doc.save() }).promise;
    const below: string[] = [];
    for (let i = 1; i <= NOTES; i++) {
      const items = (await (await pdf.getPage(i)).getTextContent()).items as Array<{ str: string; transform: number[] }>;
      expect(items.some(t => t.str.endsWith('…'))).toBe(true);
      // The default box is 200 × 120 with its top 20 under the page top.
      for (const t of items) if (t.str.trim() && t.transform[5] < H - 140) below.push(t.str);
    }
    expect(below).toEqual([]);
  }, 60_000);

  it('a rotated note too', async () => {
    expect((await bake(LONG, { rotation: 30 })).outside).toBe(0);
  });

  it('a word wider than the box is broken, not run out of its side', async () => {
    const url = 'https://example.com/a/very/long/address/that/does/not/fit/on/one/line/of/a/note';
    const r = await bake('see ' + url);
    expect(r.outside).toBe(0);
    expect(r.text.replace(/ /g, '')).toContain(url);
  });

  it('a very long note in a box that holds it is drawn to its last word', async () => {
    const r = await bake(`${'ill '.repeat(700)}LAST`, { x: 20, y: 20, width: 360, height: 360 });
    expect(r.text).toContain('LAST');
    expect(r.text).not.toContain('…');
  });

  it('CONTROL: text that fits is drawn whole, with no ellipsis', async () => {
    const r = await bake('A short comment\non two lines');
    expect(r.text).toContain('on two lines');
    expect(r.text).not.toContain('…');
    expect(r.outside).toBe(0);
  });
});

it('a cut note is said when a file is made, and not when a signature is only being placed', async () => {
  await clearState();
  const app = await boot();
  const doc = await PDFDocument.create();
  doc.addPage([400, 300]);
  try {
    await app._loadDocumentFiles([pdfFile(await doc.save(), 'a.pdf')]);
    app.elements.push(new CommentElement(20, 20, app.documentModel.pages[0].id, { text: LONG }));
    const said: string[] = [];
    app.reportError.warn = key => { said.push(key); };
    await app.assembledPageBox(0);
    expect(said).toEqual([]);
    await app.assemblePdfBytes();
    expect(said).toEqual(['toast.notesCut']);
  } finally {
    app._closeDocument();
    await new Promise(r => { setTimeout(r, 900); });
  }
});
