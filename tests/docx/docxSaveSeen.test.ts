/**
 * The saved file says what the editor shows: a block the user deleted is gone, one made or pasted in the
 * editor is there, and a cut and paste inside the editor loses nothing on the way.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { TextSelection } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { makeDocx, bodyBlocks, part, parts, P, R, L, TC, TR, TBL, SECT, DRAWING } from './docxPackage';

const open: DocxEditorHandle[] = [];
afterEach(() => { for (const h of open.splice(0)) h.destroy(); document.body.innerHTML = ''; });

function edit(bytes: Uint8Array): DocxEditorHandle {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const h = mountDocxEditor(host, bytes);
  open.push(h);
  return h;
}
/** Position of the first text `text` / of the first node `test` accepts. */
function find(h: DocxEditorHandle, test: string | ((n: PMNode) => boolean)): number {
  let at = -1;
  h.view.state.doc.descendants((n, pos) => {
    if (at >= 0) return;
    if (typeof test !== 'string') { if (test(n)) at = pos; }
    else if (n.isText && (n.text ?? '').includes(test)) at = pos + (n.text ?? '').indexOf(test);
  });
  if (at < 0) throw new Error(`not in the editor: ${String(test)}`);
  return at;
}
function select(h: DocxEditorHandle, from: number, to = from): void {
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, from, to)));
}
/** The HTML the editor puts on the clipboard for a range. */
function copy(h: DocxEditorHandle, from: number, to: number): string {
  return h.view.serializeForClipboard(h.view.state.doc.slice(from, to)).dom.innerHTML;
}
function cut(h: DocxEditorHandle, from: number, to: number): string {
  const html = copy(h, from, to);
  h.view.dispatch(h.view.state.tr.delete(from, to));
  return html;
}
/** Paste clipboard HTML over the selection, through the editor's own paste handling. */
function paste(h: DocxEditorHandle, html: string): void {
  const ev = Object.assign(new Event('paste'), { clipboardData: { files: [], items: [], getData: () => '' } });
  h.view.pasteHTML(html, ev as unknown as ClipboardEvent);
}

describe('the colour of pasted text', () => {
  const RED = '<w:color w:val="FF0000"/>';

  it('stays when the text is cut and pasted inside the editor', () => {
    const h = edit(makeDocx(P(R('plain ') + R('red', RED)) + P(R('Last '))));
    const at = find(h, 'red');
    const html = cut(h, at, at + 3);
    select(h, find(h, 'Last ') + 5);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([P(R('plain ')), P(R('Last ') + R('red', RED)), SECT]);
  });
  it('stays for a colour given in the editor, not yet in the file', () => {
    const h = edit(makeDocx(P(R('word')) + P(R('Last '))));
    const at = find(h, 'word');
    h.view.dispatch(h.view.state.tr.addMark(at, at + 4, h.view.state.schema.marks.color.create({ value: '#00aa00' })));
    const html = copy(h, at, at + 4);
    select(h, find(h, 'Last ') + 5);
    paste(h, html);
    expect(bodyBlocks(h.save())[1]).toBe(P(R('Last ') + R('word', '<w:color w:val="00aa00"/>')));
  });
  it.each([
    ['a web page', '<p><span style="color:#ff0000">web</span></p>'],
    ['another editor of the same family', '<p data-pm-slice="1 1 []"><span style="color: rgb(255, 0, 0)">web</span></p>'],
    ['a forged marker', '<p><span style="color:red" data-docx-color="red;}">web</span></p>'],
  ])('is still dropped when the text comes from %s', (_from, html) => {
    const h = edit(makeDocx(P(R('Last '))));
    select(h, find(h, 'Last ') + 5);
    paste(h, html);
    expect(bodyBlocks(h.save())[0]).toBe(P(R('Last ') + R('web')));
  });
});

describe('a table the user deleted', () => {
  const shade = (fill: string): string => `<w:tcW w:w="2000" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/>`;
  const table = (text: string, fill = '111111'): string => TBL(1, TR(TC(P(R(text)), shade(fill))));
  const CHAR = (kind: string): string => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const INSTR = '<w:r><w:instrText xml:space="preserve"> TOC </w:instrText></w:r>';
  /** Position and size of the `i`-th top-level block. */
  const block = (h: DocxEditorHandle, i: number): [number, number] => {
    let at = 0;
    for (let k = 0; k < i; k++) at += h.view.state.doc.child(k).nodeSize;
    return [at, at + h.view.state.doc.child(i).nodeSize];
  };
  const remove = (h: DocxEditorHandle, i: number): void => { h.view.dispatch(h.view.state.tr.delete(...block(h, i))); };

  it('is gone from the file, with its picture, and nothing else changes', () => {
    const bytes = makeDocx(P(R('one')) + TBL(1, TR(TC(P(DRAWING) + P(R('secret'))))) + P(R('two')) + table('kept') + P(R('end')));
    const h = edit(bytes);
    remove(h, 1);
    const saved = h.save();
    const was = bodyBlocks(bytes);
    expect(bodyBlocks(saved)).toEqual(was.filter((_, i) => i !== 1));
    expect(parts(saved)['word/media/image1.png']).toBeUndefined();
    h.view.dispatch(h.view.state.tr.insert(block(h, 1)[0], edit(bytes).view.state.doc.child(1)));
    expect(parts(h.save())).toEqual(parts(bytes));
  });
  it('is gone from the cell it stood in', () => {
    const h = edit(makeDocx(TBL(1, TR(TC(P(R('out')) + table('in') + P(R('side'))))) + P(R('end'))));
    const at = find(h, n => n.type.name === 'table' && n.textContent === 'in');
    h.view.dispatch(h.view.state.tr.delete(at, at + (h.view.state.doc.nodeAt(at)?.nodeSize ?? 0)));
    expect(bodyBlocks(h.save())[0]).toBe(TBL(1, TR(TC(P(R('out')) + P(R('side'))))));
  });
  it('leaves what the rest of the document needs: the end of a comment and the end of a field', () => {
    const h = edit(makeDocx(P(CHAR('begin') + INSTR + CHAR('separate') + '<w:commentRangeStart w:id="3"/>' + R('one'))
      + TBL(1, TR(TC(P('<w:bookmarkStart w:id="1" w:name="x"/>' + R('two') + '<w:bookmarkEnd w:id="1"/>')))
        + TR(TC(P(R('three') + '<w:commentRangeEnd w:id="3"/>' + CHAR('end')))))
      + P(R('end'))));
    remove(h, 1);
    expect(bodyBlocks(h.save()).slice(1)).toEqual([P('<w:commentRangeEnd w:id="3"/>' + CHAR('end')), P(R('end')), SECT]);
  });
  it('takes a field with it that begins and ends in it', () => {
    const h = edit(makeDocx(P(R('one')) + TBL(1, TR(TC(P(CHAR('begin') + INSTR + CHAR('separate') + R('two')))) + TR(TC(P(R('three') + CHAR('end'))))) + P(R('end'))));
    remove(h, 1);
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), P(R('end')), SECT]);
  });
  it('is not one the editor never showed: rows that stand in a content control', () => {
    const hidden = TBL(1, `<w:sdt><w:sdtContent>${TR(TC(P(R('repeated'))))}</w:sdtContent></w:sdt>`);
    const h = edit(makeDocx(P(R('one')) + hidden + P(R('end'))));
    expect(h.view.state.doc.child(1).childCount).toBe(0); // nothing on screen
    remove(h, 1);
    h.view.dispatch(h.view.state.tr.insertText('+', find(h, 'one') + 3));
    expect(bodyBlocks(h.save())).toEqual([P(R('one+')), hidden, P(R('end')), SECT]);
  });
  it('does not lend its form to a table pasted from elsewhere', () => {
    const h = edit(makeDocx(table('old') + P(R('end'))));
    remove(h, 0);
    select(h, find(h, 'end') + 3);
    paste(h, '<table><tr><td>new</td></tr></table>');
    const out = bodyBlocks(h.save()).join('');
    expect(out).toContain('new');
    expect(out).not.toMatch(/old|TableGrid|111111/);
  });
  it('stays with its own form when it was cut and pasted elsewhere, even with no text in it', () => {
    const form = TBL(2, TR(TC(P(''), shade('EEEEEE')) + TC(P(''), shade('DDDDDD'))));
    const h = edit(makeDocx(P(R('one')) + form + P(R('end'))));
    const html = cut(h, ...block(h, 1));
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), P(R('end')), form, SECT]);
  });
});

describe('a table made in the editor', () => {
  const GRID = (cols: number): string => `<w:tblGrid>${`<w:gridCol w:w="${Math.floor(9360 / cols)}"/>`.repeat(cols)}</w:tblGrid>`;
  const LINE = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('');
  const NEW = (cols: number, rows: string): string =>
    `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${LINE}</w:tblBorders></w:tblPr>${GRID(cols)}${rows}</w:tbl>`;
  const shaded = (fill: string): string => `<w:tcW w:w="2000" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/>`;

  it('is in the file when it was pasted, with its merged cells', () => {
    const h = edit(makeDocx(P(R('one')) + P(R('end'))));
    select(h, find(h, 'one') + 3);
    paste(h, '<table><tr><th colspan="2">Head</th></tr><tr><td rowspan="2">A</td><td><b>B</b></td></tr><tr><td>C</td></tr></table>');
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), NEW(2,
      TR(TC(P(R('Head')), '<w:gridSpan w:val="2"/>'))
      + TR(TC(P(R('A')), '<w:vMerge w:val="restart"/>') + TC(P(R('B', '<w:b/>'))))
      + TR(TC(P(''), '<w:vMerge/>') + TC(P(R('C'))))), P(R('end')), SECT]);
  });
  it('is in the file when it was pasted into a list, or into a cell of another table', () => {
    const h = edit(makeDocx(L('item', 1) + P(R('mid')) + TBL(1, TR(TC(P(R('cell'))))) + P(R('end'))));
    const node = edit(makeDocx(TBL(1, TR(TC(P(R('NEW'))))))).view.state.doc.child(0);
    h.view.dispatch(h.view.state.tr.insert(find(h, 'cell') + 5, node));
    h.view.dispatch(h.view.state.tr.insert(find(h, 'item') + 5, node));
    const out = bodyBlocks(h.save());
    expect(out[0]).toBe(L('item', 1));
    expect(out[1]).toBe(NEW(1, TR(TC(P(R('NEW'))))));
    expect(out[3]).toBe(TBL(1, TR(TC(P(R('cell')) + NEW(1, TR(TC(P(R('NEW'))))) + P('')))));
  });
  it('is a second table with the same form when it is a copy, and the first is not touched', () => {
    const head = TR(TC(P(R('H1'), '<w:jc w:val="center"/>'), shaded('111111')) + TC(P(R('H2')), shaded('222222')), '<w:tblHeader/>');
    const own = TBL(2, head + TR(TC(P(R('a')), shaded('EEEEEE')) + TC(P(R('b')))));
    const h = edit(makeDocx(own + P(R('end'))));
    const html = copy(h, 0, h.view.state.doc.child(0).nodeSize);
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([own, P(R('end')), own, SECT]);
  });
  it('is read back as the same table', () => {
    const h = edit(makeDocx(P(R('one'))));
    select(h, find(h, 'one') + 3);
    paste(h, '<table><tr><td>A</td><td>B</td></tr></table>');
    const again = edit(h.save());
    expect(again.view.state.doc.child(1).type.name).toBe('table');
    expect(part(again.save())).toBe(part(h.save()));
  });
});

describe('a paragraph with a link inside the document', () => {
  const CHAR = (kind: string): string => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const INSTR = (code: string): string => `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`;
  const link = (text: string, to = '_Toc1'): string => `<w:hyperlink w:anchor="${to}" w:history="1">${text}</w:hyperlink>`;
  const PAGE = CHAR('begin') + INSTR('PAGEREF _Toc1') + CHAR('separate') + R('3') + CHAR('end');
  const entry = (text: string, before = '', after = ''): string =>
    P(`${before}${link(`${R(text)}<w:r><w:tab/></w:r>${PAGE}`)}${after}`, '<w:pStyle w:val="TOC1"/>');
  const isLink = (text: string) => (n: PMNode): boolean => n.type.name === 'docx_link' && (n.attrs.text as string).includes(text);
  const remove = (h: DocxEditorHandle, text: string): void => { const at = find(h, isLink(text)); h.view.dispatch(h.view.state.tr.delete(at, at + 1)); };

  it('is gone from the file when it is deleted, in the body and in a cell', () => {
    const h = edit(makeDocx(P(R('one')) + P(link(R('jump'))) + TBL(1, TR(TC(P(link(R('leap')))))) + P(R('end'))));
    remove(h, 'jump');
    h.view.dispatch(h.view.state.tr.replaceWith(find(h, isLink('leap')), find(h, isLink('leap')) + 1, h.view.state.schema.nodes.paragraph.create()));
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), TBL(1, TR(TC(P('')))), P(R('end')), SECT]);
  });
  it('is shown with all its words, so that nothing unseen goes with it', () => {
    const h = edit(makeDocx(P(R('See ') + link(R('section 2')) + R(' and ') + link(R('section 3'), '_Toc2') + R('.')) + P(R('end'))));
    expect(h.view.dom.querySelector('.docx-link-ro')?.textContent).toBe('See section 2 and section 3.');
  });
  it('leaves the start and the end of the table of contents it was an entry of', () => {
    const start = CHAR('begin') + INSTR('TOC \\o') + CHAR('separate');
    const h = edit(makeDocx(entry('First', start) + entry('Second') + entry('Third', '', CHAR('end')) + P(R('end'))));
    remove(h, 'First');
    remove(h, 'Third');
    expect(bodyBlocks(h.save())).toEqual([
      P(start, '<w:pStyle w:val="TOC1"/>'), entry('Second'), P(CHAR('end'), '<w:pStyle w:val="TOC1"/>'), P(R('end')), SECT]);
  });
  it('leaves the section break it held', () => {
    const h = edit(makeDocx(P(R('one')) + P(link(R('jump')), SECT) + P(R('end'))));
    remove(h, 'jump');
    expect(bodyBlocks(h.save())).toEqual([P(R('one'), SECT), P(R('end')), SECT]);
  });
  it('leaves the target another link or field points at, and takes a target nobody uses', () => {
    const mark = (id: number, name: string): string => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${R(name)}<w:bookmarkEnd w:id="${id}"/>`;
    const rest = P(link(R('back'), 'used')) + P(R('page ') + CHAR('begin') + INSTR('PAGEREF counted \\h') + CHAR('separate') + R('1') + CHAR('end'));
    const h = edit(makeDocx(P(mark(1, 'used') + mark(2, 'counted') + mark(3, 'unused') + link(R('jump'), 'unused')) + rest));
    remove(h, 'jump');
    const target = (id: number, name: string): string[] => [`<w:bookmarkStart w:id="${id}" w:name="${name}"/>`, `<w:bookmarkEnd w:id="${id}"/>`];
    expect(bodyBlocks(h.save()).join('')).toBe([...target(1, 'used'), ...target(2, 'counted'), rest, SECT].join(''));
  });
  it('arrives whole when it is cut and pasted elsewhere', () => {
    const own = P('<w:bookmarkStart w:id="1" w:name="x"/>' + R('See ') + link(R('section 2')) + '<w:bookmarkEnd w:id="1"/>', '<w:jc w:val="center"/>');
    const h = edit(makeDocx(own + P(R('mid')) + TBL(1, TR(TC(P(R('cell'))))) + P(R('end'))));
    const html = cut(h, 0, 1);
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([P(R('mid')), TBL(1, TR(TC(P(R('cell'))))), P(R('end')), own, SECT]);
    const at = find(h, isLink('section 2'));
    const again = cut(h, at, at + 1);
    select(h, find(h, 'cell') + 4);
    paste(h, again);
    expect(bodyBlocks(h.save())).toEqual([P(R('mid')), TBL(1, TR(TC(P(R('cell')) + own))), P(R('end')), SECT]);
  });
  it('is a working link again when it is copied, without its target twice', () => {
    const inner = R('See ') + link(R('section 2'));
    const own = P(`<w:bookmarkStart w:id="1" w:name="x"/>${inner}<w:bookmarkEnd w:id="1"/>`, '<w:jc w:val="center"/>');
    const h = edit(makeDocx(own + P(R('end'))));
    const html = copy(h, 0, 1);
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([own, P(R('end')), P(inner, '<w:jc w:val="center"/>'), SECT]);
  });
  it('is pasted into another document as its words', () => {
    const html = copy(edit(makeDocx(entry('First') + P(R('x')))), 0, 1);
    const h = edit(makeDocx(P(R('end'))));
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([P(R('end')), P('<w:r><w:t xml:space="preserve">First</w:t><w:tab/><w:t xml:space="preserve">3</w:t></w:r>'), SECT]);
  });
});
