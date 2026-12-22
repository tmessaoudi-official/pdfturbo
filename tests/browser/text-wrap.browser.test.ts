/**
 * A long line in a text box (export-4, real Chrome): the exported PDF cuts it where the editor's textarea does.
 *
 * The rows on screen are read from a copy of the textarea that Chrome lays out (a textarea does not tell where its rows
 * break); that the copy has as many rows as the textarea itself is checked each time.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { StandardFontEmbedder, StandardFonts } from '@cantoo/pdf-lib';
import '../../src/styles/base.css';
import '../../src/styles/editor.css';
import { TextElement, type TextOptions } from '../../src/elements/textElement';
import { RedactionElement } from '../../src/elements/redactionElement';
import type { PDFElement } from '../../src/elements/annotationElement';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { getStandardFont } from '../../src/export/pdfElementRenderer';
import { layoutTextLines } from '../../src/export/textLayout';
import { hasAdvancedText } from '../../src/export/styledText';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const PROSE = 'The committee met on 12 March to review the well-known proposal, and agreed - after a long discussion - that the first phase should start before the summer. Costs (about 4,500 euros) will be shared equally.';

let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:0;top:0;width:900px;height:900px';
  document.body.append(host);
});
afterEach(() => host.remove());

const make = (text: string, o: TextOptions = {}) =>
  Object.assign(new TextElement(20, 20, 'p1', { width: 200, height: 60, fontSize: 12, ...o }), { text });

/** The text of every row Chrome gives the box, trailing spaces dropped. */
function rowsOnScreen(te: TextElement, zoom: number): string[] {
  const div = te.render(host, { left: 0, top: 0 }, zoom);
  host.append(div);
  const area = div.querySelector('textarea') as HTMLTextAreaElement;
  const copy = document.createElement('div');
  const cs = getComputedStyle(area);
  for (const k of ['font', 'letterSpacing', 'lineHeight', 'paddingLeft', 'paddingRight', 'direction', 'textAlign'] as const) copy.style[k] = cs[k];
  copy.style.cssText += `;position:absolute;left:0;top:300px;box-sizing:border-box;width:${cs.width};white-space:pre-wrap;overflow-wrap:break-word`;
  copy.textContent = te.text;
  host.append(copy);
  area.style.height = '0';
  expect(area.scrollHeight, 'the copy wraps as the textarea does').toBe(copy.scrollHeight);
  const node = copy.firstChild as Text, range = document.createRange();
  const rows: string[] = [];
  let top = -Infinity;
  for (let i = 0; i < te.text.length; i++) {
    if (te.text[i] === '\n') { top = -Infinity; continue; }
    range.setStart(node, i); range.setEnd(node, i + 1);
    const box = range.getBoundingClientRect();
    if (box.top > top + 2 || top === -Infinity) { rows.push(''); top = box.top; }
    rows[rows.length - 1] += te.text[i];
  }
  div.remove(); copy.remove();
  return rows.map(r => r.trimEnd());
}

function rowsInPdf(te: TextElement): string[] {
  const face = StandardFonts[getStandardFont(te.fontFamily, te.bold, te.italic) as keyof typeof StandardFonts];
  const font = StandardFontEmbedder.for(face as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
  return layoutTextLines(te, font, hasAdvancedText(te)).map(l => l.line.replace(/^(?:\u2022|\d+\.)[ \u00a0]/, '').trimEnd());
}

const CASES: Array<[string, TextOptions, string?]> = [
  ['Arial', {}],
  ['Arial bold', { bold: true }],
  ['Times italic', { fontFamily: 'Times New Roman', italic: true, fontSize: 14 }],
  ['Courier', { fontFamily: 'Courier New', fontSize: 10 }],
  ['centred', { align: 'center', width: 170 }],
  ['justified', { align: 'justify', width: 230 }],
  ['a bullet list', { list: 'bullet' }, `${PROSE}\nshort\n${PROSE.slice(20)}`],
  ['a numbered list', { list: 'ordered', width: 150 }, `${PROSE}\n\n${PROSE.slice(40)}`],
  ['letters spread out', { charSpacing: 2 }],
  ['letters narrowed to 70%', { horizontalScale: 70, align: 'right' }],
  ['letters widened to 140% in a list', { horizontalScale: 140, list: 'bullet' }],
  ['superscript', { baselineShift: 'super' }],
  ['a word longer than the box', { width: 60 }, 'See Donaudampfschifffahrtsgesellschaftskapitaen for more'],
];

describe('the PDF cuts a long line where the editor does', () => {
  for (const [name, o, text] of CASES) {
    it(name, () => {
      const te = make(text ?? PROSE, o);
      const pdf = rowsInPdf(te);
      expect(pdf.length, 'the case must wrap').toBeGreaterThan(text ? 3 : 2);
      for (const zoom of [1, 1.7]) expect(rowsOnScreen(te, zoom), `zoom ${zoom}`).toEqual(pdf);
    });
  }
});

describe('the list markers in the editor', () => {
  it('stay on the first row of their line when a line wraps', () => {
    const te = make(`${PROSE}\nsecond\n\nthird`, { list: 'ordered', width: 220 });
    const div = te.render(host, { left: 0, top: 0 }, 1);
    host.append(div);
    const marks = [...div.querySelectorAll<HTMLElement>('.text-list-gutter span')];
    const lh = marks[0].getBoundingClientRect().height;
    const before = rowsInPdf(make(PROSE, { list: 'ordered', width: 220 })).length;
    const tops = marks.map(m => Math.round((m.getBoundingClientRect().top - marks[0].getBoundingClientRect().top) / lh));
    expect(tops).toEqual([0, before, before + 2]);
    const area = div.querySelector('textarea') as HTMLTextAreaElement;
    area.scrollTop = 30;
    area.dispatchEvent(new Event('scroll'));
    expect(div.querySelector('.text-list-gutter')?.scrollTop).toBe(area.scrollTop);
    expect(area.scrollTop).toBe(30);
  });
});

const W = 400, H = 300;

async function exported(elements: PDFElement[]): Promise<{ text: string; rows: number[]; ink: (x0: number, y0: number, x1: number, y1: number) => number }> {
  const ctx = {
    documentModel: {
      pageCount: 1, currentPageIndex: 0,
      pages: [{ id: 'p1', sourcePdfId: 'blank', sourcePageNum: 0, rotation: 0, blankWidth: W, blankHeight: H }],
      sourcePdfs: new Map(), watermark: { enabled: false }, bates: { enabled: false },
    },
    elements, formValues: {}, currentFilename: 'x.pdf', exportPassword: null, inkLayer: { getStrokes: () => [] },
    reportError: { info() {}, warn() {}, error(k: string, e?: unknown) { throw new Error(`${k}: ${String(e)}`); }, silent() {} },
    progress: { begin: () => ({ done() {}, failed() {}, update() {}, setFraction() {} }) },
    cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext;
  const bytes = await new ExportService(ctx).assemblePdfBytes();
  const page = await (await pdfjsLib.getDocument({ data: bytes }).promise).getPage(1);
  const items = (await page.getTextContent()).items.flatMap(i => ('str' in i && i.str.trim() ? [i] : []));
  const c = Object.assign(document.createElement('canvas'), { width: W * 2, height: H * 2 });
  await page.render({ canvas: c, viewport: page.getViewport({ scale: 2 }) }).promise;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  return {
    text: items.map(i => i.str).join(' '),
    rows: [...new Set(items.map(i => Math.round(H - i.transform[5])))],
    ink: (x0, y0, x1, y1) => {
      const d = g.getImageData(x0 * 2, y0 * 2, (x1 - x0) * 2, (y1 - y0) * 2).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++;
      return n;
    },
  };
}

describe('the exported file', () => {
  it('draws the rows one below the other, inside the box, and keeps every word', async () => {
    const te = make(PROSE);
    const out = await exported([te]);
    expect(out.rows).toHaveLength(rowsInPdf(te).length);
    expect(out.ink(222, 0, W, H)).toBe(0);
    expect(out.ink(20, 20, 220, 34)).toBeGreaterThan(50);
    expect(out.ink(20, 60, 220, 100)).toBeGreaterThan(50);
    expect(out.text.replace(/\s+/g, ' ')).toBe(PROSE);
  });

  it('a long Arabic line stays inside the box too', async () => {
    const te = make('هذا نص عربي طويل مع كلمة English واحدة ورقم 2026 يجب أن يبقى داخل الصندوق عند التصدير', { width: 120 });
    const out = await exported([te]);
    expect(out.rows.length).toBeGreaterThan(3);
    expect(out.ink(145, 0, W, H)).toBe(0);
    expect(out.ink(0, 0, 17, H)).toBe(0);
    expect(out.ink(20, 60, 140, 110)).toBeGreaterThan(50);
  });

  it('a box whose lower rows run under a redaction is removed, and one clear of it stays', async () => {
    const burn = new RedactionElement(20, 70, 200, 12, 'p1', '#ff0000');
    expect((await exported([make(PROSE), burn])).text).toBe('');
    const clear = new RedactionElement(240, 20, 100, 30, 'p1', '#ff0000'); // where the line used to run
    expect((await exported([make(PROSE), clear])).text).toContain('shared equally');
  });
});
