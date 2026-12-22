/**
 * "Export page (PDF)" and "Export page as image", on the two pages they used to get wrong (real Chrome).
 *
 * - A BLANK page: the PDF export asked where to save, then wrote nothing and said nothing; the image export
 *   failed with "source PDF not found". A blank page has no source, which both of them looked up first.
 * - A page with FORM FIELDS: both copied the page as the file has it, so a value typed or cleared on screen was
 *   exported as the original one (SEC-3b). Download and Extract pages always carried the edit.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { TextElement } from '../../src/elements/textElement';
import type { PDFElement } from '../../src/elements/annotationElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

type Picker = typeof globalThis & { showSaveFilePicker?: unknown };
const ORIGINAL_PICKER = (globalThis as Picker).showSaveFilePicker;
afterEach(() => { (globalThis as Picker).showSaveFilePicker = ORIGINAL_PICKER; });

/** `meanwhile` changes the app while the export loads its sources: right after the export has taken its copy of it. */
async function run(
  over: Record<string, unknown>, go: (s: ExportService) => Promise<void>, pages: unknown[], sources: Map<string, unknown>,
  elements: PDFElement[] = [], meanwhile?: (ctx: IExportContext) => void,
) {
  let out: Blob | undefined;
  (globalThis as Picker).showSaveFilePicker = () => Promise.resolve({
    name: 'out',
    createWritable: () => Promise.resolve({
      write: (d: Blob | ArrayBuffer) => { out = d instanceof Blob ? d : new Blob([d]); return Promise.resolve(); },
      close: () => Promise.resolve(),
    }),
  });
  const errors: string[] = [], infos: string[] = [];
  let settled = '';
  const ctx = {
    documentModel: { pageCount: pages.length, currentPageIndex: 0, pages, sourcePdfs: sources, watermark: { enabled: false }, bates: { enabled: false } },
    elements, formValues: {}, currentFilename: 'x.pdf', exportPassword: null, inkLayer: { getStrokes: () => [] },
    reportError: { info(k: string) { infos.push(k); }, warn(k: string) { errors.push(k); }, silent() {}, error(k: string, e?: unknown) { errors.push(`${k} ${String(e ?? '')}`); } },
    progress: {
      begin: () => {
        queueMicrotask(() => meanwhile?.(ctx));
        return { done() { settled = 'done'; }, failed() { settled = 'failed'; }, update() {}, setFraction() {} };
      },
    },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
    ...over,
  } as unknown as IExportContext;
  await go(new ExportService(ctx));
  await expect.poll(() => settled, { timeout: 20_000 }).not.toBe('');
  return { blob: out, errors, infos, settled };
}

async function open(blob: Blob | undefined) {
  if (!blob) throw new Error('nothing was saved');
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const page = await pdf.getPage(1);
  const text = ((await page.getTextContent()).items as Array<{ str?: string }>).map(i => i.str ?? '').join(' ');
  return { pages: pdf.numPages, size: [page.view[2], page.view[3]], text, widgets: (await page.getAnnotations()).length };
}

/** Pixels darker than mid grey, and the image size. */
async function dark(blob: Blob | undefined): Promise<{ n: number; size: number[] }> {
  if (!blob) throw new Error('nothing was saved');
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  cx.drawImage(bmp, 0, 0);
  const d = cx.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 128 && d[i + 1] < 128 && d[i + 2] < 128) n++;
  return { n, size: [c.width, c.height] };
}

describe('a blank page', () => {
  const pages = [
    { id: 'p1', sourcePdfId: 'blank', sourcePageNum: 0, rotation: 0, blankWidth: 320, blankHeight: 240 },
    { id: 'p2', sourcePdfId: 'blank', sourcePageNum: 0, rotation: 0, blankWidth: 100, blankHeight: 100 },
  ];
  const note = Object.assign(new TextElement(40, 60, 'p1'), { text: 'Written on a blank page', fontSize: 20, color: '#000000' }) as unknown as PDFElement;

  it('exports as a one-page PDF of its own size, with what was written on it', async () => {
    const r = await run({}, s => s.downloadPage(0), pages, new Map(), [note]);
    expect(r.errors).toEqual([]);
    expect(r.settled).toBe('done');
    expect(r.infos).toEqual(['toast.pdfSaved']);
    expect(await open(r.blob)).toMatchObject({ pages: 1, size: [320, 240], text: 'Written on a blank page' });
  });

  it('exports as an image', async () => {
    const r = await run({}, s => s.downloadPageAsImage(0, { scale: 2, format: 'png' }), pages, new Map(), [note]);
    expect(r.errors).toEqual([]);
    const got = await dark(r.blob);
    expect(got.size).toEqual([640, 480]);
    expect(got.n).toBeGreaterThan(300);
  });
});

describe('a page with form fields', () => {
  async function source(): Promise<Map<string, unknown>> {
    const { PDFDocument } = await import('@cantoo/pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    for (const [name, y] of [['kept', 140], ['typed', 90], ['cleared', 40]] as const) {
      const f = doc.getForm().createTextField(name);
      f.setText(`ORIGINAL-${name}`);
      f.addToPage(page, { x: 20, y, width: 220, height: 24, borderWidth: 0 });
    }
    const bytes = await doc.save();
    return new Map([['s1', { bytes, doc: await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise }]]);
  }
  const pages = [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 }];

  it('Export page carries what was typed and drops what was cleared, as Download does', async () => {
    const formValues = { s1: { typed: 'NEW VALUE', cleared: '' } };
    const r = await run({ formValues }, s => s.downloadPage(0), pages, await source());
    expect(r.errors).toEqual([]);
    const got = await open(r.blob);
    expect(got.text).toContain('ORIGINAL-kept');
    expect(got.text).toContain('NEW VALUE');
    expect(got.text).not.toContain('ORIGINAL-typed');
    expect(got.text).not.toContain('ORIGINAL-cleared');
    expect(got.widgets).toBe(0);
    expect(new TextDecoder('latin1').decode(await (r.blob as Blob).arrayBuffer())).not.toContain('ORIGINAL-cleared');
  });

  it('Export page keeps an untouched form fillable', async () => {
    const r = await run({}, s => s.downloadPage(0), pages, await source());
    expect((await open(r.blob)).widgets).toBe(3);
  });

  it('Export page as image shows a cleared field empty', async () => {
    const image = async (formValues: unknown) =>
      (await dark((await run({ formValues }, s => s.downloadPageAsImage(0, { scale: 2 }), pages, await source())).blob)).n;
    expect(await image({})).toBeGreaterThan(300);
    expect(await image({ s1: { kept: '', typed: '', cleared: '' } })).toBe(0);
  });

  // Opening another document replaces the values, and an undo edits them in place; either could land while the
  // export loads its sources, and the file then carried the original value of a field the user had cleared.
  const CHANGES: Record<string, (ctx: IExportContext) => void> = {
    'another document is opened': ctx => { ctx.formValues = {}; },
    'the clearing is undone': ctx => { delete ctx.formValues.s1.kept; delete ctx.formValues.s1.typed; delete ctx.formValues.s1.cleared; },
  };
  const EXPORTS: Record<string, (s: ExportService) => Promise<void>> = {
    'Download': s => s.downloadPDF(),
    'Extract pages': s => s.downloadPageRange([0]),
    'Export page': s => s.downloadPage(0),
    'Flatten': s => s.downloadFlattened(),
    'Page as image': s => s.downloadPageAsImage(0, { scale: 2 }),
  };
  for (const [change, meanwhile] of Object.entries(CHANGES)) {
    for (const [name, go] of Object.entries(EXPORTS)) {
      it(`${name} saves the values as they were when it started, though ${change} meanwhile`, async () => {
        const formValues = { s1: { kept: '', typed: '', cleared: '' } };
        const r = await run({ formValues }, go, pages, await source(), [], meanwhile);
        expect(r.errors).toEqual([]);
        if (name === 'Page as image') expect((await dark(r.blob)).n).toBe(0);
        else expect(await open(r.blob)).toMatchObject({ text: '', widgets: 0 });
      });
    }
  }
});
