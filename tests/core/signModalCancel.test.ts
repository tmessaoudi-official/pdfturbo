/**
 * Cancelling the certificate-signing dialog reaches the run behind it (signing-10): the REAL `closeSignModal` over the
 * real `SigningHandler`. A prototype-only app, as in `signRectPrefill.test.ts`. The assembly answers bytes that cannot be
 * signed, so a run that was not told of the cancel shows its error in the dialog.
 */
import { expect, it, vi } from 'vitest';
import { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { SigningHandler } from '../../src/handlers/signingHandler';

function openDialog() {
  const names = ['signError', 'signProgressRow', 'signModal', 'signSourceGenerate', 'signGenCN', 'signGenPassword',
    'signCertInput', 'runSignModal', 'signPage', 'signX', 'signY', 'signW', 'signH', 'signPassword'] as const;
  const ui = Object.fromEntries(names.map((n) => [n, document.createElement('input')])) as Record<typeof names[number], HTMLInputElement>;
  ui.signSourceGenerate.type = 'checkbox';
  ui.signSourceGenerate.checked = true;
  ui.signGenCN.value = 'Jean';
  ui.signGenPassword.value = 'pw';

  const app = Object.create(PDFTurboApp.prototype) as PDFTurboApp;
  const a = app as unknown as Record<string, unknown>;
  let answer: (bytes: Uint8Array) => void = () => {};
  Object.defineProperty(a, 'ui', { value: ui });
  a.assemblePdfBytes = () => new Promise((resolve) => { answer = resolve; });
  a._focusTrapService = { getCleanup: () => null, setCleanup: vi.fn() };
  a._exportPassword = null;
  a._signatureManager = { currentSignature: null };
  a._signingHandler = new SigningHandler(app);
  return { app, ui, assembled: () => answer(new Uint8Array([1, 2, 3])) };
}

it('a run left alone reports its failure (control)', async () => {
  const { app, ui, assembled } = openDialog();
  const run = app.signPdf();
  assembled();
  await run;
  expect(ui.signError.style.display).toBe('');
});

it('closing the dialog stops the run', async () => {
  const { app, ui, assembled } = openDialog();
  const run = app.signPdf();
  app.closeSignModal();
  assembled();
  await run;
  expect(ui.signError.style.display).toBe('none');
});
