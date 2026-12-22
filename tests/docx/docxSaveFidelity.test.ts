/**
 * What a save may change: only what the user changed. Opened and saved with no edit, a document keeps
 * the very same bytes in every part; after an edit, every paragraph the user did not touch is the same
 * and the one they did keeps everything in it that is not text.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { TextSelection, type Command } from 'prosemirror-state';
import { splitBlock, joinBackward, deleteSelection } from 'prosemirror-commands';
import { addRowAfter, addColumnAfter, deleteRow, deleteColumn, mergeCells, deleteCellSelection, CellSelection } from 'prosemirror-tables';
import type { Node as PMNode } from 'prosemirror-model';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { docxSchema } from '../../src/docx/docxSchema';
import { makeDocx, part, parts, bodyBlocks, P, R, L, TC, TR, TBL, SECT, DRAWING } from './docxPackage';

const open: DocxEditorHandle[] = [];
afterEach(() => { for (const h of open.splice(0)) h.destroy(); document.body.innerHTML = ''; });

function edit(bytes: Uint8Array): DocxEditorHandle {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const h = mountDocxEditor(host, bytes);
  open.push(h);
  return h;
}
/** Position just after the first occurrence of `text`. */
function after(h: DocxEditorHandle, text: string): number {
  let at = -1;
  h.view.state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && (n.text ?? '').includes(text)) at = pos + (n.text ?? '').indexOf(text) + text.length;
  });
  if (at < 0) throw new Error(`"${text}" is not in the editor`);
  return at;
}
const before = (h: DocxEditorHandle, text: string): number => after(h, text) - text.length;
function type(h: DocxEditorHandle, where: number, text: string): void { h.view.dispatch(h.view.state.tr.insertText(text, where)); }
function caret(h: DocxEditorHandle, pos: number): void { h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, pos))); }
function run(h: DocxEditorHandle, cmd: Command): void { if (!cmd(h.view.state, h.view.dispatch)) throw new Error('command refused'); }
/** Delete the top-level block holding `text`. */
function removeBlock(h: DocxEditorHandle, text: string): void {
  const $p = h.view.state.doc.resolve(after(h, text));
  h.view.dispatch(h.view.state.tr.delete($p.before(1), $p.after(1)));
}
/** Select a text range, as a drag does. */
function select(h: DocxEditorHandle, from: number, to: number): void {
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, from, to)));
}
/** Paste clipboard HTML over the selection, through the editor's own paste handling. */
function paste(h: DocxEditorHandle, html: string): void {
  const ev = Object.assign(new Event('paste'), { clipboardData: { files: [], items: [], getData: () => '' } });
  h.view.pasteHTML(html, ev as unknown as ClipboardEvent);
}
const count = (s: string, what: string): number => s.split(what).length - 1;

const FIELD = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF x </w:instrText></w:r>'
  + '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
const FOOTNOTE = '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="2"/></w:r>';
const INS = '<w:ins w:id="5" w:author="A"><w:r><w:t>INSERTED</w:t></w:r></w:ins>';
const DEL = '<w:del w:id="6" w:author="A"><w:r><w:delText>GONE</w:delText></w:r></w:del>';
const MATH = '<m:oMath><m:r><m:t>a=b</m:t></m:r></m:oMath>';
const OBJECT = '<w:r><w:object><v:shape id="s"><v:imagedata r:id="rId50"/></v:shape></w:object></w:r>';
const TABS = '<w:r><w:t>Name:</w:t><w:tab/><w:t>John</w:t><w:tab/><w:t>Doe</w:t></w:r>';
const LINK = '<w:hyperlink r:id="rId30"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>Click here</w:t></w:r></w:hyperlink>';

const INDENTED_TABLE = TBL(3,
  TR(TC(P(R('Title')), '<w:gridSpan w:val="3"/>'))
  + TR(TC(P(R('A1'))) + TC(P(R('B1')), '<w:vMerge w:val="restart"/>') + TC(P(R('C1'))))
  + TR(TC(P(''), '<w:vMerge/>') + TC(P(R('C2 IMPORTANT'))), '<w:gridBefore w:val="1"/>'));

/** One paragraph per thing Word writes and the editor does not model. */
const KEEPS: Record<string, string> = {
  tabs: P(TABS),
  'line break': P('<w:r><w:t>line one</w:t><w:br/><w:t>line two</w:t></w:r>'),
  'page break': P('<w:r><w:br w:type="page"/></w:r>'),
  footnote: P(R('Claim') + FOOTNOTE + R(' continues.')),
  field: P(R('Page ') + FIELD + R(' end')),
  'tracked insertion': P(R('Keep ') + INS + R(' tail')),
  'tracked deletion': P(R('Was ') + DEL + R('here')),
  equation: P(R('Area ') + MATH + R(' done')),
  object: P(R('Fig ') + OBJECT),
  'hidden text': P(R('Visible ') + R('secret', '<w:vanish/>')),
  strike: P(R('plain ') + R('struck', '<w:strike/>') + R(' H') + R('2', '<w:vertAlign w:val="subscript"/>') + R('O')),
  highlight: P(R('hl', '<w:highlight w:val="yellow"/>') + R(' not highlighted')),
  'double underline': P(R('twice', '<w:u w:val="double" w:color="FF0000"/>')),
  theme: P(R('themed', '<w:rFonts w:asciiTheme="minorHAnsi"/><w:color w:val="4472C4" w:themeColor="accent1"/>')),
  link: P(LINK + R(' for details')),
  'simple field': P(R('On ') + '<w:fldSimple w:instr=" DATE "><w:r><w:t>today</w:t></w:r></w:fldSimple>' + R(' ok')),
  'content control': P(R('Pick ') + '<w:sdt><w:sdtPr><w:tag w:val="t"/></w:sdtPr><w:sdtContent><w:r><w:t>one</w:t></w:r></w:sdtContent></w:sdt>' + R(' now')),
  bookmark: P('<w:bookmarkStart w:id="1" w:name="x"/>' + R('marked') + '<w:bookmarkEnd w:id="1"/>' + R(' text')),
  comment: P(R('a ') + '<w:commentRangeStart w:id="3"/>' + R('noted') + '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>' + R(' b')),
  'heading 4': P(R('Sub four'), '<w:pStyle w:val="Heading4"/>'),
  'letter list': L('letter a', 3) + L('letter b', 3),
  'two lists': L('a one', 1) + L('a two', 1) + P(R('between')) + L('b one', 2) + L('b two', 2),
  'sub-level list': P(R('x')) + L('L1 continues', 4, 1) + P(R('y')) + L('zero', 4, 0) + L('two deep', 4, 2),
  'numbered heading': L('Numbered heading', 5, 0, '<w:pStyle w:val="Heading1"/>'),
  'numbering off': P(R('not a list'), '<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>'),
  'merged table with an indented row': INDENTED_TABLE,
  section: P(R('portrait end'), SECT) + P(R('landscape')),
};
const LINKS = { rId30: 'https://example.com/a', rId31: 'tel:+3312345', rId32: 'file:///S:/share/x.docx', rId33: 'annex/b.docx' };
const EVERYTHING = P(R('Chapter'), '<w:pStyle w:val="Heading1"/>') + Object.values(KEEPS).join('') + P(DRAWING) + P(R('Last'));

describe('open and save with no edit', () => {
  it.each(Object.entries(KEEPS))('%s: document.xml is byte-identical', (_name, xml) => {
    const bytes = makeDocx(P(R('Chapter'), '<w:pStyle w:val="Heading1"/>') + xml + P(R('Last')), LINKS);
    const saved = edit(bytes).save();
    expect(bodyBlocks(saved)).toEqual(bodyBlocks(bytes)); // says WHAT was lost
    expect(part(saved)).toBe(part(bytes));
  });
  it('every part of a document holding all of it is byte-identical', () => {
    const bytes = makeDocx(EVERYTHING, LINKS);
    expect(parts(edit(bytes).save())).toEqual(parts(bytes));
  });
  it('an edit undone by hand is no edit', () => {
    const bytes = makeDocx(EVERYTHING, LINKS);
    const h = edit(bytes);
    const at = after(h, 'Chapter');
    type(h, at, 'X');
    h.view.dispatch(h.view.state.tr.delete(at, at + 1));
    expect(part(h.save())).toBe(part(bytes));
  });
});

describe('editing one paragraph', () => {
  it('leaves every other block as it was', () => {
    const bytes = makeDocx(EVERYTHING, LINKS);
    const h = edit(bytes);
    type(h, after(h, 'Last'), ' word');
    const was = bodyBlocks(bytes);
    const now = bodyBlocks(h.save());
    expect(now).toHaveLength(was.length);
    expect(now.filter((b, i) => b !== was[i])).toEqual([expect.stringContaining('Last word')]);
  });

  const cases: [string, string, string, string][] = [
    // name, paragraph, text to type after, expected paragraph (with "+" typed)
    ['tabs', KEEPS.tabs, 'John', P('<w:r><w:t xml:space="preserve">Name:</w:t><w:tab/><w:t xml:space="preserve">John+</w:t><w:tab/><w:t xml:space="preserve">Doe</w:t></w:r>')],
    ['line break', KEEPS['line break'], 'line two', P('<w:r><w:t xml:space="preserve">line one</w:t><w:br/><w:t xml:space="preserve">line two+</w:t></w:r>')],
    ['footnote', KEEPS.footnote, 'Claim', P(R('Claim+') + FOOTNOTE + R(' continues.'))],
    ['field', KEEPS.field, 'Page ', P(R('Page +') + FIELD + R(' end'))],
    ['tracked insertion', KEEPS['tracked insertion'], ' tail', P(R('Keep ') + INS + R(' tail+'))],
    ['tracked deletion', KEEPS['tracked deletion'], 'here', P(R('Was ') + DEL + R('here+'))],
    ['equation', KEEPS.equation, ' done', P(R('Area ') + MATH + R(' done+'))],
    ['object', KEEPS.object, 'Fig ', P(R('Fig +') + OBJECT)],
    ['hidden text', KEEPS['hidden text'], 'Visible ', P(R('Visible +') + R('secret', '<w:vanish/>'))],
    ['strike', KEEPS.strike, 'plain ', P(R('plain +') + R('struck', '<w:strike/>') + R(' H') + R('2', '<w:vertAlign w:val="subscript"/>') + R('O'))],
    ['highlight', KEEPS.highlight, 'highlighted', P(R('hl', '<w:highlight w:val="yellow"/>') + R(' not highlighted+'))],
    ['double underline', KEEPS['double underline'], 'twice', P(R('twice+', '<w:u w:val="double" w:color="FF0000"/>'))],
    ['theme', KEEPS.theme, 'themed', P(R('themed+', '<w:rFonts w:asciiTheme="minorHAnsi"/><w:color w:val="4472C4" w:themeColor="accent1"/>'))],
    ['link', KEEPS.link, ' for details', P(LINK.replace('<w:t>', '<w:t xml:space="preserve">') + R(' for details+'))],
    ['simple field', KEEPS['simple field'], ' ok', KEEPS['simple field'].replace(' ok', ' ok+')],
    ['content control', KEEPS['content control'], ' now', KEEPS['content control'].replace(' now', ' now+')],
    ['bookmark', KEEPS.bookmark, ' text', KEEPS.bookmark.replace(' text', ' text+')],
    ['comment', KEEPS.comment, ' b', KEEPS.comment.replace(' b', ' b+')],
    ['heading 4', KEEPS['heading 4'], 'four', KEEPS['heading 4'].replace('four', 'four+')],
  ];
  it.each(cases)('%s: nothing but the text changes', (_name, xml, where, expected) => {
    const h = edit(makeDocx(P(R('First')) + xml + P(R('Last')), LINKS));
    type(h, after(h, where), '+');
    expect(bodyBlocks(h.save())).toEqual([P(R('First')), expected, P(R('Last')), SECT]);
  });

  it('bold on one word keeps the unmodelled formatting of that word and of the others', () => {
    const h = edit(makeDocx(P(R('plain ') + R('struck word', '<w:strike/>') + R(' end'))));
    h.view.dispatch(h.view.state.tr.addMark(before(h, 'struck'), after(h, 'struck'), docxSchema.marks.strong.create()));
    expect(bodyBlocks(h.save())[0]).toBe(P(R('plain ') + R('struck', '<w:b/><w:strike/>') + R(' word', '<w:strike/>') + R(' end')));
  });

  it('a tracked insertion, an equation and a field are shown, and can be deleted', () => {
    const h = edit(makeDocx(KEEPS['tracked insertion'] + KEEPS.equation + KEEPS.field));
    expect(h.view.dom.textContent).toContain('INSERTED');
    expect(h.view.dom.textContent).toContain('a=b');
    let at = -1;
    h.view.state.doc.descendants((n, pos) => { if (n.type.name === 'docx_atom' && n.attrs.kind === 'field') at = pos; });
    h.view.dispatch(h.view.state.tr.delete(at, at + 1));
    expect(bodyBlocks(h.save())[2]).toBe(P(R('Page ') + R(' end')));
  });

  it('a field spanning two paragraphs survives an edit of either', () => {
    const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
    const h = edit(makeDocx(P(begin + R('entry one')) + P(R('entry two') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>') + P(R('end'))));
    type(h, after(h, 'one'), '+');
    type(h, after(h, 'two'), '+');
    expect(bodyBlocks(h.save()).slice(0, 2)).toEqual([
      P(begin + R('entry one+')), P(R('entry two+') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>')]);
  });
});

describe('adding, removing, splitting and joining paragraphs', () => {
  const sections = P(R('portrait one')) + P(R('portrait end'), SECT) + P(R('landscape body'))
    + P(R('landscape end'), '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>') + P(R('tail'), '<w:jc w:val="center"/>');

  it('a paragraph added at the top moves nothing', () => {
    const bytes = makeDocx(sections);
    const h = edit(bytes);
    h.view.dispatch(h.view.state.tr.insert(0, docxSchema.node('paragraph', null, [docxSchema.text('NEW')])));
    expect(bodyBlocks(h.save())).toEqual([P(R('NEW')), ...bodyBlocks(bytes)]);
  });
  it('a paragraph added at the end goes before the final section properties', () => {
    const h = edit(makeDocx(P(R('one'))));
    caret(h, after(h, 'one'));
    run(h, splitBlock);
    type(h, h.view.state.selection.from, 'two');
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), expect.stringContaining('two'), SECT]);
  });
  it('a picture placed at the end goes before the final section properties', () => {
    const h = edit(makeDocx(P(DRAWING) + P(R('one'))));
    const { state } = h.view;
    const img = state.doc.child(0);
    const tr = state.tr.delete(0, img.nodeSize);
    h.view.dispatch(tr.insert(tr.doc.content.size, img));
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), expect.stringContaining('w:drawing'), SECT]);
  });
  it('deleting the first paragraph moves nothing', () => {
    const bytes = makeDocx(sections);
    const h = edit(bytes);
    removeBlock(h, 'portrait one');
    expect(bodyBlocks(h.save())).toEqual(bodyBlocks(bytes).slice(1));
  });
  it('deleting the last paragraph of a section keeps the section', () => {
    const h = edit(makeDocx(sections));
    removeBlock(h, 'portrait end');
    const out = bodyBlocks(h.save());
    expect(out[0]).toBe(P(R('portrait one'), SECT));
    expect(out).toHaveLength(5);
  });
  it('splitting the last paragraph of a section leaves the break on the second half', () => {
    const h = edit(makeDocx(sections));
    caret(h, before(h, ' end'));
    run(h, splitBlock);
    const out = bodyBlocks(h.save());
    expect(out.slice(1, 3)).toEqual([P(R('portrait')), P(R(' end'), SECT)]);
  });
  it('splitting a centred paragraph gives two centred paragraphs, each with its own marks', () => {
    const h = edit(makeDocx(P(R('Claim') + FOOTNOTE + R(' goes on') + '<w:bookmarkStart w:id="1" w:name="x"/><w:bookmarkEnd w:id="1"/>', '<w:jc w:val="center"/>')));
    caret(h, before(h, ' goes'));
    run(h, splitBlock);
    expect(bodyBlocks(h.save()).slice(0, 2)).toEqual([
      P(R('Claim') + FOOTNOTE, '<w:jc w:val="center"/>'),
      P(R(' goes on') + '<w:bookmarkStart w:id="1" w:name="x"/><w:bookmarkEnd w:id="1"/>', '<w:jc w:val="center"/>')]);
  });
  it('joining two paragraphs keeps what both held', () => {
    const h = edit(makeDocx(P(R('One')) + KEEPS.comment + P(R('Last'))));
    caret(h, before(h, 'a '));
    run(h, joinBackward);
    const out = bodyBlocks(h.save());
    expect(out[0]).toBe(P(R('One') + KEEPS.comment.slice('<w:p>'.length, -'</w:p>'.length)));
    expect(out).toEqual([out[0], P(R('Last')), SECT]);
  });
  it('replacing the whole document does not dress the new text in the old formatting', () => {
    const h = edit(makeDocx(P(R('old', '<w:strike/>'), '<w:jc w:val="center"/>') + P(R('old end'), SECT) + P(R('Last'))));
    const { state } = h.view;
    h.view.dispatch(state.tr.replaceWith(0, state.doc.content.size, docxSchema.node('paragraph', null, [docxSchema.text('NEW')])));
    expect(bodyBlocks(h.save())).toEqual([P(R('NEW'), SECT), SECT]);
  });
  it('a paragraph pasted twice does not write its footnote mark twice', () => {
    const h = edit(makeDocx(KEEPS.footnote + P(R('Last'))));
    const { state } = h.view;
    h.view.dispatch(state.tr.insert(state.doc.content.size, state.doc.child(0)));
    const xml = part(h.save());
    expect(count(xml, '<w:footnoteReference')).toBe(1);
    expect(count(xml, 'continues.')).toBe(2);
  });
});

describe('lists and headings', () => {
  it('a new item joins the list it was added to', () => {
    const h = edit(makeDocx(L('a one', 1) + P(R('between')) + L('letter a', 3) + L('letter b', 3)));
    caret(h, after(h, 'letter b'));
    h.view.someProp('handleKeyDown', f => f(h.view, new KeyboardEvent('keydown', { key: 'Enter' })));
    type(h, h.view.state.selection.from, 'letter c');
    const out = bodyBlocks(h.save());
    expect(out.slice(0, 4)).toEqual([L('a one', 1), P(R('between')), L('letter a', 3), L('letter b', 3)]);
    expect(out[4]).toContain('letter c');
    expect(out[4]).toContain('<w:numId w:val="3"/>');
  });
  it('indenting an item keeps its numbering and moves only its level', () => {
    const h = edit(makeDocx(L('a', 3) + L('b', 3) + L('c', 3)));
    caret(h, after(h, 'b'));
    h.view.someProp('handleKeyDown', f => f(h.view, new KeyboardEvent('keydown', { key: 'Tab' })));
    expect(bodyBlocks(h.save())).toEqual([L('a', 3), L('b', 3, 1), L('c', 3), SECT]);
  });
  it('a new heading and an untouched Heading 4 both keep their style', () => {
    const h = edit(makeDocx(P(R('Chapter')) + KEEPS['heading 4']));
    const sel = h.toolbarDom?.querySelector('select');
    caret(h, after(h, 'Chapter'));
    if (!sel) throw new Error('no block-type menu');
    sel.value = '1';
    sel.dispatchEvent(new Event('change'));
    expect(bodyBlocks(h.save()).slice(0, 2)).toEqual([P(R('Chapter'), '<w:pStyle w:val="Heading1"/>'), KEEPS['heading 4']]);
  });
  it('a letter list reads as a numbered list, not as bullets', () => {
    const h = edit(makeDocx(KEEPS['letter list']));
    expect(h.view.state.doc.child(0).type.name).toBe('ordered_list');
  });
});

describe('tables', () => {
  const cell = (doc: PMNode, text: string): number => {
    let at = -1;
    doc.descendants((n, pos) => { if (n.type.spec.tableRole === 'cell' && n.textContent === text) at = pos; });
    return at;
  };
  it('editing one cell of the indented-row table leaves the other cells alone', () => {
    const h = edit(makeDocx(INDENTED_TABLE + P(R('end'))));
    type(h, after(h, 'C2 IMPORTANT'), '+');
    expect(bodyBlocks(h.save())[0]).toBe(INDENTED_TABLE.replace('IMPORTANT', 'IMPORTANT+'));
  });
  it('adding a row keeps the rows, shading and tabs already there', () => {
    const shaded = TBL(2, TR(TC(P(TABS), '<w:shd w:val="clear" w:fill="FFFF00"/>') + TC(P(R('B')))));
    const h = edit(makeDocx(shaded + P(R('end'))));
    caret(h, after(h, 'Name:'));
    run(h, addRowAfter);
    const out = bodyBlocks(h.save())[0];
    expect(out.startsWith(shaded.slice(0, -'</w:tbl>'.length))).toBe(true);
    expect(count(out, '<w:tr>')).toBe(2);
    expect(count(out, '<w:tc>')).toBe(4);
  });
  it('a column added to the indented-row table keeps every text and the indent', () => {
    const h = edit(makeDocx(INDENTED_TABLE + P(R('end'))));
    caret(h, after(h, 'A1'));
    run(h, addColumnAfter);
    const out = bodyBlocks(h.save())[0];
    for (const text of ['Title', 'A1', 'B1', 'C1', 'C2 IMPORTANT']) expect(out).toContain(text);
    expect(out).toContain('<w:gridBefore w:val="1"/>');
    expect(count(out, '<w:gridCol ')).toBe(4);
    expect(out).toContain('<w:gridSpan w:val="4"/>');
  });
  it('deleting a row deletes that row only', () => {
    const rows = [TR(TC(P(R('r1'))) + TC(P(TABS))), TR(TC(P(R('r2'))) + TC(P(R('x')))), TR(TC(P(R('r3'))) + TC(KEEPS.footnote))];
    const h = edit(makeDocx(TBL(2, rows.join('')) + P(R('end'))));
    caret(h, after(h, 'r2'));
    run(h, deleteRow);
    expect(bodyBlocks(h.save())[0]).toBe(TBL(2, rows[0] + rows[2]));
  });
  it('merging two cells keeps the content of both', () => {
    const h = edit(makeDocx(TBL(2, TR(TC(KEEPS.footnote) + TC(P(R('B')))) + TR(TC(P(R('C'))) + TC(P(R('D'))))) + P(R('end'))));
    const { doc } = h.view.state;
    const first = cell(doc, 'Claim continues.');
    h.view.dispatch(h.view.state.tr.setSelection(CellSelection.create(doc, first, cell(doc, 'B'))));
    run(h, mergeCells);
    const out = bodyBlocks(h.save())[0];
    expect(out).toContain(`<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${KEEPS.footnote}${P(R('B'))}</w:tc></w:tr>`);
  });
});

describe('links', () => {
  const linked = (id: string, text: string): string => `<w:hyperlink r:id="${id}">${R(text)}</w:hyperlink>`;
  it('phone, file and relative links survive an edit of their paragraph', () => {
    const body = P(linked('rId31', 'call') + R(' ') + linked('rId32', 'share') + R(' ') + linked('rId33', 'annex') + R(' end'));
    const h = edit(makeDocx(body, LINKS));
    type(h, after(h, ' end'), '+');
    expect(bodyBlocks(h.save())[0]).toBe(body.replace(' end', ' end+'));
  });
  it('an unsafe NEW link is still written as plain text', () => {
    const h = edit(makeDocx(P(R('word'))));
    h.view.dispatch(h.view.state.tr.addMark(before(h, 'word'), after(h, 'word'), docxSchema.marks.link.create({ href: 'javascript:alert(1)' })));
    const out = h.save();
    expect(part(out)).not.toContain('w:hyperlink');
    expect(part(out, 'word/_rels/document.xml.rels')).not.toContain('javascript');
  });
});

describe('saving twice', () => {
  it('a picture deleted, saved, then brought back by undo is whole in the next save', () => {
    const bytes = makeDocx(P(R('before')) + P(DRAWING) + P(R('after')));
    const h = edit(bytes);
    const at = h.view.state.doc.child(0).nodeSize;
    const img = h.view.state.doc.child(1);
    h.view.dispatch(h.view.state.tr.delete(at, at + img.nodeSize));
    expect(parts(h.save())['word/media/image1.png']).toBeUndefined();
    h.view.dispatch(h.view.state.tr.insert(at, img));
    expect(parts(h.save())).toEqual(parts(bytes));
  });
});

describe('a field that spans paragraphs (a table of contents, a bibliography)', () => {
  const CHAR = (kind: string): string => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const INSTR = '<w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_BIBL </w:instrText></w:r>';
  const BEGIN = CHAR('begin') + INSTR + CHAR('separate');
  const BIB = P(R('References')) + P(BEGIN + R('Ref one')) + P(R('Ref two')) + P(R('Ref three') + CHAR('end')) + P(R('Tail'));

  it('shows its text only: none of its parts is an object the user could delete', () => {
    const h = edit(makeDocx(BIB));
    expect(h.view.dom.querySelectorAll('[data-docx-atom]')).toHaveLength(0);
  });
  it('keeps its separator when its first entry is deleted', () => {
    const h = edit(makeDocx(BIB));
    removeBlock(h, 'Ref one');
    expect(bodyBlocks(h.save())).toEqual([P(R('References')), P(BEGIN), P(R('Ref two')), P(R('Ref three') + CHAR('end')), P(R('Tail')), SECT]);
  });
  it.each<[string, (h: DocxEditorHandle) => void]>([
    ['typing', h => h.view.dispatch(h.view.state.tr.insertText('New ref'))],
    ['a paste', h => paste(h, 'New ref')],
  ])('keeps the new text inside it when its first entry is replaced by %s', (_how, put) => {
    const h = edit(makeDocx(BIB));
    select(h, before(h, 'Ref one'), after(h, 'Ref one'));
    run(h, deleteSelection);
    put(h);
    expect(bodyBlocks(h.save())[1]).toBe(P(BEGIN + R('New ref')));
  });
  it('keeps a separator that shares its run with the first words in front of them', () => {
    const inOne = '<w:r><w:fldChar w:fldCharType="separate"/><w:t xml:space="preserve">Ref one';
    const h = edit(makeDocx(P(CHAR('begin') + INSTR + `${inOne}</w:t></w:r>`) + P(R('Ref two') + CHAR('end')) + P(R('Tail'))));
    type(h, after(h, 'Ref one'), '+');
    expect(bodyBlocks(h.save())[0]).toBe(P(CHAR('begin') + INSTR + `${inOne}+</w:t></w:r>`));
  });
  it('keeps its parts in order when a deletion starts before it and ends inside it', () => {
    const h = edit(makeDocx(BIB));
    select(h, after(h, 'Refer'), before(h, 'three'));
    run(h, deleteSelection);
    expect(bodyBlocks(h.save())).toEqual([P(R('Refer') + BEGIN + R('three') + CHAR('end')), P(R('Tail')), SECT]);
  });
  it('a comment over several paragraphs keeps its start before its end in the same deletion', () => {
    const h = edit(makeDocx(P(R('Intro text')) + P('<w:commentRangeStart w:id="3"/>' + R('one')) + P(R('two words') + '<w:commentRangeEnd w:id="3"/>') + P(R('Last'))));
    select(h, after(h, 'Intro'), before(h, 'words'));
    run(h, deleteSelection);
    expect(bodyBlocks(h.save())).toEqual([
      P(R('Intro') + '<w:commentRangeStart w:id="3"/>' + R('words') + '<w:commentRangeEnd w:id="3"/>'), P(R('Last')), SECT]);
  });
});

describe('copying a paragraph that holds what the editor cannot edit', () => {
  const copyFirst = (h: DocxEditorHandle): void => {
    const { state } = h.view;
    h.view.dispatch(state.tr.insert(state.doc.content.size, state.doc.child(0)));
  };
  const SMART = '<w:smartTag w:element="PersonName"><w:r><w:t>John Smith</w:t></w:r></w:smartTag>';
  const DATE = '<w:fldSimple w:instr=" DATE "><w:r><w:t>today</w:t></w:r></w:fldSimple>';
  const SDT = '<w:sdt><w:sdtPr><w:id w:val="77"/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/></w:rPr><w:t>one</w:t></w:r></w:sdtContent></w:sdt>';

  it('writes a smart tag, a field and an equation again, whole', () => {
    const whole = P(R('Dear ') + SMART + R(', due ') + DATE + R(' p. ') + FIELD + R(' ') + MATH + R('.'));
    const h = edit(makeDocx(whole + P(R('Last'))));
    copyFirst(h);
    expect(bodyBlocks(h.save())).toEqual([whole, P(R('Last')), whole, SECT]);
  });
  it('writes the words of what has an identity (a tracked insertion, a content control) as plain text', () => {
    const own = P(R('Keep ') + INS + R(' or ', '<w:i/>') + SDT + R(' tail'));
    const h = edit(makeDocx(own + P(R('Last'))));
    copyFirst(h);
    const out = bodyBlocks(h.save());
    expect(out[0]).toBe(own);
    expect(out[2].replace(/<[^>]*>/g, '')).toBe('Keep INSERTED or one tail');
    expect(out[2]).not.toMatch(/w:ins|w:sdt/);
  });
});

describe('typing next to a kept object', () => {
  const ARIAL = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="SimSun"/><w:color w:val="4472C4" w:themeColor="accent1"/><w:sz w:val="22"/>';
  /** The paragraph as saved after typing "John" right behind its object of that kind. */
  const typed = (inner: string, kind: string): string => {
    const h = edit(makeDocx(P(inner) + P(R('Last'))));
    let at = -1;
    h.view.state.doc.descendants((n, pos) => { if (n.type.name === 'docx_atom' && n.attrs.kind === kind) at = pos + 1; });
    caret(h, at);
    h.view.dispatch(h.view.state.tr.insertText('John'));
    return bodyBlocks(h.save())[0];
  };
  it('after a tab: the text joins the run of the tab', () => {
    const line = `<w:r><w:rPr>${ARIAL}</w:rPr><w:t xml:space="preserve">Name:</w:t><w:tab/></w:r>`;
    expect(typed(line, 'tab')).toBe(P(line.replace('<w:tab/>', '<w:tab/><w:t xml:space="preserve">John</w:t>')));
  });
  it('after a tab that has a run of its own', () => {
    const line = `${R('Name:', ARIAL)}<w:r><w:rPr>${ARIAL}</w:rPr><w:tab/>`;
    expect(typed(`${line}</w:r>`, 'tab')).toBe(P(`${line}<w:t xml:space="preserve">John</w:t></w:r>`));
  });
  it('after a field or a tracked insertion: formatted like the text before', () => {
    expect(typed(R('Page ', ARIAL) + FIELD, 'field')).toBe(P(R('Page ', ARIAL) + FIELD + R('John', ARIAL)));
    expect(typed(R('Page ', ARIAL) + INS, 'ins')).toBe(P(R('Page ', ARIAL) + INS + R('John', ARIAL)));
  });
  it('after a footnote mark: like the text, not raised like the mark', () => {
    expect(typed(R('Claim', ARIAL) + FOOTNOTE, 'footnoteReference')).toBe(P(R('Claim', ARIAL) + FOOTNOTE + R('John', ARIAL)));
  });
  it('after a field with no text around it: like the text the field shows', () => {
    const field = FIELD.replace('<w:r><w:t>7', `<w:r><w:rPr>${ARIAL}</w:rPr><w:t>7`);
    expect(typed(field, 'field')).toBe(P(field + R('John', ARIAL)));
  });
});

describe('cells emptied, filled again or moved', () => {
  const RIGHT = '<w:jc w:val="right"/>';
  const selectCell = (h: DocxEditorHandle, text: string): number => {
    let at = -1;
    h.view.state.doc.descendants((n, pos) => { if (n.type.spec.tableRole === 'cell' && n.textContent === text) at = pos; });
    h.view.dispatch(h.view.state.tr.setSelection(CellSelection.create(h.view.state.doc, at, at)));
    return at;
  };
  const shade = (fill: string): string => `<w:tcW w:w="2000" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/>`;
  const GRID = TBL(2, TR(TC(P(R('H1')), shade('111111')) + TC(P(R('H2')), shade('111111')))
    + TR(TC(P(R('a'), RIGHT), shade('EEEEEE')) + TC(P(R('b')), shade('EEEEEE'))));

  it('a value typed into a cleared cell keeps the alignment of the cell', () => {
    const h = edit(makeDocx(GRID + P(R('end'))));
    const at = selectCell(h, 'a');
    run(h, deleteCellSelection);
    type(h, at + 2, 'new');
    expect(bodyBlocks(h.save())[0]).toBe(GRID.replace('>a<', '>new<'));
  });
  it('text pasted into a selected cell keeps the shading and the alignment of that cell', () => {
    const h = edit(makeDocx(GRID + P(R('end'))));
    selectCell(h, 'a');
    paste(h, '<p>new</p>');
    expect(bodyBlocks(h.save())[0]).toBe(GRID.replace('>a<', '>new<'));
  });
  it('new text over hidden or struck text is neither hidden nor struck', () => {
    const h = edit(makeDocx(P(R('secret', '<w:strike/><w:vanish/><w:rtl/>')) + TBL(1, TR(TC(P(R('gone', '<w:vanish/>'))))) + P(R('end'))));
    select(h, before(h, 'secret'), after(h, 'secret'));
    paste(h, 'shown');
    const at = selectCell(h, 'gone');
    run(h, deleteCellSelection);
    type(h, at + 2, 'new');
    expect(bodyBlocks(h.save()).slice(0, 2)).toEqual([P(R('shown', '<w:rtl/>')), TBL(1, TR(TC(P(R('new')))))]);
  });
  it('a row of which only the skipped columns are left gets a real cell', () => {
    const h = edit(makeDocx(TBL(2, TR(TC(P(R('A'))) + TC(P(R('B')))) + TR(TC(P(R('C'))), '<w:gridBefore w:val="1"/>')) + P(R('end'))));
    caret(h, after(h, 'B'));
    run(h, deleteColumn);
    expect(bodyBlocks(h.save())[0]).toBe(TBL(1, TR(TC(P(R('A')))) + TR(TC(P('')), 'X')).replace('<w:trPr>X</w:trPr>', '<w:trPr/>'));
  });
  it('a table cut and pasted after another was deleted keeps its own form, and the other one stays valid', () => {
    const table = (text: string, fill: string): string => TBL(1, TR(TC(P(R(text)), shade(fill))));
    const h = edit(makeDocx(table('AAA', '111111') + P(R('mid')) + table('BBB', '222222') + P(R('end'))));
    const { state } = h.view;
    const at = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize;
    const clip = h.view.serializeForClipboard(state.doc.slice(at, at + state.doc.child(2).nodeSize)).dom.innerHTML;
    h.view.dispatch(state.tr.delete(at, at + state.doc.child(2).nodeSize));
    h.view.dispatch(h.view.state.tr.delete(0, h.view.state.doc.child(0).nodeSize));
    caret(h, after(h, 'end'));
    paste(h, clip);
    // A deleted table stays in the file, as it was (the editor says so).
    expect(bodyBlocks(h.save())).toEqual([table('AAA', '111111'), P(R('mid')), P(R('end')), table('BBB', '222222'), SECT]);
  });
  it('a deleted table whose lines were moved out keeps a paragraph in every cell', () => {
    const h = edit(makeDocx(P(R('intro')) + TBL(1, TR(TC(P(R('one')))) + TR(TC(P(R('two')) + P(R('three'))))) + P(R('end'))));
    const { state } = h.view;
    const lines: PMNode[] = [];
    state.doc.child(1).descendants(n => { if (n.type.name === 'paragraph') lines[lines.length] = n; });
    const at = state.doc.child(0).nodeSize;
    h.view.dispatch(state.tr.replaceWith(at, at + state.doc.child(1).nodeSize, lines));
    const out = bodyBlocks(h.save());
    expect(out.filter(b => b.startsWith('<w:p'))).toEqual([P(R('intro')), P(R('one')), P(R('two')), P(R('three')), P(R('end'))]);
    expect(out.filter(b => b.startsWith('<w:tbl'))).toEqual([TBL(1, TR(TC(P(''))).repeat(2))]);
  });
});
