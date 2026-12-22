/**
 * The saved .docx says what the editor shows, in real Chrome: blocks are deleted, cut and pasted with real
 * keys, through the real clipboard, and the saved file is opened again.
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { userEvent } from 'vitest/browser';
import { TextSelection } from 'prosemirror-state';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { initI18n } from '../../src/utils/i18n';
import { makeDocx, bodyBlocks, P, R, TC, TR, TBL, SECT } from '../docx/docxPackage';
import '../../src/styles/index.css';

const RED = '<w:color w:val="FF0000"/>';
const SHADE = '<w:tcW w:w="2000" w:type="dxa"/><w:shd w:val="clear" w:fill="EEEEEE"/>';
const TABLE = TBL(2, TR(TC(P(R('A1')), SHADE) + TC(P(R('B1', RED)))) + TR(TC(P(R('A2'))) + TC(P(R('B2')))));

const open: [DocxEditorHandle, HTMLElement][] = [];
function mount(bytes: Uint8Array): DocxEditorHandle {
  const host = document.createElement('div');
  host.className = 'docx-editor-mount';
  document.body.append(host);
  const h = mountDocxEditor(host, bytes);
  open.push([h, host]);
  return h;
}
afterEach(() => { for (const [h, host] of open.splice(0)) { h.destroy(); host.remove(); } });
beforeAll(async () => { await initI18n(); });

function find(h: DocxEditorHandle, text: string): number {
  let at = -1;
  h.view.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text?.includes(text)) at = pos + n.text.indexOf(text); });
  if (at < 0) throw new Error(`"${text}" is not in the editor`);
  return at;
}
function select(h: DocxEditorHandle, from: number, to = from): void {
  h.view.focus();
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, from, to)));
}

describe('a table in the Word editor', () => {
  it('deleted with the Delete key, it is gone from the saved file', async () => {
    const h = mount(makeDocx(P(R('one')) + TABLE + P(R('end'))));
    select(h, find(h, 'one') + 3, find(h, 'end'));
    await userEvent.keyboard('{Delete}');
    expect(h.view.dom.querySelector('table')).toBeNull();
    expect(bodyBlocks(h.save())).toEqual([P(R('one') + R('end')), SECT]);
  });

  it('copied and pasted with real keys, the file holds it twice and shows the same when opened again', async () => {
    const h = mount(makeDocx(P(R('one')) + TABLE + P(R('end'))));
    select(h, find(h, 'one'), find(h, 'end') + 3);
    await userEvent.keyboard('{Control>}c{/Control}');
    select(h, find(h, 'end') + 3);
    await userEvent.keyboard('{Control>}v{/Control}');
    expect(h.view.dom.querySelectorAll('table')).toHaveLength(2);
    const saved = h.save();
    expect(bodyBlocks(saved).filter(b => b.startsWith('<w:tbl'))).toEqual([TABLE, TABLE]);
    const again = mount(saved);
    expect(Array.from(again.view.dom.querySelectorAll('td'), td => td.textContent)).toEqual(['A1', 'B1', 'A2', 'B2', 'A1', 'B1', 'A2', 'B2']);
  });
});

describe('coloured text in the Word editor', () => {
  it('cut and pasted with real keys, it keeps its colour on the screen and in the file', async () => {
    const h = mount(makeDocx(P(R('plain ') + R('red', RED)) + P(R('Last '))));
    select(h, find(h, 'red'), find(h, 'red') + 3);
    await userEvent.keyboard('{Control>}x{/Control}');
    select(h, find(h, 'Last ') + 5);
    await userEvent.keyboard('{Control>}v{/Control}');
    const { node } = h.view.domAtPos(find(h, 'red') + 1);
    expect(getComputedStyle(node instanceof Element ? node : node.parentElement as Element).color).toBe('rgb(255, 0, 0)');
    expect(bodyBlocks(h.save())).toEqual([P(R('plain ')), P(R('Last ') + R('red', RED)), SECT]);
  });
});

describe('a paragraph with a link inside the document', () => {
  const JUMP = P(R('See ') + '<w:hyperlink w:anchor="_Toc1">' + R('section 2') + '</w:hyperlink>' + R(' first'));

  it('clicked and deleted with a key, it is gone from the file; cut and pasted, it is whole in its new place', async () => {
    const h = mount(makeDocx(P(R('one')) + JUMP + P(R('mid')) + JUMP + P(R('end'))));
    const shown = (): HTMLElement[] => Array.from(h.view.dom.querySelectorAll<HTMLElement>('.docx-link-ro'));
    expect(shown().map(a => a.textContent)).toEqual(['See section 2 first', 'See section 2 first']);
    await userEvent.click(shown()[0]);
    await userEvent.keyboard('{Backspace}');
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), P(R('mid')), JUMP, P(R('end')), SECT]);
    await userEvent.click(shown()[0]);
    await userEvent.keyboard('{Control>}x{/Control}');
    expect(shown()).toHaveLength(0);
    select(h, find(h, 'one') + 3);
    await userEvent.keyboard('{Control>}v{/Control}');
    expect(bodyBlocks(h.save())).toEqual([P(R('one')), JUMP, P(R('mid')), P(R('end')), SECT]);
  });
});
