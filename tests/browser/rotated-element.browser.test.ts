/**
 * An element on a turned page, in the real app. Turning a page turns its elements, so this is an everyday state:
 *  - a drag took its grab point from the TURNED box and wrote it to the upright x/y, so the element jumped away from the
 *    pointer on the first move;
 *  - the export preview drew its outline where the exported file's frame would put it, not on the page it was laid over.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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

/** Press in the middle of the element as it is SEEN, move by (dx, dy) screen px, let go; returns how far it moved on screen. */
function drag(el: TextElement, dx: number, dy: number): { x: number; y: number } {
  const before = box(el).getBoundingClientRect();
  const from = { x: before.left + before.width / 2, y: before.top + before.height / 2 };
  const fire = (type: string, target: EventTarget, x: number, y: number): void => {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }));
  };
  fire('pointerdown', box(el), from.x, from.y);
  fire('pointermove', box(el), from.x + dx, from.y + dy);
  fire('pointerup', box(el), from.x + dx, from.y + dy);
  const after = box(el).getBoundingClientRect();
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
    const r = box(el).getBoundingClientRect(), page = app.renderer.canvas.getBoundingClientRect();
    expect(r.left).toBeCloseTo(page.left, 0);
    expect(r.bottom).toBeCloseTo(page.bottom, 0);
  });
});

describe('the export preview on a turned page', () => {
  for (const turn of [0, 90, 180, 270]) {
    it(`outlines an element where the page shows it (page turned ${turn}°)`, async () => {
      const el = await place(60, 50, 0);
      if (turn) await rotatePage(app.documentModel.pages[0].id, turn);
      await app.renderCurrentPage(); // the turn redraws the page behind the promise it returns
      app.rebuildElementLayer();
      const page = app.renderer.canvas.getBoundingClientRect(), seen = box(el).getBoundingClientRect();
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
