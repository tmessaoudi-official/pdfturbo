/**
 * The Word editor's writing area is a contenteditable DIV, and the app's shortcuts listen on `document`. The shortcut
 * handler skipped only `input, textarea, select`, so typing in a Word document drove the PDF editor behind it: Ctrl+V was
 * cancelled, Backspace removed the selected PDF annotation, `k` armed redaction, Ctrl+Z also undid a PDF edit nobody could
 * see. Both modules are real here (editor controller + ProseMirror + `bindKeyboardEvents`); neither suite mounted them
 * together before, which is why this shipped. The paste itself is `tests/browser/docx-keyboard-shortcuts.browser.test.ts`.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { createDocxEditorController, type DocxEditorController } from '../../src/docx/docxEditorController';
import { bindKeyboardEvents } from '../../src/ui/binders/keyboardBinder';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';

let calls: string[] = [];
let selected: unknown = null;
let docx: DocxEditorController;
let editor: HTMLElement;

/** An app that records every method the binder reaches; a PDF with one page is open behind the Word editor. */
function recordingApp(): PDFTurboApp {
  const els: Record<string, unknown> = { addImageInput: { click: () => calls.push('image picker') } };
  const ui = new Proxy(els, {
    get: (o, k: string) => (o[k] ??= Object.assign(document.createElement('div'), { hidden: true })),
  });
  (ui['findBar'] as HTMLElement).style.display = 'none';
  const known: Record<string, unknown> = { ui, documentModel: { pageCount: 1 }, mode: 'select' };
  return new Proxy(known, {
    get: (o, k: string) => {
      if (k === 'selectedElement') return selected;
      return k in o ? o[k] : (...a: unknown[]) => { calls.push([k, ...a.filter(x => typeof x !== 'object')].join(':')); };
    },
    set: () => true,
  }) as unknown as PDFTurboApp;
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  calls = [];
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

beforeAll(async () => {
  bindKeyboardEvents(recordingApp());
  const file = new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun('hello')] })] }] });
  docx = createDocxEditorController();
  await docx.loadBytes(new Uint8Array(await Packer.toBuffer(file)), 'a.docx');
  editor = document.querySelector('.ProseMirror') as HTMLElement;
});
beforeEach(() => { selected = null; });
afterAll(() => docx.destroy());

describe('typing in the Word editor never reaches the PDF editor behind it', () => {
  it('control: the writing area is a contenteditable DIV, not an input', () => {
    expect(editor.tagName).toBe('DIV');
    expect(editor.getAttribute('contenteditable')).toBe('true');
  });

  it('Ctrl+V is left to the browser, so the paste happens', () => {
    expect(press(editor, { key: 'v', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it('Backspace edits the document and leaves a selected PDF annotation alone', () => {
    selected = { id: 7, x: 0, y: 0 };
    press(editor, { key: 'Backspace' });
    expect(calls).toEqual([]);
  });

  for (const init of [
    { key: 'z', ctrlKey: true }, { key: 'y', ctrlKey: true }, { key: 'f', ctrlKey: true },
    { key: 'ArrowRight', ctrlKey: true }, { key: '?' }, { key: 'i' }, { key: 'q' }, { key: 'w' }, { key: 'k' }, { key: 's' },
  ] satisfies KeyboardEventInit[]) {
    it(`${init.ctrlKey ? 'Ctrl+' : ''}${init.key} runs no app command`, () => {
      press(editor, init);
      expect(calls).toEqual([]);
    });
  }

  it('a click on the empty part of the dialog moves focus to <body>: the keys still do not reach the PDF', () => {
    selected = { id: 7, x: 0, y: 0 };
    expect(press(document.body, { key: 'Backspace' }).defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
    press(document.body, { key: 'k' });
    expect(calls).toEqual([]);
  });

  it('control: once the Word editor is closed the same keys work again', () => {
    docx.close();
    selected = { id: 7, x: 0, y: 0 };
    press(document.body, { key: 'Backspace' });
    expect(calls).toContain('removeElement:7');
    press(document.body, { key: 'k' });
    expect(calls).toEqual(['setMode:drawRedaction']);
    expect(press(document.body, { key: 'v', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(calls).toEqual(['_pasteElement']);
  });
});

describe('the rest of the guard', () => {
  it('a key another handler already used is not used twice', () => {
    const box = document.createElement('div');
    document.body.append(box);
    box.addEventListener('keydown', e => e.preventDefault());
    press(box, { key: 'k' });
    expect(calls).toEqual([]);
    box.remove();
  });

  it('? still closes the help dialog it opened', () => {
    const help = document.createElement('div');
    help.className = 'active';
    help.setAttribute('role', 'dialog');
    document.body.append(help);
    const seen: string[] = [];
    bindKeyboardEvents({ ui: { helpModal: help }, _toggleHelp: () => seen.push('toggle') } as unknown as PDFTurboApp);
    press(help, { key: '?' });
    expect(seen).toEqual(['toggle']);
    help.remove();
  });
});
