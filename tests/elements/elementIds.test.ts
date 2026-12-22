import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PDFElement } from '../../src/elements/annotationElement';
import { TextElement } from '../../src/elements/textElement';
import { ElementFactory } from '../../src/utils/elementFactory';
import { HistoryManager, AddElementCmd, MoveResizeCmd } from '../../src/core/historyManager';

describe('PDFElement monotonic IDs', () => {
  beforeEach(() => {
    PDFElement._nextId = 1;
  });

  it('assigns sequential integer IDs', () => {
    const a = new TextElement(0, 0, 'p1');
    const b = new TextElement(0, 0, 'p1');
    expect(Number.isInteger(a.id)).toBe(true);
    expect(b.id).toBe(a.id + 1);
  });

  it('IDs are unique across 100 elements', () => {
    const els = Array.from({ length: 100 }, () => new TextElement(0, 0, 'p1'));
    const ids = new Set(els.map(e => e.id));
    expect(ids.size).toBe(100);
  });

  it('syncIdCounter advances _nextId past restored IDs', () => {
    // Simulate restored elements with high IDs
    const mockElements = [
      { id: 500 } as unknown as PDFElement,
      { id: 300 } as unknown as PDFElement,
      { id: 999 } as unknown as PDFElement,
    ];
    PDFElement._nextId = 1;
    ElementFactory.syncIdCounter(mockElements);
    expect(PDFElement._nextId).toBe(1000); // max(999) + 1
    // New element gets ID 1000
    const newEl = new TextElement(0, 0, 'p1');
    expect(newEl.id).toBe(1000);
  });

  it('syncIdCounter is a no-op for empty array', () => {
    PDFElement._nextId = 42;
    ElementFactory.syncIdCounter([]);
    expect(PDFElement._nextId).toBe(42);
  });

  it('syncIdCounter handles legacy float IDs gracefully', () => {
    const mockElements = [{ id: 999.7 } as unknown as PDFElement, { id: 500.3 } as unknown as PDFElement];
    PDFElement._nextId = 1;
    ElementFactory.syncIdCounter(mockElements);
    expect(PDFElement._nextId).toBe(1000); // floor(999.7) + 1 = 1000
    const el = new TextElement(0, 0, 'p1');
    expect(Number.isInteger(el.id)).toBe(true);
    expect(el.id).toBe(1000);
  });

  it('syncIdCounter handles 100,000 elements without RangeError', () => {
    PDFElement._nextId = 1;
    const bigArray = Array.from({ length: 100_000 }, (_, i) => ({ id: i + 1 } as unknown as PDFElement));
    expect(() => ElementFactory.syncIdCounter(bigArray)).not.toThrow();
    expect(PDFElement._nextId).toBe(100_001);
  });
});

describe('text formatting undo (BUG-25)', () => {
  beforeEach(() => { PDFElement._nextId = 1; });

  it('bold toggle is undoable via MoveResizeCmd', () => {
    const elements: PDFElement[] = [];
    const mgr = new HistoryManager(50, vi.fn());
    const te = new TextElement(0, 0, 'p1');
    mgr.execute(new AddElementCmd(elements, te));

    // Simulate what the fixed handler does
    const before = { bold: te.bold };
    te.bold = !te.bold;
    const after = { bold: te.bold };
    mgr.record(new MoveResizeCmd(elements, te, before, after));

    expect(te.bold).toBe(true);
    mgr.undo();
    expect(te.bold).toBe(false);
    mgr.redo();
    expect(te.bold).toBe(true);
  });
});
