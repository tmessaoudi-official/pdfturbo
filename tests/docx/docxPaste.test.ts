/**
 * DOCX editor paste wiring — transformPastedHTML sanitises Word HTML, and
 * Ctrl+Shift+V routes to a plain-text paste. jsdom runs ProseMirror fine.
 */
import { describe, it, expect, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { AllSelection } from 'prosemirror-state';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { mountDocxEditor, type DocxEditorHandle } from '../../src/docx/docxProseMirror';

async function makeDocx(text: string): Promise<Uint8Array> {
  const doc = new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun({ text })] })] }] });
  return new Uint8Array(await Packer.toBuffer(doc));
}

describe('docx editor — Word paste', () => {
  it('transformPastedHTML strips mso cruft from pasted HTML', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountDocxEditor(host, await makeDocx('Start'));

    const transform = handle.view.someProp('transformPastedHTML');
    expect(typeof transform).toBe('function');
    const cleaned = (transform as (h: string) => string)('<p style="mso-x:1;font-size:12pt"><b>X</b></p>');
    expect(cleaned).not.toMatch(/mso-/);
    expect(cleaned).toMatch(/<b>X<\/b>/);

    handle.destroy();
    host.remove();
  });

  it('Ctrl+Shift+V arms plain-text paste (handlePaste returns true, formatting dropped)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountDocxEditor(host, await makeDocx('Start'));
    const view = handle.view;

    view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true, bubbles: true }),
    );

    const handlePaste = view.someProp('handlePaste');
    expect(typeof handlePaste).toBe('function');

    // jsdom lacks DataTransfer/ClipboardEvent.clipboardData; handlePaste only
    // reads event.clipboardData.getData, so a minimal fake suffices here.
    const ev = {
      clipboardData: { getData: (t: string): string => (t === 'text/plain' ? 'Bold' : '<b>Bold</b>') },
    } as unknown as ClipboardEvent;
    const handled = (handlePaste as (v: typeof view, e: ClipboardEvent) => boolean)(view, ev);
    expect(handled).toBe(true);

    let sawStrong = false;
    view.state.doc.descendants(node => {
      if (node.marks.some(m => m.type.name === 'strong')) sawStrong = true;
    });
    expect(sawStrong).toBe(false);
    expect(view.state.doc.textContent).toContain('Bold');

    handle.destroy();
    host.remove();
  });

  it('a normal paste (no Shift) is NOT handled by handlePaste (HTML path runs)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountDocxEditor(host, await makeDocx('Start'));
    const handlePaste = handle.view.someProp('handlePaste');
    // A real DataTransfer always exposes files + items (empty here = no image blob), so the
    // no-shift path falls through to PM's default (returns false). getData covers the text path.
    const ev = {
      clipboardData: { getData: (): string => 'x', files: [] as unknown as FileList, items: [] as unknown as DataTransferItemList },
    } as unknown as ClipboardEvent;
    expect((handlePaste as (v: typeof handle.view, e: ClipboardEvent) => boolean)(handle.view, ev)).toBe(false);
    handle.destroy();
    host.remove();
  });
});

describe('pictures in pasted HTML', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP4z8AARAwQCgAf7gP9Y167WwAAAABJRU5ErkJggg==';
  async function editor(): Promise<{ h: DocxEditorHandle; notify: ReturnType<typeof vi.fn>; paste: (html: string, files?: File[]) => void }> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const notify = vi.fn();
    const h = mountDocxEditor(host, await makeDocx('Start'), notify);
    return { h, notify, paste: (html, files = []) => {
      const ev = Object.assign(new Event('paste'), { clipboardData: { files, items: [], getData: () => '' } });
      h.view.pasteHTML(html, ev as unknown as ClipboardEvent);
    } };
  }
  const shape = (h: DocxEditorHandle): string[] => h.view.state.doc.children.map(n => (n.type.name === 'docx_image' ? 'picture' : n.textContent));

  it.each([
    ['in a line of text', `<p>one <img src="data:image/png;base64,${PNG}"> two</p><p>end</p>`, ['one', 'picture', ' two', 'endStart']],
    ['in a link', `<p>one</p><a href="https://x.test"><img src="data:image/png;base64,${PNG}"></a><p>end</p>`, ['one', 'picture', 'endStart']],
  ])('one the save can write is shown and saved: %s', async (_where, html, want) => {
    const { h, notify, paste } = await editor();
    paste(html);
    expect(shape(h)).toEqual(want);
    const files = unzipSync(h.save());
    expect(strFromU8(files['word/document.xml'])).toMatch(/<wp:extent cx="19050" cy="19050"\/>/);
    expect(Object.keys(files).filter(f => f.startsWith('word/media/'))).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    h.destroy();
  });
  it('one that stands on a server is not shown, and the user is told', async () => {
    const { h, notify, paste } = await editor();
    paste('<p>one <img src="https://cdn.example.com/a.png"> two</p><p>end</p>');
    expect(h.view.dom.querySelector('img:not(.ProseMirror-separator)')).toBeNull();
    expect(shape(h)).toEqual(['one two', 'endStart']);
    expect(notify.mock.calls).toEqual([['docxEditor.pastePicturesSkipped', 'warn']]);
    h.destroy();
  });
  it('alone on the clipboard, such a one leaves the selected text where it is', async () => {
    const { h, notify, paste } = await editor();
    h.view.dispatch(h.view.state.tr.setSelection(new AllSelection(h.view.state.doc)));
    paste('<img src="https://cdn.example.com/a.png">');
    expect(shape(h)).toEqual(['Start']);
    expect(notify).toHaveBeenCalledTimes(1);
    h.destroy();
  });
  it('one copied by itself comes with its file: no warning', async () => {
    const { h, notify, paste } = await editor();
    const file = new File([Uint8Array.from(atob(PNG), c => c.charCodeAt(0))], 'image.png', { type: 'image/png' });
    paste('<img src="https://cdn.example.com/a.png">', [file]);
    await vi.waitFor(() => expect(shape(h)).toContain('picture'));
    expect(notify).not.toHaveBeenCalled();
    h.destroy();
  });
});
