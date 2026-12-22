import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { bootApp, openPages, settle } from './_bootApp';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { AddElementCmd } from '../../src/core/historyManager';
import { TextElement } from '../../src/elements/textElement';
import { CommentElement } from '../../src/elements/commentElement';
import { ShapeElement } from '../../src/elements/shapeElement';
import { clearState, loadState } from '../../src/infra/storage';
import type { PDFElement } from '../../src/elements/annotationElement';

vi.mock('pdfjs-dist', async (orig) => ({
  ...(await orig<typeof import('pdfjs-dist')>()),
  TextLayer: class { render() { return Promise.resolve(); } cancel() {} update() {} },
}));

const DEBOUNCE = 560; // the typing coalesce is 500 ms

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
const field = (el: PDFElement) =>
  document.querySelector(`[data-id="${el.id}"] textarea`) as HTMLTextAreaElement;
function type(el: PDFElement, value: string): void {
  const f = field(el);
  f.value = value;
  f.dispatchEvent(new Event('input', { bubbles: true }));
}
const texts = () => app.elements.map(e => (e as TextElement).text);
function textBox(pageId: string, text: string): TextElement {
  const el = new TextElement(10, 10, pageId);
  el.text = text;
  return el;
}

describe('typing into a box is undone to the text it had (core-1)', () => {
  it('a paste-over of a text box is undone to the original, not by deleting the box', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(textBox(p, 'Original contract text'));
    type(el, 'PASTED');
    expect(el.text).toBe('PASTED');
    await settle(DEBOUNCE);
    app.undo();
    expect(texts()).toEqual(['Original contract text']);
    app.redo();
    expect(texts()).toEqual(['PASTED']);
  });

  it('a burst of typing is undone to the text before the first key', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(textBox(p, 'abc'));
    for (const v of ['abcd', 'abcde', 'abcdef']) type(el, v);
    app.undo(); // before the debounce: the pending edit is settled first
    expect(texts()).toEqual(['abc']);
  });

  it('a comment edited in one input is undone to its original note', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(new CommentElement(10, 10, p, { text: 'original note' }));
    type(el, 'replacement');
    expect(el.text).toBe('replacement');
    app.undo();
    expect(texts()).toEqual(['original note']);
  });

  it('typing in a second box within the debounce keeps the first box undoable', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const a = place(textBox(p, 'one'));
    const b = place(textBox(p, 'two'));
    type(a, 'ONE');
    type(b, 'TWO');
    app.undo();
    expect(texts()).toEqual(['ONE', 'two']);
    app.undo();
    expect(texts()).toEqual(['one', 'two']);
  });

  it('typing then deleting the box within the debounce: undo gives back the box, then its original text', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(textBox(p, 'original'));
    type(el, 'edited');
    app.removeElement(el.id);
    app.undo();
    expect(texts()).toEqual(['edited']);
    app.undo();
    expect(texts()).toEqual(['original']);
  });
});

describe('typing still waiting for its idle is settled by whatever comes next', () => {
  it('formatting within the debounce: undo takes back the format first, then the typing', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(textBox(p, 'abc'));
    type(el, 'abcd');
    app.toggleBold();
    app.undo();
    expect([el.text, el.bold]).toEqual(['abcd', false]);
    app.undo();
    expect(el.text).toBe('abc');
  });

  it('it is saved, though the idle that would have saved it is cancelled; settling nothing saves nothing', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(textBox(p, 'abc'));
    const saved = vi.spyOn(app, 'autosave');
    app.historyManager.settlePendingEdits();
    expect(saved).not.toHaveBeenCalled();
    type(el, 'abcd');
    app.historyManager.settlePendingEdits();
    expect(saved).toHaveBeenCalledOnce();
  });

  it('a form fill cut short by closing the document is no undo step of the next one', async () => {
    await openPages(app, [{ w: 600, h: 800 }]);
    app.handleFormInput('src', 'name', 'typed');
    app._closeDocument();
    await settle(DEBOUNCE);
    expect(app.historyManager.canUndo()).toBe(false);
  });
});

describe('an emptied text box is removed through the history (core-2)', () => {
  it.each([['after the debounce', DEBOUNCE], ['within the debounce', 0]])(
    'clear, click away, undo once: the box and its text come back (%s)', async (_n, wait) => {
      const [p] = await openPages(app, [{ w: 600, h: 800 }]);
      const el = place(textBox(p, 'Hello world'));
      type(el, '');
      await settle(wait);
      app.selectElement(null);
      expect(app.elements).toEqual([]);
      app.undo();
      expect(texts()).toEqual(['Hello world']);
      app.redo();
      expect(app.elements).toEqual([]);
    });

  it('a new box left empty leaves nothing to undo', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    place(new TextElement(10, 10, p));
    app.selectElement(null);
    expect(app.elements).toEqual([]);
    expect(app.historyManager.canUndo()).toBe(false);
  });

  it('a box left empty, then another placed and typed into: the empty one never comes back', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    place(new TextElement(10, 10, p)); // A, never typed into
    type(place(new TextElement(50, 50, p)), 'B');
    app.selectElement(null);
    expect(texts()).toEqual(['B']);
    app.undo();
    expect(texts()).toEqual(['']); // B before its typing
    app.undo();
    expect(app.elements).toEqual([]);
    expect(app.historyManager.canUndo()).toBe(false);
    app.redo(); app.redo();
    expect(texts()).toEqual(['B']);
  });

  it('a box only formatted, never typed into, leaves nothing to undo but what was there before', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    place(textBox(p, 'keep'));
    place(new TextElement(10, 10, p));
    app.toggleBold();
    app.selectElement(null);
    expect(texts()).toEqual(['keep']);
    app.undo();
    expect(app.elements).toEqual([]);
    expect(app.historyManager.canUndo()).toBe(false);
  });

  it('a box emptied, then formatted or followed by another: its removal is part of the last step, not one more', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const a = place(textBox(p, 'Hello'));
    type(a, '');
    app.historyManager.settlePendingEdits();
    place(textBox(p, 'other'));
    expect(texts()).toEqual(['other']);
    app.undo();
    expect(texts()).toEqual(['']);
    app.undo();
    expect(texts()).toEqual(['Hello']);
    app.redo(); app.redo();
    expect(texts()).toEqual(['other']);
  });

  it('a removal whose index was taken with the empty box in the list is undone to the right place', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const empty = new TextElement(10, 10, p);
    const [y, z] = [textBox(p, 'Y'), textBox(p, 'Z')];
    for (const el of [empty, y, z]) app.historyManager.execute(new AddElementCmd(app.elements, el));
    app.rebuildElementLayer();
    app.removeElement(y.id); // Y sat between the empty box and Z
    app.cleanEmptyTextElements();
    expect(texts()).toEqual(['Z']);
    app.undo();
    expect(texts()).toEqual(['', 'Y', 'Z']);
  });

  it('a box empty because its typing was undone goes, is not saved, and one redo brings it back with its text', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    place(textBox(p, 'first'));
    type(place(new TextElement(10, 10, p)), 'abc');
    app.undo();
    await settle();
    app.cleanEmptyTextElements();
    expect(texts()).toEqual(['first']);
    await vi.waitFor(async () => expect((await loadState())?.elements.length).toBe(1), { timeout: 5000 });
    app.redo();
    expect(texts()).toEqual(['first', 'abc']);
    app.undo();
    expect(texts()).toEqual(['first']);
    app.undo();
    expect(app.elements).toEqual([]);
    app.redo(); app.redo();
    expect(texts()).toEqual(['first', 'abc']);
  });

  it('a removal alone is saved', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    place(textBox(p, 'kept'));
    app.elements.push(new TextElement(10, 10, p)); // an empty box from a stored session: no step names it
    app.rebuildElementLayer();
    const saved = vi.spyOn(app, 'autosave');
    app.cleanEmptyTextElements();
    expect(texts()).toEqual(['kept']);
    expect(saved).toHaveBeenCalledOnce();
  });

  it('undoing the first typing then clicking away keeps the redo', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const el = place(new TextElement(10, 10, p));
    type(el, 'typed');
    app.undo();
    await settle();
    const other = new ShapeElement('rect', 0, 0, 10, 10, p);
    app.elements.push(other); // something to select, without a command
    app.selectElement(other);
    app.redo();
    expect(app.elements.map(e => (e as TextElement).text)).toContain('typed');
  });
});

describe('paste (core-23)', () => {
  const at = (el: ShapeElement) => ({ dx: el.x1 - el.x, dy: el.y1 - el.y, pts: el.points.map(q => [q.x - el.x, q.y - el.y]) });

  it('a pasted arrow moves with its box', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const src = place(new ShapeElement('arrow', 100, 100, 50, 40, p, { x1: 100, y1: 100, x2: 150, y2: 140 }));
    app._copySelectedElement();
    app._pasteElement();
    const clone = app.elements[1] as ShapeElement;
    expect([clone.x, clone.y, clone.x1, clone.y1, clone.x2, clone.y2]).toEqual([110, 110, 110, 110, 160, 150]);
    expect([src.x1, src.y1]).toEqual([100, 100]);
  });

  it('a pasted freehand moves with its box, and pasting twice does not drift the original', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const pts = [{ x: 20, y: 20 }, { x: 60, y: 50 }];
    const src = place(new ShapeElement('freehand', 20, 20, 40, 30, p, { points: pts }));
    app._copySelectedElement();
    app._pasteElement();
    app._pasteElement();
    for (const el of app.elements as ShapeElement[]) expect(at(el).pts).toEqual([[0, 0], [40, 30]]);
    expect(src.points).toEqual([{ x: 20, y: 20 }, { x: 60, y: 50 }]);
  });
});

describe('one colour drag is one undo step (core-9)', () => {
  it('60 picker events after a delete leave the delete undoable', async () => {
    const [p] = await openPages(app, [{ w: 600, h: 800 }]);
    const gone = place(textBox(p, 'gone'));
    const el = place(textBox(p, 'kept'));
    app.removeElement(gone.id);
    for (let i = 0; i < 60; i++) {
      app.ui.colorInput.value = `#0000${i.toString(16).padStart(2, '0')}`;
      app.ui.colorInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(el.color).toBe('#00003b');
    app.undo();
    expect(el.color).toBe('#000000');
    app.redo();
    expect(el.color).toBe('#00003b');
    app.undo(); app.undo();
    expect(texts()).toEqual(['gone', 'kept']);
  });
});

