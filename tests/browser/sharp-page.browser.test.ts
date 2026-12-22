/**
 * The page on a high-density screen (mobile-editor-layout step 5): one canvas pixel per SCREEN pixel, and everything
 * placed on the page exactly where it was. Each case runs the real class at a density of 1 and of 2 and compares what
 * lands on screen, in CSS pixels, because a mistake here is always the same one: a pixel count used as a size, or the
 * reverse.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { PDFDocument, rgb } from '@cantoo/pdf-lib';
import { PDFRenderer } from '../../src/infra/pdfRenderer';
import { InkLayer } from '../../src/infra/inkLayer';
import { ElementLayerRenderer } from '../../src/ui/elementLayerRenderer';
import { ExportPreviewPanel } from '../../src/ui/exportPreviewPanel';
import { InteractionHandler } from '../../src/handlers/interactionHandler';
import { TextEditHandler } from '../../src/handlers/textEditHandler';
import { cssSize } from '../../src/utils/pageCanvas';

const real = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
function density(n: number): void { Object.defineProperty(window, 'devicePixelRatio', { value: n, configurable: true }); }
afterEach(() => {
  if (real) Object.defineProperty(window, 'devicePixelRatio', real);
  document.body.innerHTML = '';
});

/** A 200 x 300 pt page, white, with a red square at (40, 60) - (80, 100) from the TOP left. */
async function renderPage(n: number, scale = 1.5): Promise<PDFRenderer> {
  density(n);
  const doc = await PDFDocument.create();
  const p = doc.addPage([200, 300]);
  p.drawRectangle({ x: 40, y: 200, width: 40, height: 40, color: rgb(1, 0, 0) });
  const bytes = await doc.save();
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const r = new PDFRenderer(canvas);
  r.setScale(scale);
  await r.loadPDF(bytes.buffer as ArrayBuffer);
  await r.renderPageAtIndex(0);
  return r;
}

function ink(canvas: HTMLCanvasElement, hit: (d: Uint8ClampedArray, i: number) => boolean): { x0: number; y0: number; x1: number; y1: number } {
  const c = canvas.getContext('2d');
  if (!c) throw new Error('no context');
  const { data, width, height } = c.getImageData(0, 0, canvas.width, canvas.height);
  const b = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!hit(data, (y * width + x) * 4)) continue;
    b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x + 1); b.y1 = Math.max(b.y1, y + 1);
  }
  const k = canvas.width / canvas.offsetWidth; // to CSS pixels, by what the browser really laid out
  return { x0: b.x0 / k, y0: b.y0 / k, x1: b.x1 / k, y1: b.y1 / k };
}
const red = (d: Uint8ClampedArray, i: number): boolean => d[i] > 200 && d[i + 1] < 60 && d[i + 3] > 200;
const painted = (d: Uint8ClampedArray, i: number): boolean => d[i + 3] > 128;

describe('the page canvas', () => {
  it('has the pixels of the screen, the same size on screen, and the drawing in the same place', async () => {
    const one = await renderPage(1);
    expect([one.canvas.width, one.canvas.height]).toEqual([300, 450]);
    const a = ink(one.canvas, red);
    const two = await renderPage(2);
    expect([two.canvas.width, two.canvas.height]).toEqual([600, 900]);
    expect([two.canvas.offsetWidth, two.canvas.offsetHeight]).toEqual([300, 450]);
    const b = ink(two.canvas, red);
    expect(a).toEqual({ x0: 60, y0: 90, x1: 120, y1: 150 });
    expect(b).toEqual(a);
  });

  it('stays under the pixel limit when zoomed in, without changing size on screen', async () => {
    const r = await renderPage(3, 3);
    expect([r.canvas.offsetWidth, r.canvas.offsetHeight]).toEqual([600, 900]);
    expect(r.canvas.width).toBe(1800); // 4.9 Mpx: under the limit
    const big = await renderPage(8, 3);
    expect(big.canvas.width * big.canvas.height).toBeLessThanOrEqual(16_777_216);
    expect(big.canvas.width).toBeGreaterThan(1800);
    expect([big.canvas.offsetWidth, big.canvas.offsetHeight]).toEqual([600, 900]);
  });
});

describe('what is drawn over the page', () => {
  function layerRenderer(r: PDFRenderer): { er: ElementLayerRenderer; inkCanvas: HTMLCanvasElement } {
    const inkCanvas = document.createElement('canvas');
    document.body.appendChild(inkCanvas);
    const inkLayer = new InkLayer();
    inkLayer.addStroke('p', { type: 'ink', points: [{ x: 50, y: 100 }, { x: 150, y: 100 }], width: 10, color: '#0000ff' });
    const width = document.createElement('input'); width.value = '10';
    const colour = document.createElement('input'); colour.value = '#0000ff';
    const er = new ElementLayerRenderer({
      ui: { canvas: r.canvas, shapeWidth: width, colorInput: colour }, inkCanvas, inkLayer, zoomScale: 1.5,
      documentModel: { currentPage: { id: 'p' } },
    } as never);
    return { er, inkCanvas };
  }

  it('a pen stroke lies in the same place, saved or still being drawn', async () => {
    const boxes: ReturnType<typeof ink>[] = [];
    for (const n of [1, 2]) {
      const { er, inkCanvas } = layerRenderer(await renderPage(n));
      er.renderInkLayer();
      expect(inkCanvas.width).toBe(300 * n);
      boxes.push(ink(inkCanvas, painted));
      er.renderInkLayerWithLive([{ x: 100, y: 50 }, { x: 100, y: 250 }], 'ink');
      boxes.push(ink(inkCanvas, painted));
      er.renderInkLayer(); // the live stroke is gone and nothing of it is left behind
      expect(ink(inkCanvas, painted)).toEqual(boxes[boxes.length - 2]);
    }
    const near = (a: typeof boxes[0], b: typeof boxes[0]): void => {
      for (const k of ['x0', 'y0', 'x1', 'y1'] as const) expect(Math.abs(a[k] - b[k])).toBeLessThanOrEqual(1);
    };
    near(boxes[0], { x0: 67.5, y0: 142.5, x1: 232.5, y1: 157.5 });
    near(boxes[2], boxes[0]);
    near(boxes[3], boxes[1]);
  });

  it('the export preview covers the page and nothing more', async () => {
    const r = await renderPage(2);
    const ghost = document.createElement('div');
    ghost.style.position = 'absolute';
    document.body.appendChild(ghost);
    const seen: number[][] = [];
    const panel = new ExportPreviewPanel({
      documentModel: { currentPage: { id: 'p', rotation: 0 }, watermark: { enabled: true } },
      renderer: r, zoomScale: 1.5,
      ui: { container: document.createElement('div'), exportPreviewGhost: ghost, exportPreviewOverlay: document.createElement('div'), previewExportBtn: document.createElement('button') },
      elements: [{ pageId: 'p', x: 100, y: 200, width: 50, height: 50 }],
      drawWatermark: (c: CanvasRenderingContext2D, w: number, h: number) => { seen.push([w, h]); c.fillRect(0, 0, w, h); },
      renderCurrentPage: () => {},
    } as never);
    panel.show();
    expect([ghost.offsetWidth, ghost.offsetHeight]).toEqual([300, 450]);
    expect(seen).toEqual([[300, 450]]); // the watermark is laid out for the page on screen
    const wm = ghost.querySelector('canvas') as HTMLCanvasElement;
    expect([wm.offsetWidth, wm.offsetHeight, wm.width]).toEqual([300, 450, 600]);
    expect(ink(wm, painted)).toEqual({ x0: 0, y0: 0, x1: 300, y1: 450 }); // and painted over all of it
    const box = ghost.querySelector('div') as HTMLDivElement;
    expect([box.offsetLeft, box.offsetTop]).toEqual([150, 300]);
  });
});

describe('what reads the page', () => {
  it('an element cannot be dragged off the page', async () => {
    const at: number[][] = [];
    for (const n of [1, 2]) {
      const r = await renderPage(n);
      const el = { id: 1, type: 'image', x: 20, y: 20, width: 50, height: 50, rotation: 0, pageId: 'p' };
      const node = (): HTMLDivElement => Object.assign(document.createElement('div'), { setPointerCapture: () => {} });
      const h = new InteractionHandler({
        renderer: r, zoomScale: 1.5, elements: [el], rerenderElement: node, rebuildElementLayer: () => {},
        historyManager: { record: () => {}, canRedo: () => false }, autosave: () => {}, selectElement: () => {}, setSelectedElement: () => {},
      } as never);
      const div = node();
      const down = new PointerEvent('pointerdown', { pointerId: 1, clientX: 50, clientY: 50 });
      Object.defineProperty(down, 'target', { value: div });
      h.handlePointerDown(down, el as never, div);
      h.handlePointerMove(new PointerEvent('pointermove', { pointerId: 1, clientX: 5000, clientY: 5000 }));
      at.push([el.x, el.y]);
    }
    expect(at).toEqual([[150, 250], [150, 250]]); // 200 x 300 page, 50 x 50 element
  });

  it('text picked up for editing takes the colour behind it, not one from elsewhere on the page', async () => {
    const colours: string[] = [];
    for (const n of [1, 2]) {
      const r = await renderPage(n);
      const h = Object.create(TextEditHandler.prototype) as { _buildOverlayContext: (a: unknown, o: unknown) => { bgColor: string } };
      const got = h._buildOverlayContext({ ui: { canvas: r.canvas }, zoomScale: 1.5 }, {
        annX: 45, annY: 65, w: 30, h: 30, pageId: 'p', fontName: 'f', pdfjsFontFamily: 'sans-serif', fontSize: 12, text: 'x', rotation: 0,
      });
      colours.push(got.bgColor);
    }
    expect(colours).toEqual(['#ff0000', '#ff0000']);
  });

  it('the size on screen is what the browser laid out', async () => {
    const r = await renderPage(2);
    expect(cssSize(r.canvas)).toEqual({ width: r.canvas.offsetWidth, height: r.canvas.offsetHeight });
  });
});
