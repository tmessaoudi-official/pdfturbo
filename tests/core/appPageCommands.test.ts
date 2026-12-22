import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { bootApp, openPages, settle } from './_bootApp';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { AddElementCmd } from '../../src/core/historyManager';
import { TextElement } from '../../src/elements/textElement';
import { clearState, loadState } from '../../src/infra/storage';
import type { PDFElement } from '../../src/elements/annotationElement';

vi.mock('pdfjs-dist', async (orig) => ({
  ...(await orig<typeof import('pdfjs-dist')>()),
  TextLayer: class { render() { return Promise.resolve(); } cancel() {} update() {} },
}));

let app: PDFTurboApp;
beforeEach(async () => { await clearState(); sessionStorage.clear(); app = await bootApp(); });
afterEach(async () => {
  app.historyManager.clear();
  await settle();
  // An autosave left armed would write this test's document into the next test's storage.
  (app as unknown as { _sessionManager: { destroy(): void } })._sessionManager.destroy();
});

function place<T extends PDFElement>(el: T): T {
  app.historyManager.execute(new AddElementCmd(app.elements, el));
  app.selectElement(el);
  return el;
}
const texts = () => app.elements.map(e => (e as TextElement).text);
function textBox(pageId: string, text: string): TextElement {
  const el = new TextElement(10, 10, pageId);
  el.text = text;
  return el;
}

describe('page commands', () => {
  it('deleting an earlier page keeps the page in view, and undo too (core-11)', async () => {
    const ids = await openPages(app, [1, 2, 3, 4].map(() => ({ w: 600, h: 800 })));
    app.documentModel.currentPageIndex = 2;
    app._deletePage(ids[0]);
    expect(app.documentModel.currentPage?.id).toBe(ids[2]);
    app.undo();
    expect(app.documentModel.pages.map(q => q.id)).toEqual(ids);
    expect(app.documentModel.currentPage?.id).toBe(ids[2]);
  });

  it('deleting the page in view then undoing returns to it (core-11)', async () => {
    const ids = await openPages(app, [1, 2, 3].map(() => ({ w: 600, h: 800 })));
    app.documentModel.currentPageIndex = 2; // the last one: the delete clamps the view to page 2
    app._deletePage(ids[2]);
    expect(app.documentModel.currentPage?.id).toBe(ids[1]);
    app.undo();
    expect(app.documentModel.currentPage?.id).toBe(ids[2]);
  });

  it.each([
    ['upright', { w: 1000, h: 500 }, 0, [1000, 500]],
    ['its own /Rotate 90', { w: 1000, h: 500, rotate: 90 }, 0, [500, 1000]],
    ['turned by the user', { w: 1000, h: 500 }, 90, [500, 1000]],
    ['turned back upright', { w: 1000, h: 500, rotate: 90 }, 270, [1000, 500]],
  ])('"Match current page" inserts a page of the size shown — %s (core-12)', async (_n, page, userRot, want) => {
    await openPages(app, [page]);
    app.documentModel.pages[0].rotation = userRot;
    (document.getElementById('blankPageSize') as HTMLSelectElement).value = 'match';
    app._insertBlankPage();
    await vi.waitFor(() => expect(app.documentModel.pageCount).toBe(2));
    const blank = app.documentModel.pages.find(q => q.sourcePdfId === 'blank');
    expect([blank?.blankWidth, blank?.blankHeight]).toEqual(want);
  });

  it('"Match current page" answered after the document was closed inserts nothing (core-12)', async () => {
    await openPages(app, [{ w: 1000, h: 500 }]);
    const failed = vi.spyOn(app.reportError, 'error');
    (document.getElementById('blankPageSize') as HTMLSelectElement).value = 'match';
    app._insertBlankPage();
    app._closeDocument();
    await settle();
    expect(app.documentModel.pageCount).toBe(0);
    expect(app.historyManager.canUndo()).toBe(false);
    expect(failed).not.toHaveBeenCalled();
  });

  it('"Match current page" says so when the current page cannot be read (core-12)', async () => {
    await openPages(app, [{ w: 1000, h: 500 }]);
    app.documentModel.sourcePdfs.clear();
    const failed = vi.spyOn(app.reportError, 'error');
    (document.getElementById('blankPageSize') as HTMLSelectElement).value = 'match';
    app._insertBlankPage();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledWith('toast.blankPageInsertFailed', expect.any(Error)));
    expect(app.documentModel.pageCount).toBe(1);
  });

  it('redo turns the ink with the page after the strokes were cleared and redrawn (core-20)', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const { InkStrokeCmd } = await import('../../src/core/historyManager');
    const draw = (points: { x: number; y: number }[]) => app.historyManager.execute(
      new InkStrokeCmd(app.inkLayer, p, { type: 'ink', points, width: 2, color: '#000' }, () => {}));
    draw([{ x: 1, y: 1 }, { x: 2, y: 2 }]);
    app.clearAll();
    draw([{ x: 10, y: 20 }, { x: 30, y: 20 }]);
    await app._rotatePage(p, 90);
    const turned = structuredClone(app.inkLayer.getStrokes(p)[0].points);
    expect(turned).not.toEqual([{ x: 10, y: 20 }, { x: 30, y: 20 }]);
    app.undo(); app.undo(); app.undo();
    app.redo(); app.redo(); app.redo();
    expect(app.documentModel.pages[0].rotation).toBe(90);
    expect(app.inkLayer.getStrokes(p).map(s => s.points)).toEqual([turned]);
    app.undo();
    expect(app.inkLayer.getStrokes(p)[0].points).toEqual([{ x: 10, y: 20 }, { x: 30, y: 20 }]);
  });

  it('undoing a page delete keeps the paint order (core-21)', async () => {
    const [p1, p2] = await openPages(app, [{ w: 600, h: 800 }, { w: 600, h: 800 }]);
    place(textBox(p1, 'other'));
    const a = place(textBox(p2, 'A'));
    place(textBox(p2, 'B'));
    app.removeElement(a.id);
    app._deletePage(p1);
    app.undo();
    expect(texts()).toEqual(['other', 'B']);
    app.undo();
    expect(texts()).toEqual(['other', 'A', 'B']);
  });
});

describe('rotating a blank page (core-24)', () => {
  it('turns the page, its annotations, its ink and its crop, and undo restores them', async () => {
    const page = app.documentModel.addBlankPage(600, 800);
    page.crop = { x: 10, y: 20, width: 100, height: 50 };
    const el = place(textBox(page.id, 'note')); // 200×30 at 10,10 → centre 110,25
    app.inkLayer.addStroke(page.id, { type: 'ink', points: [{ x: 10, y: 20 }, { x: 30, y: 20 }], width: 2, color: '#000' });
    await app._rotatePage(page.id, 90);
    expect([page.blankWidth, page.blankHeight]).toEqual([800, 600]);
    // 90° clockwise, as on a PDF page: (x, y) → (H − y, x)
    expect([el.x + el.width / 2, el.y + el.height / 2, el.rotation]).toEqual([775, 110, 90]);
    expect(app.inkLayer.getStrokes(page.id)[0].points).toEqual([{ x: 780, y: 10 }, { x: 780, y: 30 }]);
    expect(page.crop).toEqual({ x: 730, y: 10, width: 50, height: 100 });
    app.undo();
    expect([page.blankWidth, page.blankHeight]).toEqual([600, 800]);
    expect([el.x, el.y, el.rotation]).toEqual([10, 10, 0]);
    expect(app.inkLayer.getStrokes(page.id)[0].points).toEqual([{ x: 10, y: 20 }, { x: 30, y: 20 }]);
    expect(page.crop).toEqual({ x: 10, y: 20, width: 100, height: 50 });
    app.redo();
    expect([page.blankWidth, page.blankHeight]).toEqual([800, 600]);
  });

  it('redraws the page and its thumbnail, on undo and redo too', async () => {
    const page = app.documentModel.addBlankPage(600, 800);
    app.renderer.setScale(1);
    await app.renderCurrentPage();
    const stale = vi.spyOn(app, 'invalidateThumbnail');
    const { canvas } = app.renderer;
    const turns: [() => unknown, number[]][] = [
      [() => app._rotatePage(page.id, 90), [800, 600]], [() => app.undo(), [600, 800]], [() => app.redo(), [800, 600]],
    ];
    for (const [act, size] of turns) {
      stale.mockClear();
      await act();
      await vi.waitFor(() => expect([canvas.width, canvas.height]).toEqual(size));
      expect(stale).toHaveBeenCalledWith(page.id);
    }
  });

  it('four quarter turns bring it back', async () => {
    const page = app.documentModel.addBlankPage(600, 800);
    const el = place(textBox(page.id, 'note'));
    for (let i = 0; i < 4; i++) await app._rotatePage(page.id, 90);
    expect([page.blankWidth, page.blankHeight, el.x, el.y, el.rotation]).toEqual([600, 800, 10, 10, 0]);
  });
});

describe('undoing the first blank page (core-25)', () => {
  it('returns to the start screen and forgets the saved session; redo brings the page back to both', async () => {
    const empty = document.getElementById('emptyState') as HTMLElement;
    app._insertBlankPage();
    await vi.waitFor(async () => expect((await loadState())?.pages.length).toBe(1), { timeout: 5000 });
    expect(empty.style.display).toBe('none');
    app.undo();
    await vi.waitFor(async () => expect(await loadState()).toBeNull(), { timeout: 5000 });
    expect(app.documentModel.pageCount).toBe(0);
    expect(empty.style.display).toBe('flex');
    expect(app.ui.pageThumbnailContainer.style.display).toBe('none');
    expect(app.ui.fileMenuClose.disabled).toBe(true);
    app.documentModel.watermark.enabled = true;
    await app.renderCurrentPage();
    expect(document.getElementById('watermarkOverlay')).toBeNull(); // no page to mark
    app.redo();
    await vi.waitFor(async () => expect((await loadState())?.pages.length).toBe(1), { timeout: 5000 });
    expect(empty.style.display).toBe('none');
    expect(app.ui.pageThumbnailContainer.style.display).toBe('');
    expect(app.ui.fileMenuClose.disabled).toBe(false);
  });
});
