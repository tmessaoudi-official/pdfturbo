/**
 * Placing, selecting, moving and deleting an annotation with the keyboard alone (evidence-8, ruled 2026-12-22): the published
 * accessibility statement claimed it and nothing could be done. Real key presses, on the real app.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import type { PDFElement } from '../../src/elements/annotationElement';
import { clearState } from '../../src/infra/storage';
import { boot, byId, until } from './_appHarness';

let app: PDFTurboApp;
beforeEach(async () => {
  await clearState();
  app = await boot();
  app._insertBlankPage();
  await until('the blank page', () => app.documentModel.pageCount === 1 && app.renderer !== null && app.ui.canvas.width > 0);
  (document.activeElement as HTMLElement | null)?.blur();
});
afterEach(async () => {
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

const node = (el: PDFElement): HTMLElement => {
  const n = document.querySelector<HTMLElement>(`.pdf-element[data-element-id="${el.id}"]`);
  if (!n) throw new Error('no node for the element');
  return n;
};
const press = (keys: string): Promise<void> => userEvent.keyboard(keys);
/** The middle of an element and of what the screen shows of the page, in page units. */
function offCentre(el: PDFElement): number {
  const c = app.ui.canvas.getBoundingClientRect(), v = app.ui.container.getBoundingClientRect(), z = app.zoomScale;
  const midX = (Math.max(c.left, v.left) + Math.min(c.right, v.right)) / 2, midY = (Math.max(c.top, v.top) + Math.min(c.bottom, v.bottom, innerHeight)) / 2;
  return Math.hypot(el.x + el.width / 2 - (midX - c.left) / z, el.y + el.height / 2 - (midY - c.top) / z);
}

describe('Enter with a tool on', () => {
  for (const [key, type] of [['r', 'shape'], ['c', 'shape'], ['a', 'shape'], ['h', 'highlight'], ['k', 'redaction'], ['t', 'text'], ['n', 'comment']] as const) {
    it(`places the item of "${key}" in the middle of what is shown, selected`, async () => {
      await press(key);
      expect(app.mode).not.toBe('select');
      await press('{Enter}');
      expect(app.elements.map(e => e.type)).toEqual([type]);
      const [el] = app.elements;
      expect(app.selectedElement).toBe(el);
      expect(app.mode).toBe('select');
      expect(Math.min(el.width, el.height)).toBeGreaterThan(10);
      expect(offCentre(el)).toBeLessThan(40);
      expect(node(el).contains(document.activeElement)).toBe(true);
    });
  }

  it('leaves the next real click alone', async () => {
    await press('r');
    await press('{Enter}');
    app.ui.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(app.selectedElement).toBeNull(); // a click on the page deselects
  });

  it('works from the button that turned the tool on, and is one Undo', async () => {
    app.ui.highlightBtn.focus();
    await press('{Enter}');
    expect([app.mode, app.elements.length]).toEqual(['drawHighlight', 0]); // control: this Enter pressed the button
    await press('{Enter}');
    expect(app.elements.map(e => e.type)).toEqual(['highlight']);
    app.undo();
    expect(app.elements).toEqual([]);
  });

  it('still presses another button', async () => {
    await press('r');
    app.ui.zoomInBtn.focus();
    const zoom = app.zoomScale;
    await press('{Enter}');
    await until('the zoom', () => app.zoomScale > zoom);
    expect([app.mode, app.elements.length]).toEqual(['drawRect', 0]);
  });

  it('does nothing for a tool that needs a pointer', async () => {
    await press('d');
    await press('{Enter}');
    expect([app.mode, app.elements.length]).toEqual(['drawFreehand', 0]);
  });

  it('places the picked image', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 40; canvas.height = 20;
    const blob = await new Promise<Blob>(r => { canvas.toBlob(b => { r(b as Blob); }); });
    const data = new DataTransfer();
    data.items.add(new File([blob], 'a.png', { type: 'image/png' }));
    app.ui.addImageInput.files = data.files;
    app.ui.addImageInput.dispatchEvent(new Event('change'));
    await until('the image to be ready', () => app.mode === 'addImage');
    await press('{Enter}');
    expect(app.elements.map(e => [e.type, e.width, e.height])).toEqual([['image', 200, 100]]);
  });
});

describe('Enter on an item', () => {
  async function placed(key: string): Promise<PDFElement> {
    await press(key);
    await press('{Enter}');
    const [el] = app.elements;
    if (key === 't') await press('hello');
    await press('{Escape}');
    expect(app.selectedElement).toBeNull();
    return el;
  }

  it('selects it; then the arrows move it, again and again, and Delete removes it', async () => {
    const el = await placed('r');
    expect(document.activeElement).toBe(node(el)); // Escape keeps the place
    const ring = getComputedStyle(node(el));
    expect([ring.outlineStyle, ring.outlineWidth, ring.outlineColor]).toEqual(['solid', '3px', 'rgb(29, 78, 216)']);
    await press('{Enter}');
    expect(app.selectedElement).toBe(el);
    const { x, y } = el;
    await press('{ArrowRight}{ArrowRight}{ArrowDown}');
    expect([el.x - x, el.y - y]).toEqual([2, 1]);
    expect(document.activeElement).toBe(node(el));
    await press('{Delete}');
    expect(app.elements).toEqual([]);
  });

  it('can be reached with Tab', async () => {
    const el = await placed('h');
    (document.activeElement as HTMLElement).blur();
    byId('findBtn').focus();
    for (let i = 0; i < 80 && document.activeElement !== node(el); i++) await press('{Tab}');
    expect(document.activeElement).toBe(node(el));
  });

  it('selects a text first, so it can be moved, and a second Enter goes into it', async () => {
    const el = await placed('t');
    await press('{Enter}');
    const { x } = el;
    await press('{ArrowRight}');
    expect(el.x - x).toBe(1);
    await press('{Enter}');
    expect(document.activeElement?.matches('input, textarea')).toBe(true);
    await press('{End} there');
    expect((el as unknown as { text: string }).text).toBe('hello there');
    await press('{Escape}');
    expect(document.activeElement).toBe(node(el));
  });

  it('writes a new line in a note, and selects nothing', async () => {
    const el = await placed('n');
    await press('{Enter}{Enter}');
    await press('one{Enter}two');
    expect((el as unknown as { text: string }).text).toBe('one\ntwo');
  });
});
