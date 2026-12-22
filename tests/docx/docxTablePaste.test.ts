/**
 * Cells pasted into a table land where the selection is and nowhere else, whatever the merged cells of the
 * two tables cover.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { type Node as PMNode, type Slice } from 'prosemirror-model';
import { CellSelection, TableMap, tableEditing } from 'prosemirror-tables';
import { docxSchema } from '../../src/docx/docxSchema';
import { pasteCells } from '../../src/docx/docxTablePaste';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { makeDocx, P, R, TC, TR, TBL } from './docxPackage';

const open: DocxEditorHandle[] = [];
afterEach(() => { for (const h of open.splice(0)) h.destroy(); document.body.innerHTML = ''; });

function edit(source: string | Uint8Array): DocxEditorHandle {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const h = mountDocxEditor(host, typeof source === 'string' ? makeDocx(source) : source);
  open.push(h);
  return h;
}
function caretIn(h: DocxEditorHandle, text: string): void {
  let at = -1;
  h.view.state.doc.descendants((n, pos) => { if (n.isText && n.text === text) at = pos; });
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at)));
}
function paste(h: DocxEditorHandle, html: string): void {
  const ev = Object.assign(new Event('paste'), { clipboardData: { files: [], items: [], getData: () => '' } });
  h.view.pasteHTML(html, ev as unknown as ClipboardEvent);
}
/** The text at every place of the grid of a table. */
function grid(table: PMNode): string[][] {
  const map = TableMap.get(table);
  return Array.from({ length: map.height }, (_, r) => Array.from({ length: map.width }, (_c, c) => table.nodeAt(map.map[r * map.width + c])?.textContent ?? '?'));
}
const top = (h: DocxEditorHandle): string[] => h.view.state.doc.children.map(n => (n.type.name === 'table' ? JSON.stringify(grid(n)) : n.textContent));

const RESTART = '<w:vMerge w:val="restart"/>';
const MERGED = TBL(2, TR(TC(P(R('A')), RESTART) + TC(P(R('b1')))) + TR(TC('<w:p/>', '<w:vMerge/>') + TC(P(R('b2')))) + TR(TC('<w:p/>', '<w:vMerge/>') + TC(P(R('b3')))));

describe('cells pasted over a part of a merged cell', () => {
  it('land in that cell; the text around the table and the other cells stay', () => {
    const h = edit(P(R('Before the table')) + MERGED + P(R('After')));
    caretIn(h, 'A');
    paste(h, '<table><tr><td>new</td></tr></table>');
    expect(top(h)).toEqual(['Before the table', '[["new","b1"],["","b2"],["","b3"]]', 'After']);
    expect(top(edit(h.save()))).toEqual(top(h));
  });
  it('do so in a table that stands first in the document', () => {
    const h = edit(MERGED + P(R('After')));
    caretIn(h, 'A');
    paste(h, '<table><tr><td>new</td></tr></table>');
    expect(top(h)).toEqual(['[["new","b1"],["","b2"],["","b3"]]', 'After']);
  });
  it('keep the text of a merged cell that starts above them', () => {
    const h = edit(P(R('Before')) + MERGED + P(R('After')));
    caretIn(h, 'b2');
    paste(h, '<table><tr><td>x</td><td>y</td></tr></table>');
    expect(top(h)).toEqual(['Before', '[["A","b1",""],["A","x","y"],["A","b3",""]]', 'After']);
    expect(top(edit(h.save()))).toEqual(top(h));
  });
});

it('a pasted cell that is merged itself can come last', () => {
  const h = edit(TBL(1, TR(TC(P(R('a')))) + TR(TC(P(R('b'))))) + P(R('After')));
  caretIn(h, 'b');
  paste(h, '<table><tr><td>x</td><td rowspan="2">deep</td></tr><tr><td>y</td></tr></table>');
  expect(top(h)).toEqual(['[["a",""],["x","deep"],["y","deep"]]', 'After']);
});

describe('any cells into any table', () => {
  let seed = 7;
  const rnd = (n: number): number => { // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  const n = docxSchema.nodes;
  /** A table with random merges; every cell says `<name><row><column>`. */
  function table(w: number, h: number, name: string, merges: number): PMNode {
    const own = Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_c, c) => r * w + c));
    const span = new Map<number, [number, number]>();
    for (let k = 0; k < merges; k++) {
      const [r, c] = [rnd(h), rnd(w)];
      const [rs, cs] = [1 + rnd(h - r), 1 + rnd(w - c)];
      const area = Array.from({ length: rs * cs }, (_, i) => [r + Math.floor(i / cs), c + (i % cs)]);
      if (area.some(([i, j]) => own[i][j] !== i * w + j || span.has(own[i][j]))) continue;
      for (const [i, j] of area) own[i][j] = r * w + c;
      span.set(r * w + c, [rs, cs]);
    }
    return n.table.create(null, own.map((row, r) => n.table_row.create(null, row.flatMap((id, c) => (id !== r * w + c ? [] : [
      n.table_cell.create({ rowspan: span.get(id)?.[0] ?? 1, colspan: span.get(id)?.[1] ?? 1 }, n.paragraph.create(null, docxSchema.text(name + r + c)))])))));
  }
  const inDoc = (t: PMNode): PMNode => n.doc.create(null, [n.paragraph.create(null, docxSchema.text('before')), t, n.paragraph.create(null, docxSchema.text('after'))]);
  const START = 9; // the position inside the table
  const anyCell = (t: PMNode): number => { const m = TableMap.get(t); return m.map[rnd(m.map.length)]; };

  it.each(['the caret', 'selected cells'])('land at %s and leave the rest alone', where => {
    let crossed = 0;
    for (let i = 0; i < 1500; i++) {
      const from = table(1 + rnd(4), 1 + rnd(4), 'p', rnd(3));
      const slice: Slice = CellSelection.create(inDoc(from), START + anyCell(from), START + anyCell(from)).content();
      const pasted = grid(slice.content.child(0).type === n.table ? slice.content.child(0) : n.table.create(null, slice.content));
      const target = table(1 + rnd(4), 1 + rnd(4), 't', rnd(4));
      const doc = inDoc(target);
      const map = TableMap.get(target);
      const [a, b] = [anyCell(target), anyCell(target)];
      const caret = where === 'the caret';
      let state = EditorState.create({ doc, plugins: [tableEditing()] });
      state = state.apply(state.tr.setSelection(caret ? TextSelection.create(doc, START + a + 2) : CellSelection.create(doc, START + a, START + b)));
      const at = caret ? map.findCell(a) : map.rectBetween(a, b);
      const [bottom, right] = caret ? [at.top + pasted.length, at.left + pasted[0].length] : [at.bottom, at.right];
      const before = grid(target);
      const say = JSON.stringify({ before, pasted, at });
      expect(pasteCells(state, slice, (tr: Transaction) => { state = state.apply(tr); }), say).toBe(true);
      state.doc.check();
      expect(state.doc.childCount, say).toBe(3);
      expect([state.doc.child(0).textContent, state.doc.child(2).textContent]).toEqual(['before', 'after']);
      const after = state.doc.child(1);
      expect(TableMap.get(after).problems, say).toBeNull();
      const want = Array.from({ length: Math.max(before.length, bottom) }, (_, r) => Array.from({ length: Math.max(before[0].length, right) }, (_c, c) => {
        if (r >= at.top && r < bottom && c >= at.left && c < right) return pasted[(r - at.top) % pasted.length][(c - at.left) % pasted[0].length];
        const was = before[r]?.[c] ?? '';
        if (!was) return '';
        const [r0, c0] = [Number(was[1]), Number(was[2])];
        const cell = map.findCell(map.map[r0 * map.width + c0]);
        const crosses = cell.top < bottom && cell.bottom > at.top && cell.left < right && cell.right > at.left;
        if (!crosses) return was;
        crossed += 1;
        // The part that holds the start of the cell keeps the text: above, below, left, right of what is pasted.
        const partOf = (y: number, x: number): number => (y < at.top ? 0 : y >= bottom ? 1 : x < at.left ? 2 : x >= right ? 3 : 4);
        return partOf(r, c) === partOf(r0, c0) ? was : '';
      }));
      expect(grid(after), say).toEqual(want);
    }
    expect(crossed).toBeGreaterThan(20);
  });
});
