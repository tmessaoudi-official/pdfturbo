/**
 * Text that is not Latin, everywhere the export draws some besides a text box (real Chrome): notes, approval captions,
 * the watermark, page stamps and form values.
 *
 * All of them used the base-14 Helvetica, for which the pdf-lib fork writes `?` in place of anything outside WinAnsi:
 * an Arabic note, name or form value came out as question marks with the normal success message. They are drawn with
 * the Arabic font now, and what no bundled font can draw (Polish, Cyrillic, Chinese …) is said.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import type { PDFElement } from '../../src/elements/annotationElement';
import { TextElement } from '../../src/elements/textElement';
import { CommentElement } from '../../src/elements/commentElement';
import { SignatureElement } from '../../src/elements/signatureElement';
import { RedactionElement } from '../../src/elements/redactionElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const W = 400, H = 400;

interface Case {
  elements?: PDFElement[];
  watermark?: object;
  bates?: object;
  source?: Uint8Array;
  formValues?: Record<string, string>;
  /** Which page of `source` is exported (default 1); any other counts as deleted. */
  sourcePage?: number;
}

/** Export through the real service; the text pdf.js reads back (left to right, per line), the ink, and the warnings. */
async function run(c: Case) {
  const warns: Array<{ key: string; params?: Record<string, unknown> }> = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 1, currentPageIndex: 0,
      pages: [c.source
        ? { id: 'p1', sourcePdfId: 's', sourcePageNum: c.sourcePage ?? 1, rotation: 0 }
        : { id: 'p1', sourcePdfId: 'blank', sourcePageNum: 0, rotation: 0, blankWidth: W, blankHeight: H }],
      sourcePdfs: new Map(c.source ? [['s', { bytes: c.source }]] : []),
      watermark: { enabled: false, ...c.watermark }, bates: { enabled: false, ...c.bates },
    },
    elements: c.elements ?? [],
    formValues: c.formValues ? { s: c.formValues } : {}, currentFilename: 'case.pdf', exportPassword: null,
    inkLayer: { getStrokes: () => [] },
    reportError: { info() {}, warn: (key: string, params?: Record<string, unknown>) => { warns.push({ key, params }); }, error() {}, silent() {} },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext;
  const bytes = await new ExportService(ctx).assemblePdfBytes();
  const page = await (await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise).getPage(1);
  const items = ((await page.getTextContent()).items as Array<{ str?: string; transform?: number[]; width?: number }>)
    .filter(i => i.str?.trim() && i.transform)
    .map(i => ({ str: i.str as string, x: (i.transform as number[])[4], y: Math.round((i.transform as number[])[5]), w: i.width ?? 0 }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const vp = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = vp.width; canvas.height = vp.height;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport: vp }).promise;
  const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
  /** Dark pixels in a display rect (points). */
  const ink = (x: number, y: number, w: number, h: number, dark = 128) => {
    let n = 0;
    for (let j = Math.round(y * 2); j < (y + h) * 2; j++) for (let i = Math.round(x * 2); i < (x + w) * 2; i++) {
      if (px[(j * canvas.width + i) * 4] < dark) n++;
    }
    return n;
  };
  return { text: items.map(i => i.str).join(' '), items, warns, ink };
}

const undrawn = (r: { warns: Array<{ key: string; params?: Record<string, unknown> }> }) =>
  r.warns.filter(w => w.key === 'toast.charsNotDrawn').map(w => w.params?.chars);

const png = () => { const c = document.createElement('canvas'); c.width = 4; c.height = 4; return c.toDataURL('image/png'); };

async function formPdf(build: (form: ReturnType<PDFDocument['getForm']>, page: ReturnType<PDFDocument['addPage']>) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([W, H]);
  build(doc.getForm(), page);
  return doc.save();
}

describe('Arabic outside text boxes', () => {
  it('a note', async () => {
    const r = await run({ elements: [new CommentElement(20, 20, 'p1', { text: 'مرحبا بالعالم ١٢٥\nok' })] });
    expect(r.text).toContain('مرحبا بالعالم');
    expect(r.text).toContain('١٢٥');
    expect(r.text).not.toContain('?');
    expect(undrawn(r)).toEqual([]);
  });

  it('a long Arabic note wraps inside its box', async () => {
    const r = await run({ elements: [new CommentElement(20, 20, 'p1', { text: 'هذه ملاحظة طويلة تحتاج إلى أكثر من سطر واحد داخل الصندوق الصغير' })] });
    expect(new Set(r.items.map(i => i.y)).size).toBeGreaterThan(1);
    for (const i of r.items) {
      expect(i.x).toBeGreaterThanOrEqual(20);
      expect(i.x + i.w).toBeLessThanOrEqual(220);
    }
  });

  it('an approval caption, inside its band', async () => {
    const r = await run({ elements: [new SignatureElement(50, 50, 'p1', png(), { width: 120, height: 80, mention: 'قرئ وتمت الموافقة عليه بالكامل من طرف الموقع أدناه', signer: 'محمد علي', signedDate: '2026-12-21' })] });
    expect(r.text).toContain('محمد علي');
    // After Arabic letters a hyphenated date runs right to left group by group (UAX#9 W2), as the editor shows it.
    expect(r.items.filter(i => /\d/.test(i.str)).map(i => i.str).join('')).toBe('21-12-2026');
    expect(r.text).not.toContain('?');
    for (const i of r.items) {
      expect(i.x).toBeGreaterThanOrEqual(49.9);
      expect(i.x + i.w).toBeLessThanOrEqual(170.1);
    }
  });

  it('the watermark, faint and turned', async () => {
    const r = await run({ watermark: { enabled: true, text: 'سري للغاية', color: '#000000', fontSize: 30, opacity: 0.2, angle: 45, density: 3 } });
    expect(r.text).toContain('سري للغاية');
    expect(r.text).not.toContain('?');
    expect(r.ink(0, 0, W, H, 250)).toBeGreaterThan(500);
    expect(r.ink(0, 0, W, H, 100)).toBe(0);
  });

  it('a page stamp', async () => {
    const r = await run({ bates: { enabled: true, mode: 'bates', prefix: 'صفحة ', startNumber: 1, digits: 3, position: 'br', fontSize: 12, color: '#000000' } });
    expect(r.text).toContain('صفحة');
    expect(r.text).toContain('001');
    expect(r.items[0].x).toBeGreaterThan(W / 2);
  });

  it('form values: one line, several lines, mixed with Latin, a dropdown', async () => {
    const source = await formPdf((form, page) => {
      form.createTextField('name').addToPage(page, { x: 20, y: 340, width: 200, height: 24 });
      const area = form.createTextField('area'); area.enableMultiline(); area.addToPage(page, { x: 20, y: 240, width: 120, height: 80 }); area.setFontSize(12);
      form.createTextField('mixed').addToPage(page, { x: 20, y: 200, width: 300, height: 24 });
      form.createTextField('latin').addToPage(page, { x: 20, y: 160, width: 200, height: 24 });
      const drop = form.createDropdown('drop'); drop.setOptions(['نعم', 'لا']); drop.addToPage(page, { x: 20, y: 120, width: 200, height: 24 });
    });
    const r = await run({ source, formValues: {
      name: 'مرحبا', area: 'هذا نص طويل يلتف على عدة أسطر داخل الحقل', mixed: 'رقم 12 (Ali) ١٢٥', latin: 'Jean', drop: 'لا',
    } });
    expect(r.text).toContain('مرحبا');
    expect(r.text).toContain('Ali');
    expect(r.text).toContain('12');
    expect(r.text).toContain('١٢٥');
    expect(r.text).toContain('Jean');
    expect(r.text).not.toContain('?');
    expect(undrawn(r)).toEqual([]);
    expect(new Set(r.items.filter(i => i.y >= 240 && i.y < 320).map(i => i.y)).size).toBeGreaterThan(1);
    expect(r.ink(20, 36, 200, 24)).toBeGreaterThan(50); // the name is really painted
    expect(r.ink(20, 256, 200, 24)).toBeGreaterThan(20); // and the dropdown
  });
});

it('an Arabic form value is not cut by its field: the tails of its letters fit, like the tops', async () => {
  const source = await formPdf((form, page) => {
    form.createTextField('one').addToPage(page, { x: 20, y: 340, width: 200, height: 24, borderWidth: 0 });
    const area = form.createTextField('area'); area.enableMultiline(); area.addToPage(page, { x: 20, y: 240, width: 200, height: 58, borderWidth: 0 }); area.setFontSize(12);
  });
  const r = await run({ source, formValues: { one: 'علي ج (gj)', area: 'علي\nعلي\nعلي' } });
  // Display y: the line field is 36…60, the area 102…160.
  expect(r.ink(20, 40, 200, 16)).toBeGreaterThan(100);
  // The field clips 1pt inside its edge: tails cut there fill the last rows (23 pixels), whole ones barely reach them (4).
  expect(r.ink(20, 58.5, 200, 1.5)).toBeLessThan(12);
  expect(r.ink(20, 36, 200, 1)).toBe(0);
  expect(r.items.filter(i => i.y > 240 && i.y < 298)).toHaveLength(3);
  expect(r.ink(20, 159, 200, 1)).toBe(0);
});

describe('what no bundled font can draw is said', () => {
  const text = () => Object.assign(new TextElement(20, 20, 'p1', { width: 300, height: 30 }), { text: 'Привет Łódź ok' });

  it.each<[string, () => Promise<Case>, string[]]>([
    ['a text box', () => Promise.resolve({ elements: [text()] }), ['П', 'Ł', 'ź']],
    ['a note', () => Promise.resolve({ elements: [new CommentElement(20, 20, 'p1', { text: '日本' })] }), ['日', '本']],
    ['a caption', () => Promise.resolve({ elements: [new SignatureElement(20, 20, 'p1', png(), { signer: 'Paweł' })] }), ['ł']],
    ['the watermark', () => Promise.resolve({ watermark: { enabled: true, text: 'Łódź', color: '#000000', fontSize: 30, opacity: 0.2, angle: 0, density: 1 } }), ['Ł', 'ź']],
    ['a form value', async () => ({ source: await formPdf((f, p) => f.createTextField('a').addToPage(p, { x: 20, y: 300, width: 200, height: 24 })), formValues: { a: 'Łukasz' } }), ['Ł']],
    ['a box on a page burned for a redaction', async () => ({
      source: await formPdf(() => {}), elements: [text(), new RedactionElement(300, 300, 20, 20, 'p1', '#000000')],
    }), ['П', 'Ł', 'ź']],
  ])('%s', async (_name, make, chars) => {
    const said = undrawn(await run(await make()));
    expect(said).toHaveLength(1);
    for (const ch of chars) expect(said[0]).toContain(ch);
  });

  it('CONTROL: Latin text, an accent, a euro sign and an invisible character say nothing', async () => {
    const te = Object.assign(new TextElement(20, 20, 'p1', { width: 300, height: 30 }), { text: 'Déjà vu\u200b – 5 €\tok' });
    const r = await run({ elements: [te, new CommentElement(20, 100, 'p1', { text: 'Zoé\u200e\nok' })] });
    expect(undrawn(r)).toEqual([]);
    expect(r.text).not.toContain('?');
  });

  it.each([[1, []], [2, ['Ł']]])('a form value counts only when its page is exported (page %i)', async (sourcePage, said) => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const [one, two] = [doc.addPage([W, H]), doc.addPage([W, H])];
    doc.getForm().createTextField('one').addToPage(one, { x: 20, y: 300, width: 200, height: 24 });
    doc.getForm().createTextField('two').addToPage(two, { x: 20, y: 300, width: 200, height: 24 });
    const r = await run({ source: await doc.save(), sourcePage, formValues: { one: 'Jean', two: 'Łukasz' } });
    expect(r.text).toContain(sourcePage === 1 ? 'Jean' : 'ukasz');
    expect(undrawn(r)).toEqual(said);
  });

  it('a field on both pages counts when either is exported, and one whose widget names no page is still found', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const [one, two] = [doc.addPage([W, H]), doc.addPage([W, H])];
    const both = doc.getForm().createTextField('both');
    both.addToPage(one, { x: 20, y: 300, width: 200, height: 24 });
    both.addToPage(two, { x: 20, y: 300, width: 200, height: 24 });
    for (const w of both.acroField.getWidgets()) w.dict.delete(PDFName.of('P'));
    const source = await doc.save();
    expect(undrawn(await run({ source, sourcePage: 1, formValues: { both: 'Łukasz' } }))).toEqual(['Ł']);
    expect(undrawn(await run({ source, sourcePage: 2, formValues: { both: 'Łukasz' } }))).toEqual(['Ł']);
  });
});

describe('a hyphen or a space of another kind, as pasted from Word, is printed as the plain one', () => {
  const typed = 'non\u2011breaking well\u2010known 12\u202f500 a\u2009b', printed = 'non-breaking well-known 12 500 a b';
  it.each<[string, () => Promise<Case>]>([
    ['a text box', () => Promise.resolve({ elements: [Object.assign(new TextElement(20, 20, 'p1', { width: 300, height: 30 }), { text: typed })] })],
    ['a note', () => Promise.resolve({ elements: [new CommentElement(20, 20, 'p1', { text: typed, width: 300 })] })],
    ['a form value', async () => ({
      source: await formPdf((f, p) => f.createTextField('a').addToPage(p, { x: 20, y: 300, width: 300, height: 24 })), formValues: { a: typed },
    })],
    ['a form value holding an invisible character', async () => ({
      source: await formPdf((f, p) => f.createTextField('a').addToPage(p, { x: 20, y: 300, width: 300, height: 24 })), formValues: { a: `\u200b${typed}\u200e` },
    })],
  ])('%s', async (_name, make) => {
    const r = await run(await make());
    expect(r.text.replace(/\u00a0/g, ' ')).toBe(printed);
    expect(undrawn(r)).toEqual([]);
  });

  it('in the Latin part of an Arabic line', async () => {
    const te = Object.assign(new TextElement(20, 20, 'p1', { width: 300, height: 30 }), { text: 'رقم A\u202fB well\u2010known' });
    const r = await run({ elements: [te] });
    expect(r.text).not.toContain('?');
    expect(undrawn(r)).toEqual([]);
  });
});
