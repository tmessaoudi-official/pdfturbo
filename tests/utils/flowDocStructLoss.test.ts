// @vitest-environment node
/**
 * Nothing a tagged page tags may vanish from the Word / Markdown / text export. The tag walk used to collect a block's
 * text up to a nested block it then never visited, and to skip text tagged straight on a container: table captions,
 * tables inside cells, table-of-contents lines and `Div` text all disappeared, with no warning.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildMarkedContentMap, reconstructPage, structTreeToFlow,
  type FontInfoMap, type MarkedContentMarker, type RawTextItem, type StructTreeNodeLike,
} from '../../src/utils/flowDoc';
import { flowDocToText } from '../../src/utils/flowDocWriters';

const FONTS: FontInfoMap = {};
const leaf = (id: string): StructTreeNodeLike => ({ type: 'content', id });
const elem = (role: string, ...children: StructTreeNodeLike[]): StructTreeNodeLike => ({ role, children });

/** Every leaf id becomes one text item reading the id itself, one line per leaf, top of the page first. */
function flowOf(tree: StructTreeNodeLike, redactions?: { x: number; y: number; width: number; height: number }[]) {
  const map = new Map<string, RawTextItem[]>();
  const add = (n: StructTreeNodeLike) => {
    if (n.id) {
      map.set(n.id, [{ str: n.id, dir: 'ltr', transform: [12, 0, 0, 12, 10, 700 - map.size * 40], width: n.id.length * 6, height: 12, fontName: 'f1', hasEOL: false }]);
    }
    n.children?.forEach(add);
  };
  add(tree);
  const flow = structTreeToFlow(tree, map, FONTS, 600, 800, redactions);
  return {
    paras: (flow?.paragraphs ?? []).map(p => p.runs.map(r => r.text).join('')),
    lists: (flow?.paragraphs ?? []).filter(p => p.listType).map(p => [p.runs.map(r => r.text).join(''), p.listDepth]),
    tables: (flow?.tables ?? []).map(t => t.grid.cells),
  };
}

describe('tagged text under a table', () => {
  it('keeps a caption, whether it hangs on the table, on a row or on a row group', () => {
    const { paras, tables } = flowOf(elem('Root', elem('Table',
      elem('Caption', leaf('Table 1')),
      elem('TR', elem('Caption', leaf('Table 26'))),
      elem('TBody', elem('Caption', leaf('in body')), elem('TR', elem('TD', leaf('a')), elem('TD', leaf('b')))),
    )));
    expect(paras).toEqual(['Table 1', 'Table 26', 'in body']);
    expect(tables).toEqual([[['a', 'b']]]); // a row that held only a caption is not a blank table row
  });

  it('emits a table nested in a cell as its own table, and keeps the cell text around it', () => {
    const { tables } = flowOf(elem('Root', elem('Table', elem('TR',
      elem('TD', elem('P', leaf('outer')), elem('Table', elem('TR', elem('TD', elem('P', leaf('Q1'))), elem('TD', leaf('A1'))))),
      elem('TD', leaf('side')),
    ))));
    expect(tables).toEqual([[['outer', 'side']], [['Q1', 'A1']]]);
  });

  it('keeps text tagged straight on the table or the row', () => {
    const { paras, tables } = flowOf(elem('Root', elem('Table', leaf('loose'), elem('TR', leaf('row text'), elem('TD', leaf('a'))))));
    expect(paras).toEqual(['loose', 'row text']);
    expect(tables).toEqual([[['a']]]);
  });
});

describe('tagged text under a container', () => {
  it('a Div leaf, before and after a block, in order', () => {
    expect(flowOf(elem('Root', elem('Div', leaf('one'), elem('P', leaf('two')), leaf('three')))).paras).toEqual(['one', 'two', 'three']);
  });

  it('a table of contents: one paragraph per entry, nested levels too', () => {
    const entry = (a: string, ...rest: StructTreeNodeLike[]) =>
      elem('TOCI', elem('Reference', elem('Link', leaf(a))), ...rest);
    expect(flowOf(elem('Root', elem('TOC', entry('Intro'), entry('Terms', elem('TOC', entry('Scope')))))).paras)
      .toEqual(['Intro', 'Terms', 'Scope']);
  });

  it('a line whose words sit in inline tags stays one paragraph', () => {
    const at = (str: string, x: number, y: number): RawTextItem[] =>
      [{ str, dir: 'ltr', transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f1', hasEOL: false }];
    const map = new Map([['h', at('Links', 10, 740)], ['a', at('see', 10, 700)], ['b', at('the', 34, 700)], ['c', at('site', 58, 700)], ['d', at('Far below', 10, 600)]]);
    const tree = elem('Root', elem('H1', leaf('h')), elem('Div', leaf('a'), elem('Span', leaf('b')), elem('Link', leaf('c')), leaf('d')));
    const flow = structTreeToFlow(tree, map, FONTS, 600, 800);
    expect(flow?.paragraphs.map(p => p.runs.map(r => r.text).join(''))).toEqual(['Links', 'see the site', 'Far below']);
  });

  it('a tree that tags no block at all is left to the layout path, which reads the whole page', () => {
    expect(flowOf(elem('Root', elem('Div', leaf('one'), leaf('two')))).paras).toEqual([]);
  });
});

describe('a block nested in a block', () => {
  it('a list inside a list item body keeps its items, one level deeper', () => {
    const { lists } = flowOf(elem('Root', elem('L', elem('LI', elem('LBody', leaf('outer'), elem('L', elem('LI', elem('LBody', leaf('inner')))))))));
    expect(lists).toEqual([['outer', 0], ['inner', 1]]);
  });

  it('a list and a table inside a paragraph', () => {
    const { paras, tables } = flowOf(elem('Root', elem('P', leaf('intro'), elem('L', elem('LI', leaf('item'))), elem('Table', elem('TR', elem('TD', leaf('cell')))))));
    expect(paras).toEqual(['intro', 'item']);
    expect(tables).toEqual([[['cell']]]);
  });

  it('a figure drops its own text (the picture carries it) but not its caption', () => {
    expect(flowOf(elem('Root', elem('Figure', leaf('axis label'), elem('Caption', leaf('Figure 3'))))).paras).toEqual(['Figure 3']);
  });
});

it('the text found this way is redacted like any other', () => {
  const tree = elem('Root', elem('Table', elem('Caption', leaf('secret caption')), elem('TR', elem('TD', leaf('a')))));
  expect(flowOf(tree).paras).toEqual(['secret caption']);
  expect(flowOf(tree, [{ x: 0, y: 80, width: 300, height: 30 }]).paras).toEqual([]);
});

describe('real tagged files', () => {
  it.each(['sample-tables-lattice.pdf', 'japanese-cjk.pdf', 'w3c-accessible-table.pdf'])('%s loses no tagged text', async file => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const root = resolve(__dirname, '../..');
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/corpus-public', file))),
      disableFontFace: true, standardFontDataUrl: `${root}/node_modules/pdfjs-dist/standard_fonts/`,
      cMapUrl: `${root}/node_modules/pdfjs-dist/cmaps/`, cMapPacked: true,
    } as never).promise;
    const squash = (s: string) => s.normalize('NFKC').replace(/[\s•◦▪●○→►▸-]+/g, '');
    const lost: string[] = [];
    let seen = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tree = await page.getStructTree() as StructTreeNodeLike | null;
      const marked = (await page.getTextContent({ includeMarkedContent: true })).items as Array<RawTextItem | MarkedContentMarker>;
      const items = marked.filter((it): it is RawTextItem => !('type' in it));
      const [x0, y0, x1, y1] = page.view;
      const out = squash(flowDocToText({ pages: [reconstructPage(items, FONTS, x1 - x0, y1 - y0, undefined, undefined, undefined, undefined, 0, undefined, { tree, markedItems: marked })] }));
      for (const its of buildMarkedContentMap(marked).values()) for (const it of its) {
        const want = squash(it.str);
        if (!want) continue;
        seen++;
        if (!out.includes(want)) lost.push(`p${n}: ${it.str}`);
      }
    }
    expect(seen).toBeGreaterThan(30);
    expect(lost).toEqual([]);
  }, 60_000);
});
