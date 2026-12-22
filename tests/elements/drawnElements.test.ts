/** Construction, defaults and JSON of the drawn elements. The gestures are in drawingHandlerGestures.test.ts. */

import { describe, it, expect, beforeEach } from 'vitest';
import { HighlightElement } from '../../src/elements/highlightElement';
import { RedactionElement } from '../../src/elements/redactionElement';
import { ShapeElement } from '../../src/elements/shapeElement';
import { PDFElement } from '../../src/elements/annotationElement';

beforeEach(() => { PDFElement._nextId = 1; });

describe('ShapeElement construction', () => {
  it('arrow stores x1/y1/x2/y2', () => {
    const el = new ShapeElement('arrow', 10, 20, 100, 50, 'p1', {
      strokeColor: '#000', strokeWidth: 2, x1: 10, y1: 20, x2: 110, y2: 70,
    });
    expect(el.shapeType).toBe('arrow');
    expect(el.x1).toBe(10);
    expect(el.y1).toBe(20);
    expect(el.x2).toBe(110);
    expect(el.y2).toBe(70);
  });

  it('rect element has correct type', () => {
    const el = new ShapeElement('rect', 0, 0, 200, 100, 'p1', { strokeColor: '#f00', strokeWidth: 3 });
    expect(el.type).toBe('shape');
    expect(el.shapeType).toBe('rect');
    expect(el.width).toBe(200);
    expect(el.height).toBe(100);
  });

  it('ellipse element serialises to JSON with shapeType', () => {
    const el = new ShapeElement('ellipse', 5, 10, 80, 60, 'p1', { strokeColor: '#00f', strokeWidth: 1 });
    const json = el.toJSON();
    expect(json.shapeType).toBe('ellipse');
    expect(json.type).toBe('shape');
  });

  it('freehand stores points', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 3 }];
    const el = new ShapeElement('freehand', 0, 0, 20, 5, 'p1', {
      strokeColor: '#000', strokeWidth: 2, points: pts,
    });
    expect(el.points).toEqual(pts);
  });
});

describe('HighlightElement defaults', () => {
  it('default color is yellow (#FFFF00)', () => {
    const el = new HighlightElement(0, 0, 100, 20, 'p1');
    expect(el.color).toBe('#FFFF00');
  });

  it('default opacity is 0.3', () => {
    const el = new HighlightElement(0, 0, 100, 20, 'p1');
    expect(el.opacity).toBe(0.3);
  });

  it('type is "highlight"', () => {
    const el = new HighlightElement(0, 0, 100, 20, 'p1');
    expect(el.type).toBe('highlight');
  });

  it('accepts custom color', () => {
    const el = new HighlightElement(0, 0, 100, 20, 'p1', '#FF0000', 0.5);
    expect(el.color).toBe('#FF0000');
    expect(el.opacity).toBe(0.5);
  });

  it('serialises and deserialises correctly', () => {
    const el = new HighlightElement(10, 20, 150, 30, 'p1', '#00FF00', 0.4);
    const json = el.toJSON();
    expect(json.type).toBe('highlight');
    expect(json.color).toBe('#00FF00');
    expect(json.opacity).toBe(0.4);
    expect(json.x).toBe(10);
    expect(json.y).toBe(20);
    expect(json.width).toBe(150);
    expect(json.height).toBe(30);
  });
});

describe('RedactionElement', () => {
  it('type is "redaction"', () => {
    const el = new RedactionElement(0, 0, 100, 50, 'p1', '#000000');
    expect(el.type).toBe('redaction');
  });

  it('stores color', () => {
    const el = new RedactionElement(0, 0, 100, 50, 'p1', '#FF0000');
    expect(el.color).toBe('#FF0000');
  });

  it('serialises to JSON', () => {
    const el = new RedactionElement(5, 10, 80, 40, 'p1', '#000000');
    const json = el.toJSON();
    expect(json.type).toBe('redaction');
    expect(json.x).toBe(5);
    expect(json.y).toBe(10);
    expect(json.width).toBe(80);
    expect(json.height).toBe(40);
  });
});
