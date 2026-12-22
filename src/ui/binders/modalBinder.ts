import type { PDFTurboApp } from '../../core/pdfTurboApp';
import type { ToolMode } from '../../types/tools';
import { FlyoutManager } from '../flyoutManager';
import { randomOwnerPassword, validateUserPassword, MIN_PASSWORD_LENGTH } from '../../export/encryption';
import { confirmDestructive } from '../confirmDialog';
import { bindExtractPagesModal } from './extractPagesBinder';
import { attachDisplayModalFocusTrap } from '../../utils/displayModalFocusTrap';
import { openViaPicker, renderRecentFiles, type RecentMenuCtx } from '../recentFilesMenu';
import { bindSignatureInkBoxes } from '../signatureInkBoxes';
import { bindSignatureSwatches } from '../signatureSwatches';
import { bindSignatureFullscreen } from '../signatureFullscreen';

/**
 * #54b — the narrow view of the app the recent-files menu needs. Built per call rather than stored:
 * it holds no state, and a factory keeps `recentFilesMenu` free of any import of the app itself.
 */
function recentMenuCtx(app: PDFTurboApp): RecentMenuCtx {
  return {
    loadFiles: (files) => app._loadDocumentFiles(files),
    reportError: app.reportError,
    container: app.ui.recentFilesList,
    closeMenu: () => app.ui.fileMenuWrap.classList.remove('open'),
  };
}

/** Re-read the recent files into the File menu's list. The phone menu borrows that list while it is open. */
export function refreshRecentFiles(app: PDFTurboApp): Promise<void> {
  return renderRecentFiles(recentMenuCtx(app));
}

export function bindModalEvents(app: PDFTurboApp): void {
  // ── Signature modal ────────────────────────────────────────────
  document.getElementById('clearSignature')?.addEventListener('click', () => app.signaturePad.clear());
  document.getElementById('cancelSignature')?.addEventListener('click', () => app.closeSignatureModal());
  document.getElementById('saveSignature')?.addEventListener('click', () => app.saveSignature());
  // Row 11 PC half: ⛶ full screen in the dialog. Save leaves it first (ruling 2026-11-16 11:08) and every close leaves
  // it (a backstop: the dialog never closes while the page is full); Esc is keyboardBinder's.
  const sigFull = bindSignatureFullscreen({
    modal: app.ui.signatureModal,
    box: app.ui.sigCanvasBox,
    canvas: app.ui.signatureCanvas,
    pad: app.signaturePad,
    enterBtn: app.ui.sigFullBtn,
    exitBtn: app.ui.sigExitFullBtn,
    hideOnFull: () => [
      document.getElementById('sigModalTitle'),
      app.ui.signatureModal.querySelector<HTMLElement>('.signature-settings'),
      document.getElementById('sigSources'), // absent while the phonePad flag is off
      document.getElementById('cancelSignature'),
    ].filter((el): el is HTMLElement => el !== null),
    closePhonePanel: () => {
      const phone = document.getElementById('sigPhoneBtn');
      if (phone?.getAttribute('aria-expanded') === 'true') phone.click(); // the panel's own close: it stops the camera
    },
  });
  app.onSignatureBeforeSave(() => sigFull.leave());
  app.onSignatureModalClosed(() => sigFull.leave());
  // The ink boxes drive the pad live, clamped 1–10 (7b: a bare parseInt let NaN and 50 reach the pad and the phone link);
  // in full screen every width is scaled with the pad.
  bindSignatureInkBoxes(app.signaturePad, app.ui.sigLineWidthInput, app.ui.sigColorInput, () => sigFull.widthScale());
  // Row 10: the shared colour palette beside #sigColor; re-rendered on open, so a recent colour picked elsewhere shows.
  const sigSwatches = bindSignatureSwatches(app.ui.sigSwatchRow, app.ui.sigColorInput);
  app.onSignatureModalOpened(() => sigSwatches.render());

  // ── OCR modal ──────────────────────────────────────────────────
  app.ui.cancelOcrModal.addEventListener('click', () => app.closeOcrModal());
  app.ui.runOcrModal.addEventListener('click', () => void app.runOcr());

  // ── Sign modal ─────────────────────────────────────────────────
  app.ui.cancelSignModal.addEventListener('click', () => app.closeSignModal());
  app.ui.runSignModal.addEventListener('click', () => void app.signPdf());
  app.ui.signPickRect.addEventListener('click', () => app.beginSignRectPick()); // F-C C2
  app.ui.signModal.addEventListener('click', (e) => {
    if (e.target === app.ui.signModal) app.closeSignModal();
  });
  // Certificate source toggle: show the upload fields or the generate fields.
  const syncSignSource = (): void => {
    const generate = (document.getElementById('signSourceGenerate') as HTMLInputElement | null)?.checked ?? false;
    const upload = document.getElementById('signUploadGroup');
    const gen = document.getElementById('signGenGroup');
    if (upload) upload.style.display = generate ? 'none' : '';
    if (gen) gen.style.display = generate ? '' : 'none';
  };
  document.getElementById('signSourceUpload')?.addEventListener('change', syncSignSource);
  document.getElementById('signSourceGenerate')?.addEventListener('change', syncSignSource);

  // ── Code modal ─────────────────────────────────────────────────
  app.ui.cancelCodeModal.addEventListener('click', () => app.closeCodeModal());
  app.ui.saveCodeModal.addEventListener('click', () => void app.saveCodeModal());
  app.ui.codeFormatSelect.addEventListener('change', () => { app._syncCodeOptionsVisibility(); app._triggerCodePreview(); });
  app.ui.codeDataInput.addEventListener('input', () => app._triggerCodePreview());
  app.ui.qrStyledChk.addEventListener('change', () => { app._syncCodeOptionsVisibility(); app._triggerCodePreview(); });
  app.ui.qrEclevelSelect.addEventListener('change', () => app._triggerCodePreview());
  app.ui.barcodeShowTextChk.addEventListener('change', () => app._triggerCodePreview());
  app.ui.qrDotStyle.addEventListener('change', () => app._triggerCodePreview());
  app.ui.qrDotColor.addEventListener('input', () => app._triggerCodePreview());
  app.ui.qrBgColor.addEventListener('input', () => app._triggerCodePreview());
  app.ui.qrLogoInput.addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => app.reportError.error('toast.imageLoadFailed', reader.error); // M0 #11
    reader.onload = (ev) => {
      app._setQrLogoDataUrl((ev.target?.result as string) ?? null);
      app.ui.qrLogoName.textContent = file.name;
      app.ui.qrLogoClearBtn.style.display = '';
      app._triggerCodePreview();
    };
    reader.readAsDataURL(file);
  });
  app.ui.qrLogoClearBtn.addEventListener('click', () => {
    app._setQrLogoDataUrl(null);
    app.ui.qrLogoInput.value = '';
    app.ui.qrLogoName.textContent = '';
    app.ui.qrLogoClearBtn.style.display = 'none';
    app._triggerCodePreview();
  });

  // ── File menu + flyouts ────────────────────────────────────────
  app.ui.fileMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = app.ui.fileMenuWrap.classList.toggle('open');
    if (isOpen) {
      const rect = app.ui.fileMenuBtn.getBoundingClientRect();
      const drop = app.ui.fileMenuWrap.querySelector('.file-menu-dropdown') as HTMLElement;
      drop.style.top  = (rect.bottom + 4) + 'px';
      drop.style.left = rect.left + 'px';
      // #54b — refresh the recents as the menu opens rather than at startup: it is the moment the
      // list is about to be READ, it costs one IndexedDB read on a user gesture, and it needs no
      // invalidation hook when a document is opened from anywhere else.
      void refreshRecentFiles(app);
    }
  });
  const flyoutManager = new FlyoutManager();
  flyoutManager.register({
    wrap: app.ui.drawFlyoutWrap,
    trigger: app.ui.drawBtn,
    flyout: document.getElementById('drawFlyout') as HTMLElement,
    closeWhen: 'aria-pressed',
  });
  flyoutManager.register({
    wrap: app.ui.annotateFlyoutWrap,
    trigger: app.ui.annotateBtn,
    flyout: document.getElementById('annotateFlyout') as HTMLElement,
    closeWhen: 'aria-pressed',
  });
  flyoutManager.register({
    wrap: app.ui.textSplitWrap,
    trigger: app.ui.textChevronBtn,
    flyout: document.getElementById('textFlyout') as HTMLElement,
    closeWhen: 'closest-aria-pressed',
  });
  flyoutManager.register({
    wrap: app.ui.exportSplitWrap,
    trigger: app.ui.exportChevronBtn,
    flyout: document.getElementById('exportFlyout') as HTMLElement,
    closeWhen: 'any-click',
  });
  flyoutManager.wireGlobalClose();
  app.ui.textModeBtn.addEventListener('click', () => {
    app.ui.textSplitWrap.classList.remove('open');
    app.ui.textChevronBtn.setAttribute('aria-expanded', 'false');
    if (!app.documentModel.pageCount) return;
    const m = (app.ui.textModeBtn.dataset['mode'] ?? 'addText') as ToolMode;
    app.setMode(app.mode === m ? 'select' : m);
  });
  document.addEventListener('click', (e) => {
    if (!app.ui.fileMenuWrap.contains(e.target as Node)) {
      app.ui.fileMenuWrap.classList.remove('open');
    }
  });
  app.ui.fileMenuOpen.addEventListener('click', () => {
    app.ui.fileMenuWrap.classList.remove('open');
    // #54b — the native picker where it exists, so the choice can be REMEMBERED; the hidden input
    // otherwise. `openViaPicker` is called with no await before it so the click's transient
    // activation is still live. Only 'fallback' opens the input: falling through on 'cancelled'
    // would answer "no thanks" with a second file dialog.
    void openViaPicker(recentMenuCtx(app)).then((outcome) => {
      if (outcome === 'fallback') app.ui.fileInput.click();
    });
  });
  app.ui.fileMenuClose.addEventListener('click', () => {
    app.ui.fileMenuWrap.classList.remove('open');
    // Non-undoable: confirm before discarding the open document (skip when none open).
    if (app.documentModel.pages.length === 0) { app._closeDocument(); return; }
    confirmDestructive({ messageKey: 'modal.confirmClose.message' })
      .then(ok => { if (ok) app._closeDocument(); })
      .catch(() => {});
  });
  app.ui.fileMenuClearAnnotations.addEventListener('click', () => {
    app.ui.fileMenuWrap.classList.remove('open');
    app.clearAll();
  });
  app.ui.fileMenuResetSession.addEventListener('click', () => {
    app.ui.fileMenuWrap.classList.remove('open');
    // Non-undoable: confirm before wiping the saved session (skip when none open).
    if (app.documentModel.pages.length === 0) { app._clearSave(); return; }
    confirmDestructive({ messageKey: 'modal.confirmReset.message' })
      .then(ok => { if (ok) app._clearSave(); })
      .catch(() => {});
  });
  document.getElementById('fileMenuBlankPage')?.addEventListener('click', () => {
    app.ui.fileMenuWrap.classList.remove('open');
    app._openBlankPageModal();
  });

  // ── Blank page modal ───────────────────────────────────────────
  const blankModal = document.getElementById('blankPageModal') as HTMLElement;
  const blankSizeSelect = document.getElementById('blankPageSize') as HTMLSelectElement;
  const blankCustomDiv = document.getElementById('blankPageCustomSize') as HTMLElement;
  blankSizeSelect?.addEventListener('change', () => {
    blankCustomDiv.style.display = blankSizeSelect.value === 'custom' ? 'block' : 'none';
  });
  document.getElementById('blankPageCancelBtn')?.addEventListener('click', () => {
    blankModal.style.display = 'none';
  });
  blankModal?.addEventListener('click', (e) => { if (e.target === blankModal) blankModal.style.display = 'none'; });
  document.getElementById('blankPageInsertBtn')?.addEventListener('click', () => {
    app._insertBlankPage();
    blankModal.style.display = 'none';
  });
  attachDisplayModalFocusTrap(blankModal, ':scope > div');

  // ── Password modal ─────────────────────────────────────────────
  const pdfPwdModal = document.getElementById('pdfPasswordModal') as HTMLElement;
  const pdfPwdInput = document.getElementById('pdfPasswordInput') as HTMLInputElement;
  const pdfPwdError = document.getElementById('pdfPasswordError') as HTMLElement;
  const pdfPwdToggle = document.getElementById('pdfPasswordToggle') as HTMLButtonElement;
  pdfPwdToggle?.addEventListener('click', () => {
    pdfPwdInput.type = pdfPwdInput.type === 'password' ? 'text' : 'password';
  });
  document.getElementById('pdfPasswordSubmitBtn')?.addEventListener('click', () => {
    const pw = pdfPwdInput.value;
    if (!pw) { pdfPwdError.style.display = 'block'; return; }
    pdfPwdError.style.display = 'none';
    pdfPwdModal.style.display = 'none';
    app._pendingPasswordResolve?.(pw);
    app._pendingPasswordResolve = null;
  });
  pdfPwdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('pdfPasswordSubmitBtn')?.click();
  });
  document.getElementById('pdfPasswordCancelBtn')?.addEventListener('click', () => {
    pdfPwdModal.style.display = 'none';
    app._pendingPasswordResolve?.(null);
    app._pendingPasswordResolve = null;
  });
  pdfPwdModal?.addEventListener('click', (e) => {
    if (e.target === pdfPwdModal) {
      pdfPwdModal.style.display = 'none';
      app._pendingPasswordResolve?.(null);
      app._pendingPasswordResolve = null;
    }
  });
  attachDisplayModalFocusTrap(pdfPwdModal, ':scope > div');

  // ── Lock PDF modal ─────────────────────────────────────────────
  const lockModal = document.getElementById('lockPdfModal') as HTMLElement;
  document.getElementById('fileMenuLockPdf')?.addEventListener('click', () => {
    app.ui.fileMenuWrap.classList.remove('open');
    lockModal.style.display = 'flex';
    const status = document.getElementById('lockPdfStatus') as HTMLElement;
    status.style.display = app._exportPassword ? 'block' : 'none';
    (document.getElementById('lockUserPassword') as HTMLInputElement).value = app._exportPassword?.user ?? '';
    (document.getElementById('lockOwnerPassword') as HTMLInputElement).value = app._exportPassword?.owner ?? '';
  });
  document.getElementById('lockPdfApplyBtn')?.addEventListener('click', () => {
    const user = (document.getElementById('lockUserPassword') as HTMLInputElement).value.trim();
    const pwErr = validateUserPassword(user);
    if (pwErr) { app.reportError.warn(pwErr, pwErr === 'toast.passwordTooWeak' ? { min: MIN_PASSWORD_LENGTH } : undefined); return; }
    // CORE-P0-2/CORE-7: when no owner password is given, generate a strong random
    // one instead of reusing the user password — owner==user makes the permission
    // flags trivially strippable (anyone with the open password gains owner rights).
    const owner = (document.getElementById('lockOwnerPassword') as HTMLInputElement).value.trim()
      || randomOwnerPassword();
    app._exportPassword = { user, owner };
    const status = document.getElementById('lockPdfStatus') as HTMLElement;
    status.style.display = 'block';
    lockModal.style.display = 'none';
    app.reportError.info('toast.pdfWillBeLocked');
  });
  document.getElementById('lockPdfRemoveBtn')?.addEventListener('click', () => {
    app._exportPassword = null;
    (document.getElementById('lockPdfStatus') as HTMLElement).style.display = 'none';
    lockModal.style.display = 'none';
    app.reportError.info('toast.pdfLockRemoved');
  });
  document.getElementById('lockPdfCancelBtn')?.addEventListener('click', () => { lockModal.style.display = 'none'; });
  lockModal?.addEventListener('click', (e) => { if (e.target === lockModal) lockModal.style.display = 'none'; });
  attachDisplayModalFocusTrap(lockModal, ':scope > div');

  // ── Help / Settings ────────────────────────────────────────────
  app.ui.helpBtn.addEventListener('click', () => app._toggleHelp());
  document.getElementById('closeHelp')?.addEventListener('click', () => app._toggleHelp(false));
  app.ui.helpModal.addEventListener('click', (e) => { if (e.target === app.ui.helpModal) app._toggleHelp(false); });
  app.ui.settingsBtn.addEventListener('click', () => app._toggleSettings());
  app.ui.closeSettingsBtn.addEventListener('click', () => app._toggleSettings(false));
  app.ui.settingsPanel.addEventListener('click', (e) => { if (e.target === app.ui.settingsPanel) app._toggleSettings(false); });
  app.ui.resetToolbarBtn.addEventListener('click', () => {
    app._resetToolbarLayout();
    app._toggleSettings(false);
  });

  // ── Watermark modal ────────────────────────────────────────────
  app.ui.watermarkBtn.addEventListener('click', () => app._openWatermarkModal());
  app.ui.wmCancel.addEventListener('click', () => app._closeWatermarkModal());
  let _wmBackdropDown = false;
  app.ui.watermarkModal.addEventListener('mousedown', (e) => { _wmBackdropDown = e.target === app.ui.watermarkModal; });
  app.ui.watermarkModal.addEventListener('mouseup', (e) => {
    if (_wmBackdropDown && e.target === app.ui.watermarkModal) app._closeWatermarkModal();
    _wmBackdropDown = false;
  });
  app.ui.wmApply.addEventListener('click', () => app._applyWatermark());
  app._setupWatermarkPreviewListeners();

  // ── Bates / page-numbering modal (#61b) ────────────────────────
  app.ui.batesBtn.addEventListener('click', () => app._openBatesModal());
  app.ui.batesCancel.addEventListener('click', () => app._closeBatesModal());
  let _batesBackdropDown = false;
  app.ui.batesModal.addEventListener('mousedown', (e) => { _batesBackdropDown = e.target === app.ui.batesModal; });
  app.ui.batesModal.addEventListener('mouseup', (e) => {
    if (_batesBackdropDown && e.target === app.ui.batesModal) app._closeBatesModal();
    _batesBackdropDown = false;
  });
  app.ui.batesApply.addEventListener('click', () => app._applyBates());
  app._setupBatesListeners();

  // ── Signers panel (guided approval signatures, F-D D2) ─────────
  app.ui.signersBtn.addEventListener('click', () => app.openSignersPanel());
  app.ui.signersCancel.addEventListener('click', () => app.closeSignersPanel());
  app.ui.signersDrawBtn.addEventListener('click', () => app._signersDraw());
  let _signersBackdropDown = false;
  app.ui.signersModal.addEventListener('mousedown', (e) => { _signersBackdropDown = e.target === app.ui.signersModal; });
  app.ui.signersModal.addEventListener('mouseup', (e) => {
    if (_signersBackdropDown && e.target === app.ui.signersModal) app.closeSignersPanel();
    _signersBackdropDown = false;
  });

  // ── Compress modal (#60) ───────────────────────────────────────
  app.ui.compressBtn.addEventListener('click', () => app._openCompressModal());
  app.ui.compressCancel.addEventListener('click', () => app._closeCompressModal());
  let _compressBackdropDown = false;
  app.ui.compressModal.addEventListener('mousedown', (e) => { _compressBackdropDown = e.target === app.ui.compressModal; });
  app.ui.compressModal.addEventListener('mouseup', (e) => {
    if (_compressBackdropDown && e.target === app.ui.compressModal) app._closeCompressModal();
    _compressBackdropDown = false;
  });
  app.ui.compressApply.addEventListener('click', () => app._applyCompress());
  app._setupCompressListeners();

  // ── Export preview ─────────────────────────────────────────────
  app.ui.previewExportBtn.addEventListener('click', () => {
    if (app._exportPreviewOpen) app._hideExportPreview();
    else if (app.documentModel.currentPage) app._showExportPreview();
  });
  app.ui.exportDocxBtn.addEventListener('click', () => void app.exportAsDocx());
  app.ui.exportMdBtn.addEventListener('click', () => void app.exportAsMarkdown());
  app.ui.sanitizeBtn.addEventListener('click', () => void app.sanitizeAndDownload());
  app.ui.exportTableBtn.addEventListener('click', () => void app.exportTableCsv());
  app.ui.exportXlsxBtn.addEventListener('click', () => void app.exportTableXlsx());
  app.ui.flattenBtn.addEventListener('click', () => void app.downloadFlattened());
  app.ui.exportXfdfBtn.addEventListener('click', () => void app.exportXfdf());
  app.ui.importXfdfBtn.addEventListener('click', () => app.ui.xfdfInput.click());
  app.ui.xfdfInput.addEventListener('change', () => {
    const f = app.ui.xfdfInput.files?.[0];
    if (f) void app.importXfdf(f);
    app.ui.xfdfInput.value = ''; // allow re-importing the same file
  });
  bindExtractPagesModal(app);
  app.ui.exportPreviewClose.addEventListener('click', () => app._hideExportPreview());
  app.ui.exportPreviewConfirm.addEventListener('click', () => {
    app._hideExportPreview();
    app.downloadPDF();
  });
}
