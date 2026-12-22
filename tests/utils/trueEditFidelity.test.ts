/**
 * What the reader sees after a true edit, on the stream shapes real producers write: Chrome's page-wide `cm`, a line
 * drawn as several shows, words spaced by TJ numbers (LaTeX), one `Tf` for a whole paragraph, WinAnsi punctuation,
 * /ActualText. Every position and string comes from pdf.js (`shownText`), never from the engine under test.
 */
import { describe, it, expect } from 'vitest';
import { PDFArray, PDFDocument, PDFDict, PDFName, PDFRawStream, PDFString } from '@cantoo/pdf-lib';
import {
  replaceTextAt, deleteTextAt, addDecorationAt, changeSizeAt, changeColorAt, getEditableTextAt, findTextOpAt, isByteSwapUnsafeFont, locateTextOps, groupOps, tokenizeContentStream,
} from '../../src/utils/contentStreamEditor';
import { loadContentPdf, shownText, strokesOf, pageStream } from './_contentPdfFixture';

const at = (x: number, y: number) => ({ x, y });
/** A style that asks for nothing new but forces the standard-font redraw (Path 3). */
const REDRAW = { bold: false };

describe('a redraw at the end of a stream that leaves its graphics state on (trueedit-2)', () => {
  // Chrome's shape: the page-wide cm is never closed by a Q.
  const CHROME = '.24 0 0 -.24 0 792 cm q BT /F1 50 Tf 1 0 0 -1 400 1000 Tm (Hello) Tj ET Q';

  it('lands where the original was, upright and at its size', async () => {
    const doc = await loadContentPdf(CHROME);
    expect(await shownText(doc)).toMatchObject([{ str: 'Hello', x: 96, y: 552, size: 12, up: 1 }]);
    expect(await replaceTextAt(doc, 0, at(96, 552), 'Howdy', 5, REDRAW)).toBe(true);
    expect(await shownText(doc)).toMatchObject([{ str: 'Howdy', x: 96, y: 552, size: 12, up: 1 }]);
  });

  it('a second redraw lands there too', async () => {
    const doc = await loadContentPdf(CHROME);
    await replaceTextAt(doc, 0, at(96, 552), 'Howdy', 5, REDRAW);
    expect(await replaceTextAt(doc, 0, at(96, 552), 'Again', 5, REDRAW)).toBe(true);
    expect(await shownText(doc)).toMatchObject([{ str: 'Again', x: 96, y: 552, size: 12, up: 1 }]);
  });

  it('does not take the spacing or the invisible mode a later run left on', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (First) Tj ET BT /F1 12 Tf 5 Tc 3 Tr 72 600 Td (Hidden) Tj ET');
    await replaceTextAt(doc, 0, at(72, 700), 'Second', 5, REDRAW);
    const s = pageStream(doc);
    expect((await shownText(doc)).filter(t => t.y === 700)).toMatchObject([{ str: 'Second', x: 72 }]);
    // pdf.js reports text whatever its render mode, so the mode is read from the walk: the redraw is a plain fill.
    expect(locateTextOps(groupOps(tokenizeContentStream(s))).at(-1)).toMatchObject({ renderMode: 0 });
  });

  it.each([
    ['one q never closed', 'q .24 0 0 .24 0 0 cm BT /F1 50 Tf 400 2300 Td (Hello) Tj ET'],
    ['a Q with nothing to restore', 'Q .24 0 0 .24 0 0 cm BT /F1 50 Tf 400 2300 Td (Hello) Tj ET Q'],
  ])('holds with %s', async (_name, content) => {
    const doc = await loadContentPdf(content);
    expect(await shownText(doc)).toMatchObject([{ str: 'Hello', x: 96, y: 552, size: 12 }]);
    await replaceTextAt(doc, 0, at(96, 552), 'Howdy', 5, REDRAW);
    expect(await shownText(doc)).toMatchObject([{ str: 'Howdy', x: 96, y: 552, size: 12 }]);
  });

  it('holds inside a form XObject', async () => {
    const doc = await loadContentPdf('q 1 0 0 1 100 0 cm /Fm0 Do Q', { form: { content: CHROME } });
    await replaceTextAt(doc, 0, at(196, 552), 'Howdy', 5, REDRAW);
    expect(await shownText(doc)).toMatchObject([{ str: 'Howdy', x: 196, y: 552, size: 12, up: 1 }]);
  });

  it('an underline added on such a page is drawn under the text, as long as it', async () => {
    const doc = await loadContentPdf(CHROME);
    const [{ width }] = await shownText(doc);
    expect(await addDecorationAt(doc, 0, at(96, 552), 'underline')).toBe(true);
    const s = pageStream(doc);
    const m = /([\d.]+) ([\d.]+) m ([\d.]+) [\d.]+ l S/.exec(s);
    expect(m).not.toBeNull();
    expect(Number(m?.[1])).toBeCloseTo(96, 1);
    expect(Number(m?.[2])).toBeCloseTo(552 - 1.2, 1);
    expect(Number(m?.[3]) - 96).toBeCloseTo(width, 0);
    // The line starts from the page's own state: everything before it is closed.
    expect(s.slice(0, s.lastIndexOf('\nq '))).toMatch(/^q\n[\s\S]*\nQ$/);
  });

  it.each([
    ['a clip', '100 100 50 50 re W n', undefined],
    ['a graphics-state entry', '/GS0 gs', { ExtGState: { GS0: { ca: 0.1 } } }],
  ])('closes %s left on before it draws', async (_n, state, resources) => {
    const src = `BT /F1 12 Tf 72 700 Td (Hello) Tj ET\n${state}`;
    const doc = await loadContentPdf(src, { resources });
    await replaceTextAt(doc, 0, at(72, 700), 'Howdy', 5, REDRAW);
    expect(pageStream(doc).startsWith(`q\n${src.replace('(Hello)', '()')}\n\nQ\nq\n`)).toBe(true);
  });

  // The space of a stroke colour is part of it: a bare `1 SCN` is white in DeviceGray, the space a page starts in.
  const SPOT = { ColorSpace: { CS0: ['Separation', 'Red', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], N: 1, C0: [1, 1, 1], C1: [1, 0, 0] }] } };
  it.each([
    ['left on', '/CS0 CS 1 SCN 2 w 1 Tr BT /F1 40 Tf 72 700 Td (Hello) Tj ET'],
    ['closed', 'q /CS0 CS 1 SCN 2 w 1 Tr BT /F1 40 Tf 72 700 Td (Hello) Tj ET Q'],
  ])('keeps the spot colour of an outline, %s', async (_n, src) => {
    const doc = await loadContentPdf(src, { resources: SPOT });
    await replaceTextAt(doc, 0, at(72, 700), 'Howdy', 5, REDRAW);
    expect(await strokesOf(doc)).toEqual(['#ff0000', '#ff0000']); // the emptied original's, and the redraw's
  });

  it('an outline in the page’s own black does not take the stroke colour of a later line', async () => {
    const doc = await loadContentPdf('BT 1 Tr /F1 40 Tf 72 700 Td (Hello) Tj 0 Tr ET 1 0 0 RG 72 600 m 90 600 l S');
    await replaceTextAt(doc, 0, at(72, 700), 'Howdy', 5, REDRAW);
    expect((await strokesOf(doc)).at(-1)).toBe('#000000');
  });

  // Control: the byte-identity the rules claim — an ordinary stream gets the tail and nothing else.
  it('an ordinary stream is not wrapped: every byte before the redraw but the blanked string is the source', async () => {
    const src = '0.2 w\n0 g\nBT  /F1 12 Tf 72 700 Td (Hello)  Tj ET\nq 0.5 g 10 10 5 5 re f Q\n1 0 0 1 0 0 cm\nBT /F1 12 Tf 0 Tc 0 Tr 72 600 Td (Other) Tj ET';
    const doc = await loadContentPdf(src.replace('0.2 w\n', ''));
    const before = pageStream(doc);
    await replaceTextAt(doc, 0, at(72, 700), 'Howdy', 5, REDRAW);
    expect(pageStream(doc).startsWith(before.replace('(Hello)  Tj', '() Tj'))).toBe(true);
    const deco = await loadContentPdf(src.replace('0.2 w\n', ''));
    await addDecorationAt(deco, 0, at(72, 700), 'underline');
    expect(pageStream(deco).startsWith(before)).toBe(true);
  });
});

describe('the rest of a line drawn as several shows (trueedit-6)', () => {
  const LINE = 'BT /F1 12 Tf 72 700 Td (Total: ) Tj /F2 12 Tf (42 euros) Tj /F1 12 Tf ( only) Tj ET';

  it('stays to the right of a redrawn first run, whatever its new length', async () => {
    for (const text of ['Somme totale : ', 'T: ']) {
      const doc = await loadContentPdf(LINE);
      expect(await replaceTextAt(doc, 0, at(72, 700), text, 5, REDRAW)).toBe(true);
      const shown = (await shownText(doc)).sort((a, b) => a.x - b.x);
      expect(shown.map(t => t.str.trim())).toEqual([text.trim(), '42 euros', 'only']);
      for (let i = 1; i < shown.length; i++) expect(shown[i].x).toBeGreaterThanOrEqual(shown[i - 1].x + shown[i - 1].width - 0.2);
      expect(shown[1].x - (shown[0].x + shown[0].width)).toBeLessThan(4); // and right after it, not a gap away
    }
  });

  it('follows a second redraw of the same run', async () => {
    const doc = await loadContentPdf(LINE);
    await replaceTextAt(doc, 0, at(72, 700), 'T: ', 5, REDRAW);
    await replaceTextAt(doc, 0, at(72, 700), 'Somme totale : ', 5, REDRAW);
    const shown = (await shownText(doc)).sort((a, b) => a.x - b.x);
    expect(shown.map(t => t.str.trim())).toEqual(['Somme totale :', '42 euros', 'only']);
    expect(shown[1].x).toBeGreaterThanOrEqual(shown[0].x + shown[0].width - 0.2);
  });

  /** The line as pdf.js draws it, left to right, each piece checked to start where the one before it ends. */
  const pieces = async (doc: PDFDocument): Promise<string[]> => {
    const shown = (await shownText(doc)).sort((p, q) => p.x - q.x);
    for (let i = 1; i < shown.length; i++) {
      const gap = shown[i].x - (shown[i - 1].x + shown[i - 1].width);
      expect(gap).toBeGreaterThan(-0.4);
      expect(gap).toBeLessThan(5); // a trailing space is not in the width
    }
    return shown.map(t => t.str.trim());
  };
  /** Edit the run of the line that reads `word`, where pdf.js draws it. */
  const edit = async (doc: PDFDocument, word: string, text: string, style?: typeof REDRAW | null) => {
    const t = (await shownText(doc)).find(i => i.str.includes(word));
    if (!t) throw new Error(`no ${word}`);
    return text === '' ? deleteTextAt(doc, 0, at(t.x, 700)) : replaceTextAt(doc, 0, at(t.x, 700), text, 5, style === null ? undefined : style ?? REDRAW);
  };

  // The line of the review: words fixed from right to left, each redrawn at a place of its own.
  it('runs already redrawn move with the line when an earlier one changes length', async () => {
    const doc = await loadContentPdf(LINE);
    await edit(doc, 'only', ' alone');
    await edit(doc, '42', '1234 euros');
    expect(await pieces(doc)).toEqual(['Total:', '1234 euros', 'alone']);
    await edit(doc, 'Total', 'Grand total today: ');
    expect(await pieces(doc)).toEqual(['Grand total today:', '1234 euros', 'alone']);
    await edit(doc, 'Grand', 'T: ');
    expect(await pieces(doc)).toEqual(['T:', '1234 euros', 'alone']);
    await edit(doc, '1234', '9');
    expect(await pieces(doc)).toEqual(['T:', '9', 'alone']);
  });

  it('and when the earlier run is edited in place, resized or deleted', async () => {
    const doc = await loadContentPdf(LINE);
    await edit(doc, 'only', ' alone');
    await edit(doc, 'Total', 'The whole total: ', null);
    expect(pageStream(doc)).toContain('(The whole total: ) Tj');
    expect(await pieces(doc)).toEqual(['The whole total:', '42 euros', 'alone']);
    await changeSizeAt(doc, 0, at(72, 700), 16);
    expect(await pieces(doc)).toEqual(['The whole total:', '42 euros', 'alone']);
    await edit(doc, 'whole', '');
    expect(await pieces(doc)).toEqual(['42 euros', 'alone']);
  });

  it('with nothing but redrawn runs left on the line', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (Total: ) Tj /F2 12 Tf (42 euros) Tj ET');
    await edit(doc, '42', '43 euros');
    await edit(doc, 'Total', 'Grand total: ');
    await edit(doc, 'Grand', 'Sum: ');
    expect(await pieces(doc)).toEqual(['Sum:', '43 euros']);
  });

  it('along the baseline of a turned and scaled line', async () => {
    const doc = await loadContentPdf('BT /F1 1 Tf 0 12 -12 0 300 100 Tm (Total: ) Tj /F2 1 Tf (42 euros) Tj ET');
    const find = async (s: string) => (await shownText(doc)).find(t => t.str.includes(s));
    const second = await find('42');
    await replaceTextAt(doc, 0, at(300, second?.y ?? 0), '43 euros', 1, REDRAW);
    await replaceTextAt(doc, 0, at(300, 100), 'Grand total: ', 1, REDRAW);
    const [first, moved] = [await find('Grand'), await find('43')];
    expect(moved?.x).toBe(300);
    expect((moved?.y ?? 0) - (first?.y ?? 0) - (first?.width ?? 0)).toBeLessThan(4);
    expect((moved?.y ?? 0) - (first?.y ?? 0) - (first?.width ?? 0)).toBeGreaterThan(-0.4);
  });

  it('control: a redrawn run on another line stays', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (Total: ) Tj 100 0 Td (far) Tj 0 -20 Td (below) Tj ET');
    await replaceTextAt(doc, 0, at(172, 700), 'away', 1, REDRAW);
    await replaceTextAt(doc, 0, at(172, 680), 'under', 1, REDRAW);
    await replaceTextAt(doc, 0, at(72, 700), 'T: ', 1, REDRAW);
    expect((await shownText(doc)).map(t => [t.str.trim(), t.x, t.y]).sort()).toEqual([['T:', 72, 700], ['away', 172, 700], ['under', 172, 680]]);
  });

  it('the line follows a redrawn run resized, and deleted', async () => {
    const doc = await loadContentPdf(LINE);
    await edit(doc, 'Total', 'The sum of all: ');
    expect(await pieces(doc)).toEqual(['The sum of all:', '42 euros', 'only']);
    await changeSizeAt(doc, 0, at(72, 700), 8);
    expect(await pieces(doc)).toEqual(['The sum of all:', '42 euros', 'only']);
    await edit(doc, 'sum', '');
    expect((await shownText(doc)).find(t => t.str.includes('42'))?.x).toBe(72);
  });

  it('the rest of a line drawn twice (a shadow) stays in place under both passes', async () => {
    const pass = (x: number, colour: string) => `BT ${colour} /F1 12 Tf ${x} 700 Td (Total: ) Tj /F2 12 Tf (42 euros) Tj ET`;
    const doc = await loadContentPdf(`${pass(72.3, '0.7 g')} ${pass(72, '0 g')}`);
    await replaceTextAt(doc, 0, at(72, 700), 'Grand total: ', 1, REDRAW);
    const shown = await shownText(doc);
    const first = shown.find(t => t.str.includes('Grand'));
    const rest = shown.filter(t => t.str.includes('42'));
    expect(rest).toHaveLength(2);
    for (const t of rest) expect(t.x - (first?.x ?? 0) - (first?.width ?? 0)).toBeGreaterThan(-0.4);
  });

  it.each([["'", "'"], ['"', '2 1 (Total: ) "']])('keeps the line advance of a redrawn %s', async (op, show) => {
    const doc = await loadContentPdf(`BT /F1 12 Tf 14 TL 72 714 Td ${show === "'" ? "(Total: ) '" : show} /F2 12 Tf (42) Tj ET`);
    expect((await shownText(doc))[0]).toMatchObject({ x: 72, y: 700 });
    expect(await replaceTextAt(doc, 0, at(72, 700), 'Sum: ', 5, REDRAW)).toBe(true);
    const shown = (await shownText(doc)).sort((a, b) => a.x - b.x);
    expect(shown.map(t => [t.str.replace(/\s/g, ''), t.y])).toEqual([['Sum:', 700], ['42', 700]]);
    expect(shown[1].x).toBeGreaterThanOrEqual(shown[0].x + shown[0].width - 1);
    expect(op).toBeTruthy();
  });

  it('a later run is found where pdf.js draws it, and edited there', async () => {
    const doc = await loadContentPdf(LINE);
    const second = (await shownText(doc)).find(t => t.str.includes('42'));
    if (!second) throw new Error('fixture');
    expect(second.x).toBeGreaterThan(100);
    expect(getEditableTextAt(doc, 0, at(second.x, 700), 1)).toBe('42 euros');
    expect(await replaceTextAt(doc, 0, at(second.x, 700), '43 euros', 1)).toBe(true);
    expect((await shownText(doc)).map(t => t.str.trim())).toEqual(['Total:', '43 euros', 'only']);
  });

  it('reads the advance from /Widths, Tc, Tw, Tz and the TJ numbers', async () => {
    const fonts = { F3: { Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 122, Widths: Array.from({ length: 91 }, (_, i) => 300 + i * 5) } };
    const doc = await loadContentPdf('BT /F3 10 Tf 1.5 Tc 3 Tw 80 Tz 72 700 Td [(a b) -700 (c)] TJ /F2 10 Tf (next) Tj ET', { fonts });
    const next = (await shownText(doc)).find(t => t.str.replace(/\s/g, '') === 'next');
    if (!next) throw new Error('fixture');
    expect(findTextOpAt(doc, 0, at(next.x, 700), 0.2)?.fontKey).toBe('/F2');
  });

  it('gives a code outside /Widths the /MissingWidth, as pdf.js does', async () => {
    const fonts = (MissingWidth?: number) => ({ F3: {
      Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial', Encoding: 'WinAnsiEncoding', FirstChar: 33, LastChar: 122, Widths: Array(90).fill(500),
      FontDescriptor: { Type: 'FontDescriptor', FontName: 'Arial', Flags: 32, ...(MissingWidth ? { MissingWidth } : {}) },
    } });
    for (const missing of [600, undefined]) {
      const doc = await loadContentPdf('BT /F3 10 Tf 72 700 Td (a b c d e f) Tj /F1 10 Tf (next) Tj /F2 10 Tf (third one) Tj ET', { fonts: fonts(missing) });
      const next = (await shownText(doc)).find(t => t.str === 'next');
      expect(next?.x).toBe(missing ? 132 : 102);
      expect(findTextOpAt(doc, 0, at(next?.x ?? 0, 700), 0.2)?.fontKey).toBe('/F1');
    }
  });

  it.each([
    ['the /DW of a CID font without /W', '<00410042>', { Type: 'Font', Subtype: 'Type0', BaseFont: 'Arial', Encoding: 'Identity-H',
      DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Arial', DW: 700, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 } }] }, 14],
    ['the /FontMatrix of a Type3 font', '(aa)', { Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 10, 10], FontMatrix: [0.1, 0, 0, 0.1, 0, 0], CharProcs: {},
      Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, FirstChar: 97, LastChar: 97, Widths: [6] }, 12],
  ])('measures a run by %s', async (_n, show, font, length) => {
    const doc = await loadContentPdf(`BT /F3 10 Tf 72 700 Td ${show} Tj /F1 10 Tf (next) Tj ET`, { fonts: { F3: font } });
    expect((await shownText(doc)).find(t => t.str === 'next')?.x).toBe(72 + length);
    expect(findTextOpAt(doc, 0, at(72 + length, 700), 0.2)?.fontKey).toBe('/F1');
  });

  // The widths of an embedded font without /Widths are unknown, so what follows it has no known place.
  it('a run whose place is unknown is not a target, instead of answering at the previous origin', async () => {
    const fonts = { F3: { Type: 'Font', Subtype: 'Type0', BaseFont: 'Mystery', Encoding: 'UniJIS-UTF16-H' } };
    const doc = await loadContentPdf('BT /F3 10 Tf 72 700 Td <0041> Tj /F1 10 Tf (next) Tj T* (line) Tj ET', { fonts });
    expect(locateTextOps(groupOps(tokenizeContentStream(pageStream(doc))))).toHaveLength(3);
    expect(findTextOpAt(doc, 0, at(72, 700), 5)?.fontKey).toBe('/F3');
    await deleteTextAt(doc, 0, at(72, 700));
    // With the unknown run emptied, the next one does start there.
    expect(findTextOpAt(doc, 0, at(72, 700), 5)?.fontKey).toBe('/F1');
  });

  it('control: a run followed by a positioned one is blanked in place, with no advance', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (Hello) Tj 0 -14 Td (World) Tj ET');
    await replaceTextAt(doc, 0, at(72, 700), 'Howdy', 5, REDRAW);
    expect(pageStream(doc)).toContain('72 700 Td () Tj 0 -14 Td (World) Tj');
  });
});

describe('words spaced by TJ numbers (trueedit-9)', () => {
  const TEX = 'BT /F1 12 Tf 72 700 Td [(The)-333(resul)20(s)-333(are)-333(clear)]TJ ET';
  const lineOf = async (doc: PDFDocument) => (await shownText(doc)).map(t => t.str).join('|');

  it('the editor shows the spaces', async () => {
    expect(getEditableTextAt(await loadContentPdf(TEX), 0, at(72, 700))).toBe('The resuls are clear');
  });

  it.each([
    ['a letter added', 'The results are clear'],
    ['a letter removed', 'The resul are clear'],
    ['a word added', 'The big resuls are clear'],
    ['a word removed', 'The are clear'],
    ['two words rewritten', 'The outcome was clear'],
    ['the first word', 'All resuls are clear'],
    ['the last word', 'The resuls are obvious'],
    ['a word at the end', 'The resuls are clear now'],
    ['everything', 'Nothing remains'],
  ])('%s reads back as typed', async (_n, text) => {
    const doc = await loadContentPdf(TEX);
    expect(await replaceTextAt(doc, 0, at(72, 700), text)).toBe(true);
    expect(await lineOf(doc)).toBe(text);
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBe(text);
  });

  it('touches only the changed word: the other segments and gaps keep their bytes', async () => {
    const doc = await loadContentPdf(TEX);
    await replaceTextAt(doc, 0, at(72, 700), 'The results are clear');
    expect(pageStream(doc)).toMatch(/\[\(The\) -333 \(result\) 20 \(s\) -333 \(are\) -333 \(clear\)\] TJ/);
  });

  // A column gap and word gaps in one TJ: each new space takes the width of the gap it stands for.
  it.each([
    ['two words behind a column gap rewritten', '[(Name)-8000(Price)-250(EUR)]', 'Name Cost USD', '[(Name) -8000 (Cost) -250 (USD)]'],
    ['a word added after the column gap', '[(Name)-8000(Price)-300(in)-280(EUR)]', 'Name Price in big EUR', '[(Name) -8000 (Price) -300 (in) -280 (big) -280 (EUR)]'],
    ['more words than there were gaps', '[(Name)-250(it)-8000(Price)-300(in)]', 'Name of all goods', '[(Name) -250 (of) -8000 (all) -300 (goods)]'],
    ['a word added beside a column gap alone', '[(Name)-8000(Price)]', 'Name Unit Price', '[(Name) -8000 (Unit Price)]'],
  ])('%s keeps every other gap where it was', async (_n, source, text, wanted) => {
    const doc = await loadContentPdf(`BT /F1 12 Tf 72 700 Td ${source} TJ ET`);
    expect(await replaceTextAt(doc, 0, at(72, 700), text)).toBe(true);
    expect(pageStream(doc)).toContain(wanted);
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBe(text);
  });

  it('joining two words removes the gap', async () => {
    const doc = await loadContentPdf(TEX);
    await replaceTextAt(doc, 0, at(72, 700), 'The resulsare clear');
    expect(await lineOf(doc)).toBe('The resulsare clear');
  });

  it('a space the text already has is not doubled by a justification gap', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td [(one )-250(two)-250( three)]TJ ET');
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBe('one two three');
  });

  it('works on an embedded font with no space glyph (hex codes through its ToUnicode)', async () => {
    const letters = [...'abcdefghijklmnopqrstuvwxyz'];
    const cmap = `begincodespacerange <00> <FF> endcodespacerange\n${letters.length} beginbfchar\n${letters.map((c, i) => `<${(i + 1).toString(16).padStart(2, '0')}> <00${c.charCodeAt(0).toString(16)}>`).join('\n')}\nendbfchar`;
    const hex = (w: string) => `<${[...w].map(c => (letters.indexOf(c) + 1).toString(16).padStart(2, '0')).join('')}>`;
    const doc = await loadContentPdf(`BT /F3 12 Tf 72 700 Td [${hex('the')}-333${hex('resuls')}-333${hex('are')}] TJ ET`, {
      fonts: { F3: { Type: 'Font', Subtype: 'Type1', BaseFont: 'ABCDEF+CMR10', FirstChar: 0, LastChar: 27, Widths: Array(28).fill(500) } },
    });
    const font = doc.context.lookup(doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict).get(PDFName.of('F3'))) as PDFDict;
    font.set(PDFName.of('ToUnicode'), doc.context.register(doc.context.stream(cmap)));
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBe('the resuls are');
    expect(await replaceTextAt(doc, 0, at(72, 700), 'the new results are')).toBe(true); // true, not 'substituted'
    expect(await lineOf(doc)).toBe('the new results are');
  });
});

describe('WinAnsi, MacRoman and Standard bytes of a non-embedded font (trueedit-10)', () => {
  const plain = (Encoding?: string, Subtype = 'Type1', BaseFont = 'Helvetica') => ({ F1: { Type: 'Font', Subtype, BaseFont, ...(Encoding ? { Encoding } : {}) } });

  it('curly quote, dash and euro are shown, kept and written back in place', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (It\\222s the caf\\351 \\226 5\\200) Tj ET');
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBe('It’s the café – 5€');
    expect(await replaceTextAt(doc, 0, at(72, 700), 'It’s a café – “6€”')).toBe(true);
    expect((await shownText(doc)).map(t => t.str)).toEqual(['It’s a café – “6€”']);
    expect(pageStream(doc)).not.toContain('GSEdit'); // in place, no redraw
  });

  it.each([
    ['MacRoman', plain('MacRomanEncoding'), '(caf\\216 noir)', 'café noir', 'café Zoë'],
    ['Standard (no /Encoding)', plain(), "(it's \\252ok\\272)", 'it’s “ok”', 'it’s “fine”'],
    ['a TrueType with no /Encoding, not flagged nonsymbolic', { F1: { ...plain(undefined, 'TrueType', 'Arial').F1, FontDescriptor: { Type: 'FontDescriptor', FontName: 'Arial', Flags: 2 } } }, "(it's caf\\351)", "it's café", "it's cafés"],
  ])('%s', async (_n, fonts, show, text, edited) => {
    const doc = await loadContentPdf(`BT /F1 12 Tf 72 700 Td ${show} Tj ET`, { fonts });
    expect((await shownText(doc))[0].str).toBe(text);
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBe(text);
    expect(await replaceTextAt(doc, 0, at(72, 700), edited)).toBe(true);
    expect((await shownText(doc))[0].str).toBe(edited);
    expect(pageStream(doc)).not.toContain('GSEdit');
  });

  it('a character the encoding lacks still goes to the redraw', async () => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (cafe) Tj ET', { fonts: plain() }); // Standard has no é
    expect(await replaceTextAt(doc, 0, at(72, 700), 'café')).toBe(true);
    expect(pageStream(doc)).toContain('GSEdit');
    expect((await shownText(doc)).map(t => t.str)).toEqual(['café']);
  });
});

describe('/ActualText around edited text (trueedit-11)', () => {
  const span = (props: string, text = 'Jane Secret') => `/Span ${props} BDC BT /F1 12 Tf 72 700 Td (${text}) Tj ET EMC`;
  const KEYS = '/ActualText (Jane Secret) /Alt <4A616E6520536563726574> /E (Jane Secret)';
  const everyByte = async (doc: PDFDocument) => {
    // The page as an export carries it: only what the page still reaches.
    const out = await PDFDocument.create({ updateMetadata: false });
    const [p] = await out.copyPages(doc, [0]);
    out.addPage(p);
    return Buffer.from(await out.save({ useObjectStreams: false })).toString('latin1') + pageStream(out);
  };

  it.each([
    ['deleted', async (d: PDFDocument) => deleteTextAt(d, 0, at(72, 700))],
    ['replaced in place', async (d: PDFDocument) => replaceTextAt(d, 0, at(72, 700), 'Redacted')],
    ['redrawn', async (d: PDFDocument) => replaceTextAt(d, 0, at(72, 700), 'Redacted', 5, REDRAW)],
  ])('goes with the text when it is %s', async (_n, edit) => {
    const doc = await loadContentPdf(span(`<</MCID 3 ${KEYS} /Lang (en)>>`));
    expect(await edit(doc)).toBe(true);
    const s = await everyByte(doc);
    expect(s).not.toMatch(/Jane Secret|4A616E6520536563726574/);
    expect(pageStream(doc)).toMatch(/\/Span <<\s*\/MCID 3 \/Lang \(en\)\s*>> BDC/); // the rest of the list stays
  });

  it('is dropped from an enclosing span and from a named property list, and only there', async () => {
    const doc = await loadContentPdf(
      `/Span <</ActualText (Bob Public)>> BDC BT /F1 12 Tf 72 500 Td (Bob Public) Tj ET EMC ` +
      `/P /MC0 BDC ${span('<</ActualText (Jane Secret)>>')} EMC`,
      { resources: { Properties: { MC0: { MCID: 1, ActualText: PDFString.of('Jane Secret') } } } });
    expect(await deleteTextAt(doc, 0, at(72, 700))).toBe(true);
    const s = await everyByte(doc);
    expect(s).not.toContain('Jane Secret');
    expect(s).not.toMatch(/\/MC0\s*<<[^>]*ActualText/);
    expect(s).toContain('/ActualText (Bob Public)');
  });

  it('is dropped around the form that holds the text', async () => {
    const doc = await loadContentPdf('/Span <</ActualText (Jane Secret)>> BDC q /Fm0 Do Q EMC', { form: { content: span('<</ActualText (Jane Secret)>>') } });
    expect(await deleteTextAt(doc, 0, at(72, 700))).toBe(true);
    expect(await everyByte(doc)).not.toContain('Jane Secret');
  });

  /** Tag marked content 3 and 4 of the page (or of its form) with a P each, both in one Sect. Every element repeats a text. */
  const tagged = (doc: PDFDocument, form = false, nested = false) => {
    const ctx = doc.context;
    const [root, sect, p3, p4] = [ctx.nextRef(), ctx.nextRef(), ctx.nextRef(), ctx.nextRef()];
    const texts = (t: string) => ({ ActualText: PDFString.of(t), Alt: PDFString.of(t), E: PDFString.of(t), Lang: PDFString.of('en') });
    ctx.assign(sect, ctx.obj({ Type: 'StructElem', S: 'Sect', P: root, K: [p3, p4], ...texts('Jane Secret and Bob Public') }));
    ctx.assign(p3, ctx.obj({ Type: 'StructElem', S: 'P', P: sect, K: 3, ...texts('Jane Secret') }));
    ctx.assign(p4, ctx.obj({ Type: 'StructElem', S: 'P', P: sect, K: 4, ...texts('Bob Public') }));
    const entry = [7, ctx.register(ctx.obj([null, null, null, p3, p4]))];
    const ParentTree = nested ? { Kids: [{ Limits: [0, 2], Nums: [0, [sect]] }, { Limits: [5, 9], Nums: entry }] } : { Nums: entry };
    ctx.assign(root, ctx.obj({ Type: 'StructTreeRoot', K: [sect], ParentTree } as never));
    doc.catalog.set(PDFName.of('StructTreeRoot'), root);
    const page = doc.getPage(0).node;
    const holder = form ? page.Resources()?.lookup(PDFName.of('XObject'), PDFDict).lookup(PDFName.of('Fm0')) as PDFRawStream : undefined;
    (holder?.dict ?? page).set(PDFName.of('StructParents'), ctx.obj(7));
    return () => [sect, p3, p4].map(r => ctx.lookup(r, PDFDict).keys().map(k => k.asString()).filter(k => ['/ActualText', '/Alt', '/E', '/Lang'].includes(k)).join(' '));
  };
  const TAGGED = '/P <</MCID 3>> BDC BT /F1 12 Tf 72 700 Td (Jane Secret) Tj ET EMC /P <</MCID 4>> BDC BT /F1 12 Tf 72 600 Td (Bob Public) Tj ET EMC';
  const ALL = '/ActualText /Alt /E /Lang';

  it.each([
    ['deleted', async (d: PDFDocument) => deleteTextAt(d, 0, at(72, 700))],
    ['replaced', async (d: PDFDocument) => replaceTextAt(d, 0, at(72, 700), 'Redacted')],
  ])('is dropped from the structure elements that hold the text, when it is %s', async (_n, edit) => {
    for (const nested of [false, true]) {
      const doc = await loadContentPdf(TAGGED);
      const kept = tagged(doc, false, nested);
      expect(await edit(doc)).toBe(true);
      expect(kept()).toEqual(['/Lang', '/Lang', ALL]);
    }
  });

  it('and from those of a form, and of a named property list', async () => {
    const inForm = await loadContentPdf('q /Fm0 Do Q', { form: { content: TAGGED } });
    const kept = tagged(inForm, true);
    expect(await deleteTextAt(inForm, 0, at(72, 700))).toBe(true);
    expect(kept()).toEqual(['/Lang', '/Lang', ALL]);
    const around = await loadContentPdf('/P <</MCID 3>> BDC q /Fm0 Do Q EMC', { form: { content: span('<</Lang (en)>>') } });
    const keptAround = tagged(around);
    expect(await deleteTextAt(around, 0, at(72, 700))).toBe(true);
    expect(keptAround()).toEqual(['/Lang', '/Lang', ALL]);
    const named = await loadContentPdf(TAGGED.replace('<</MCID 3>>', '/MC0'), { resources: { Properties: { MC0: { MCID: 3 } } } });
    const keptNamed = tagged(named);
    expect(await deleteTextAt(named, 0, at(72, 700))).toBe(true);
    expect(keptNamed()).toEqual(['/Lang', '/Lang', ALL]);
  });

  it('control: a structure tree that loops or is broken does not stop an edit, and a size change leaves it alone', async () => {
    const doc = await loadContentPdf(TAGGED);
    const kept = tagged(doc);
    await changeSizeAt(doc, 0, at(72, 700), 20);
    expect(kept()).toEqual([ALL, ALL, ALL]);
    const root = doc.catalog.lookup(PDFName.of('StructTreeRoot'), PDFDict);
    const [sect] = root.lookup(PDFName.of('K'), PDFArray).asArray();
    doc.context.lookup(sect, PDFDict).set(PDFName.of('P'), sect);
    expect(await deleteTextAt(doc, 0, at(72, 700))).toBe(true);
    expect(kept()).toEqual(['/Lang', '/Lang', ALL]);
    root.set(PDFName.of('ParentTree'), PDFString.of('broken'));
    expect(await deleteTextAt(doc, 0, at(72, 600))).toBe(true);
  });

  it('control: a size or colour change keeps it, and a stream without one is spliced as before', async () => {
    const doc = await loadContentPdf(span('<</ActualText (Jane Secret)>>'));
    await changeSizeAt(doc, 0, at(72, 700), 20);
    expect(pageStream(doc)).toContain('/ActualText (Jane Secret)');
    const src = '/P  <</MCID 0>>  BDC BT /F1 12 Tf 72 700 Td (Hello) Tj ET EMC';
    const plain = await loadContentPdf(src);
    await deleteTextAt(plain, 0, at(72, 700));
    expect(pageStream(plain).trim()).toBe(src.replace('(Hello)', '()'));
  });
});

describe('the size of a run whose matrix scales it (trueedit-12)', () => {
  const SCALED = 'BT /F1 1 Tf 12 0 0 12 72 700 Tm (Hello) Tj ET';
  const FLIPPED = '.24 0 0 -.24 0 792 cm BT /F1 50 Tf 1 0 0 -1 300 383.33 Tm (Hello) Tj ET';
  it.each([['a scaled Tm', SCALED], ['a scaled page', FLIPPED]])('is the size asked for: %s', async (_n, src) => {
    for (const edit of [
      async (d: PDFDocument) => changeSizeAt(d, 0, at(72, 700), 14),
      async (d: PDFDocument) => replaceTextAt(d, 0, at(72, 700), 'Hello', 5, { fontSize: 14, bold: true }),
    ]) {
      const doc = await loadContentPdf(src);
      expect((await shownText(doc))[0].size).toBe(12);
      expect(await edit(doc)).toBe(true);
      expect(await shownText(doc)).toMatchObject([{ str: 'Hello', x: 72, y: 700, size: 14 }]);
    }
  });

  it('a negative size under a flipped matrix keeps the text upright', async () => {
    const doc = await loadContentPdf('BT /F1 -12 Tf -1 0 0 -1 72 700 Tm (Hello) Tj ET');
    await changeSizeAt(doc, 0, at(72, 700), 14);
    expect(pageStream(doc)).toContain('/F1 -14 Tf (Hello) Tj');
  });

  it('counts the matrix that places a form', async () => {
    for (const style of [undefined, { fontSize: 14, bold: true }]) {
      const doc = await loadContentPdf('q 2 0 0 2 0 0 cm /Fm0 Do Q', { form: { content: 'BT /F1 6 Tf 36 350 Td (Hello) Tj ET' } });
      expect(style ? await replaceTextAt(doc, 0, at(72, 700), 'Hello', 5, style) : await changeSizeAt(doc, 0, at(72, 700), 14)).toBe(true);
      expect(await shownText(doc)).toMatchObject([{ str: 'Hello', size: 14 }]);
    }
  });
});

describe('restyling one run of a block that shares its font and colour (trueedit-13)', () => {
  const BLOCK = 'BT 0 0 1 rg /F1 12 Tf 14 TL 72 700 Td (Line one) Tj T* (Line two) Tj T* (Line three) Tj ET';
  const fills = (doc: PDFDocument) => locateTextOps(groupOps(tokenizeContentStream(pageStream(doc)))).map(t => t.fillColor ?? 'none');

  it('a size change touches that run only', async () => {
    const doc = await loadContentPdf(BLOCK);
    expect(await changeSizeAt(doc, 0, at(72, 686), 24)).toBe(true);
    expect((await shownText(doc)).map(t => [t.str, t.size])).toEqual([['Line one', 12], ['Line two', 24], ['Line three', 12]]);
  });

  it('a colour change touches that run only', async () => {
    const doc = await loadContentPdf(BLOCK);
    expect(await changeColorAt(doc, 0, at(72, 686), { r: 1, g: 0, b: 0 })).toBe(true);
    expect(fills(doc)).toEqual(['0 0 1 rg', '1 0 0 rg', '0 0 1 rg']);
  });

  it('a text drawn twice is resized as a whole, and its shadow keeps its colour', async () => {
    const twice = (shadow: string) => `BT ${shadow} g /F1 12 Tf 72.3 700 Td (Hello) Tj ET BT 0 g /F1 12 Tf 72 700 Td (Hello) Tj ET`;
    const sized = await loadContentPdf(twice('0.7'));
    await changeSizeAt(sized, 0, at(72, 700), 24);
    expect((await shownText(sized)).map(t => t.size)).toEqual([24, 24]);
    const coloured = await loadContentPdf(twice('0.7'));
    await changeColorAt(coloured, 0, at(72, 700), { r: 1, g: 0, b: 0 });
    expect(fills(coloured)).toEqual(['0.7 g', '1 0 0 rg']);
    const bold = await loadContentPdf(twice('0')); // the second pass of a fake bold is the same text in the same colour
    await changeColorAt(bold, 0, at(72, 700), { r: 1, g: 0, b: 0 });
    expect(fills(bold)).toEqual(['1 0 0 rg', '1 0 0 rg']);
  });

  it('a colour change does not recolour a closed box, and the black after it stays black', async () => {
    const doc = await loadContentPdf('q 1 1 0 rg 60 690 300 30 re f Q BT /F1 12 Tf 72 700 Td (Hello) Tj ET 10 10 5 5 re f');
    expect(await changeColorAt(doc, 0, at(72, 700), { r: 1, g: 0, b: 0 })).toBe(true);
    const s = pageStream(doc);
    expect(s).toContain('q 1 1 0 rg 60 690 300 30 re f Q');
    expect(s).toMatch(/1 0 0 rg\s+\(Hello\) Tj\s+0 g/);
  });

  it('puts back a colour set through a colour space', async () => {
    const doc = await loadContentPdf('/DeviceCMYK cs 0 1 0 0 scn BT /F1 12 Tf 72 700 Td (Hello) Tj 0 -14 Td (World) Tj ET');
    await changeColorAt(doc, 0, at(72, 700), { r: 1, g: 0, b: 0 });
    expect(pageStream(doc)).toMatch(/1 0 0 rg\s+\(Hello\) Tj\s+\/DeviceCMYK cs 0 1 0 0 scn/);
  });

  it('a form that sets no colour refuses: what to put back is the page’s to say', async () => {
    const doc = await loadContentPdf('1 0 0 rg q /Fm0 Do Q', { form: { content: 'BT /F1 12 Tf 72 700 Td (Hello) Tj ET' } });
    expect(await changeColorAt(doc, 0, at(72, 700), { r: 0, g: 0, b: 1 })).toBe(false);
  });
});

describe('state set inside a closed q … Q (trueedit-14)', () => {
  it('a redraw of black text after a grey box is black', async () => {
    const doc = await loadContentPdf('q 0.9 g 60 690 300 30 re f Q BT /F1 12 Tf 72 700 Td (Hello world) Tj ET');
    expect(findTextOpAt(doc, 0, at(72, 700))?.fillColor).toBeUndefined();
    await replaceTextAt(doc, 0, at(72, 700), 'Hello there', 5, REDRAW);
    expect(pageStream(doc)).toMatch(/q\n0 0 0 rg\nBT/);
  });

  it('a redraw of opaque text after a transparent watermark is opaque', async () => {
    const doc = await loadContentPdf('q /GS0 gs 2 Tr 3 Tc BT /F1 40 Tf 100 300 Td (DRAFT) Tj ET Q BT /F1 12 Tf 72 700 Td (Hello) Tj ET', { resources: { ExtGState: { GS0: { ca: 0.2 } } } });
    await replaceTextAt(doc, 0, at(72, 700), 'Howdy', 5, REDRAW);
    const tail = pageStream(doc).split('() Tj')[1];
    expect(tail).not.toMatch(/ gs| Tr| Tc/);
  });

  it('the font set before a q is the font after its Q', () => {
    const t = locateTextOps(groupOps(tokenizeContentStream('/F1 12 Tf q /F2 20 Tf BT (a) Tj ET Q BT (b) Tj ET')));
    expect(t.map(o => [o.fontKey, o.fontSize])).toEqual([['/F2', 20], ['/F1', 12]]);
  });
});

describe('the standard Symbol and ZapfDingbats fonts (trueedit-18)', () => {
  it.each(['Symbol', 'SymbolMT', 'ZapfDingbats', 'Wingdings'])('%s: letters are redrawn, not written as its glyphs', async (BaseFont) => {
    const doc = await loadContentPdf('BT /F1 12 Tf 72 700 Td (\\267) Tj ET', { fonts: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont } } });
    expect(isByteSwapUnsafeFont(doc, 0, '/F1')).toBe(true);
    expect(getEditableTextAt(doc, 0, at(72, 700))).toBeNull();
    expect(await replaceTextAt(doc, 0, at(72, 700), 'Note')).toBe('substituted');
    expect((await shownText(doc)).map(t => t.str)).toEqual(['Note']);
  });
});
