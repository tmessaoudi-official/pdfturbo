/**
 * What the reader sees after a true edit, on the stream shapes real producers write: Chrome's page-wide `cm`, a line
 * drawn as several shows, words spaced by TJ numbers (LaTeX), one `Tf` for a whole paragraph, WinAnsi punctuation,
 * /ActualText. Every position and string comes from pdf.js (`shownText`), never from the engine under test.
 */
import { describe, it, expect } from 'vitest';
import { replaceTextAt, addDecorationAt, findTextOpAt, locateTextOps, groupOps, tokenizeContentStream } from '../../src/utils/contentStreamEditor';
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
