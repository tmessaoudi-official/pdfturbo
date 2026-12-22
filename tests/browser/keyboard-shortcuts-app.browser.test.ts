/**
 * The other half of `docx-keyboard-shortcuts`: shortcuts stop at any open dialog, so on the real page — every dialog of
 * index.html present and closed, the real stylesheet deciding what "closed" is — they must still work, and stop only while
 * one is open.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { TextElement } from '../../src/elements/textElement';
import { AddElementCmd } from '../../src/core/historyManager';
import { clearState } from '../../src/infra/storage';
import { boot, byId, pdfFile } from './_appHarness';

let app: PDFTurboApp;
const key = (k: string, more: KeyboardEventInit = {}): void => {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
};

beforeAll(async () => {
  await clearState();
  app = await boot();
  const doc = await PDFDocument.create();
  doc.addPage([400, 300]);
  await app._loadDocumentFiles([pdfFile(await doc.save(), 'a.pdf')]);
});
afterAll(async () => {
  app._closeDocument();
  await new Promise(r => { setTimeout(r, 900); });
});

describe('PDF shortcuts on the real page', () => {
  it('work with every dialog closed, and pause while one is open', () => {
    const el = new TextElement(100, 100, app.documentModel.pages[0].id, { width: 100, height: 30 });
    el.text = 'here';
    app.historyManager.execute(new AddElementCmd(app.elements, el));
    app.selectElement(el);

    key('ArrowRight');
    const moved = el.x;
    expect(moved).toBeGreaterThan(100);

    key('?');
    expect(byId('helpModal').classList.contains('active')).toBe(true);
    key('ArrowRight');
    key('Delete');
    expect([el.x, app.elements.length]).toEqual([moved, 1]);
    key('?'); // the same key closes it
    expect(byId('helpModal').classList.contains('active')).toBe(false);

    key('z', { ctrlKey: true });
    expect(el.x).toBe(100);
    app.selectElement(el);
    key('Delete');
    expect(app.elements).toHaveLength(0);
  });

  it('nothing drawn over the page outlives a close', async () => {
    app.documentModel.watermark = { ...app.documentModel.watermark, enabled: true, text: 'DRAFT' };
    await app.renderCurrentPage();
    expect(document.getElementById('watermarkOverlay')).not.toBeNull(); // control
    app._closeDocument();
    expect(document.getElementById('watermarkOverlay')).toBeNull();
  });
});
