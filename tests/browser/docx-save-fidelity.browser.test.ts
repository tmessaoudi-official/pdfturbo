/**
 * The .docx editor in real Chrome: what jsdom cannot vouch for.
 *  - Chrome's own XML serializer writes the saved part (jsdom's is another implementation);
 *  - a cut and paste goes through a real clipboard round trip of HTML;
 *  - what the editor cannot edit is SEEN, as pixels;
 *  - a table row taller than a page is drawn on every page it needs, as pixels;
 *  - axe audits the open dialog, which is built at run time and absent from index.html.
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { userEvent } from 'vitest/browser';
import axe from 'axe-core';
import * as pdfjsLib from 'pdfjs-dist';
import { TextSelection } from 'prosemirror-state';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';
import { createDocxEditorController, type DocxEditorController } from '../../src/docx/docxEditorController';
import { docModelToPdfBytes } from '../../src/docx/docxToPdf';
import { initI18n } from '../../src/utils/i18n';
import { makeDocx, part, parts, bodyBlocks, P, R, L, TC, TR, TBL, SECT, DRAWING } from '../docx/docxPackage';
import '../../src/styles/index.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const FOOTNOTE = '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="2"/></w:r>';
const FIELD = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
  + '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
const CLAIM = P(R('Claim') + FOOTNOTE + '<w:r><w:tab/></w:r>' + R('goes on.', '<w:strike/>'), '<w:jc w:val="center"/>');
const BODY = P(R('Chapter'), '<w:pStyle w:val="Heading1"/>')
  + P(R('Name:') + '<w:r><w:tab/></w:r>' + R('John') + '<w:r><w:br/></w:r>' + R('Doe'))
  + CLAIM
  + P(R('Keep ') + '<w:ins w:id="5" w:author="A"><w:r><w:t>INSERTED</w:t></w:r></w:ins>' + R(' tail'), SECT)
  + P(R('Area ') + '<m:oMath><m:r><m:t>a=b</m:t></m:r></m:oMath>' + R(' on page ') + FIELD)
  + P(R('Visible ') + R('secret', '<w:vanish/>'))
  + P('<w:hyperlink r:id="rId31">' + R('call') + '</w:hyperlink>')
  + TBL(3, TR(TC(P(R('Title')), '<w:gridSpan w:val="3"/>'))
    + TR(TC(P(R('A1'))) + TC(P(R('B1')), '<w:vMerge w:val="restart"/>') + TC(P(R('C1'))))
    + TR(TC(P(''), '<w:vMerge/>') + TC(P(R('C2'))), '<w:gridBefore w:val="1"/>'))
  + L('letter a', 3) + L('letter b', 3) + P(DRAWING) + P(R('Last'));

let handle: DocxEditorHandle | undefined;
let host: HTMLElement | undefined;
let controller: DocxEditorController | undefined;
function mount(bytes: Uint8Array): DocxEditorHandle {
  host = document.createElement('div');
  document.body.append(host);
  handle = mountDocxEditor(host, bytes);
  return handle;
}
afterEach(() => {
  handle?.destroy(); host?.remove(); controller?.destroy();
  handle = undefined; host = undefined; controller = undefined;
});
beforeAll(async () => { await initI18n(); });

function find(h: DocxEditorHandle, text: string): number {
  let at = -1;
  h.view.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text?.includes(text)) at = pos + n.text.indexOf(text); });
  return at;
}

describe('saving a .docx in real Chrome', () => {
  const bytes = makeDocx(BODY, { rId31: 'tel:+3312345' });

  it('with no edit, every part is byte-identical', () => {
    expect(parts(mount(bytes).save())).toEqual(parts(bytes));
  });

  it('after one edit, only that paragraph differs and the XML declaration stays', () => {
    const h = mount(bytes);
    h.view.dispatch(h.view.state.tr.insertText('+', find(h, 'goes on.') + 8));
    const out = h.save();
    const was = bodyBlocks(bytes);
    const now = bodyBlocks(out);
    expect(now[2]).toBe(was[2].replace('goes on.', 'goes on.+'));
    expect(now.filter((_, i) => i !== 2)).toEqual(was.filter((_, i) => i !== 2));
    expect(part(out).startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document')).toBe(true);
  });

  it('a paragraph cut and pasted elsewhere arrives whole: footnote mark, tab, strike and alignment', () => {
    const h = mount(bytes);
    const { view } = h;
    const start = view.state.doc.resolve(find(h, 'Claim')).before(1);
    const end = start + (view.state.doc.nodeAt(start)?.nodeSize ?? 0);
    const clip = view.serializeForClipboard(view.state.doc.slice(start, end));
    view.dispatch(view.state.tr.delete(start, end));
    const last = find(h, 'Last');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, last)));
    view.pasteHTML(clip.dom.innerHTML);
    const xml = part(h.save());
    expect(xml.split('<w:footnoteReference ').length - 1).toBe(1);
    const moved = bodyBlocks(h.save()).find(b => b.includes('Claim')) ?? '';
    expect(moved).toContain(FOOTNOTE);
    expect(moved).toContain('<w:r><w:tab/></w:r>');
    expect(moved).toContain(R('goes on.', '<w:strike/>').slice(0, -'</w:t></w:r>'.length));
    expect(bodyBlocks(h.save()).findIndex(b => b.includes('Claim'))).toBeGreaterThan(bodyBlocks(h.save()).findIndex(b => b.includes('w:drawing')));
  });
});

describe('what the editor cannot edit is shown', () => {
  it('a tab, a line break, an inserted text, an equation, a field and a footnote mark take room on screen', () => {
    const h = mount(makeDocx(BODY));
    const boxes = new Map(Array.from(h.view.dom.querySelectorAll<HTMLElement>('[data-docx-atom]'), el => [el.dataset.docxAtom, el]));
    for (const kind of ['tab', 'ins', 'oMath', 'field', 'footnoteReference']) {
      expect(boxes.get(kind)?.getBoundingClientRect().width, kind).toBeGreaterThan(4);
    }
    const line = (text: string): DOMRect => h.view.coordsAtPos(find(h, text) + 1) as DOMRect;
    expect(line('Doe').top).toBeGreaterThan(line('John').top + 5); // the break breaks the line
    expect(line('John').left - line('Name:').left).toBeGreaterThan(40);
    expect(boxes.get('ins')?.textContent).toBe('INSERTED');
  });
});

describe('text next to a kept object', () => {
  const RED = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="FF0000"/><w:sz w:val="72"/>';
  const LINE = `<w:r><w:rPr>${RED}</w:rPr><w:t xml:space="preserve">Name:</w:t><w:tab/>`;

  it('typed on the keyboard after a tab, it has the formatting of the line, on screen and in the file', async () => {
    const h = mount(makeDocx(P(`${LINE}</w:r>`) + P(R('Last'))));
    h.view.focus();
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, find(h, 'Name:') + 6)));
    await userEvent.keyboard('John');
    expect(bodyBlocks(h.save())[0]).toBe(P(`${LINE}<w:t xml:space="preserve">John</w:t></w:r>`));
    const { node } = h.view.domAtPos(find(h, 'John') + 1);
    const style = getComputedStyle(node instanceof Element ? node : node.parentElement as Element);
    expect([style.fontSize, style.color]).toEqual(['48px', 'rgb(255, 0, 0)']);
  });

  it('a field is drawn in the colour of its line, in the editor and in the PDF', async () => {
    const h = mount(makeDocx(P(R('Page ', RED) + FIELD)));
    const box = h.view.dom.querySelector('[data-docx-atom="field"]') as HTMLElement;
    expect(getComputedStyle(box).color).toBe('rgb(255, 0, 0)');
    expect(box.getBoundingClientRect().height).toBeGreaterThan(40);
    // The field alone, so every red pixel of the page is its own.
    const line = h.getModel().paragraphs[0].runs.filter(r => r.atom);
    const { bytes } = await docModelToPdfBytes({ blocks: [{ runs: line }], paragraphs: [{ runs: line }] });
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    try {
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: 4 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width; canvas.height = viewport.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let red = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) red += 1;
      expect(red).toBeGreaterThan(50);
    } finally { await doc.loadingTask.destroy(); }
  });
});

describe('a table row taller than a page, exported to PDF', () => {
  /** Rows of a rendered page that hold dark text pixels, as [first, last] in PDF points from the top. */
  async function inkOf(bytes: Uint8Array): Promise<{ runs: number; last: number }[]> {
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const out: { runs: number; last: number }[] = [];
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width; canvas.height = viewport.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let runs = 0; let on = false; let last = 0;
        for (let y = 0; y < height; y++) {
          let dark = false;
          for (let x = 0; x < width && !dark; x++) dark = data[(y * width + x) * 4] < 90; // text is black, borders are grey
          if (dark && !on) runs += 1;
          if (dark) last = y / 2;
          on = dark;
        }
        out.push({ runs, last });
      }
    } finally { await doc.loadingTask.destroy(); }
    return out;
  }

  it('draws all its 80 lines, none below the bottom margin', async () => {
    const lines = Array.from({ length: 80 }, () => ({ runs: [{ text: 'HHH' }] }));
    const { bytes } = await docModelToPdfBytes({ blocks: [{ kind: 'table', rows: [{ cells: [{ blocks: lines }] }] }], paragraphs: [] });
    const pages = await inkOf(bytes);
    expect(pages.reduce((n, p) => n + p.runs, 0)).toBe(80);
    for (const p of pages) expect(p.last).toBeLessThanOrEqual(841.89 - 72);
  });
});

describe('the dialog', () => {
  it('has a name and no accessibility violation', async () => {
    controller = createDocxEditorController();
    await controller.loadBytes(makeDocx(BODY), 'a.docx');
    const modal = document.querySelector<HTMLElement>('.docx-editor-modal');
    if (!modal) throw new Error('no dialog');
    modal.querySelector<HTMLElement>('.fr-bar')?.style.setProperty('display', 'block'); // the find bar too
    const { violations, passes } = await axe.run(modal, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    });
    expect(violations.filter(v => v.id === 'aria-dialog-name')).toEqual([]);
    expect(passes.map(p => p.id)).toContain('aria-dialog-name'); // the rule did look at it
    expect(violations.map(v => `${v.impact ?? ''}:${v.id}:${v.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
