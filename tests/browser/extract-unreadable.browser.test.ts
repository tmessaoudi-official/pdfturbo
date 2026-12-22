/**
 * Extract pages with a list that has a part nobody can read ("1, x, 3"), in the real app: the part was skipped without a
 * word and the file came out short. The message must be seen over the open dialog, and no file made until it is corrected.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { clearState } from '../../src/infra/storage';
import { boot, byId, pdfFile, until } from './_appHarness';

let app: PDFTurboApp;
afterEach(async () => {
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

describe('Extract pages', () => {
  it('names the part it cannot read over the open dialog, then extracts the corrected list', async () => {
    await clearState();
    app = await boot();
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i++) doc.addPage([400, 300]);
    await app._loadDocumentFiles([pdfFile(await doc.save(), 'a.pdf')]);
    const extract = vi.spyOn(app, 'downloadPageRange').mockResolvedValue();
    byId('extractPagesBtn').click(); // it lives in a menu; the dialog is what is under test
    const input = byId<HTMLInputElement>('extractPagesInput'), dialog = byId('extractPagesModal'), toast = byId('toast');

    await userEvent.fill(input, '1, x, 3');
    await userEvent.click(byId('extractPagesConfirmBtn'));
    expect(extract).not.toHaveBeenCalled();
    await until('the message to be drawn', () => getComputedStyle(toast).opacity === '1');
    expect(toast.textContent).toContain('Not understood: x.');
    expect(Number(getComputedStyle(toast).zIndex)).toBeGreaterThan(Number(getComputedStyle(dialog).zIndex));
    expect(dialog.checkVisibility()).toBe(true);
    expect(document.activeElement).toBe(input);

    await userEvent.fill(input, '1, 3');
    await userEvent.click(byId('extractPagesConfirmBtn'));
    expect(extract).toHaveBeenCalledWith([0, 2]);
    expect(dialog.checkVisibility()).toBe(false);
  });
});
