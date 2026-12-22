/**
 * An edit in a Word table touches only what it says it touches: undo gives back the document it started from, a
 * deleted row or column takes no half of a field, a comment or a bookmark with it, and new pictures get free ids.
 */
import { describe, it, expect, afterEach } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { undo, closeHistory } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { deleteSelection } from 'prosemirror-commands';
import { CellSelection, TableMap, deleteColumn, deleteRow } from 'prosemirror-tables';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { makeDocx, part, P, R, TC, TR, TBL, DRAWING } from './docxPackage';

const open: DocxEditorHandle[] = [];
afterEach(() => { for (const h of open.splice(0)) h.destroy(); document.body.innerHTML = ''; });
function edit(body: string): DocxEditorHandle {
  const h = mountDocxEditor(document.body.appendChild(document.createElement('div')), makeDocx(body));
  open.push(h);
  return h;
}
const text = (h: DocxEditorHandle): string => h.view.state.doc.textBetween(0, h.view.state.doc.content.size, '|');
function at(h: DocxEditorHandle, s: string): number {
  let found = -1;
  h.view.state.doc.descendants((n, pos) => { if (n.isText && n.text?.includes(s)) found = pos + n.text.indexOf(s); });
  if (found < 0) throw new Error(`not in the editor: ${s}`);
  return found;
}
function cells(h: DocxEditorHandle): number[] {
  const out: number[] = [];
  h.view.state.doc.descendants((n, pos) => { if (n.type.name === 'table_cell') out.push(pos); });
  return out;
}
const table = (h: DocxEditorHandle): PMNode => h.view.state.doc.children.find(n => n.type.name === 'table') as PMNode;

const c = (s: string, tcPr = ''): string => TC(P(R(s)), tcPr);
const TABLES: Record<string, string> = {
  'a short first row': TBL(2, TR(c('a')) + TR(c('b') + c('q'))),
  'a short last row': TBL(2, TR(c('b') + c('q')) + TR(c('a'))),
  'two short rows of three columns': TBL(3, TR(c('a')) + TR(c('b') + c('q') + c('z')) + TR(c('d') + c('e'))),
  'a short row beside a cell merged down': TBL(3, TR(c('q', '<w:vMerge w:val="restart"/>') + c('x') + c('y')) + TR(TC(P(''), '<w:vMerge/>') + c('a'))),
  'a merged cell whose lower part is wider': TBL(2, TR(c('q', '<w:vMerge w:val="restart"/>') + c('x')) + TR(TC(P(''), '<w:gridSpan w:val="2"/><w:vMerge/>'))),
};
const TABLE = /<w:tbl>.*<\/w:tbl>/s;

describe('a table whose rows are not all full', () => {
  for (const [name, tbl] of Object.entries(TABLES)) {
    it(`${name}: undo takes back the edits and nothing else`, () => {
      const h = edit(tbl + P(R('Hello world')));
      const before = h.view.state.doc;
      h.view.dispatch(h.view.state.tr.insertText('XYZ', at(h, 'world') + 5));
      h.view.dispatch(closeHistory(h.view.state.tr));
      h.view.dispatch(h.view.state.tr.insertText('Q', at(h, 'q')));
      undo(h.view.state, h.view.dispatch);
      expect(text(h)).toContain('Hello worldXYZ');
      undo(h.view.state, h.view.dispatch);
      expect(text(h)).toContain('Hello world');
      expect(h.view.state.doc.eq(before)).toBe(true);
    });
    it(`${name}: saved unedited it is the same file, and an edit beside it leaves the table alone`, () => {
      const h = edit(tbl + P(R('Hello world')));
      const xml = part(makeDocx(tbl + P(R('Hello world'))));
      expect(part(h.save())).toBe(xml);
      h.view.dispatch(h.view.state.tr.insertText('XYZ', at(h, 'world') + 5));
      expect(TABLE.exec(part(h.save()))?.[0]).toBe(TABLE.exec(xml)?.[0]);
    });
  }
  it('the missing cells are shown at the end of the row, where the file has none', () => {
    const t = table(edit(TABLES['a short first row']));
    expect(TableMap.get(t).width).toBe(2);
    expect(t.child(0).children.map(x => x.textContent)).toEqual(['a', '']);
  });
});

const F = (k: string): string => `<w:r><w:fldChar w:fldCharType="${k}"/></w:r>`;
const CODE = '<w:r><w:instrText xml:space="preserve"> REF y </w:instrText></w:r>';
const OPEN = `${F('begin')}${CODE}${F('separate')}<w:commentRangeStart w:id="3"/><w:bookmarkStart w:id="1" w:name="x"/>`;
const CLOSE = `${F('end')}<w:bookmarkEnd w:id="1"/><w:commentRangeEnd w:id="3"/>`;
const marks = (h: DocxEditorHandle): string =>
  (part(h.save()).match(/fldCharType="\w+"|<w:comment\w+|<w:bookmark\w+/g) ?? []).join(' ').replace(/fldCharType=|<w:|"/g, '');
const pick = (h: DocxEditorHandle, cell: number): void =>
  h.view.dispatch(h.view.state.tr.setSelection(CellSelection.create(h.view.state.doc, cells(h)[cell])));

describe('a deleted row or column', () => {
  const cases = {
    'over the table into the deleted cell': [P(OPEN + R('one')) + TBL(2, TR(c('a') + c('b')) + TR(c('c') + TC(P(R('d') + CLOSE)))) + P(R('end')), 3],
    'out of the deleted cell to the text below': [TBL(2, TR(c('a') + c('b')) + TR(c('c') + TC(P(R('d') + OPEN)))) + P(R('end') + CLOSE), 3],
    'out of the deleted cell to a later cell': [TBL(2, TR(TC(P(OPEN + R('a'))) + c('b')) + TR(c('c') + TC(P(R('d') + CLOSE)))) + P(R('end')), 0],
    'out of a kept cell into the deleted one': [TBL(2, TR(TC(P(OPEN + R('a'))) + c('b')) + TR(c('c') + TC(P(R('d') + CLOSE)))) + P(R('end')), 3],
  } as const;
  const whole = 'begin separate commentRangeStart bookmarkStart end bookmarkEnd commentRangeEnd';
  for (const [name, [body, cell]] of Object.entries(cases)) {
    for (const [what, cmd] of [['row', deleteRow], ['column', deleteColumn]] as const) {
      it(`${what}: a field, a comment and a bookmark that run ${name} stay whole`, () => {
        const h = edit(body);
        pick(h, cell);
        expect(cmd(h.view.state, h.view.dispatch)).toBe(true);
        expect(marks(h)).toBe(whole);
        expect(part(h.save()).match(/<w:p[ >/]/g)?.length).toBe((body.match(/<w:p[ >/]/g)?.length ?? 0) - 2); // no paragraph added for it
      });
    }
  }
  it('CONTROL: one that lies in the deleted row goes with it', () => {
    const h = edit(TBL(2, TR(c('a') + c('b')) + TR(TC(P(OPEN + R('c'))) + TC(P(R('d') + CLOSE)))) + P(R('end')));
    pick(h, 3);
    deleteRow(h.view.state, h.view.dispatch);
    expect(marks(h)).toBe('');
  });
});

it('pictures cut from a table and put back twice all have an id of their own', () => {
  const pic = (i: number): string => P(DRAWING.replace('id="1" name="Picture 1"', `id="${i}" name="Picture ${i}"`));
  const h = edit(TBL(1, TR(c('x'))) + P(R('mid')) + TBL(2, TR(TC(pic(1)) + c('p')) + TR(TC(pic(2)) + c('q'))) + P(R('end')));
  const { view } = h;
  const sel = (a: number, b = a): void => view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, a, b)));
  const paste = (html: string): boolean => view.pasteHTML(html, Object.assign(new Event('paste'), { clipboardData: { files: [], items: [], getData: () => '' } }) as unknown as ClipboardEvent);
  const all = cells(h);
  sel(all[1], all[3]);
  const html = view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
  deleteSelection(view.state, view.dispatch);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cells(h)[4] + 2)));
  paste(html);
  sel(cells(h)[0]);
  paste(html);
  const ids = Array.from(part(h.save()).matchAll(/<wp:docPr id="(\d+)"/g), m => m[1]);
  expect(ids.length).toBeGreaterThan(2);
  expect(new Set(ids).size).toBe(ids.length);
});
