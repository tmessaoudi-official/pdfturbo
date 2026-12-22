/**
 * An element on a turned page, in the real app. Turning a page turns its elements, so this is an everyday state:
 *  - a drag took its grab point from the TURNED box and wrote it to the upright x/y, so the element jumped away from the
 *    pointer on the first move;
 *  - a resize added the pointer's movement ON SCREEN to the box's own width and height, so the box ran away from the
 *    handle, and its limits were those of an upright box;
 *  - the export preview drew its outline where the exported file's frame would put it, not on the page it was laid over.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { page as tab, userEvent } from 'vitest/browser';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { TextElement } from '../../src/elements/textElement';
import { AddElementCmd } from '../../src/core/historyManager';
import { clearState } from '../../src/infra/storage';
import { boot, byId, pdfFile, until } from './_appHarness';

let app: PDFTurboApp;

const rotatePage = (id: string, deg: number): Promise<void> =>
  Promise.resolve((app as unknown as { _pageService: { rotatePage(i: string, d: number): unknown } })._pageService.rotatePage(id, deg)).then(() => {});

async function place(x: number, y: number, rotation: number): Promise<TextElement> {
  const el = new TextElement(x, y, app.documentModel.pages[0].id, { width: 200, height: 30, fontSize: 16, multiline: false });
  el.text = 'turned';
  el.rotation = rotation;
  app.historyManager.execute(new AddElementCmd(app.elements, el));
  app.rebuildElementLayer();
  return el;
}

beforeEach(async () => {
  await clearState();
  app = await boot();
  const doc = await PDFDocument.create();
  doc.addPage([400, 300]);
  await app._loadDocumentFiles([pdfFile(await doc.save(), 'a.pdf')]);
});
afterEach(async () => {
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

const box = (el: TextElement): HTMLElement => document.querySelector(`[data-element-id="${el.id}"]`) as HTMLElement;

/** The box itself on the screen: a text box's dashed border is drawn outside it. */
function rectOf(node: HTMLElement): DOMRect {
  const { border, margin } = node.style;
  node.style.border = '0'; node.style.margin = '0';
  const r = node.getBoundingClientRect();
  node.style.border = border; node.style.margin = margin;
  return r;
}

/** Press in the middle of the element as it is SEEN, move by (dx, dy) screen px, let go; returns how far it moved on screen. */
function drag(el: TextElement, dx: number, dy: number): { x: number; y: number } {
  const before = rectOf(box(el));
  const from = { x: before.left + before.width / 2, y: before.top + before.height / 2 };
  const fire = (type: string, target: EventTarget, x: number, y: number): void => {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }));
  };
  fire('pointerdown', box(el), from.x, from.y);
  fire('pointermove', box(el), from.x + dx, from.y + dy);
  fire('pointerup', box(el), from.x + dx, from.y + dy);
  const after = rectOf(box(el));
  return { x: after.left - before.left, y: after.top - before.top };
}

describe('dragging a turned element', () => {
  for (const angle of [0, 30, 90, 180, 270]) {
    it(`follows the pointer at ${angle}°`, async () => {
      const moved = drag(await place(100, 130, angle), 8, -6);
      expect(moved.x).toBeCloseTo(8, 0);
      expect(moved.y).toBeCloseTo(-6, 0);
    });
  }

  it('one that stands along the left edge stays there: its upright box reaches past the page, the turned one does not', async () => {
    const el = await place(-80, 130, 90); // seen from x 5 to 35
    const moved = drag(el, 0, 10);
    expect(moved.x).toBeCloseTo(0, 0);
    expect(moved.y).toBeCloseTo(10, 0);
  });

  it('is stopped by the page edge where it is seen', async () => {
    const el = await place(100, 130, 90);
    drag(el, -5000, 5000);
    const r = rectOf(box(el)), page = app.renderer.canvas.getBoundingClientRect();
    expect(r.left).toBeCloseTo(page.left, 0);
    expect(r.bottom).toBeCloseTo(page.bottom, 0);
  });
});

interface Corners { grip: Pt; fixed: Pt; all: Pt[] }
interface Pt { x: number; y: number }

/** The element's four corners, in screen px from the page's top left (the window may scroll); `grip` is the one that carries the resize handle, `fixed` the one across. */
function corners(el: TextElement): Corners {
  const node = box(el), r = rectOf(node), page = app.renderer.canvas.getBoundingClientRect();
  const rad = el.rotation * Math.PI / 180;
  const c = { x: r.left - page.left + r.width / 2, y: r.top - page.top + r.height / 2 }, w = node.clientWidth / 2, h = node.clientHeight / 2;
  const at = (u: number, v: number): Pt =>
    ({ x: c.x + u * Math.cos(rad) - v * Math.sin(rad), y: c.y + u * Math.sin(rad) + v * Math.cos(rad) });
  const grip = at(w, h), fixed = at(-w, -h);
  return { grip, fixed, all: [grip, fixed, at(w, -h), at(-w, h)] };
}

/** Drag the resize handle by (dx, dy) screen px with the browser's REAL mouse. */
async function resize(el: TextElement, dx: number, dy: number): Promise<{ before: Corners; after: Corners }> {
  app.selectElement(el);
  const handle = box(el).querySelector('.resize-handle') as HTMLElement;
  const r = handle.getBoundingClientRect(), before = corners(el);
  const drop = document.createElement('div');
  drop.style.cssText = `position:fixed;z-index:99999;width:10px;height:10px;left:${r.left + r.width / 2 + dx - 5}px;top:${r.top + r.height / 2 + dy - 5}px`;
  document.body.appendChild(drop);
  await userEvent.dragAndDrop(handle, drop);
  drop.remove();
  return { before, after: corners(el) };
}

const near = (got: Pt, want: Pt, what: string): void => {
  expect(Math.hypot(got.x - want.x, got.y - want.y), `${what}: ${JSON.stringify({ got, want })}`).toBeLessThan(1.5);
};

describe('resizing a turned element', () => {
  // Room around the page for the mouse to leave it, and a zoom that is not 1 (a wider window refits the page first).
  beforeEach(async () => {
    const fitted = app.zoomScale;
    await tab.viewport(1200, 1000);
    await until('the refit', () => app.zoomScale !== fitted);
    app.setZoom(1.25);
    await app.renderCurrentPage();
    app.rebuildElementLayer();
  });
  afterEach(async () => { document.documentElement.dir = 'ltr'; await tab.viewport(414, 896); });

  for (const dir of ['ltr', 'rtl']) for (const angle of [0, 30, 90, 200, 300]) {
    it(`the dragged corner follows the pointer and the one across stays (${angle}°, ${dir})`, async () => {
      document.documentElement.dir = dir;
      const el = await place(100, 130, angle);
      // Out along the box's own diagonal, so it grows both ways whatever the angle.
      const rad = angle * Math.PI / 180, dx = 25 * Math.cos(rad) - 15 * Math.sin(rad), dy = 25 * Math.sin(rad) + 15 * Math.cos(rad);
      const { before, after } = await resize(el, dx, dy);
      near(after.grip, { x: before.grip.x + dx, y: before.grip.y + dy }, 'the dragged corner');
      near(after.fixed, before.fixed, 'the corner across');
    });
  }

  for (const angle of [0, 30, 90, 200, 300]) {
    it(`the box as it is seen stays on the page (${angle}°)`, async () => {
      const el = await place(100, 130, angle);
      const rad = angle * Math.PI / 180;
      const { before, after } = await resize(el, 340 * Math.cos(rad) - 240 * Math.sin(rad), 340 * Math.sin(rad) + 240 * Math.cos(rad));
      const page = app.renderer.canvas.getBoundingClientRect();
      const room = Math.min(...after.all.map(p => Math.min(p.x, page.width - p.x, p.y, page.height - p.y)));
      expect(room, 'inside the page').toBeGreaterThan(-1.5);
      expect(room, 'as far as the page lets it go').toBeLessThan(1.5);
      near(after.fixed, before.fixed, 'the corner across');
    });
  }

  it('one whose corner already hangs over the edge keeps its size when the handle is barely moved', async () => {
    const el = await place(-35, 60, 45); // turned where it stood near the left edge: two corners are off the page
    const { before, after } = await resize(el, 12, 12);
    expect(Math.min(...before.all.map(p => p.x))).toBeLessThan(-10);
    near(after.grip, { x: before.grip.x + 12, y: before.grip.y + 12 }, 'the dragged corner');
    near(after.fixed, before.fixed, 'the corner across');
  });

  it('Shift keeps the proportions, up to the page edge too', async () => {
    const el = await place(100, 130, 30);
    await userEvent.keyboard('{Shift>}');
    const { before, after } = await resize(el, 200, 300);
    await userEvent.keyboard('{/Shift}');
    expect(el.width).toBeGreaterThan(210);
    expect(el.width / el.height).toBeCloseTo(200 / 30, 6);
    near(after.fixed, before.fixed, 'the corner across');
    const page = app.renderer.canvas.getBoundingClientRect();
    expect(Math.min(...after.all.map(p => Math.min(p.x, page.width - p.x, p.y, page.height - p.y)))).toBeGreaterThan(-1.5);
  });

  it('dragged past the corner across, it stops at its smallest size there', async () => {
    const el = await place(100, 100, 200);
    const { before, after } = await resize(el, 260, 200);
    expect([el.width, el.height]).toEqual([5, 5]);
    near(after.fixed, before.fixed, 'the corner across');
  });

  it('is one step for undo, which puts the box back where it was', async () => {
    const el = await place(100, 130, 90);
    await resize(el, -20, 30);
    expect([el.x, el.y, el.width, el.height]).not.toEqual([100, 130, 200, 30]);
    app.undo();
    expect([el.x, el.y, el.width, el.height]).toEqual([100, 130, 200, 30]);
  });
});

describe('the export preview on a turned page', () => {
  for (const turn of [0, 90, 180, 270]) {
    it(`outlines an element where the page shows it (page turned ${turn}°)`, async () => {
      const el = await place(60, 50, 0);
      if (turn) await rotatePage(app.documentModel.pages[0].id, turn);
      await app.renderCurrentPage(); // the turn redraws the page behind the promise it returns
      app.rebuildElementLayer();
      const page = app.renderer.canvas.getBoundingClientRect(), seen = rectOf(box(el));
      byId('previewExportBtn').click();
      await until('the preview', () => document.querySelector('#exportPreviewGhost > div'));
      const outline = (document.querySelector('#exportPreviewGhost > div') as HTMLElement).getBoundingClientRect();
      const shown = app.renderer.canvas.getBoundingClientRect();
      for (const [got, want] of [
        [outline.left - shown.left, seen.left - page.left], [outline.top - shown.top, seen.top - page.top],
        [outline.right - shown.left, seen.right - page.left], [outline.bottom - shown.top, seen.bottom - page.top],
      ]) expect(Math.abs(got - want)).toBeLessThan(3);
    });
  }
});
