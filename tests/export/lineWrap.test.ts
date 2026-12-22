/** Long lines of a text box (export-4): where they are cut, and where each row is drawn. */
import { describe, it, expect } from 'vitest';
import { wrapLine } from '../../src/export/lineWrap';
import { layoutTextLines, type LatinLaidLine } from '../../src/export/textLayout';
import { TextElement, type TextOptions } from '../../src/elements/textElement';

/** Every character one unit wide. */
const len = (s: string) => s.length;
const mono = { widthOfTextAtSize: (s: string, size: number) => s.length * size };

const lay = (text: string, o: TextOptions, advanced = false, arabic?: (s: string) => number) => {
  const te = Object.assign(new TextElement(100, 0, 'p1', { fontSize: 1, height: 1, ...o }), { text });
  return layoutTextLines(te, mono, advanced, arabic);
};
const latin = (text: string, o: TextOptions, advanced = false) => lay(text, o, advanced) as LatinLaidLine[];
const rows = (text: string, o: TextOptions, advanced = false) => latin(text, o, advanced).map(l => [l.index, l.line, l.off]);

describe('wrapLine', () => {
  it('a line that fits is the same string, trailing spaces and all', () => {
    expect(wrapLine('abc def  ', 7, len)).toEqual(['abc def  ']);
  });
  it('cuts after a space, which hangs past the edge', () => {
    expect(wrapLine('abc def   ghi', 7, len)).toEqual(['abc def', 'ghi']);
  });
  it('cuts after a hyphen inside a word, not before a number or after a leading one', () => {
    expect(wrapLine('well-known', 6, len)).toEqual(['well-', 'known']);
    expect(wrapLine('x -10 -a', 3, len)).toEqual(['x', '-10', '-a']);
  });
  it('a word too long for a row starts on its own row and is cut anywhere', () => {
    expect(wrapLine('ab cdefghij k', 4, len)).toEqual(['ab', 'cdef', 'ghij', 'k']);
  });
  it('never inside a character or before its accent, and always moves on', () => {
    expect(wrapLine('e\u0301e\u0301\u{1F600}', 0.5, len)).toEqual(['e\u0301', 'e\u0301', '\u{1F600}']);
  });
  it('a no-break space does not break', () => {
    expect(wrapLine('ab c\u00a0d', 4, len)).toEqual(['ab', 'c\u00a0d']);
  });
  it('no width: the line is left alone', () => {
    expect(wrapLine('abc def', 0, len)).toEqual(['abc def']);
  });
  it('loses no text', () => {
    const t = 'The quick brown fox — jumps over well-known lazy-dogs, 12-34 times!';
    for (let w = 1; w < 40; w++) expect(wrapLine(t, w, len).join('').replace(/ /g, '')).toBe(t.replace(/ /g, ''));
  });
});

describe('layoutTextLines — long lines', () => {
  it('each row takes the place of a line, and the lines after it move down', () => {
    expect(rows('abc def\n\ngh', { width: 4 })).toEqual([[0, 'abc', 0], [1, 'def', 0], [3, 'gh', 0]]);
  });
  it('a one-line box never wraps', () => {
    expect(rows('abc def', { width: 4, multiline: false })).toEqual([[0, 'abc def', 0]]);
  });
  it('every row is aligned in the box', () => {
    expect(rows('abc de', { width: 4, align: 'right' })).toEqual([[0, 'abc', 1], [1, 'de', 2]]);
    expect(rows('abc de', { width: 4, align: 'center' })).toEqual([[0, 'abc', 0.5], [1, 'de', 1]]);
  });
  it('a list: the marker once, the rows under the text, the room the editor leaves', () => {
    // 10 wide less the bullet's 1.4: "abcd efg" (8) fits, "abcd efgh" (9) does not though it would beside "• ".
    expect(rows('abcd efg\nabcd efgh', { width: 10, list: 'bullet' }))
      .toEqual([[0, '• abcd efg', 0], [1, '• abcd', 0], [2, 'efgh', 2]]);
    expect(rows('ab cd\n\nef', { width: 5, list: 'ordered' })).toEqual([[0, '1. ab', 0], [1, 'cd', 3], [3, '2. ef', 0]]);
  });
  it('justify stretches the rows the width ended, not the end of a paragraph', () => {
    const l = latin('a b cd\ne f', { width: 5, align: 'justify' }, true);
    expect(l.map(r => [r.line, r.wordSpacing])).toEqual([['a b', 2], ['cd', 0], ['e f', 0]]);
  });
  it('a stretched list row keeps its marker beside the text', () => {
    const [first] = latin('a b cd', { width: 6, align: 'justify', list: 'bullet' }, true);
    expect([first.line, first.wordSpacing]).toEqual(['•\u00a0a b', 1]);
  });
  it('letter spacing, width scaling and small raised text count', () => {
    expect(rows('ab cd', { width: 5, charSpacing: 1 }, true).map(r => r[1])).toEqual(['ab', 'cd']);
    expect(rows('ab cd', { width: 5, horizontalScale: 120 }, true).map(r => r[1])).toEqual(['ab', 'cd']);
    expect(rows('ab cd', { width: 3.3, baselineShift: 'super' }, true).map(r => r[1])).toEqual(['ab cd']);
  });
});

describe('layoutTextLines — long Arabic lines', () => {
  it('are cut by the measure of the Arabic drawing, and stay Arabic rows though a row holds none', () => {
    const l = lay('نص abc', { width: 3 }, false, len);
    expect(l.map(r => [r.index, r.line, r.arabic])).toEqual([[0, 'نص', true], [1, '\u200fabc', true]]);
  });
  it('a list keeps the marker\'s room on the side it is on', () => {
    expect(lay('نص نص', { width: 4, list: 'bullet' }, false, len))
      .toMatchObject([{ line: '• نص', left: 0, right: 0 }, { line: 'نص', left: 0, right: 2 }]);
    expect(lay('ab نص', { width: 4, list: 'bullet' }, false, len))
      .toMatchObject([{ line: '• ab', left: 0, right: 0 }, { line: '\u200eنص', left: 2, right: 0 }]);
  });
  it('without a measure the line is one row', () => {
    expect(lay('نص نص', { width: 2 })).toMatchObject([{ line: 'نص نص' }]);
  });
});
