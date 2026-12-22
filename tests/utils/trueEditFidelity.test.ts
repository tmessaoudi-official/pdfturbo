/**
 * What the reader sees after a true edit, on the stream shapes real producers write: Chrome's page-wide `cm`, a line
 * drawn as several shows, words spaced by TJ numbers (LaTeX), one `Tf` for a whole paragraph, WinAnsi punctuation,
 * /ActualText. Every position and string comes from pdf.js (`shownText`), never from the engine under test.
 */
import { describe, it, expect } from 'vitest';
import {
  replaceTextAt, deleteTextAt, addDecorationAt, getEditableTextAt, findTextOpAt, locateTextOps, groupOps, tokenizeContentStream,
} from '../../src/utils/contentStreamEditor';
import { loadContentPdf, shownText, pageStream } from './_contentPdfFixture';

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
