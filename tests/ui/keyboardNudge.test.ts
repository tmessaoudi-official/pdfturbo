/**
 * The arrow-key nudge wrote x/y directly: no command, no save. Ctrl+Z undid the action BEFORE the nudge, a redo lost it, and
 * a reload put the element back where it was. The real history, commands and binder run here; the only earlier test
 * (`pdfTurboApp.unit.test.ts` BUG-24) checks a copy of the arithmetic.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { bindKeyboardEvents } from '../../src/ui/binders/keyboardBinder';
import { InteractionHandler } from '../../src/handlers/interactionHandler';
import { HistoryManager, MoveResizeCmd } from '../../src/core/historyManager';
import { ShapeElement } from '../../src/elements/shapeElement';
import { RedactionElement } from '../../src/elements/redactionElement';
import type { PDFElement } from '../../src/elements/annotationElement';
import type { IAppContext } from '../../src/core/appContext';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';

const app = {
  elements: [] as PDFElement[],
  selectedElement: null as PDFElement | null,
  historyManager: new HistoryManager(50, () => {}),
  rebuildElementLayer: vi.fn(),
  autosave: vi.fn(),
  zoomScale: 1,
  interactionHandler: null as unknown as InteractionHandler,
};

let undoSteps = 0;
const press = (key: string, init: KeyboardEventInit = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
};
/** Undo until nothing is left, counting. */
const undoAll = (): number => { undoSteps = 0; while (app.historyManager.undo()) undoSteps++; return undoSteps; };

beforeAll(() => {
  app.interactionHandler = new InteractionHandler(app as unknown as IAppContext);
  bindKeyboardEvents(app as unknown as PDFTurboApp);
});

let el: RedactionElement;
beforeEach(() => {
  vi.useFakeTimers();
  el = new RedactionElement(10, 20, 100, 30, 'p1');
  app.elements.splice(0, app.elements.length, el);
  app.selectedElement = el;
  app.historyManager.clear();
  app.autosave.mockClear();
  app.rebuildElementLayer.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('arrow-key nudge', () => {
  it('is saved', () => {
    press('ArrowRight');
    expect(el.x).toBe(11);
    expect(app.autosave).toHaveBeenCalled();
  });

  it('a quick run of presses is ONE undo step, back to where the element was', () => {
    for (let i = 0; i < 5; i++) { press('ArrowRight', { shiftKey: true }); vi.advanceTimersByTime(100); }
    expect(el.x).toBe(60);
    expect(undoAll()).toBe(1);
    expect(el.x).toBe(10);
    app.historyManager.redo();
    expect(el.x).toBe(60);
  });

  it('a held key is one step too, though its first repeat comes late', () => {
    press('ArrowDown');
    vi.advanceTimersByTime(900);
    for (let i = 0; i < 3; i++) { press('ArrowDown', { repeat: true }); vi.advanceTimersByTime(30); }
    expect(el.y).toBe(24);
    expect(undoAll()).toBe(1);
    expect(el.y).toBe(20);
  });

  it('two runs with a pause between them are two steps', () => {
    press('ArrowRight');
    vi.advanceTimersByTime(2000);
    press('ArrowRight');
    expect(undoAll()).toBe(2);
  });

  it('undo after a drag then a nudge takes back the nudge, not the drag', () => {
    const before = { x: 10, y: 20 }, after = { x: 110, y: 20 };
    Object.assign(el, after);
    app.historyManager.record(new MoveResizeCmd(app.elements, el, before, after));
    press('ArrowRight', { shiftKey: true });
    expect(el.x).toBe(120);
    app.historyManager.undo();
    expect(el.x).toBe(110);
    app.historyManager.redo();
    expect(el.x).toBe(120);
  });

  it('a move between two quick nudges starts a new step, so every step undoes in order', () => {
    press('ArrowRight');                                        // 11
    const before = { x: 11, y: 20 }, after = { x: 50, y: 20 };
    Object.assign(el, after);
    app.historyManager.record(new MoveResizeCmd(app.elements, el, before, after));
    press('ArrowRight');                                        // 51
    app.historyManager.undo();
    expect(el.x).toBe(50);
    app.historyManager.undo();
    expect(el.x).toBe(11);
    app.historyManager.undo();
    expect(el.x).toBe(10);
  });

  it('a nudge right after an undo is recorded, even when the undone run ended where it began', () => {
    press('ArrowRight'); press('ArrowLeft');
    app.historyManager.undo();
    press('ArrowRight');
    expect(app.historyManager.canUndo()).toBe(true);
    app.historyManager.undo();
    expect(el.x).toBe(10);
  });

  it('moves an arrow with both its ends, and a freehand line with all its points, and undoes both', () => {
    const arrow = new ShapeElement('arrow', 0, 0, 30, 30, 'p1', { x1: 0, y1: 0, x2: 30, y2: 30 });
    const line = new ShapeElement('freehand', 0, 0, 5, 5, 'p1', { points: [{ x: 0, y: 0 }, { x: 5, y: 5 }] });
    app.elements.push(arrow, line);
    app.selectedElement = arrow;
    press('ArrowRight');
    expect([arrow.x, arrow.x1, arrow.x2, arrow.y1]).toEqual([1, 1, 31, 0]);
    app.selectedElement = line;
    press('ArrowDown');
    expect(line.points).toEqual([{ x: 0, y: 1 }, { x: 5, y: 6 }]);
    expect(undoAll()).toBe(2);
    expect([arrow.x, arrow.x1, arrow.x2]).toEqual([0, 0, 30]);
    expect(line.points).toEqual([{ x: 0, y: 0 }, { x: 5, y: 5 }]);
  });

  it('with nothing selected the arrow keys stay with the browser', () => {
    app.selectedElement = null;
    press('ArrowRight');
    expect(app.historyManager.canUndo()).toBe(false);
    expect(app.autosave).not.toHaveBeenCalled();
  });
});
