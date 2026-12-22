/**
 * Flattening a form writes what the editor shows, where it shows it (real Chrome, real exports).
 *
 * pdf-lib's `flatten()` puts a field on the page its own /P names, and never reads its /F flags or its /OC layer. pdf.js,
 * so the editor, goes by the page whose /Annots lists the field, and hides what the flags and the layer hide. So a value
 * covered by a redaction on one page was printed on another, and fields nobody had seen became text in the file.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef, type PDFForm, type PDFPage } from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { RedactionElement } from '../../src/elements/redactionElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const BOX = { x: 40, y: 300, width: 200, height: 24 };
const n = (s: string) => PDFName.of(s);

/** `keep`: leave the appearances `edit` wrote alone; pdf-lib's save draws a new field's again. */
async function source(edit: (form: PDFForm, pages: PDFPage[], doc: PDFDocument) => void, keep = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([300, 400]), doc.addPage([300, 400])];
  edit(doc.getForm(), pages, doc);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: !keep });
}
/** A text field; `y` keeps several apart. */
function text(form: PDFForm, page: PDFPage, name: string, value: string, y = BOX.y): PDFDict {
  const f = form.createTextField(name);
  f.setText(value);
  f.addToPage(page, { ...BOX, y });
  return f.acroField.getWidgets()[0].dict;
}

type Picker = typeof globalThis & { showSaveFilePicker?: unknown };
const ORIGINAL = (globalThis as Picker).showSaveFilePicker;
afterEach(() => { (globalThis as Picker).showSaveFilePicker = ORIGINAL; vi.restoreAllMocks(); });

function service(bytes: Uint8Array, formValues: Record<string, unknown>, cover = false) {
  const errors: string[] = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 2, currentPageIndex: 0,
      pages: [1, 2].map(i => ({ id: `p${i}`, sourcePdfId: 's1', sourcePageNum: i, rotation: 0 })),
      sourcePdfs: new Map([['s1', { bytes }]]), watermark: { enabled: false }, bates: { enabled: false },
    },
    elements: cover ? [new RedactionElement(30, 70, 220, 40, 'p1', '#000000')] : [],
    formValues: { s1: formValues }, currentFilename: 'x.pdf', exportPassword: null,
    inkLayer: { getStrokes: () => [] },
    reportError: { info() {}, warn(k: string) { errors.push(k); }, silent() {}, error(k: string) { errors.push(k); } },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext;
  return { svc: new ExportService(ctx), errors };
}

/** The text pdf.js finds on each page of the saved file, fields left in it included. */
async function savedText(errors: string[], run: () => Promise<void>): Promise<string[]> {
  let out: Blob | undefined;
  (globalThis as Picker).showSaveFilePicker = () => Promise.resolve({
    name: 'out',
    createWritable: () => Promise.resolve({
      write: (d: Blob | ArrayBuffer) => { out = d instanceof Blob ? d : new Blob([d]); return Promise.resolve(); },
      close: () => Promise.resolve(),
    }),
  });
  await run();
  await expect.poll(() => out !== undefined || errors.length > 0, { timeout: 20_000 }).toBe(true);
  expect(errors).toEqual([]);
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await (out as Blob).arrayBuffer()) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const fields = await page.getAnnotations();
    pages.push([...content.items.map(item => ('str' in item ? item.str : '')), ...fields.map(a => String(a.fieldValue ?? ''))].join(''));
  }
  return pages;
}

const EXPORTS: Record<string, (s: ExportService) => Promise<void>> = {
  Download: s => s.downloadPDF(), Flatten: s => s.downloadFlattened(), Sanitize: s => s.sanitizeAndDownload(),
};

describe('a field that names another page', () => {
  const misplaced = () => source((form, pages) => {
    text(form, pages[0], 'ssn', '').set(n('P'), pages[1].ref);
  });

  for (const [name, run] of Object.entries(EXPORTS)) {
    it(`${name}: its typed value stays under the redaction, on no page`, async () => {
      const { svc, errors } = service(await misplaced(), { ssn: '123-45-6789' }, true);
      expect(await savedText(errors, () => run(svc))).toEqual(['', '']);
    });
  }

  it('the other page exported alone does not hold it either', async () => {
    const { svc, errors } = service(await misplaced(), { ssn: '123-45-6789' }, true);
    expect(await savedText(errors, () => svc.downloadPage(1))).toEqual(['']);
  });

  it('CONTROL: uncovered, it is on the page that shows it', async () => {
    const { svc, errors } = service(await misplaced(), { ssn: '123-45-6789' });
    expect(await savedText(errors, () => svc.downloadPDF())).toEqual(['123-45-6789', '']);
  });
});

describe('a field the file does not show', () => {
  const HIDE: Record<string, (d: PDFDict, doc: PDFDocument, page: PDFPage) => void> = {
    Invisible: d => d.set(n('F'), PDFNumber.of(1)),
    Hidden: d => d.set(n('F'), PDFNumber.of(2)),
    NoView: d => d.set(n('F'), PDFNumber.of(32 | 4)),
    'on no page': (d, doc, page) => { page.node.removeAnnot(doc.context.getObjectRef(d) as PDFRef); },
  };
  for (const [name, hide] of Object.entries(HIDE)) {
    it(`${name}: does not become text when another field is typed in, nor on Flatten`, async () => {
      const bytes = await source((form, pages, doc) => {
        text(form, pages[0], 'a', '');
        hide(text(form, pages[0], 'h', 'HIDDENVAL', 200), doc, pages[0]);
      });
      for (const run of [EXPORTS.Download, EXPORTS.Flatten]) {
        const { svc, errors } = service(bytes, { a: 'typed' });
        expect(await savedText(errors, () => run(svc))).toEqual(['typed', '']);
      }
    });
  }

  it('a field two pages list is drawn on both', async () => {
    const bytes = await source((form, pages, doc) => {
      const ref = doc.context.getObjectRef(text(form, pages[0], 'a', 'before')) as PDFRef;
      pages[1].node.addAnnot(ref);
    });
    for (const run of [EXPORTS.Download, EXPORTS.Flatten]) {
      const { svc, errors } = service(bytes, { a: 'typed' });
      expect(await savedText(errors, () => run(svc))).toEqual(['typed', 'typed']);
    }
  });

  /** Dark pixels of page 1 as an image, in the 48 pt square around a 40 pt field at each `y`. */
  async function darkAt(bytes: Uint8Array, ys: readonly number[]): Promise<number[]> {
    const { svc, errors } = service(bytes, { a: 'typed' });
    let image: Blob | undefined;
    (globalThis as Picker).showSaveFilePicker = () => Promise.resolve({ name: 'o', createWritable: () => Promise.resolve({
      write: (d: Blob) => { image = d; return Promise.resolve(); }, close: () => Promise.resolve() }) });
    await svc.downloadPageAsImage(0, { scale: 1, format: 'png' });
    await expect.poll(() => image !== undefined, { timeout: 20_000 }).toBe(true);
    expect(errors).toEqual([]);
    const bmp = await createImageBitmap(image as Blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    g.drawImage(bmp, 0, 0);
    return ys.map(y => g.getImageData(36, 400 - y - 44, 48, 48).data.filter((v, i) => i % 4 === 0 && v < 100).length);
  }
  /** A ticked check box at y 200 and one at y 100, on page 1. */
  const boxes = (edit: (widgets: PDFDict[], doc: PDFDocument) => void) => source((form, pages, doc) => {
    text(form, pages[0], 'a', '');
    edit([200, 100].map((y) => {
      const box = form.createCheckBox(`c${y}`);
      box.addToPage(pages[0], { x: 40, y, width: 40, height: 40 });
      box.check();
      return box.acroField.getWidgets()[0].dict;
    }), doc);
  });

  it('a hidden check box draws nothing, a shown one keeps its tick', async () => {
    const [shown, hidden] = await darkAt(await boxes(([, second]) => { second.set(n('F'), PDFNumber.of(2)); }), [200, 100]);
    expect(shown).toBeGreaterThan(20);
    expect(hidden).toBe(0);
  });

  it('a field on a layer follows it: drawn when the layer is on, not when it is off', async () => {
    const [on, off] = await darkAt(await boxes((widgets, doc) => {
      const [onLayer, offLayer] = ['on', 'off'].map(Name => doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFString.of(Name) })));
      doc.catalog.set(n('OCProperties'), doc.context.obj({ OCGs: [onLayer, offLayer], D: { OFF: [offLayer], Order: [onLayer, offLayer] } }));
      widgets[0].set(n('OC'), onLayer);
      widgets[1].set(n('OC'), offLayer);
    }), [200, 100]);
    expect(on).toBeGreaterThan(20);
    expect(off).toBe(0);
  });
});

describe('a field whose appearance has its own coordinates', () => {
  /** The box of the dark pixels of page 1, as pdf.js draws the page with its fields. */
  async function ink(bytes: Uint8Array): Promise<number[]> {
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [viewport.width, viewport.height];
    await page.render({ canvas, viewport }).promise;
    const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 120) continue;
      const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
    }
    return box;
  }
  async function saved(bytes: Uint8Array, cover: boolean): Promise<Uint8Array> {
    const { svc, errors } = service(bytes, {}, cover);
    let out: Blob | undefined;
    (globalThis as Picker).showSaveFilePicker = () => Promise.resolve({ name: 'o', createWritable: () => Promise.resolve({
      write: (d: Blob | ArrayBuffer) => { out = d instanceof Blob ? d : new Blob([d]); return Promise.resolve(); }, close: () => Promise.resolve() }) });
    await svc.downloadFlattened();
    await expect.poll(() => out !== undefined || errors.length > 0, { timeout: 20_000 }).toBe(true);
    expect(errors).toEqual([]);
    return new Uint8Array(await (out as Blob).arrayBuffer());
  }

  // The field is at x 40..240, y 300..324. Each appearance shows the value inside it, once fitted to the field.
  const SHAPES: Record<string, { BBox: number[]; Matrix?: number[]; at: string; size: number }> = {
    'the page\'s own': { BBox: [40, 300, 240, 324], at: '45 307', size: 12 },
    'twice the size': { BBox: [0, 0, 400, 48], at: '10 14', size: 24 },
    'turned': { BBox: [0, 0, 24, 200], Matrix: [0, 1, -1, 0, 24, 0], at: '5 7', size: 12 },
  };
  for (const [name, { BBox, Matrix, at, size }] of Object.entries(SHAPES)) {
    const file = () => source((form, pages, doc) => {
      const d = text(form, pages[0], 'ssn', 'x');
      const Font = { F: doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }) };
      const stream = doc.context.stream(`q BT /F ${size} Tf ${at} Td (12-34) Tj ET Q`, {
        Type: 'XObject', Subtype: 'Form', BBox, ...(Matrix ? { Matrix } : {}), Resources: { Font },
      });
      d.set(n('AP'), doc.context.obj({ N: doc.context.register(stream) }));
      d.delete(n('MK'));
    }, true);
    it(`${name}: drawn where the editor shows it, and gone under a redaction`, async () => {
      const bytes = await file();
      const shown = await ink(bytes);
      expect(shown[0]).toBeGreaterThanOrEqual(40);
      const flat = await ink(await saved(bytes, false));
      flat.forEach((v, i) => { expect(Math.abs(v - shown[i]), `${flat} for ${shown}`).toBeLessThanOrEqual(1); });
      const covered = await ink(await saved(bytes, true)); // the cover: x 30..250, y 70..110 from the top
      expect(covered[0] >= 29 && covered[1] >= 69 && covered[2] <= 250 && covered[3] <= 110, `${covered}`).toBe(true);
    });
  }
});
