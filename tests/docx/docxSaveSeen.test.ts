/**
 * The saved file says what the editor shows: a block the user deleted is gone, one made or pasted in the
 * editor is there, and a cut and paste inside the editor loses nothing on the way.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { TextSelection } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { CellSelection, mergeCells, splitCell } from 'prosemirror-tables';
import { docxSchema } from '../../src/docx/docxSchema';
import { docModelToPdfBytes } from '../../src/docx/docxToPdf';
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

/** From and to of the top-level block `i`. */
const block = (h: DocxEditorHandle, i: number): [number, number] => {
  let at = 0;
  for (let k = 0; k < i; k++) at += h.view.state.doc.child(k).nodeSize;
  return [at, at + h.view.state.doc.child(i).nodeSize];
};
const remove = (h: DocxEditorHandle, i: number): void => { h.view.dispatch(h.view.state.tr.delete(...block(h, i))); };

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

describe('pasted text the document has no form for', () => {
  it('is saved as plain paragraphs: a quotation, lines of code, one in a cell', () => {
    const h = edit(makeDocx(P(R('Last '))));
    select(h, find(h, 'Last ') + 5);
    paste(h, '<p>a</p><blockquote><p>quoted</p><ul><li>point</li></ul></blockquote><hr><pre>one\n  two</pre><table><tr><td><blockquote>deep</blockquote></td></tr></table><p>z</p>');
    const words = bodyBlocks(h.save()).map(x => x.replace(/<w:br\/>/g, '|').replace(/<[^>]*>/g, ''));
    expect(words).toEqual(['Last a', 'quoted', 'point', 'one|  two', 'deep', 'z', '']);
  });
});

describe('the address of a link', () => {
  const A = (rId: string, inner: string): string => `<w:hyperlink r:id="${rId}">${inner}</w:hyperlink>`;
  const LINKS = { rId30: 'tel:+3312345', rId31: 'file:///S:/share/x.docx', rId32: 'sms:+331', rId33: 'skype:bob?call' };
  const hrefs = (h: DocxEditorHandle): (string | null)[] => Array.from(h.view.dom.querySelectorAll('a'), a => a.getAttribute('href'));
  /** Cut the first paragraph's text and paste it after "Last ". */
  const moveFirst = (h: DocxEditorHandle): void => {
    const html = cut(h, 1, h.view.state.doc.child(0).nodeSize - 1);
    select(h, find(h, 'Last ') + 5);
    paste(h, html);
  };

  it.each(Object.keys(LINKS))('of the document stays when the text is cut and pasted inside the editor (%s)', rId => {
    const inner = R('call ', '<w:b/>') + R('me');
    const h = edit(makeDocx(P(A(rId, inner)) + P(R('Last ')), LINKS));
    moveFirst(h);
    expect(bodyBlocks(h.save())[1]).toBe(P(R('Last ') + A(rId, inner)));
  });
  it('is still dropped when it comes from elsewhere, even when it bears the mark of the editor', () => {
    const h = edit(makeDocx(P(A('rId30', R('call'))) + P(R('Last ')), LINKS));
    const own = /data-docx-run="([^"]+)"/.exec(copy(h, 1, 5))?.[1] ?? '';
    expect(own).not.toBe('');
    select(h, find(h, 'Last ') + 5);
    for (const [href, id] of [['tel:+3312345', ''], ['file:///S:/share/x.docx', ''], ['tel:+3312345', 'abc-1:5'], ['tel:+999', own], ['file://evil/x', own], ['sms:+331', own]]) {
      paste(h, `<p><a href="${href}"><span data-docx-run="${id}">x</span></a></p>`);
    }
    expect(hrefs(h)).toEqual(['tel:+3312345']);
  });
  it.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'java&#9;script:alert(1)', 'data:text/html,x', 'vbscript:x'])('never comes through a paste when it is a script: %s', url => {
    const h = edit(makeDocx(P(A('rId30', R('run'))) + P(R('Last ')), { rId30: url }));
    moveFirst(h);
    expect(hrefs(h)).toEqual([]);
    expect(bodyBlocks(h.save())[1]).toBe(P(R('Last ') + R('run')));
  });
});

describe('a table the user deleted', () => {
  const shade = (fill: string): string => `<w:tcW w:w="2000" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/>`;
  const table = (text: string, fill = '111111'): string => TBL(1, TR(TC(P(R(text)), shade(fill))));
  const CHAR = (kind: string): string => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const INSTR = '<w:r><w:instrText xml:space="preserve"> TOC </w:instrText></w:r>';
  /** Position and size of the `i`-th top-level block. */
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

describe('two tables next to each other, which Word shows as one', () => {
  const T = (text: string): string => TBL(1, TR(TC(P(R(text)))));
  const kinds = (h: DocxEditorHandle): string[] => bodyBlocks(h.save()).map(x => (/^<w:tbl/.test(x) ? (/<w:t [^>]*>([^<]*)/.exec(x)?.[1] ?? '') : x));

  it('get an empty paragraph between them when they were pasted so', () => {
    const h = edit(makeDocx(P(R('one')) + P(R('end'))));
    select(h, find(h, 'one') + 3);
    paste(h, '<table><tr><td>A</td></tr></table><table><tr><td>B</td></tr></table>');
    expect(kinds(h)).toEqual([P(R('one')), 'A', P(''), 'B', P(R('end')), SECT]);
  });
  it('get one when a table was put beside one of the file, in a cell too', () => {
    const h = edit(makeDocx(T('A') + P(R('mid')) + TBL(1, TR(TC(T('in') + P(R('cell'))))) + P(R('end'))));
    const node = edit(makeDocx(T('NEW'))).view.state.doc.child(0);
    h.view.dispatch(h.view.state.tr.insert(find(h, 'cell') - 1, node));
    h.view.dispatch(h.view.state.tr.insert(block(h, 0)[1], node));
    const out = bodyBlocks(h.save());
    expect(out.slice(0, 4).map(x => x.slice(0, 6))).toEqual(['<w:tbl', '<w:p/>', '<w:tbl', '<w:p><']);
    expect(out[4]).toMatch(/in<\/w:t><\/w:r><\/w:p><\/w:tc><\/w:tr><\/w:tbl><w:p\/><w:tbl>.*NEW/);
  });
  it('get one when what stood between them was deleted, past a bookmark', () => {
    const mark = '<w:bookmarkStart w:id="1" w:name="m"/>';
    const h = edit(makeDocx(T('A') + mark + P(R('mid')) + T('B') + P(`<w:bookmarkEnd w:id="1"/>${R('end')}`)));
    remove(h, 1);
    expect(kinds(h)).toEqual(['A', mark, P(''), 'B', P(`<w:bookmarkEnd w:id="1"/>${R('end')}`), SECT]);
  });
  it('get none when they stand so in the file: it is untouched, or edited elsewhere, or loses one of them', () => {
    const body = T('A') + T('B') + T('C') + P(R('end'));
    const h = edit(makeDocx(body));
    expect(part(h.save())).toBe(part(makeDocx(body)));
    h.view.dispatch(h.view.state.tr.insertText('+', find(h, 'end') + 3));
    expect(kinds(h)).toEqual(['A', 'B', 'C', P(R('end+')), SECT]);
    remove(h, 1);
    expect(kinds(h)).toEqual(['A', 'C', P(R('end+')), SECT]);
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
  const removeLink = (h: DocxEditorHandle, text: string): void => { const at = find(h, isLink(text)); h.view.dispatch(h.view.state.tr.delete(at, at + 1)); };

  it('is gone from the file when it is deleted, in the body and in a cell', () => {
    const h = edit(makeDocx(P(R('one')) + P(link(R('jump'))) + TBL(1, TR(TC(P(link(R('leap')))))) + P(R('end'))));
    removeLink(h, 'jump');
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
    removeLink(h, 'First');
    removeLink(h, 'Third');
    expect(bodyBlocks(h.save())).toEqual([
      P(start, '<w:pStyle w:val="TOC1"/>'), entry('Second'), P(CHAR('end'), '<w:pStyle w:val="TOC1"/>'), P(R('end')), SECT]);
  });
  it('leaves the section break it held', () => {
    const h = edit(makeDocx(P(R('one')) + P(link(R('jump')), SECT) + P(R('end'))));
    removeLink(h, 'jump');
    expect(bodyBlocks(h.save())).toEqual([P(R('one'), SECT), P(R('end')), SECT]);
  });
  it('leaves the target another link or field points at, and takes a target nobody uses', () => {
    const mark = (id: number, name: string): string => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${R(name)}<w:bookmarkEnd w:id="${id}"/>`;
    const rest = P(link(R('back'), 'used')) + P(R('page ') + CHAR('begin') + INSTR('PAGEREF counted \\h') + CHAR('separate') + R('1') + CHAR('end'));
    const h = edit(makeDocx(P(mark(1, 'used') + mark(2, 'counted') + mark(3, 'unused') + link(R('jump'), 'unused')) + rest));
    removeLink(h, 'jump');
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
  it('moved past the end of the contents field it opens leaves the field where it was', () => {
    const start = CHAR('begin') + '<w:r><w:instrText> TOC </w:instrText></w:r>' + CHAR('separate');
    const h = edit(makeDocx(P(start + link(R('entry1'))) + P(link(R('entry2')) + CHAR('end')) + P(R('end'))));
    const at = find(h, isLink('entry1'));
    const html = cut(h, at, at + 1);
    select(h, find(h, 'end') + 3);
    paste(h, html);
    const out = part(h.save());
    expect(Array.from(out.matchAll(/fldCharType="(\w+)"/g), m => m[1])).toEqual(['begin', 'separate', 'end']);
    expect(bodyBlocks(h.save()).slice(1)).toEqual([P(link(R('entry2')) + CHAR('end')), P(R('end')), P(link(R('entry1'))), SECT]);
  });
  it('stays as it is, with its target, when a copy of it is pasted above it', () => {
    const inner = link(R('jump'));
    const own = P(`<w:bookmarkStart w:id="1" w:name="x"/>${inner}<w:bookmarkEnd w:id="1"/>`);
    const h = edit(makeDocx(P(R('one')) + P(R('two')) + own + P(R('end'))));
    const at = find(h, isLink('jump'));
    const html = copy(h, at, at + 1);
    select(h, find(h, 'one') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), P(inner), P(R('two')), own, P(R('end')), SECT]);
  });
  it('is pasted into another document as its words', () => {
    const html = copy(edit(makeDocx(entry('First') + P(R('x')))), 0, 1);
    const h = edit(makeDocx(P(R('end'))));
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([P(R('end')), P('<w:r><w:t xml:space="preserve">First</w:t><w:tab/><w:t xml:space="preserve">3</w:t></w:r>'), SECT]);
  });
});

describe('a picture in a table cell', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  const picture = (h: DocxEditorHandle, widthPt = 60, heightPt = 30): PMNode =>
    h.view.state.schema.nodes.docx_image.create({ dataB64: PNG, mime: 'image/png', widthPt, heightPt });
  const isPicture = (n: PMNode): boolean => n.type.name === 'docx_image';
  const put = (h: DocxEditorHandle, at: number, n: PMNode): void => { h.view.dispatch(h.view.state.tr.insert(at, n)); };
  const drop = (h: DocxEditorHandle, at: number): void => { h.view.dispatch(h.view.state.tr.delete(at, at + 1)); };
  const media = (bytes: Uint8Array): string[] => Object.keys(parts(bytes)).filter(k => k.startsWith('word/media/'));
  /** A drawing of a kind the editor cannot show. */
  const CHART = '<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="7" name="Chart"/></wp:inline></w:drawing></w:r>';

  it('is saved in that cell when it was placed there, and shown there when the file is opened again', () => {
    const body = P(R('one')) + TBL(2, TR(TC(P(R('left'))) + TC(P(R('right'))))) + P(R('end'));
    const h = edit(makeDocx(body));
    put(h, find(h, 'left') + 5, picture(h));
    const saved = h.save();
    const was = bodyBlocks(makeDocx(body));
    const now = bodyBlocks(saved);
    expect([now[0], now[2]]).toEqual([was[0], was[2]]);
    const inCell = /^<w:tbl>.*?<w:tr><w:tc><w:p>.*?left.*?<\/w:p>(<w:p>.*?<\/w:p>)<\/w:tc><w:tc>.*?right/.exec(now[1])?.[1] ?? '';
    expect(inCell).toContain('<wp:extent cx="762000" cy="381000"/>');
    const rId = /r:embed="(\w+)"/.exec(inCell)?.[1] ?? '';
    expect(part(saved, 'word/_rels/document.xml.rels')).toMatch(new RegExp(`Id="${rId}"[^>]*Target="media/image1.png"`));
    expect(media(saved)).toEqual(['word/media/image1.png']);

    const again = edit(saved);
    const shown = again.view.state.doc.nodeAt(find(again, isPicture));
    expect([shown?.attrs.dataB64, shown?.attrs.widthPt, shown?.attrs.heightPt]).toEqual([PNG, 60, 30]);
    expect(parts(again.save())).toEqual(parts(saved));
  });
  it('is saved after the item when it was placed in a list', () => {
    const h = edit(makeDocx(L('item', 1) + P(R('end'))));
    put(h, find(h, 'item') + 5, picture(h));
    const out = bodyBlocks(h.save());
    expect(out[0]).toBe(L('item', 1));
    expect(out[1]).toContain('<w:drawing>');
    expect(out.slice(2)).toEqual([P(R('end')), SECT]);
  });
  it('has a number of its own beside the other pictures', () => {
    const h = edit(makeDocx(P(DRAWING) + TBL(1, TR(TC(P(R('cell'))))) + P(R('end'))));
    put(h, find(h, 'cell') + 5, picture(h));
    put(h, h.view.state.doc.content.size, picture(h));
    expect(Array.from(part(h.save()).matchAll(/<wp:docPr id="(\d+)"/g), x => x[1])).toEqual(['1', '2', '3']);
  });

  const HELD = TBL(1, TR(TC(P(DRAWING) + P(R('text')))));
  it('that was already in the file is shown, stays when the text next to it changes, and is resized', () => {
    const h = edit(makeDocx(HELD + P(R('end'))));
    const at = find(h, isPicture);
    h.view.dispatch(h.view.state.tr.insertText('+', find(h, 'text') + 4));
    expect(bodyBlocks(h.save())[0]).toBe(HELD.replace('text', 'text+'));
    h.view.dispatch(h.view.state.tr.setNodeMarkup(at, undefined, { ...h.view.state.doc.nodeAt(at)?.attrs, widthPt: 36, heightPt: 36 }));
    expect(bodyBlocks(h.save())[0]).toBe(HELD.replace('text', 'text+').replace('cx="914400" cy="914400"', 'cx="457200" cy="457200"'));
  });
  it('is gone from the file when it is deleted, and whole in its new place when it is moved', () => {
    const bytes = makeDocx(HELD + P(R('end')));
    const gone = edit(bytes);
    drop(gone, find(gone, isPicture));
    expect(bodyBlocks(gone.save())[0]).toBe(TBL(1, TR(TC(P(R('text'))))));
    expect(media(gone.save())).toEqual([]);

    const h = edit(bytes);
    const at = find(h, isPicture);
    const html = cut(h, at, at + 1);
    select(h, find(h, 'end') + 3);
    paste(h, html);
    expect(bodyBlocks(h.save())).toEqual([TBL(1, TR(TC(P(R('text'))))), P(R('end')), P(DRAWING), SECT]);
    expect(media(h.save())).toEqual(['word/media/image1.png']);
  });
  it('keeps its size when it is copied, in the cell or outside of it', () => {
    const h = edit(makeDocx(HELD + P(DRAWING) + P(R('end'))));
    const at = find(h, isPicture);
    const html = copy(h, at, at + 1) + copy(h, h.view.state.doc.child(0).nodeSize, h.view.state.doc.child(0).nodeSize + 1);
    select(h, find(h, 'end') + 3);
    paste(h, html);
    const out = bodyBlocks(h.save());
    expect(out.slice(0, 3)).toEqual([HELD, P(DRAWING), P(R('end'))]);
    expect(out.slice(3).join('').match(/<wp:extent [^>]*>/g)).toEqual(['<wp:extent cx="914400" cy="914400"/>', '<wp:extent cx="914400" cy="914400"/>']);
  });
  it('of a kind that cannot be shown leaves a sign, by which it is deleted or moved', () => {
    const bytes = makeDocx(TBL(1, TR(TC(P(CHART) + P(R('text'))))) + P(CHART) + P(R('end')));
    const h = edit(bytes);
    expect(Array.from(h.view.dom.querySelectorAll('.docx-link-ro'), a => a.textContent)).toEqual(['▣', '▣']);
    const inCell = find(h, n => n.type.name === 'docx_link');
    const [a, b] = [cut(h, inCell, inCell + 1), cut(h, h.view.state.doc.child(0).nodeSize, h.view.state.doc.child(0).nodeSize + 1)];
    expect(bodyBlocks(h.save())).toEqual([TBL(1, TR(TC(P(R('text'))))), P(R('end')), SECT]);
    select(h, find(h, 'end') + 3);
    paste(h, a);
    select(h, find(h, 'text') + 4);
    paste(h, b);
    expect(bodyBlocks(h.save())).toEqual([TBL(1, TR(TC(P(R('text')) + P(CHART)))), P(R('end')), P(CHART), SECT]);
  });
  it('is drawn in the exported PDF; one the editor cannot show is counted, so that the user is told', async () => {
    const h = edit(makeDocx(HELD + P(DRAWING) + P(R('end'))));
    expect((await docModelToPdfBytes(h.getModel())).skippedImages).toBe(0);
    const chart = edit(makeDocx(TBL(1, TR(TC(P(CHART)))) + P(CHART) + P(R('end'))));
    expect((await docModelToPdfBytes(chart.getModel())).skippedImages).toBe(2);
  });
});

describe('a picture of the body', () => {
  it('stays on its side of a bookmark that stands between two paragraphs', () => {
    const mark = '<w:bookmarkStart w:id="1" w:name="x"/><w:bookmarkEnd w:id="1"/>';
    const bytes = makeDocx(P(DRAWING) + mark + P(R('mid')) + mark.replaceAll('"1"', '"2"') + P(DRAWING) + P(R('end')));
    const h = edit(bytes);
    expect(part(h.save())).toBe(part(bytes));
    h.view.dispatch(h.view.state.tr.insertText('+', find(h, 'end') + 3));
    expect(part(h.save())).toBe(part(bytes).replace('end<', 'end+<'));
  });
});

describe('splitting an empty merged cell', () => {
  /** Every cell of the saved file, by the tags of its children. */
  const cells = (bytes: Uint8Array) => Array.from(new DOMParser().parseFromString(part(bytes, 'word/document.xml'), 'application/xml')
    .getElementsByTagName('w:tc')).map(tc => Array.from(tc.children).map(e => e.tagName).filter(tag => tag !== 'w:tcPr'));

  it('writes a paragraph in both cells: without one, Word calls the file damaged', () => {
    const h = edit(makeDocx(TBL(2, TR(TC('<w:p/>', '<w:gridSpan w:val="2"/>')) + TR(TC(P('a')) + TC(P('b')))) + P('end') + SECT));
    select(h, find(h, n => n.type.name === 'table_cell') + 2);
    expect(splitCell(h.view.state, h.view.dispatch)).toBe(true);
    expect(cells(h.save())).toEqual([['w:p'], ['w:p'], ['w:p'], ['w:p']]);
  });

  it('merged in the editor and split again', () => {
    const h = edit(makeDocx(TBL(2, TR(TC('<w:p/>') + TC('<w:p/>'))) + P('end') + SECT));
    const at: number[] = [];
    h.view.state.doc.descendants((n, pos) => { if (n.type.name === 'table_cell') at.push(pos); });
    h.view.dispatch(h.view.state.tr.setSelection(CellSelection.create(h.view.state.doc, at[0], at[1])));
    expect(mergeCells(h.view.state, h.view.dispatch)).toBe(true);
    h.save();
    expect(splitCell(h.view.state, h.view.dispatch)).toBe(true);
    expect(cells(h.save())).toEqual([['w:p'], ['w:p']]);
  });
});

it('a font name cannot add styles of its own to the editor', () => {
  const css = (family: string): string => {
    const spec = docxSchema.marks.fontFamily.spec.toDOM?.(docxSchema.marks.fontFamily.create({ family }), true) as unknown as [string, { style: string }];
    const el = document.createElement('span');
    el.setAttribute('style', spec[1].style);
    return `${el.style.length} ${el.style.fontFamily} ${el.style.backgroundImage}`;
  };
  expect(css('a;background-image:url(https://x.example/a.png)')).toMatch(/^1 .*url.* $/);
  expect(css('a";background-image:url(https://x.example/a.png);x:"')).toMatch(/^1 /);
  expect(css('Times New Roman')).toContain('Times New Roman');
  expect(css('Arial, sans-serif')).toBe('1 Arial, sans-serif ');
});
