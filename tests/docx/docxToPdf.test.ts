import { describe, it, expect } from 'vitest';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';
import { sanitizeWinAnsi, docModelToPdfBytes, headingFontSize, listMarkerText, resolveStandardFontFamily, buildCellGrid } from '../../src/docx/docxToPdf';
import type { DocModel, DocTable, DocRow, DocCell } from '../../src/docx/docModel';

const para = (text: string, bold = false, italic = false): DocModel['paragraphs'][number] => ({
  runs: [{ text, bold, italic }],
});
const cell = (text: string): DocCell => ({ blocks: [para(text)] });
const row = (...texts: string[]): DocRow => ({ cells: texts.map(cell) });
const table = (...rows: DocRow[]): DocTable => ({ kind: 'table', rows });

describe('sanitizeWinAnsi', () => {
  it('passes ASCII and Latin-1/CP1252 through unchanged', () => {
    expect(sanitizeWinAnsi('Hello, café — €5 “quote”')).toEqual({
      text: 'Hello, café — €5 “quote”',
      replaced: false,
    });
  });

  it('replaces non-WinAnsi (CJK / emoji) with ? and flags it', () => {
    // for…of iterates by code point: 2 CJK → "??", emoji (surrogate pair) → one "?".
    const r = sanitizeWinAnsi('hi 世界 🚀');
    expect(r.text).toBe('hi ?? ?');
    expect(r.replaced).toBe(true);
  });

  it('keeps whitespace (tab/newline) intact and reports no replacement', () => {
    expect(sanitizeWinAnsi('a\tb\nc')).toEqual({ text: 'a\tb\nc', replaced: false });
  });
});

describe('docModelToPdfBytes', () => {
  it('produces a loadable 1-page PDF for a short document', async () => {
    const paras = [para('Hello world'), para('Second paragraph')];
    const { bytes, hadUnsupportedChars } = await docModelToPdfBytes({
      blocks: paras,
      paragraphs: paras,
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(hadUnsupportedChars).toBe(false);
  });

  it('paginates a long document onto multiple pages', async () => {
    const paragraphs = Array.from({ length: 200 }, (_, i) => para(`Paragraph number ${i}`));
    const { bytes } = await docModelToPdfBytes({ blocks: paragraphs, paragraphs });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it('flags unsupported characters from the document text', async () => {
    const paras = [para('東京')];
    const { hadUnsupportedChars } = await docModelToPdfBytes({ blocks: paras, paragraphs: paras });
    expect(hadUnsupportedChars).toBe(true);
  });

  it('hard-breaks a single token wider than the content width without throwing', async () => {
    const long = 'x'.repeat(2000);
    const paras = [para(long)];
    const { bytes } = await docModelToPdfBytes({ blocks: paras, paragraphs: paras });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it('preserves inter-run spaces and renders bold via Helvetica-Bold', async () => {
    const paras = [{ runs: [{ text: 'The ' }, { text: 'bold', bold: true }, { text: ' word' }] }];
    const { bytes } = await docModelToPdfBytes({
      blocks: paras,
      paragraphs: paras,
    });
    expect(new TextDecoder('latin1').decode(bytes)).toContain('Helvetica-Bold');
  });

  it('renders an empty document as a valid 1-page PDF', async () => {
    const { bytes } = await docModelToPdfBytes({ blocks: [], paragraphs: [] });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('renders a model containing an image block without throwing (no { images } channel)', async () => {
    // Image-XObject embedding is asserted in the real-Chrome suite; here we only guard that
    // adding the image-block branch + removing opts.images didn't break the no-image render path.
    // An empty dataB64 makes drawImage's embed throw → caught and skipped, so text still renders.
    const capPara = { runs: [{ text: 'caption' }] };
    const img = { kind: 'image' as const, image: { dataB64: '', mime: 'image/png' as const, widthPt: 50, heightPt: 50 }, anchorId: 0 };
    const { bytes } = await docModelToPdfBytes({ blocks: [capPara, img], paragraphs: [capPara] });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});

describe('headingFontSize (Workstream A: heading fidelity)', () => {
  it('returns strictly descending sizes for H1>H2>H3, all larger than body', () => {
    const base = 11;
    const h1 = headingFontSize(1, base);
    const h2 = headingFontSize(2, base);
    const h3 = headingFontSize(3, base);
    expect(h1).toBeGreaterThan(h2);
    expect(h2).toBeGreaterThan(h3);
    expect(h3).toBeGreaterThan(base);
  });

  it('scales with the base size', () => {
    expect(headingFontSize(1, 20)).toBeGreaterThan(headingFontSize(1, 10));
  });
});

describe('listMarkerText (Workstream A: list markers)', () => {
  it('uses a WinAnsi-safe bullet for unordered items at any level', () => {
    expect(listMarkerText(false, 1, 0)).toBe('•');
    expect(listMarkerText(false, 5, 2)).toBe('•');
    // The bullet must survive WinAnsi sanitization (no '?').
    expect(sanitizeWinAnsi(listMarkerText(false, 1, 0)).replaced).toBe(false);
  });

  it('numbers ordered items by level: decimal / lower-alpha / lower-roman', () => {
    expect(listMarkerText(true, 1, 0)).toBe('1.');
    expect(listMarkerText(true, 3, 0)).toBe('3.');
    expect(listMarkerText(true, 1, 1)).toBe('a.');
    expect(listMarkerText(true, 2, 1)).toBe('b.');
    expect(listMarkerText(true, 1, 2)).toBe('i.');
    expect(listMarkerText(true, 4, 2)).toBe('iv.');
  });

  it('cycles the ordered format every 3 levels', () => {
    expect(listMarkerText(true, 1, 3)).toBe('1.'); // level 3 → decimal again
  });
});

describe('docModelToPdfBytes — rich paragraph fidelity (Workstream A)', () => {
  it('renders headings, lists, underline and color into a valid PDF', async () => {
    const blocks: DocModel['blocks'] = [
      { heading: 1, runs: [{ text: 'Title' }] },
      { heading: 2, runs: [{ text: 'Subtitle' }] },
      { runs: [{ text: 'underlined', underline: true }] },
      { runs: [{ text: 'red text', color: '#ff0000' }] },
      { list: { ordered: true, level: 0 }, runs: [{ text: 'first' }] },
      { list: { ordered: true, level: 0 }, runs: [{ text: 'second' }] },
      { list: { ordered: false, level: 0 }, runs: [{ text: 'bullet' }] },
    ];
    const { bytes, hadUnsupportedChars } = await docModelToPdfBytes({
      blocks,
      paragraphs: blocks.filter((b): b is DocModel['paragraphs'][number] => !('kind' in b && b.kind === 'table')),
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(hadUnsupportedChars).toBe(false);
  });

  it('a heading paragraph consumes more vertical space than a body paragraph', async () => {
    // A larger heading font pushes more content down → more pages for many headings
    // than for the same count of body paragraphs.
    const headings = Array.from({ length: 120 }, () => ({ heading: 1 as const, runs: [{ text: 'H' }] }));
    const bodies = Array.from({ length: 120 }, () => ({ runs: [{ text: 'H' }] }));
    const hDoc = await docModelToPdfBytes({ blocks: headings, paragraphs: headings });
    const bDoc = await docModelToPdfBytes({ blocks: bodies, paragraphs: bodies });
    const hPages = (await PDFDocument.load(hDoc.bytes)).getPageCount();
    const bPages = (await PDFDocument.load(bDoc.bytes)).getPageCount();
    expect(hPages).toBeGreaterThan(bPages);
  });
});

describe('docModelToPdfBytes — tables (#1d table rendering)', () => {
  it('renders a table to a valid PDF without throwing', async () => {
    const t = table(row('Item', 'Qty'), row('Widget', '3'));
    const { bytes } = await docModelToPdfBytes({ blocks: [t], paragraphs: [] });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('paginates a large table across pages (table content is NOT dropped)', async () => {
    // Regression: the old renderer iterated `model.paragraphs` (tables excluded) → a
    // table-only model rendered a single BLANK page. Now rows consume space and paginate.
    const rows = Array.from({ length: 80 }, (_, i) => row(`R${i}-c1`, `R${i}-c2`));
    const { bytes } = await docModelToPdfBytes({ blocks: [table(...rows)], paragraphs: [] });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it('renders a nested table inside a cell without throwing', async () => {
    const inner = table(row('x', 'y'));
    const outerCell: DocCell = { blocks: [para('outer'), inner] };
    const t: DocTable = { kind: 'table', rows: [{ cells: [outerCell, cell('plain')] }] };
    const { bytes } = await docModelToPdfBytes({ blocks: [t], paragraphs: [] });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it('renders paragraphs and a table interleaved in document order', async () => {
    const before = para('before the table');
    const after = para('after the table');
    const { bytes } = await docModelToPdfBytes({
      blocks: [before, table(row('A', 'B')), after],
      paragraphs: [before, after],
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('flags unsupported chars inside table cells', async () => {
    const { hadUnsupportedChars } = await docModelToPdfBytes({
      blocks: [table(row('東京', 'ok'))],
      paragraphs: [],
    });
    expect(hadUnsupportedChars).toBe(true);
  });
});

describe('resolveStandardFontFamily (Feature 5)', () => {
  it('maps serif faces to Times', () => {
    for (const f of ['Times New Roman', 'Georgia', 'Garamond', 'Cambria', 'Book Antiqua', 'PT Serif'])
      expect(resolveStandardFontFamily(f)).toBe('Times');
  });
  it('maps monospace faces to Courier', () => {
    for (const f of ['Courier New', 'Consolas', 'Menlo', 'Lucida Console', 'Roboto Mono'])
      expect(resolveStandardFontFamily(f)).toBe('Courier');
  });
  it('maps sans / unknown / undefined to Helvetica', () => {
    for (const f of ['Arial', 'Calibri', 'Segoe UI', 'Verdana', 'Comic Sans MS', 'Wingdings', undefined, ''])
      expect(resolveStandardFontFamily(f)).toBe('Helvetica');
  });
});

describe('buildCellGrid (Feature 5 — merged cells)', () => {
  const C = (text: string, colspan?: number, rowspan?: number): DocCell => ({
    blocks: [para(text)], ...(colspan ? { colspan } : {}), ...(rowspan ? { rowspan } : {}),
  });

  it('places a plain 2×2 grid at unit offsets', () => {
    const t: DocTable = { kind: 'table', rows: [{ cells: [C('a'), C('b')] }, { cells: [C('c'), C('d')] }] };
    const g = buildCellGrid(t);
    expect(g.gridWidth).toBe(2);
    expect(g.placements.map(p => [p.row, p.col, p.colspan, p.rowspan])).toEqual([
      [0, 0, 1, 1], [0, 1, 1, 1], [1, 0, 1, 1], [1, 1, 1, 1],
    ]);
  });

  it('spans a colspan=2 header across both columns', () => {
    const t: DocTable = { kind: 'table', rows: [{ cells: [C('head', 2)] }, { cells: [C('a'), C('b')] }] };
    const g = buildCellGrid(t);
    expect(g.gridWidth).toBe(2);
    const head = g.placements.find(p => p.row === 0);
    expect([head?.col, head?.colspan]).toEqual([0, 2]);
    expect(g.placements.filter(p => p.row === 1).map(p => p.col)).toEqual([0, 1]);
  });

  it('skips columns occupied by a rowspan from above', () => {
    // row0: X(rowspan2) Y ; row1: Z → Z lands in col1 (col0 held by X)
    const t: DocTable = { kind: 'table', rows: [{ cells: [C('X', 1, 2), C('Y')] }, { cells: [C('Z')] }] };
    const g = buildCellGrid(t);
    expect(g.gridWidth).toBe(2);
    const z = g.placements.find(p => p.row === 1);
    expect(z?.col).toBe(1);
  });
});

// WS7 round 10 — pdf-lib 2.11.0 decodes PNG with strict fflate, so a truncated zlib stream that 2.8.1
// (pako) accepted now throws. `drawImage` used to swallow that and return, so the image vanished
// from the PDF with no word to the user. The count is what lets the editor say so.
describe('docModelToPdfBytes — images it cannot embed are COUNTED, not silently dropped', () => {
  // 2×2 RGB PNG whose zlib stream is truncated — no decoder recovers it, strict or lenient.
  const BROKEN_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD8GO2jAAAAD0lEQVR42mP8z8BQz0AEAAUDAQGc8sJEAAAAAElFTkSuQmCC';
  // 2×2 opaque red PNG, valid.
  const GOOD_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP4z8AARAwQCgAf7gP9Y167WwAAAABJRU5ErkJggg==';
  const img = (dataB64: string) => ({ kind: 'image' as const, image: { dataB64, mime: 'image/png' as const, widthPt: 40, heightPt: 40 }, anchorId: 0 });

  it('reports one skipped image for an undecodable PNG, and still produces the PDF', async () => {
    const p = para('Figure:');
    const res = await docModelToPdfBytes({ blocks: [p, img(BROKEN_B64)], paragraphs: [p] });
    expect(res.skippedImages).toBe(1);
    expect(new TextDecoder().decode(res.bytes.slice(0, 5))).toBe('%PDF-');
  });

  it('reports zero for a decodable PNG (control)', async () => {
    const p = para('Figure:');
    const res = await docModelToPdfBytes({ blocks: [p, img(GOOD_B64)], paragraphs: [p] });
    expect(res.skippedImages).toBe(0);
  });
});

describe('tables and page breaks', () => {
  interface Drawn { text: string; y: number }
  interface Pic { x: number; y: number; w: number; h: number; clipped: boolean }
  /** Every string each page draws, with its baseline, the bottom of every cell border, and every picture. */
  async function pagesOf(model: DocModel): Promise<{ texts: Drawn[]; borders: number[]; pics: Pic[] }[]> {
    const doc = await PDFDocument.load((await docModelToPdfBytes(model)).bytes, { updateMetadata: false });
    return doc.getPages().map(p => {
      const contents = p.node.Contents();
      const streams = contents instanceof PDFArray ? contents.asArray().map(r => doc.context.lookup(r)) : [contents];
      const ops = streams.filter(s => s instanceof PDFRawStream).map(s => new TextDecoder('latin1').decode(decodePDFRawStream(s).decode())).join('\n');
      const texts = Array.from(ops.matchAll(/1 0 0 1 [\d.-]+ ([\d.-]+) Tm\s*<([0-9A-F]*)> Tj/gi), m => ({
        y: Number(m[1]), text: (m[2].match(/../g) ?? []).map(h => String.fromCharCode(parseInt(h, 16))).join('') }));
      const pics = Array.from(ops.matchAll(/(W\s+n\s+q\s+)?1 0 0 1 ([\d.-]+) ([\d.-]+) cm\s+1 0 0 1 0 0 cm\s+([\d.-]+) 0 0 ([\d.-]+) 0 0 cm\s+1 0 0 1 0 0 cm\s+\/Image\S+ Do/g), m => ({
        clipped: m[1] !== undefined, x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) }));
      return { texts, pics, borders: Array.from(ops.matchAll(/1 0 0 1 [1-9][\d.]* ([\d.-]+) cm/g), m => Number(m[1])) };
    });
  }
  const model = (...blocks: DocModel['blocks']): DocModel => ({ blocks, paragraphs: [] });
  const tall = (prefix: string, n: number): DocCell => ({ blocks: Array.from({ length: n }, (_, i) => para(`${prefix}${i}`)) });
  const MARGIN = 72;

  it('a row taller than a page goes on over the next pages, losing no line', async () => {
    const pages = await pagesOf(model(para('Before'), { kind: 'table', rows: [{ cells: [tall('L', 80), cell('Right')] }] }, para('After')));
    const lines = pages.flatMap(p => p.texts.map(t => t.text)).filter(t => t.startsWith('L'));
    expect(lines).toEqual(Array.from({ length: 80 }, (_, i) => `L${i}`));
    for (const p of pages) for (const t of p.texts) expect(t.y).toBeGreaterThanOrEqual(MARGIN - 0.01);
    for (const p of pages) for (const y of p.borders) expect(y).toBeGreaterThanOrEqual(MARGIN - 0.01);
    expect(pages[0].texts.map(t => t.text)).toEqual(expect.arrayContaining(['Before', 'L0', 'Right'])); // it starts where it stands
    expect(pages[pages.length - 1].texts.map(t => t.text)).toContain('After');
  });
  it('rows that fit are still moved whole to the next page', async () => {
    const pages = await pagesOf(model(table(...Array.from({ length: 60 }, (_, i) => row(`r${i}`, `s${i}`)))));
    expect(pages.length).toBeGreaterThan(1);
    const all = pages.flatMap(p => p.texts.map(t => t.text));
    expect(all).toHaveLength(120);
    for (const p of pages) expect(p.texts.filter(t => t.text.startsWith('r'))).toHaveLength(p.texts.length / 2);
  });
  it('a cell spanning rows over a page break keeps its lines inside the pages', async () => {
    const pages = await pagesOf(model({ kind: 'table', rows: [
      { cells: [{ ...tall('S', 60), rowspan: 3 }, cell('a')] }, { cells: [cell('b')] }, { cells: [cell('c')] }] }));
    expect(pages.flatMap(p => p.texts.map(t => t.text)).filter(t => t.startsWith('S'))).toHaveLength(60);
    for (const p of pages) for (const t of p.texts) expect(t.y).toBeGreaterThanOrEqual(MARGIN - 0.01);
  });
  it('the columns an indented row skips get no border', async () => {
    const [plain] = await pagesOf(model({ kind: 'table', rows: [row('a', 'b')] }));
    const [indented] = await pagesOf(model({ kind: 'table', rows: [{ cells: [{ ...cell(''), pad: true }, cell('b')] }] }));
    expect(plain.borders).toHaveLength(indented.borders.length + 1);
  });

  const picture = (widthPt: number, heightPt: number): DocCell['blocks'][number] => ({ kind: 'image', src: 'p', image: { mime: 'image/png', widthPt, heightPt,
    dataB64: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP4z8AARAwQCgAf7gP9Y167WwAAAABJRU5ErkJggg==' } });
  const COL = (595.28 - 2 * MARGIN) / 2; // two columns
  const TOP = 841.89 - MARGIN;

  it('a picture in a cell stands inside it, no wider than the cell, and the row is as high', async () => {
    const res = await docModelToPdfBytes(model({ kind: 'table', rows: [{ cells: [cell('a'), { blocks: [picture(1000, 500)] }] }] }));
    expect(res.skippedImages).toBe(0);
    const [page] = await pagesOf(model({ kind: 'table', rows: [{ cells: [cell('a'), { blocks: [picture(1000, 500)] }] }, row('next', 'n')] }));
    const [w, h] = [COL - 8, (COL - 8) / 2];
    expect(page.pics).toHaveLength(1);
    const [pic] = page.pics;
    expect([pic.x, pic.y, pic.w, pic.h].map(v => Math.round(v * 10))).toEqual([MARGIN + COL + 4, TOP - 4 - h, w, h].map(v => Math.round(v * 10)));
    expect(page.texts.find(t => t.text === 'next')?.y).toBeLessThan(pic.y);
  });
  it('a small picture keeps its size, under the text above it, in a nested table too', async () => {
    const inner: DocTable = { kind: 'table', rows: [{ cells: [{ blocks: [para('deep'), picture(30, 20)] }] }] };
    const [page] = await pagesOf(model({ kind: 'table', rows: [{ cells: [{ blocks: [para('over'), picture(40, 40), inner] }] }] }));
    expect(page.pics.map(p => [p.w, p.h])).toEqual([[40, 40], [30, 20]]);
    const y = (text: string): number => page.texts.find(t => t.text === text)?.y ?? 0;
    expect(y('over')).toBeGreaterThan(page.pics[0].y + 40);
    expect(page.pics[0].y).toBeGreaterThan(y('deep'));
    expect(y('deep')).toBeGreaterThan(page.pics[1].y + 20);
  });
  it('a picture moves whole to the next page, and one taller than a page is made to fit', async () => {
    const pages = await pagesOf(model({ kind: 'table', rows: [{ cells: [{ blocks: [...tall('L', 20).blocks, picture(100, 500), para('end')] }] }] }));
    expect(pages.map(p => p.pics.length)).toEqual([0, 1]);
    expect(pages[1].pics[0]).toMatchObject({ h: 500, clipped: false });
    expect(pages[1].pics[0].y).toBeGreaterThanOrEqual(MARGIN);
    const [one, two] = await pagesOf(model(para('Before'), { kind: 'table', rows: [{ cells: [{ blocks: [picture(200, 5000)] }] }] }));
    const pic = [...one.pics, ...(two?.pics ?? [])];
    expect(pic).toHaveLength(1);
    expect(pic[0].h).toBeCloseTo(841.89 - 2 * MARGIN - 8 - 6, 1); // the padding of the cell and the gap after a block
    expect(await pagesOf(model({ kind: 'table', rows: [{ cells: [{ blocks: [picture(200, 5000)] }] }] }))).toHaveLength(1);
    expect(pic[0].y).toBeGreaterThanOrEqual(MARGIN);
  });
  it('a picture is cut at a page break only when no height is free of one, and then both parts are drawn', async () => {
    const pages = await pagesOf(model({ kind: 'table', rows: [{ cells: [{ blocks: [picture(50, 600), picture(50, 600)] }, { blocks: [...tall('t', 20).blocks, picture(50, 600)] }] }] }));
    const drawn = pages.flatMap((p, i) => p.pics.map(pic => ({ ...pic, i })));
    expect(drawn.length).toBeGreaterThan(3);
    for (const p of drawn) if (p.y < MARGIN - 0.01 || p.y + p.h > TOP + 0.01) expect(p.clipped).toBe(true);
    const seen = drawn.reduce((sum, p) => sum + Math.min(p.y + p.h, TOP) - Math.max(p.y, MARGIN), 0);
    expect(seen).toBeCloseTo(3 * 600, 0); // nothing of a picture is lost at a cut
    expect(pages.flatMap(p => p.texts.map(t => t.text))).toEqual(Array.from({ length: 20 }, (_, i) => `t${i}`));
  });
  it('a paragraph with a link inside the document is drawn like any other, in the body and in a cell', async () => {
    const link = (linkText: string): DocCell['blocks'][number] => ({ kind: 'image', src: 'p', linkText });
    const [page] = await pagesOf(model(link('Chapter one\t3'), para('body'), { kind: 'table', rows: [{ cells: [{ blocks: [link('jump')] }] }] }));
    expect(page.texts.map(t => t.text)).toEqual(['Chapter', 'one', '3', 'body', 'jump']);
    expect(page.texts[0].y - page.texts[3].y).toBeCloseTo(1.15 * 11 + 6, 1);
    expect(await docModelToPdfBytes(model(link('one')))).toMatchObject({ skippedImages: 0, hadUnsupportedChars: false });
    expect(await docModelToPdfBytes(model(link('目次')))).toMatchObject({ skippedImages: 0, hadUnsupportedChars: true });
  });
  it('a picture of a kind that cannot be drawn is counted, in the body and in a cell', async () => {
    const lost: DocCell['blocks'][number] = { kind: 'image', src: 'p', linkText: '' };
    expect((await docModelToPdfBytes(model(lost, { kind: 'table', rows: [{ cells: [{ blocks: [lost] }] }] }))).skippedImages).toBe(2);
  });
});
