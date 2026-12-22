/**
 * What each drawing tool leaves on the page after a real press-drag-release on DrawingHandler. Replaced, on
 * 2026-12-22, copies of its guards and maths that could not fail when the handler broke.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawingHandler } from '../../src/handlers/drawingHandler';
import { HistoryManager } from '../../src/core/historyManager';
import type { PDFElement } from '../../src/elements/annotationElement';
import type { ShapeElement } from '../../src/elements/shapeElement';
import type { IAppContext } from '../../src/core/appContext';

const LEFT = 40, TOP = 20, ZOOM = 2;
let elements: PDFElement[], history: HistoryManager, app: Record<string, unknown> & { mode: string };
let setMode: ReturnType<typeof vi.fn>, selectElement: ReturnType<typeof vi.fn>, applyZoom: ReturnType<typeof vi.fn>;

beforeEach(() => {
  elements = [];
  history = new HistoryManager(50, vi.fn());
  setMode = vi.fn((m: string) => { app.mode = m; });
  selectElement = vi.fn();
  applyZoom = vi.fn(() => Promise.resolve());
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => new DOMRect(LEFT, TOP, 800, 800);
  canvas.setPointerCapture = () => {};
  app = {
    mode: 'select', zoomScale: ZOOM, elements, historyManager: history, effectiveFillColor: '#abcdef',
    documentModel: { currentPage: { id: 'p1' } },
    ui: { canvas, container: document.createElement('div'), colorInput: { value: '#112233' }, shapeWidth: { value: '3' } },
    setMode, selectElement, applyZoom, autosave: vi.fn(), rebuildElementLayer: vi.fn(),
    reportError: { info: vi.fn(), silent: vi.fn() },
  };
});

/** Press at page point `a`, drag to `b`, release. Points are page units; the canvas is offset and zoomed. */
async function drag(mode: string, a: [number, number], b: [number, number]): Promise<void> {
  app.mode = mode;
  const h = new DrawingHandler(app as unknown as IAppContext);
  const at = (type: string, [x, y]: [number, number]) =>
    new PointerEvent(type, { pointerId: 1, clientX: LEFT + x * ZOOM, clientY: TOP + y * ZOOM });
  h.handlePointerDown(at('pointerdown', a));
  h.handlePointerMove(at('pointermove', b));
  await h.handlePointerUp(at('pointerup', b));
}

const TOOLS = [
  ['drawHighlight', { type: 'highlight' }],
  ['drawRedaction', { type: 'redaction', color: '#112233' }],
  ['drawRect', { type: 'shape', shapeType: 'rect', strokeColor: '#112233', strokeWidth: 3, fillColor: '#abcdef' }],
  ['drawEllipse', { type: 'shape', shapeType: 'ellipse', strokeColor: '#112233', strokeWidth: 3, fillColor: '#abcdef' }],
  ['drawArrow', { type: 'shape', shapeType: 'arrow', strokeColor: '#112233', strokeWidth: 3 }],
] as const;

describe('DrawingHandler: one drag, one element', () => {
  it.each(TOOLS)('%s dragged up and to the left: the box is normalised, in page units, selected, undoable', async (mode, props) => {
    await drag(mode, [200, 100], [50, 30]);
    expect(elements).toHaveLength(1);
    expect(elements[0]).toMatchObject({ x: 50, y: 30, width: 150, height: 70, pageId: 'p1', ...props });
    expect(setMode).toHaveBeenCalledWith('select');
    expect(selectElement).toHaveBeenCalledWith(elements[0]);
    history.undo();
    expect(elements).toHaveLength(0);
  });

  it('an arrow keeps its direction: tail where the drag began, head where it ended', async () => {
    await drag('drawArrow', [200, 100], [50, 30]);
    expect(elements[0] as ShapeElement).toMatchObject({ x1: 200, y1: 100, x2: 50, y2: 30 });
  });

  it.each(TOOLS)('%s: a tap (under 5 units both ways) adds nothing; a thin 5-unit drag does', async (mode) => {
    await drag(mode, [10, 10], [14, 14]);
    expect(elements).toHaveLength(0);
    expect(selectElement).not.toHaveBeenCalled();
    await drag(mode, [10, 10], [15, 10]);
    expect(elements).toHaveLength(1);
  });

  it('no page: nothing is drawn', async () => {
    app.documentModel = { currentPage: null };
    await drag('drawRect', [10, 10], [100, 100]);
    expect(elements).toHaveLength(0);
  });

  it('two fingers brought together to one point zoom by that distance, not by the starting one', async () => {
    const h = new DrawingHandler(app as unknown as IAppContext);
    const at = (type: string, id: number, x: number) => new PointerEvent(type, { pointerId: id, clientX: x, clientY: 100 });
    h.handlePointerDown(at('pointerdown', 1, 100));
    h.handlePointerDown(at('pointerdown', 2, 200));
    h.handlePointerMove(at('pointermove', 2, 100));
    await h.handlePointerUp(at('pointerup', 2, 100));
    expect(applyZoom).toHaveBeenCalledWith(0); // applyZoom clamps; the start distance would have given 2
    expect(elements).toHaveLength(0);
  });
});
