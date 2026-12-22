/**
 * The saved file says what the editor shows: a block the user deleted is gone, one made or pasted in the
 * editor is there, and a cut and paste inside the editor loses nothing on the way.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { TextSelection } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { makeDocx, bodyBlocks, P, R, SECT } from './docxPackage';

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
