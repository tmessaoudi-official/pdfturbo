// What the fill bucket fills (audit evidence-15: nothing imported this router). The live sweep fills one shape; here is
// which one, among several, and what it does with a drawn line and with "no fill".
import { describe, it, expect, vi } from 'vitest';
import { CanvasClickRouter, type ICanvasClickRouterContext } from '../../src/core/canvasClickRouter';
import { HistoryManager } from '../../src/core/historyManager';
import { InkLayer } from '../../src/infra/inkLayer';
import { ShapeElement } from '../../src/elements/shapeElement';
import type { InkStroke } from '../../src/infra/inkLayer';

const click = (x: number, y: number): MouseEvent => new MouseEvent('click', { clientX: x, clientY: y });

function make(over: Partial<ICanvasClickRouterContext> = {}) {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => new DOMRect(100, 50, 800, 800);
  const rect = (pageId: string): ShapeElement => new ShapeElement('rect', 10, 10, 100, 100, pageId, { fillColor: '#111111' });
  const elements = [rect('p1'), rect('p1'), rect('p2')];
  const inkLayer = new InkLayer();
  const historyManager = new HistoryManager(50, () => {});
  const ctx = {
    documentModel: { currentPage: { id: 'p1' } }, ui: { canvas }, zoomScale: 2, mode: 'fillBucket', elements, inkLayer, historyManager,
    effectiveFillColor: '#ff0000', currentSignature: null, consumeSkipNextClick: () => false, hasPendingImageSrc: () => false,
    isShapeMode: () => false, handleTextEditClick: vi.fn(), selectElement: vi.fn(), autosave: vi.fn(), rebuildElementLayer: vi.fn(),
    renderInkLayer: vi.fn(), ...over,
  } as unknown as ICanvasClickRouterContext;
  const fills = () => (ctx.elements as ShapeElement[]).map(e => e.fillColor);
  return { ctx, router: new CanvasClickRouter(ctx), fills, inkLayer, historyManager };
}

const at = (docX: number, docY: number): MouseEvent => click(100 + docX * 2, 50 + docY * 2); // canvas at (100, 50), zoom 2

describe('CanvasClickRouter: the fill bucket', () => {
  it('fills the TOP shape of this page under the click, saves, and undo takes it back', () => {
    const { router, fills, historyManager, ctx } = make();
    router.handleCanvasClick(at(50, 50));
    expect(fills()).toEqual(['#111111', '#ff0000', '#111111']);
    expect(ctx.autosave).toHaveBeenCalledOnce();
    historyManager.undo();
    expect(fills()).toEqual(['#111111', '#111111', '#111111']);
  });

  it('reads the click through the canvas position and the zoom', () => {
    const { router, fills } = make();
    router.handleCanvasClick(at(150, 50)); // right of the shapes; unscaled, or without the canvas offset, it would hit
    expect(fills()).toEqual(['#111111', '#111111', '#111111']);
    router.handleCanvasClick(at(105, 105));
    expect(fills()[1]).toBe('#ff0000');
  });

  it('"no fill" empties a shape, and leaves a drawn line alone', () => {
    const { router, fills, inkLayer, historyManager } = make({ effectiveFillColor: undefined });
    inkLayer.addStroke('p1', { type: 'ink', points: [{ x: 200, y: 200 }, { x: 260, y: 200 }, { x: 230, y: 260 }], width: 2, color: '#000000' });
    router.handleCanvasClick(at(50, 50));
    expect(fills()[1]).toBeUndefined();
    router.handleCanvasClick(at(230, 215));
    historyManager.undo();
    expect(fills()[1]).toBe('#111111'); // the fill was the last thing recorded: the line recorded nothing
  });

  it('fills a drawn line from inside it or on it, the last one first, never an eraser stroke', () => {
    const { router, inkLayer } = make();
    const tri = (type: 'ink' | 'erase'): InkStroke => ({ type, points: [{ x: 200, y: 200 }, { x: 260, y: 200 }, { x: 230, y: 260 }], width: 2, color: '#000000' });
    inkLayer.addStroke('p1', tri('ink'));
    inkLayer.addStroke('p1', tri('ink'));
    inkLayer.addStroke('p1', tri('erase'));
    router.handleCanvasClick(at(230, 215)); // inside
    const seen = (): (string | undefined)[] => inkLayer.getStrokes('p1').map(s => s.fillColor);
    expect(seen()).toEqual([undefined, '#ff0000', undefined]);
    router.handleCanvasClick(at(230, 320)); // far away
    expect(seen()).toEqual([undefined, '#ff0000', undefined]);
  });

  it('any other mode clears the selection, a placing tool does nothing', () => {
    const a = make({ mode: 'select' });
    a.router.handleCanvasClick(at(50, 50));
    expect(a.ctx.selectElement).toHaveBeenCalledWith(null);
    expect(a.fills()[1]).toBe('#111111');
    const b = make({ mode: 'addText' });
    b.router.handleCanvasClick(at(50, 50));
    expect(b.ctx.selectElement).not.toHaveBeenCalled();
  });
});
