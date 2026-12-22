/**
 * Shared harness: the text-edit handler on a real page. pdf.js reads the items, the real engine edits the bytes; only
 * the app around them is reduced to what the handler touches. `click` takes a point as the editor displays the page
 * (points from the top left). The toolbar controls are real elements in the document, so focus moves between them.
 */
import { PDFDocument } from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { TextEditHandler } from '../../src/handlers/textEditHandler';
import type { IAppContext } from '../../src/core/appContext';
import type { PDFElement } from '../../src/elements/annotationElement';
import type { Command } from '../../src/core/historyManager';

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, id: string, type?: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.id = id;
  if (type) (el as HTMLInputElement).type = type;
  document.body.appendChild(el);
  return el;
};

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise(r => { setTimeout(r, 20); });
};

export async function openTextEdit(bytes: Uint8Array, userRotation = 0) {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const src = { bytes, doc: await task.promise };
  const canvas = make('canvas', 'page');
  const fontFamily = make('select', 'fontFamily');
  for (const f of ['Arial', 'Helvetica', 'Times New Roman', 'Courier New']) fontFamily.add(new Option(f));
  const colorSwatchRow = make('span', 'colorSwatchRow');
  const swatch = document.createElement('button');
  swatch.id = 'swatch';
  swatch.textContent = 'red';
  colorSwatchRow.appendChild(swatch);
  const ui = {
    canvas, container: make('div', 'pages'),
    boldBtn: make('button', 'boldBtn'), italicBtn: make('button', 'italicBtn'),
    underlineBtn: make('button', 'underlineBtn'), strikeBtn: make('button', 'strikeBtn'),
    fontSizeInput: make('input', 'fontSize', 'number'), fontFamily,
    colorInput: make('input', 'color', 'color'), colorEyedropperBtn: make('button', 'colorEyedropperBtn'), colorSwatchRow,
  };
  swatch.addEventListener('click', () => { ui.colorInput.value = '#ff0000'; });
  for (const b of [ui.boldBtn, ui.italicBtn, ui.underlineBtn, ui.strikeBtn]) b.textContent = b.id;
  const outside = make('button', 'outside');
  outside.textContent = 'outside';

  const elements: PDFElement[] = [];
  const toasts: string[] = [];
  const toast = (key: string): void => { toasts[toasts.length] = key; };
  const app = {
    documentModel: {
      currentPage: { id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: userRotation },
      sourcePdfs: new Map([['s1', src]]),
    },
    ui, elements, zoomScale: 1, mode: 'editText',
    historyManager: { execute: (c: Command) => { c.execute(); } },
    autosave: () => { /* nothing to save */ }, setMode: () => { /* one mode */ }, selectElement: () => { /* no selection */ },
    _applySourcePdfEdit: async (s: { bytes: Uint8Array }, edited: Uint8Array) => { s.bytes = edited; return true; },
    reportError: { info: toast, warn: toast, silent: toast },
  };
  const handler = new TextEditHandler();
  const editor = (): HTMLInputElement | null => document.querySelector('.true-edit-input');
  return {
    ui, elements, toasts, outside, swatch, editor,
    async click(x: number, y: number): Promise<HTMLInputElement | null> {
      const r = canvas.getBoundingClientRect();
      await handler.handleCanvasClick(new MouseEvent('click', { clientX: r.left + x, clientY: r.top + y }), app as unknown as IAppContext);
      return editor();
    },
    /** The edited document, once the bytes changed. */
    async edited(): Promise<PDFDocument> {
      await until(() => src.bytes !== bytes);
      if (src.bytes === bytes) throw new Error('no edit was applied');
      return PDFDocument.load(src.bytes, { updateMetadata: false });
    },
    /** The overlay's elements, once they are there. */
    async overlay(): Promise<PDFElement[]> {
      await until(() => elements.length > 0);
      return elements;
    },
    unchanged: (): boolean => src.bytes === bytes,
    async close(): Promise<void> {
      editor()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await task.destroy();
      document.body.replaceChildren();
    },
  };
}
