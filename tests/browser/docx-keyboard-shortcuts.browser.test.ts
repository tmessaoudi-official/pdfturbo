/**
 * Real keys, real clipboard: Ctrl+C / Ctrl+V and Backspace inside the Word editor while the app's shortcut handler is bound.
 *
 * A browser drops the paste when the Ctrl+V keydown is cancelled, and the app's handler cancelled every one of them — so
 * pasting with the keyboard did nothing in the Word editor. `docx-paste.browser.test.ts` could not see it: it dispatches a
 * paste event at the editor directly, with no shortcut handler on the page. The key-by-key list is in jsdom
 * (`tests/ui/keyboardDocxEditor.test.ts`); only a real browser shows that the text arrives.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { createDocxEditorController, type DocxEditorController } from '../../src/docx/docxEditorController';
import { bindKeyboardEvents } from '../../src/ui/binders/keyboardBinder';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { initI18n } from '../../src/utils/i18n';

const pasteElement = vi.fn(), removeElement = vi.fn();
let docx: DocxEditorController;
let editor: HTMLElement;

beforeAll(async () => {
  await initI18n();
  bindKeyboardEvents({
    ui: {}, documentModel: { pageCount: 1 }, mode: 'select', selectedElement: { id: 7 },
    _pasteElement: pasteElement, removeElement, _copySelectedElement: vi.fn(), _updateFormattingToolbar: vi.fn(),
  } as unknown as PDFTurboApp);
  const file = new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun('hello')] })] }] });
  docx = createDocxEditorController();
  await docx.loadBytes(new Uint8Array(await (await Packer.toBlob(file)).arrayBuffer()), 'a.docx');
  editor = document.querySelector('.ProseMirror') as HTMLElement;
});
afterAll(() => docx.destroy());

describe('the keyboard in the Word editor', () => {
  it('Ctrl+C then Ctrl+V pastes into the document', async () => {
    await userEvent.click(editor);
    await userEvent.keyboard('{Control>}a{/Control}');
    await userEvent.keyboard('{Control>}c{/Control}');
    await userEvent.keyboard('{End}');
    await userEvent.keyboard('{Control>}v{/Control}');
    await expect.poll(() => editor.textContent, { timeout: 5000 }).toContain('hellohello');
    expect(pasteElement).not.toHaveBeenCalled();
  });

  it('Backspace deletes a letter, not the PDF annotation behind the dialog', async () => {
    await userEvent.click(editor);
    await userEvent.keyboard('{Control>}{End}{/Control}');
    const before = editor.textContent ?? '';
    await userEvent.keyboard('{Backspace}');
    await expect.poll(() => editor.textContent?.length, { timeout: 5000 }).toBe(before.length - 1);
    expect(removeElement).not.toHaveBeenCalled();
  });
});
