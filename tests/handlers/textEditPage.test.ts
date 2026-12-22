/**
 * Which text a click opens, and where the fallback box lands — on real pages, read by pdf.js and edited by the real
 * engine (`textEditHandler.test.ts` mocks both).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { openTextEdit } from './_textEditHarness';
import { makeContentPdf, shownText, type ContentPdfOptions } from '../utils/_contentPdfFixture';

let page: Awaited<ReturnType<typeof openTextEdit>> | undefined;
const open = async (content: string, o?: ContentPdfOptions, rotation = 0) => {
  page = await openTextEdit(await makeContentPdf(content, o), rotation);
  return page;
};
const press = (el: HTMLElement | null, key: string) => el?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

afterEach(async () => {
  localStorage.clear();
  await page?.close();
  page = undefined;
});

describe('the text a click opens (trueedit-4, trueedit-5)', () => {
  const TWO_LINES = 'BT /F1 12 Tf 72 712 Td (EDIT-A done) Tj 0 -12 Td (Second paragraph of page 0, a long line that runs on and on to the right) Tj ET';

  it.each([[82, 704], [82, 701], [140, 703], [300, 701]])('a click on a long line opens it, not the short one above (%i, %i)', async (x, y) => {
    const p = await open(TWO_LINES);
    expect((await p.click(x, 792 - y))?.value).toMatch(/^Second paragraph/);
  });

  it.each([[82, 715], [100, 713]])('control: a click on the short line opens the short line (%i, %i)', async (x, y) => {
    const p = await open(TWO_LINES);
    expect((await p.click(x, 792 - y))?.value).toBe('EDIT-A done');
  });

  // pdf.js joins both shows into one item: the second has no item of its own.
  const JOINED = 'BT /F1 12 Tf 72 700 Td (Invoice ) Tj 1 0 0 rg (total due) Tj ET';

  it('a click on the second show of a line opens and edits that one', async () => {
    const p = await open(JOINED);
    const input = await p.click(150, 792 - 703);
    expect(input?.value).toBe('total due');
    if (input) input.value = 'total paid';
    press(input, 'Enter');
    expect((await shownText(await p.edited())).map(t => t.str).join('')).toBe('Invoice total paid');
  });

  it('a click between two shows of a line opens one of them', async () => {
    const p = await open('BT /F1 12 Tf 72 700 Td (Invoice) Tj 42 0 Td (total due) Tj ET');
    expect((await p.click(112, 792 - 703))?.value).toMatch(/^(Invoice|total due)$/);
  });

  it('a click on the first show opens that one', async () => {
    const p = await open(JOINED);
    expect((await p.click(80, 792 - 703))?.value).toBe('Invoice ');
  });

  it('text whose own op cannot be placed gets the overlay, never its neighbour', async () => {
    // "lost" follows a run of unknown length; "near" is an ordinary run 25 pt away.
    const fonts = { F3: { Type: 'Font', Subtype: 'Type1', BaseFont: 'ABCDEF+Mystery', FontDescriptor: { Type: 'FontDescriptor', FontName: 'ABCDEF+Mystery', Flags: 32 } } };
    const LINE = 'BT /F3 12 Tf 72 700 Td (abcdefgh) Tj /F1 12 Tf (lost) Tj ET';
    const lost = (await shownText(await makeContentPdf(LINE, { fonts }))).find(t => t.str === 'lost');
    if (!lost) throw new Error('fixture');
    const p = await open(`${LINE} BT /F1 12 Tf ${lost.x} 675 Td (near) Tj ET`, { fonts });
    expect(await p.click(lost.x + 5, 792 - 703)).toBeNull();
    expect(p.elements.map(e => (e as { text?: string }).text)).toContain('lost');
  });
});

describe('a font whose /Widths leave codes out (trueedit-5, trueedit-6)', () => {
  // The space is outside /Widths: the 600 of /MissingWidth is its width, and the run after it starts 30 pt later for it.
  const fonts = { F3: {
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial', Encoding: 'WinAnsiEncoding', FirstChar: 33, LastChar: 122, Widths: Array(90).fill(500),
    FontDescriptor: { Type: 'FontDescriptor', FontName: 'Arial', Flags: 32, MissingWidth: 600 },
  } };
  const LINE = 'BT /F3 12 Tf 72 700 Td (a b c d e f) Tj /F1 12 Tf (next) Tj /F2 12 Tf (third one) Tj ET';

  it.each([2, 11, 20])('a click %i pt into a run after it opens that run', async (into) => {
    const next = (await shownText(await makeContentPdf(LINE, { fonts }))).find(t => t.str === 'next');
    const p = await open(LINE, { fonts });
    expect((await p.click((next?.x ?? 0) + into, 792 - 703))?.value).toBe('next');
  });
});

describe('text no reader can name (trueedit-5)', () => {
  // A subset font without a ToUnicode or an /Encoding, one show that pdf.js reads as two words.
  const fonts = { F3: {
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+Mystery', FirstChar: 97, LastChar: 122, Widths: Array(26).fill(500),
    FontDescriptor: { Type: 'FontDescriptor', FontName: 'ABCDEF+Mystery', Flags: 4 },
  } };

  it.each([[80, 'the first'], [140, 'the second']])('a click at %i, on %s word of a show that holds more, gets the overlay', async (x) => {
    const p = await open('BT /F3 12 Tf 72 700 Td [(abc)-4000(def)] TJ ET', { fonts });
    expect(await p.click(x, 792 - 703)).toBeNull();
    expect(await p.overlay()).toHaveLength(2);
    expect(p.unchanged()).toBe(true);
  });

  it('control: a show that is that word alone opens with it', async () => {
    const p = await open('BT /F3 12 Tf 72 700 Td (abc) Tj ET', { fonts });
    expect((await p.click(80, 792 - 703))?.value).toBe('abc');
  });
});

describe('where the fallback box and the inline editor land (trueedit-7)', () => {
  // The text runs from (150, 700), 12 pt high; `Heading` is about 45 pt long.
  const TEXT = 'BT /F1 12 Tf 150 700 Td (Heading) Tj ET';
  // The point of the page that displays the middle of the word, and how its baseline is turned.
  const CASES: [string, ContentPdfOptions, number, { x: number; y: number }, number][] = [
    ['an ordinary page', {}, 0, { x: 172, y: 86 }, 0],
    ['a cropped page', { cropBox: [100, 200, 512, 792] }, 0, { x: 72, y: 86 }, 0],
    ['a media box off the origin', { mediaBox: [50, 60, 662, 852] }, 0, { x: 122, y: 146 }, 0],
    ['a page turned 90', { rotate: 90 }, 0, { x: 706, y: 172 }, 90],
    ['a page turned 180', { rotate: 180 }, 0, { x: 440, y: 706 }, 180],
    ['a page turned 270', { rotate: 270 }, 0, { x: 86, y: 440 }, 270],
    ['a page the user turned', {}, 90, { x: 706, y: 172 }, 90],
  ];
  type Box = { x: number; y: number; width: number; height: number; rotation?: number };
  /** How far a displayed point is from the middle of a box, along and across it. */
  const fromMiddle = (e: Box, at: { x: number; y: number }) => {
    const a = (e.rotation ?? 0) * (Math.PI / 180);
    const [dx, dy] = [at.x - e.x - e.width / 2, at.y - e.y - e.height / 2];
    return { along: Math.abs(dx * Math.cos(a) + dy * Math.sin(a)), across: Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) };
  };
  const expectOver = (e: Box, middle: { x: number; y: number }, rotation: number) => {
    expect((((e.rotation ?? 0) % 360) + 360) % 360).toBeCloseTo(rotation, 5);
    expect(e.width).toBeLessThan(60);
    expect(e.height).toBeLessThan(20);
    const off = fromMiddle(e, middle);
    expect(off.along).toBeLessThan(5);
    expect(off.across).toBeLessThan(5);
  };

  it.each(CASES)('covers the word on %s', async (_n, o, user, middle, rotation) => {
    localStorage.setItem('pdfturbo.feature.trueEdit', 'off');
    const p = await open(TEXT, o, user);
    await p.click(middle.x, middle.y);
    const elements = await p.overlay();
    expect(elements).toHaveLength(2);
    for (const e of elements) expectOver(e, middle, rotation);
  });

  it.each(CASES)('and when the typed text cannot be drawn in place, on %s', async (_n, o, user, middle, rotation) => {
    const p = await open(TEXT, o, user);
    const input = await p.click(middle.x, middle.y);
    if (!input) throw new Error('no editor');
    input.value = 'Заголовок';
    press(input, 'Enter');
    const elements = await p.overlay();
    expect((elements[1] as unknown as { text: string }).text).toBe('Заголовок');
    for (const e of elements) expectOver(e, middle, rotation);
  });

  // Arabic goes to the overlay at once, by a path of its own.
  const ARABIC: ContentPdfOptions = { fonts: { F1: {
    Type: 'Font', Subtype: 'Type1', BaseFont: 'ABCDEF+Naskh', FirstChar: 97, LastChar: 101, Widths: Array(5).fill(750),
    Encoding: { Type: 'Encoding', Differences: [97, 'uni0645', 'uni0631', 'uni062D', 'uni0628', 'uni0627'] },
    FontDescriptor: { Type: 'FontDescriptor', FontName: 'ABCDEF+Naskh', Flags: 32 },
  } } };
  it.each(CASES)('covers an Arabic word on %s', async (_n, o, user, middle, rotation) => {
    const p = await open('BT /F1 12 Tf 150 700 Td (abcde) Tj ET', { ...o, ...ARABIC }, user);
    expect(await p.click(middle.x, middle.y)).toBeNull();
    const elements = await p.overlay();
    expect((elements[1] as unknown as { text: string }).text).toMatch(/^[\u0600-\u06ff]{5}$/);
    for (const e of elements) expectOver(e, middle, rotation);
  });

  it('puts the inline editor over the word on a cropped page', async () => {
    const p = await open(TEXT, { cropBox: [100, 200, 512, 792] });
    const input = await p.click(72, 86);
    expect(parseFloat(input?.style.left ?? '')).toBeCloseTo(50, 0);
    expect(parseFloat(input?.style.top ?? '')).toBeCloseTo(792 - 700 - 12 - 4, 0);
  });
});

describe('the toolbar after an edit (trueedit-8)', () => {
  it.each(['Escape', 'Enter'])('gets back the colour that was picked for new drawings (%s)', async (key) => {
    const p = await open('BT /F1 12 Tf 72 700 Td (Hello) Tj ET');
    p.ui.colorInput.value = '#0000ff';
    const input = await p.click(80, 792 - 703);
    expect(p.ui.colorInput.value).toBe('#000000');
    press(input, key);
    expect(p.editor()).toBeNull();
    expect(p.ui.colorInput.value).toBe('#0000ff');
    expect(p.unchanged()).toBe(true);
  });
});
