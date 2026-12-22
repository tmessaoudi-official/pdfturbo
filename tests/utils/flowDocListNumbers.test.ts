/**
 * Printed numbers survive the flow export. The extractor stripped "2." from a numbered line and kept only the format,
 * so the writers counted again from 1 after any body text: every section heading and clause came out as "1.".
 */
import { describe, it, expect } from 'vitest';
import {
  assignHeadings, detectListPrefix, reconstructPage, structTreeToFlow,
  type FlowDoc, type FontInfoMap, type RawTextItem, type StructTreeNodeLike,
} from '../../src/utils/flowDoc';
import { flowDocToDocxBase64, flowDocToMarkdown, flowDocToText } from '../../src/utils/flowDocWriters';
import { unzipSync, strFromU8 } from 'fflate';

const FONTS: FontInfoMap = { f1: { name: 'Times-Roman', family: 'serif' } } as unknown as FontInfoMap;
const item = (str: string, x: number, y: number, size = 12): RawTextItem => ({
  str, dir: 'ltr', transform: [size, 0, 0, size, x, y], width: str.length * size * 0.45, height: size, fontName: 'f1', hasEOL: false,
});
const docOf = (items: RawTextItem[]): FlowDoc => {
  const doc: FlowDoc = { pages: [reconstructPage(items, FONTS, 612, 792)] };
  assignHeadings(doc);
  return doc;
};
const BODY = 'Body text that runs on for a while so it reads as an ordinary paragraph here.';
const parts = async (doc: FlowDoc) => {
  const zip = unzipSync(Uint8Array.from(atob(await flowDocToDocxBase64(doc)), c => c.charCodeAt(0)));
  return { body: strFromU8(zip['word/document.xml']), numbering: zip['word/numbering.xml'] ? strFromU8(zip['word/numbering.xml']) : '' };
};

/** What a reader prints in front of each numbered paragraph: its w:num's start override at its level, counted up. */
async function printedOrdinals(doc: FlowDoc): Promise<number[]> {
  const { body, numbering } = await parts(doc);
  const nums = new Map<string, { abs: string; starts: Map<string, number> }>();
  for (const m of numbering.matchAll(/<w:num w:numId="(\d+)"[^>]*>(.*?)<\/w:num>/gs)) {
    const starts = new Map<string, number>();
    for (const o of m[2].matchAll(/<w:lvlOverride w:ilvl="(\d+)"><w:startOverride w:val="(\d+)"/g)) starts.set(o[1], Number(o[2]));
    nums.set(m[1], { abs: /w:abstractNumId w:val="(\d+)"/.exec(m[2])?.[1] ?? '', starts });
  }
  const levels = new Map<string, Set<string>>();
  for (const m of numbering.matchAll(/<w:abstractNum w:abstractNumId="(\d+)".*?<\/w:abstractNum>/gs)) {
    levels.set(m[1], new Set([...m[0].matchAll(/<w:lvl w:ilvl="(\d+)"/g)].map(l => l[1])));
  }
  const counters = new Map<string, number>();
  return [...body.matchAll(/<w:ilvl w:val="(\d+)"\/><w:numId w:val="(\d+)"\/>/g)].map(([, lvl, id]) => {
    const num = nums.get(id);
    expect(num && levels.get(num.abs)?.has(lvl), `level ${lvl} of list ${id} is defined`).toBe(true);
    const start = num?.starts.get(lvl);
    expect(start, `level ${lvl} of list ${id} has its own start`).toBeDefined();
    const key = `${id}/${lvl}`;
    const n = counters.has(key) ? (counters.get(key) as number) + 1 : start as number;
    counters.set(key, n);
    return n;
  });
}

describe('numbered headings keep their printed number', () => {
  const doc = () => docOf([
    item('1. Introduction', 72, 720, 18), item(BODY, 72, 680), item(BODY, 72, 640),
    item('2. Definitions', 72, 600, 18), item(BODY, 72, 560), item(BODY, 72, 520),
    item('3. Payment terms', 72, 480, 18), item(BODY, 72, 440),
  ]);

  it('Markdown and plain text', () => {
    const md = flowDocToMarkdown(doc());
    expect(md.match(/^#+ \d+\. .*$/gm)).toEqual(['# 1. Introduction', '# 2. Definitions', '# 3. Payment terms']);
    expect(flowDocToText(doc()).match(/^\d+\. .*$/gm)).toEqual(['1. Introduction', '2. Definitions', '3. Payment terms']);
  });

  it('Word: a real heading with the number in its text, not a list item', async () => {
    const { body } = await parts(doc());
    expect([...body.matchAll(/<w:pStyle w:val="Heading1"\/>.*?<w:t[^>]*>([^<]*)<\/w:t>/gs)].map(m => m[1]))
      .toEqual(['1. Introduction', '2. Definitions', '3. Payment terms']);
    expect(body).not.toContain('w:numPr');
  });
});

describe('a numbered list set larger than the small print is still a list', () => {
  const small = [0, 1, 2, 3, 4].map(i => item(`${BODY} ${BODY}`, 72, 600 - i * 30, 8));

  it('items that follow one another', () => {
    const md = flowDocToMarkdown(docOf([
      item('Shopping', 72, 760, 14), item('1. Milk', 72, 740, 11), item('2. Eggs', 72, 722, 11), item('3. Bread', 72, 704, 11), item('- Butter', 72, 686, 11), ...small,
    ]));
    expect(md.split('\n').filter(l => l.trim()).slice(0, 5)).toEqual(['# Shopping', '1. Milk', '2. Eggs', '3. Bread', '- Butter']);
  });

  it('a clause that is a whole sentence, even on its own', () => {
    const clause = 'Slightly larger numbered clause that goes on and on, a full sentence of the contract in a larger font.';
    const md = flowDocToMarkdown(docOf([item(`12. ${clause}`, 72, 700, 11), ...small]));
    expect(md.split('\n')[0]).toBe(`12. ${clause}`);
  });

  it('but a numbered heading right above a smaller list, or parted from the next by a table, is a heading', () => {
    const doc = docOf([item('1. Scope', 72, 740, 18), item('1. first', 72, 712), item('2. second', 72, 690), item('2. Terms', 72, 656, 18), ...small]);
    expect(flowDocToMarkdown(doc).match(/^#+ .*$/gm)).toEqual(['# 1. Scope', '# 2. Terms']);
    const page = reconstructPage([item('1. Revenue', 72, 740, 18), item('2. Costs', 72, 640, 18), ...small], FONTS, 612, 792);
    page.tables = [{ y: 700, grid: { rows: 1, cols: 2, cells: [['a', 'b']] } }];
    assignHeadings({ pages: [page] });
    expect(page.paragraphs.slice(0, 2).map(p => [p.heading, p.runs[0].text])).toEqual([[1, '1. Revenue'], [1, '2. Costs']]);
  });
});

describe('numbered clauses at body size', () => {
  it('separated by body text: each keeps its number, also in Word', async () => {
    const doc = docOf([
      item('1. First clause of the contract', 72, 720), item(BODY, 72, 680),
      item('2. Second clause of the contract', 72, 640), item(BODY, 72, 600),
      item('5. Fifth clause of the contract', 72, 560), item(BODY, 72, 520),
    ]);
    expect(flowDocToText(doc).match(/^\d+\. /gm)).toEqual(['1. ', '2. ', '5. ']);
    expect(flowDocToMarkdown(doc).match(/^\d+\. /gm)).toEqual(['1. ', '2. ', '5. ']);
    expect(await printedOrdinals(doc)).toEqual([1, 2, 5]);
  });

  it('nested items keep both counts, on levels the numbering part defines', async () => {
    const doc = docOf([
      item('1. one', 72, 720), item('1. inner one', 108, 690), item('2. inner two', 108, 660), item('2. two', 72, 630),
      item(BODY, 72, 590), item(BODY, 72, 550), item(BODY, 72, 510),
    ]);
    expect(flowDocToText(doc).match(/^ *\d+\. /gm)?.map(s => s.trim())).toEqual(['1.', '1.', '2.', '2.']);
    expect(await printedOrdinals(doc)).toEqual([1, 1, 2, 2]);
    expect((await parts(doc)).body).toMatch(/<w:ilvl w:val="[1-9]"/);
  });

  it('letters and romans keep their value; a separate list that prints 1 still restarts at 1', async () => {
    const doc = docOf([
      item('c) third option', 72, 720), item(BODY, 72, 680), item('(iv) fourth case', 72, 640), item(BODY, 72, 600),
      item('1. again', 72, 560), item(BODY, 72, 520), item('1. and again', 72, 480),
    ]);
    expect(flowDocToText(doc)).toMatch(/c\) third option[\s\S]*\(iv\) fourth case[\s\S]*1\. again[\s\S]*1\. and again/);
    expect(await printedOrdinals(doc)).toEqual([3, 4, 1, 1]);
  });

  it('a tagged list keeps its printed number too', () => {
    const tree: StructTreeNodeLike = { role: 'Root', children: [
      { role: 'L', children: [{ role: 'LI', children: [{ type: 'content', id: 'a' }] }] },
      { role: 'P', children: [{ type: 'content', id: 'b' }] },
      { role: 'L', children: [{ role: 'LI', children: [{ type: 'content', id: 'c' }] }] },
    ] };
    const map = new Map([['a', [item('6. six', 72, 700)]], ['b', [item(BODY, 72, 680)]], ['c', [item('7. seven', 72, 660)]]]);
    const flow = structTreeToFlow(tree, map, FONTS, 612, 792);
    const text = flowDocToText({ pages: [{ width: 612, height: 792, paragraphs: flow?.paragraphs ?? [] }] });
    expect(text).toMatch(/^6\. six[\s\S]*\n7\. seven$/);
  });

  it('a number too long for a list marker stays in the text', () => {
    expect(detectListPrefix('100000. x')).toBeNull();
    expect(detectListPrefix('1999. x')?.ordinal).toBe(1999);
  });
});
