/**
 * What a text box looks like in the editor is what the export draws (real Chrome, rendered pixels):
 *   - an ARABIC box keeps its opacity, underline, strikethrough and alignment, as a Latin one does;
 *   - a ROTATED box keeps its background, underline and strikethrough — the page rotate button turns every box on the
 *     page, so one click on it used to strip them all;
 *   - the rule under a JUSTIFIED line is as long as the stretched line.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument, rgb, StandardFonts, degrees } from '@cantoo/pdf-lib';
import { renderElementToPdfLib } from '../../src/export/pdfElementRenderer';
import { TextElement } from '../../src/elements/textElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const S = 3, PAGE = 300;
const ARABIC = 'مرحبا بالعالم';

/** Bake one box (display coordinates) and return the page as the viewer shows it. */
async function shoot(text: string, opts: object, rotation = 0, pageRot = 0) {
  const te = new TextElement(50, 100, 'p', { width: 200, height: 40, fontSize: 20, color: '#000000', ...opts });
  te.text = text; te.rotation = rotation;
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE, PAGE]);
  if (pageRot) page.setRotation(degrees(pageRot));
  await renderElementToPdfLib(te, {
    pdfDoc: doc, page, libs: { rgb, StandardFonts, degrees },
    h: PAGE, w: PAGE, W_orig: PAGE, H_orig: PAGE, totalRot: pageRot, cropOriginX: 0, cropOriginY: 0,
  });
  const pdfPage = await (await pdfjsLib.getDocument({ data: await doc.save() }).promise).getPage(1);
  const vp = pdfPage.getViewport({ scale: S });
  const canvas = document.createElement('canvas');
  canvas.width = vp.width; canvas.height = vp.height;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvas, viewport: vp }).promise;
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  /** [r, g, b] at a display point. */
  const at = (x: number, y: number) => {
    const i = (Math.round(y * S) * canvas.width + Math.round(x * S)) * 4;
    return [px[i], px[i + 1], px[i + 2]];
  };
  /** Horizontal ink span (points) over the display rows [y0, y1). */
  const span = (y0: number, y1: number, dark = 128) => {
    let min = Infinity, max = -Infinity;
    for (let y = Math.round(y0 * S); y < Math.round(y1 * S); y++) for (let x = 0; x < canvas.width; x++) {
      if (px[(y * canvas.width + x) * 4] < dark) { min = Math.min(min, x / S); max = Math.max(max, x / S); }
    }
    return { min, max, width: max - min };
  };
  const darkest = () => { let d = 255; for (let i = 0; i < px.length; i += 4) d = Math.min(d, px[i]); return d; };
  /** Longest unbroken dark horizontal stretch (points) on any row of [y0, y1). */
  const rule = (y0: number, y1: number) => {
    let best = { len: 0, x0: 0 };
    for (let y = Math.round(y0 * S); y < Math.round(y1 * S); y++) {
      let run = 0;
      for (let x = 0; x < canvas.width; x++) {
        run = px[(y * canvas.width + x) * 4] < 128 ? run + 1 : 0;
        if (run / S > best.len) best = { len: run / S, x0: (x - run + 1) / S };
      }
    }
    return best;
  };
  return { at, span, darkest, rule };
}

// Box x 50…250, y 100…140; baseline 118, underline 120.4, strikethrough 112.
describe('an Arabic text box keeps its attributes in the export', () => {
  it('opacity: a 20% stamp is faint, not solid', async () => {
    // 204 is one layer of 20% black; joined letters overlap where they meet and pdf.js blends both, 163. Solid is 0.
    expect((await shoot(ARABIC, { opacity: 0.2 })).darkest()).toBeGreaterThan(150);
    expect((await shoot('محمد 12', { opacity: 0.2 })).darkest()).toBeGreaterThan(150); // mixed line, both fonts
    expect((await shoot('Hello', { opacity: 0.2 })).darkest()).toBeGreaterThan(190); // CONTROL
  });

  it('alignment: left, centre and right start where the editor puts them', async () => {
    const left = (await shoot(ARABIC, { align: 'left' })).span(100, 130);
    const centre = (await shoot(ARABIC, { align: 'center' })).span(100, 130);
    const right = (await shoot(ARABIC, { align: 'right' })).span(100, 130);
    expect(left.min).toBeLessThan(54);
    expect(right.max).toBeGreaterThan(246);
    expect(Math.abs((centre.min + centre.max) / 2 - 150)).toBeLessThan(2);
  });

  it('a left-aligned Arabic LIST stays at the right, where the editor draws its markers', async () => {
    expect((await shoot(ARABIC, { align: 'left', list: 'bullet' })).span(100, 130).max).toBeGreaterThan(244);
  });

  it('underline and strikethrough span exactly the text', async () => {
    const plain = (await shoot(ARABIC, { align: 'center' })).span(100, 130);
    const u = (await shoot(ARABIC, { align: 'center', underline: true })).rule(119.5, 121.5);
    const k = (await shoot(ARABIC, { align: 'center', strikethrough: true })).rule(111, 113);
    for (const r of [u, k]) {
      expect(Math.abs(r.len - plain.width)).toBeLessThan(3);
      expect(Math.abs(r.x0 - plain.min)).toBeLessThan(2);
    }
  });
});

describe('a rotated text box keeps its background and rules', () => {
  const DECO = { backgroundColor: '#ffff00', underline: true, strikethrough: true };

  it('turned 90° on an upright page', async () => {
    const d = await shoot('Hello', DECO, 90);
    // The 200×40 box turns about (150, 120) into x 130…170, y 20…220.
    expect(d.at(134, 200)).toEqual([255, 255, 0]);
    expect(d.at(200, 120)).toEqual([255, 255, 255]);
    // Baseline runs downwards at x = 150 − (118 − 120) = 152; the underline sits 2.4 further out, at x = 149.6.
    expect(d.at(149.6, 25)[0]).toBeLessThan(100);
    // Strikethrough, above the baseline: x = 158.
    expect(d.at(158, 25)[0]).toBeLessThan(100);
  });

  it('after the page rotate button (page 90°, box 90°)', async () => {
    const d = await shoot('Hello', DECO, 90, 90);
    expect(d.at(134, 200)).toEqual([255, 255, 0]);
    expect(d.at(149.6, 25)[0]).toBeLessThan(100);
  });

  it('turned 30°: the background corner is where the box corner is', async () => {
    const d = await shoot('Hello', DECO, 30);
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const turn = (x: number, y: number) => [150 + (x - 150) * c - (y - 120) * s, 120 + (x - 150) * s + (y - 120) * c];
    const inside = turn(246, 136), outside = turn(246, 144);
    expect(d.at(inside[0], inside[1])).toEqual([255, 255, 0]);
    expect(d.at(outside[0], outside[1])).toEqual([255, 255, 255]);
  });

  it('an Arabic box too', async () => {
    const d = await shoot(ARABIC, { ...DECO, align: 'left' }, 90);
    expect(d.at(134, 200)).toEqual([255, 255, 0]);
    expect(d.at(149.6, 25)[0]).toBeLessThan(100);
  });
});

it('the underline of a justified row is as long as the stretched row', async () => {
  const d = await shoot('one two three four five six seven eight nine', { align: 'justify', underline: true });
  const r = d.rule(119.5, 121.5);
  expect(r.x0).toBeLessThan(51);
  expect(r.len).toBeGreaterThan(198);
});
