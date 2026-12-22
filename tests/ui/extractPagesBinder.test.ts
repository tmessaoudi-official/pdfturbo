import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { bindExtractPagesModal, type ExtractPagesHost } from '../../src/ui/binders/extractPagesBinder';
import { initI18n, t } from '../../src/utils/i18n';

function mountModal() {
  document.body.innerHTML = `
    <button id="extractPagesBtn"></button>
    <div id="extractPagesModal" style="display:none">
      <input id="extractPagesInput" />
      <button id="extractPagesConfirmBtn"></button>
      <button id="extractPagesCancelBtn"></button>
    </div>`;
}

function host(pageCount: number): ExtractPagesHost & { downloadPageRange: ReturnType<typeof vi.fn>; reportError: { warn: Mock<ExtractPagesHost['reportError']['warn']> } } {
  return {
    documentModel: { pageCount },
    downloadPageRange: vi.fn(() => Promise.resolve()),
    reportError: { warn: vi.fn<ExtractPagesHost['reportError']['warn']>() },
    ui: { extractPagesBtn: document.getElementById('extractPagesBtn') as HTMLButtonElement },
  };
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const modal = () => $('extractPagesModal');
const input = () => $('extractPagesInput') as HTMLInputElement;

describe('bindExtractPagesModal', () => {
  beforeEach(mountModal);

  it('opens the modal (and clears the input) on the toolbar button', () => {
    input().value = 'stale';
    const app = host(10);
    bindExtractPagesModal(app);
    app.ui.extractPagesBtn.click();
    expect(modal().style.display).toBe('flex');
    expect(input().value).toBe('');
  });

  it('confirm parses the range and calls downloadPageRange, then closes', () => {
    const app = host(10);
    bindExtractPagesModal(app);
    app.ui.extractPagesBtn.click();
    input().value = '1-3, 5';
    $('extractPagesConfirmBtn').click();
    expect(app.downloadPageRange).toHaveBeenCalledWith([0, 1, 2, 4]);
    expect(modal().style.display).toBe('none');
  });

  it('Enter in the input triggers extraction', () => {
    const app = host(10);
    bindExtractPagesModal(app);
    input().value = '2';
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(app.downloadPageRange).toHaveBeenCalledWith([1]);
  });

  it('cancel closes without extracting', () => {
    const app = host(10);
    bindExtractPagesModal(app);
    app.ui.extractPagesBtn.click();
    $('extractPagesCancelBtn').click();
    expect(modal().style.display).toBe('none');
    expect(app.downloadPageRange).not.toHaveBeenCalled();
  });

  it('clamps the range to the document page count', () => {
    const app = host(3);
    bindExtractPagesModal(app);
    input().value = '1-99';
    $('extractPagesConfirmBtn').click();
    expect(app.downloadPageRange).toHaveBeenCalledWith([0, 1, 2]);
  });

  it('a part it cannot read is named, and nothing is exported until it is corrected', () => {
    const app = host(10);
    bindExtractPagesModal(app);
    app.ui.extractPagesBtn.click();
    input().value = '1, x, 3, 4&5';
    $('extractPagesConfirmBtn').click();
    expect(app.downloadPageRange).not.toHaveBeenCalled();
    expect(app.reportError.warn).toHaveBeenCalledWith('toast.extractUnreadable', { parts: 'x, 4&5' });
    expect(modal().style.display).toBe('flex');
    expect(input().value).toBe('1, x, 3, 4&5');
    expect(document.activeElement).toBe(input());

    input().value = '1, 3';
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(app.downloadPageRange).toHaveBeenCalledWith([0, 2]);
    expect(modal().style.display).toBe('none');
  });

  it('the message shows the part as it was typed, in every language', async () => {
    for (const lng of ['en', 'fr', 'ar']) {
      await initI18n({ lng });
      expect(t('toast.extractUnreadable', { parts: '4&5' })).toContain('4&5');
    }
  });
});
