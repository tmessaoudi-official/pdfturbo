/**
 * A tightly leaded list in an untagged PDF: its items sit at an ordinary wrap distance from each other, so line grouping
 * alone joined "1. First", "2. Second" and "3. Third" into one paragraph. An item starts a new paragraph when it
 * continues a list; a wrapped line of prose that merely begins with a number or a dash does not.
 */
import { describe, it, expect } from 'vitest';
import {
  assignHeadings, reconstructPage, structTreeToFlow, buildMarkedContentMap,
  type FlowDoc, type FlowParagraph, type FontInfoMap, type RawTextItem, type StructTreeNodeLike,
} from '../../src/utils/flowDoc';
import { flowDocToMarkdown, flowDocToText } from '../../src/utils/flowDocWriters';

const FONTS: FontInfoMap = { f1: { name: 'Times-Roman', family: 'serif' } } as unknown as FontInfoMap;
const PAGE_W = 612, SIZE = 12, CHAR = SIZE * 0.45;
const at = (str: string, x: number, y: number, dir = 'ltr'): RawTextItem => ({
  str, dir, transform: [SIZE, 0, 0, SIZE, x, y], width: str.length * CHAR, height: SIZE, fontName: 'f1', hasEOL: false,
});
/** Lines at 1.2 leading, the tight case. A line is its text, or [text, indent]. */
const lines = (...ls: Array<string | [string, number]>): RawTextItem[] =>
  ls.map((l, i) => (typeof l === 'string' ? at(l, 72, 700 - i * 14.4) : at(l[0], 72 + l[1], 700 - i * 14.4)));
const page = (items: RawTextItem[]) => reconstructPage(items, FONTS, PAGE_W, 792);
const shown = (p: FlowParagraph) => `${p.listType === 'bullet' ? '* ' : p.listMarker ? `${p.listMarker} ` : ''}${p.runs.map(r => r.text).join('').trim()}`;
const paras = (...ls: Array<string | [string, number]>) => page(lines(...ls)).paragraphs.map(shown);
/** A line of prose filling the 87-character measure these pages use, ending in `end`. */
const full = (end: string, start = 'The') => {
  const words = 'committee reviewed every report it had been sent and agreed that the work was done well before that date'.split(' ');
  let s = start;
  for (const w of words) { if (s.length + 1 + w.length + 1 + end.length > 87) break; s += ` ${w}`; }
  return `${s} ${end}`.padEnd(87, '.');
};

describe('items of a tightly leaded list are separate paragraphs', () => {
  it('numbered, in the model, Markdown and plain text', () => {
    const doc: FlowDoc = { pages: [page(lines('1. First', '2. Second', '3. Third'))] };
    assignHeadings(doc);
    expect(doc.pages[0].paragraphs.map(p => p.listOrdinal)).toEqual([1, 2, 3]);
    expect(flowDocToMarkdown(doc).match(/^.*\w.*$/gm)).toEqual(['1. First', '2. Second', '3. Third']);
    expect(flowDocToText(doc).match(/^.*\w.*$/gm)).toEqual(['1. First', '2. Second', '3. Third']);
  });

  it.each([['•'], ['-'], ['▪']])('bulleted with %s', g => {
    expect(paras(`${g} Milk`, `${g} Eggs`, `${g} Bread`)).toEqual(['* Milk', '* Eggs', '* Bread']);
  });

  it.each([
    ['1)', '2)', '3)'], ['(1)', '(2)', '(3)'], ['a)', 'b)', 'c)'], ['(A)', '(B)', '(C)'], ['ii)', 'iii)', 'iv)'],
    ['i)', 'ii)', 'iii)'], ['(iv)', '(v)', '(vi)'], ['8.', '9.', '10.'],
  ])('markers %s %s %s', (a, b, c) => {
    expect(paras(`${a} one`, `${b} two`, `${c} three`)).toEqual([`${a} one`, `${b} two`, `${c} three`]);
  });

  it('a marker drawn as its own text item', () => {
    const items = [1, 2, 3].flatMap(n => [at(`${n}.`, 72, 700 - n * 14.4), at(`Item ${n}`, 90, 700 - n * 14.4)]);
    expect(page(items).paragraphs.map(shown)).toEqual(['1. Item 1', '2. Item 2', '3. Item 3']);
  });

  it('a marker drawn in two touching pieces, the way Chrome prints one on an Arabic page', () => {
    const items = [1, 2, 3].flatMap((n, i) => {
      const y = 700 - i * 14.4, text = `العنصر ${'الطويل '.repeat(n)}`.trim();
      return [at(`${n}`, 500 + CHAR, y), at('.', 500, y), at(text, 497 - text.length * CHAR, y, 'rtl')];
    });
    expect(page(items).paragraphs.map(p => p.listMarker)).toEqual(['1.', '2.', '3.']);
  });

  it('numbers aligned on their right edge: 9. and 10. start at different x', () => {
    const items = [[8, 78], [9, 78], [10, 71]].flatMap(([n, x], i) => [at(`${n}.`, x, 700 - i * 14.4), at(`Item ${n}`, 100, 700 - i * 14.4)]);
    expect(page(items).paragraphs.map(shown)).toEqual(['8. Item 8', '9. Item 9', '10. Item 10']);
  });

  it('a wrapped item keeps its own lines', () => {
    expect(paras(`1. ${full('and', 'A')}`, ['more of it', 15], '2. Second', '3. Third'))
      .toEqual([`1. ${full('and', 'A')} more of it`, '2. Second', '3. Third']);
  });

  it('after an introduction on the line above, the page\'s widest line or not', () => {
    expect(paras('You need:', '1. Milk', '2. Eggs')).toEqual(['You need:', '1. Milk', '2. Eggs']);
    expect(paras('Please bring all of these with you to the appointment tomorrow:', '- Milk', '- Eggs'))
      .toEqual(['Please bring all of these with you to the appointment tomorrow:', '* Milk', '* Eggs']);
  });

  it('nested: each level continues its own list', () => {
    expect(paras('1. Fruit', ['a) apple', 24], ['b) pear', 24], '2. Bread', ['a) rye', 24], ['b) oat', 24], '3. Milk'))
      .toEqual(['1. Fruit', 'a) apple', 'b) pear', '2. Bread', 'a) rye', 'b) oat', '3. Milk']);
  });

  it('nested: one sub-item alone under a later item', () => {
    expect(paras('1. Fruit', ['- apple', 24], ['- pear', 24], '2. Bread', ['- rye', 24]))
      .toEqual(['1. Fruit', '* apple', '* pear', '2. Bread', '* rye']);
  });

  it('right-to-left: the items share their right edge', () => {
    const rtl = (str: string, y: number) => at(str, 540 - str.length * CHAR, y, 'rtl');
    const p = page([rtl('1. العنصر الأول في القائمة', 700), rtl('2. الثاني', 685.6), rtl('3. العنصر الثالث', 671.2)]).paragraphs;
    expect(p.map(q => q.listOrdinal)).toEqual([1, 2, 3]);
  });

  describe('right-to-left, measured from the right edge', () => {
    const rtl = (str: string, y: number, inset = 0) => at(str, 540 - inset - str.length * CHAR, y, 'rtl');
    const body = 'هذه فقرة طويلة تملأ عرض العمود كله من الحافة اليمنى إلى الحافة اليسرى في الصفحة كلها';

    it('a top-level item has no depth, a nested one has', () => {
      const p = page([rtl(body, 760), rtl('1. الأول', 700), rtl('أ) فرعي', 685.6, 24), rtl('ب) فرعي', 671.2, 24), rtl('2. الثاني', 656.8)]).paragraphs;
      const items = p.filter(q => q.listType);
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(items.filter(q => /^\d/.test(q.listMarker ?? '')).map(q => q.listDepth ?? 0)).toEqual([0, 0]);
    });

    it('nested bullets keep their level', () => {
      const p = page([rtl(body, 760), rtl('- الأول', 700), rtl('- فرعي', 670, 24), rtl('- الثاني', 640)]).paragraphs;
      expect(p.filter(q => q.listType).map(q => q.listDepth ?? 0)).toEqual([0, 2, 0]);
    });

    it('a short paragraph after an item is not part of it', () => {
      const p = page([rtl(body, 760), rtl('1. العنصر الأول في هذه القائمة', 700), rtl('خاتمة', 670)]).paragraphs;
      expect(p).toHaveLength(3);
    });

    it('CONTROL: the indented second line of an item is part of it', () => {
      const p = page([rtl(body, 760), rtl('1. العنصر الأول في هذه القائمة الطويلة', 700), rtl('بقية العنصر', 675, 20)]).paragraphs;
      expect(p).toHaveLength(2);
    });
  });

  it('text tagged straight on a container, which is split by the same grouping', () => {
    const tree: StructTreeNodeLike = { role: 'Root', children: [{ role: 'Div', children: [
      { role: 'H1', children: [{ type: 'content', id: 'h' }] }, { type: 'content', id: 'm' },
    ] }] } as unknown as StructTreeNodeLike;
    const mark = (id: string, items: RawTextItem[]) => [{ type: 'beginMarkedContentProps', id }, ...items, { type: 'endMarkedContent' }];
    const items = [...mark('h', [at('Title', 72, 740)]), ...mark('m', lines('1. First', '2. Second'))];
    const flow = structTreeToFlow(tree, buildMarkedContentMap(items as never), FONTS, PAGE_W, 792);
    expect(flow?.paragraphs.map(shown)).toEqual(['Title', '1. First', '2. Second']);
  });
});

describe('a wrapped line of prose that begins like a marker stays in its paragraph', () => {
  const joined = (...ls: string[]) => expect(paras(...ls)).toEqual([ls.join(' ')]);

  it('a year ending a sentence', () => {
    joined(full('in the year'), '2024. The next review follows in the spring.');
  });

  it('a minus sign, or a dash used as a comma', () => {
    joined(full('fell to'), '- 5 degrees in the night, and rose again.');
    joined(full('the tool'), full('and it', '- which is free'), '- as we said before - also fast.');
  });

  it('minus signs touching their numbers, on two lines', () => {
    const items = ['Low', '-5 degrees', '-7 degrees'].flatMap((t, i) => (t[0] === '-'
      ? [at('-', 72, 700 - i * 14.4), at(t.slice(1), 72 + CHAR, 700 - i * 14.4)] : [at(t, 72, 700 - i * 14.4)]));
    expect(page(items).paragraphs.map(shown)).toEqual(['Low -5 degrees -7 degrees']);
  });

  it('a year inside a numbered item', () => {
    expect(paras(`1. ${full('in', 'A')}`, '2024. More of the first item.', '2. Second'))
      .toEqual([`1. ${full('in', 'A')} 2024. More of the first item.`, '2. Second']);
  });

  it('a numbered item whose text wraps on a dash', () => {
    expect(paras(`1. ${full('to', 'It')}`, ['- 5 degrees in the night.', 15], '2. Second'))
      .toEqual([`1. ${full('to', 'It')} - 5 degrees in the night.`, '2. Second']);
  });

  it('a bullet whose text wraps on a dash at the same indent', () => {
    expect(paras(`• ${full('to', 'It')}`, '- 5 degrees in the night.', '• Second'))
      .toEqual([`* ${full('to', 'It')} - 5 degrees in the night.`, '* Second']);
  });

  it('a numbered item whose hanging text wraps on the next number', () => {
    expect(paras('1. The rules are set out in part', ['2. of the same book.', 15], '2. Second'))
      .toEqual(['1. The rules are set out in part 2. of the same book.', '2. Second']);
  });

  it('clauses numbered inside a sentence, two of which happen to start a line', () => {
    joined(full('payment,', 'Subject to (a) prompt'), full('and,', '(b) delivery of the goods'), '(c) the consent of both parties.');
  });

  it('two numbers that do not follow each other', () => {
    joined('See the rules in part', '4. and also in part', '9. of the same book.');
  });
});
