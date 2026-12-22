/**
 * core-23, judged on what Chrome lays out: a pasted arrow or freehand is DRAWN 10 points from the original, inside its
 * own box. Both are drawn from their points, so a paste that moves only x/y leaves the copy exactly on the original.
 */
import { describe, it, expect } from 'vitest';
import { AnnotationService, type IAnnotationContext } from '../../src/core/annotationService';
import { HistoryManager } from '../../src/core/historyManager';
import { DocumentModel } from '../../src/core/documentModel';
import { ShapeElement } from '../../src/elements/shapeElement';
import type { ElementJSON, PDFElement } from '../../src/elements/annotationElement';

function draw(el: PDFElement, container: HTMLElement): { ink: DOMRect; box: DOMRect } {
  const div = el.render(container, { left: 0, top: 0 }, 1);
  div.style.position = 'absolute';
  container.appendChild(div);
  return { ink: (div.querySelector('line, polyline') as SVGElement).getBoundingClientRect(), box: div.getBoundingClientRect() };
}

describe('a pasted shape lands beside the original (core-23)', () => {
  it.each([
    ['arrow', { x1: 100, y1: 100, x2: 150, y2: 140 }],
    ['freehand', { points: [{ x: 100, y: 100 }, { x: 150, y: 120 }, { x: 120, y: 140 }] }],
  ] as const)('%s', (kind, geometry) => {
    const documentModel = new DocumentModel();
    const page = documentModel.addBlankPage(400, 400);
    const original = new ShapeElement(kind, 100, 100, 50, 40, page.id, JSON.parse(JSON.stringify(geometry)));
    const elements: PDFElement[] = [original];
    const ctx = {
      elements, documentModel, historyManager: new HistoryManager(50, () => {}), clipboard: original.toJSON() as ElementJSON,
      reportError: { info() {}, warn() {}, error() {}, silent() {} }, autosave() {}, selectElement() {},
    };
    new AnnotationService(ctx as unknown as IAnnotationContext).pasteElement();

    const container = document.createElement('div');
    container.style.cssText = 'position:absolute;left:0;top:0';
    document.body.appendChild(container);
    const a = draw(elements[0], container);
    const b = draw(elements[1], container);
    expect([b.box.left - a.box.left, b.box.top - a.box.top]).toEqual([10, 10]);
    expect(b.ink.left - a.ink.left).toBeCloseTo(10, 1);
    expect(b.ink.top - a.ink.top).toBeCloseTo(10, 1);
    container.remove();
  });
});
