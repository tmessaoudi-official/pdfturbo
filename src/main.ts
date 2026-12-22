// Main entry point
import './styles/index.css'; // app styles (extracted from index.html's inline <style>)
import './utils/polyfills';
import { PDFTurboApp } from './core/pdfTurboApp';
import { LogBuffer } from './core/logBuffer';
import { installGlobalErrorBoundary } from './core/globalErrorBoundary';
import { initI18n, changeLanguage, onLanguageChanged, t, getCurrentLang } from './utils/i18n';
import { confirmDestructive } from './ui/confirmDialog';
import { padUrlFor } from './ui/signatureSources';
import { applyPhonePadFlag } from './ui/phonePadGate';
import { registerSW } from 'virtual:pwa-register';
import { wireSwUpdate } from './pwaUpdate';
import { createInstaller } from './ui/pwaInstall';
import { matchesPhone, setPhoneUi } from './utils/compactViewport';
import { PhoneShell } from './ui/phone/phoneShell';
import { isEnabled } from './config/features';
import { renderAppVersion } from './utils/appVersion';
import { COLOR_PRESETS, getRecentColors, pushRecentColor } from './utils/recentColors';
import type { DocxEditorController } from './docx/docxEditorController';

// Shared diagnostic ring buffer (M0 #41). Created before anything else so the global
// error boundary (M0 #1) can record failures that occur during i18n/app construction,
// before the app — and its ErrorReporter — exist. The same buffer is handed to the app
// so reporter calls and boundary catches share one rolling history.
const logBuffer = new LogBuffer();
let appRef: PDFTurboApp | undefined;
installGlobalErrorBoundary({ getReporter: () => appRef?.reportError, log: logBuffer });

// Before anything waits: Chrome may offer the install event, and paint, before the app has started.
const installer = createInstaller();
if (isEnabled('phoneUi') && matchesPhone()) setPhoneUi(true);

/**
 * Render color preset + recently-used swatches into the `#colorSwatchRow` span.
 * Clicking a swatch sets the text-color input and fires the color change on the app.
 */
function _renderColorSwatches(app: PDFTurboApp): void {
  const row = app.ui.colorSwatchRow;
  const render = (): void => {
    row.innerHTML = '';
    const colors = [...COLOR_PRESETS, ...getRecentColors()];
    const seen = new Set<string>();
    for (const hex of colors) {
      const norm = hex.toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      const btn = document.createElement('button');
      btn.className = 'color-swatch';
      btn.style.background = norm;
      btn.title = norm;
      btn.addEventListener('click', () => {
        app.ui.colorInput.value = norm;
        app.setElementColor(norm);
        pushRecentColor(norm);
        render();
      });
      row.appendChild(btn);
    }
    // "Custom color…" — opens the native full-spectrum picker so any colour is
    // reachable directly from the palette (the presets are a shortcut, not a cap).
    const custom = document.createElement('button');
    custom.className = 'color-swatch color-swatch-custom';
    custom.title = t('toolbar.customColorTitle');
    custom.setAttribute('aria-label', t('toolbar.customColorTitle'));
    custom.addEventListener('click', () => app.ui.colorInput.click());
    row.appendChild(custom);
  };
  // Re-render when the color input changes so recent colors stay fresh.
  app.ui.colorInput.addEventListener('change', () => {
    pushRecentColor(app.ui.colorInput.value);
    render();
  });
  render();
}

// G16 — actionable PWA update. registerType:'prompt' (vite.config.ts) parks the
// new service worker until the user opts in. `wireSwUpdate` captures the
// `updateSW` returned by registerSW and hands the apply action to
// `_showSwUpdateBanner`, which surfaces a persistent, dismissible "Reload"
// affordance (the toast auto-dismisses in ~2.5s, too fast to act on). Clicking
// Reload calls updateSW(true) → activate the waiting SW + reload to the new
// version. No auto-reload: updateSW is only called from the click handler.
wireSwUpdate({
  registerSW,
  showUpdatePrompt: _showSwUpdateBanner,
});

/**
 * Reveal the static update banner and wire its actions. `applyUpdate` activates
 * the waiting SW and reloads (passed in by wireSwUpdate). Idempotent: re-binds
 * fresh listeners on each call (a new onNeedRefresh supersedes the prior offer).
 */
function _showSwUpdateBanner(applyUpdate: () => void): void {
  const banner = document.getElementById('swUpdateBanner');
  const reloadBtn = document.getElementById('swUpdateReload');
  const dismissBtn = document.getElementById('swUpdateDismiss');
  if (!banner) return;
  banner.style.display = '';
  // Replace nodes to drop any stale listeners from a previous offer, then bind.
  const freshReload = reloadBtn?.cloneNode(true) as HTMLElement | undefined;
  if (reloadBtn && freshReload) {
    reloadBtn.replaceWith(freshReload);
    freshReload.addEventListener('click', () => { applyUpdate(); });
  }
  const freshDismiss = dismissBtn?.cloneNode(true) as HTMLElement | undefined;
  if (dismissBtn && freshDismiss) {
    dismissBtn.replaceWith(freshDismiss);
    freshDismiss.addEventListener('click', () => { banner.style.display = 'none'; });
  }
}

declare global {
  interface Window { app?: PDFTurboApp; }
}

document.addEventListener('DOMContentLoaded', async () => {
  await initI18n();

  const app = new PDFTurboApp(logBuffer);
  appRef = app;
  if (import.meta.env.DEV) window.app = app;

  // F-B — show the build version in the footer.
  renderAppVersion(document.getElementById('appVersion'));

  // Render color preset + recent-color swatches in the toolbar swatch row.
  _renderColorSwatches(app);

  // #28 — apply feature kill-switches to the UI. A disabled feature's entry
  // point is removed so it can't be reached; the behavioural gates (true-edit,
  // OCR mode) are enforced at their call sites too (defence in depth).
  if (!isEnabled('eSign')) app.ui.signBtn.style.display = 'none';
  if (!isEnabled('searchableOcr')) {
    app.ui.ocrModeSelect.querySelector('option[value="searchable"]')?.remove();
    // 'searchable' was the first/default option; with it gone, fall back to the
    // in-page 'visible' mode (the pre-existing flag-off default) rather than
    // letting the new 'docx'/'text' export options become the default.
    app.ui.ocrModeSelect.value = 'visible';
  }
  if (!isEnabled('flatten')) app.ui.flattenBtn.style.display = 'none';
  if (!isEnabled('xfdf')) {
    app.ui.exportXfdfBtn.style.display = 'none';
    app.ui.importXfdfBtn.style.display = 'none';
  }
  if (!isEnabled('bates')) app.ui.batesBtn.style.display = 'none';
  if (!isEnabled('crop')) { app.ui.cropBtn.style.display = 'none'; document.getElementById('cropControls')?.remove(); }
  if (!isEnabled('compress')) { app.ui.compressBtn.style.display = 'none'; app.ui.compressModal.remove(); }
  if (!isEnabled('signers')) { app.ui.signersBtn.style.display = 'none'; app.ui.signersModal.remove(); }
  // Phone-signature-pad step 5: Sign on phone / Import image in the ✍ modal; ON by default since step 7b (2026-11-12).
  applyPhonePadFlag({
    enabled: isEnabled('phonePad'),
    doc: document,
    app,
    padUrl: (ink) => padUrlFor(location.origin, import.meta.env.BASE_URL, getCurrentLang(), ink),
  });

  // #1c — DOCX editor entry (flag-gated, lazy). Nothing docx-related (ProseMirror,
  // the docx model) loads until the user actually opens the editor: the controller
  // module is dynamically imported on first click, and it in turn lazy-loads the
  // editor on first document open. Flag off → the menu item is removed entirely.
  const editDocxBtn = document.getElementById('fileMenuEditDocx');
  if (!isEnabled('docxEdit')) {
    editDocxBtn?.remove();
  } else if (editDocxBtn) {
    let docxController: DocxEditorController | undefined;
    editDocxBtn.addEventListener('click', async () => {
      if (!docxController) {
        const { createDocxEditorController } = await import('./docx/docxEditorController');
        docxController = createDocxEditorController({
          confirmClose: messageKey => confirmDestructive({ messageKey }),
          notify: (key, kind) =>
            kind === 'error'
              ? app.reportError.error(key)
              : kind === 'warn'
                ? app.reportError.warn(key)
                : app.reportError.info(key),
        });
      }
      docxController.open();
    });
  }

  // Install from the File menu, only while the browser offers its dialog. The phone menu has its own entry.
  const installItem = document.getElementById('fileMenuInstall');
  if (installItem) {
    const show = (): void => { installItem.hidden = installer.state() !== 'ready'; };
    installItem.addEventListener('click', () => { app.ui.fileMenuWrap.classList.remove('open'); void installer.prompt(); });
    installer.onChange(show);
    show();
  }

  // The phone layout — after the switches above, because it shows only the controls they left.
  if (isEnabled('phoneUi')) new PhoneShell(app, installer).start();

  // Language switcher — re-render dynamic DOM on change
  onLanguageChanged(() => {
    app.onLanguageChanged();
  });

  document.querySelectorAll<HTMLElement>('.lang-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const lang = btn.dataset.lang;
      if (lang) changeLanguage(lang);
    });
  });

  // Globe language flyout toggle
  const langGlobeWrap = document.getElementById('langGlobeWrap');
  const langGlobeBtn  = document.getElementById('langGlobeBtn');
  const langGlobeFlyout = document.getElementById('langGlobeFlyout');
  langGlobeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = langGlobeWrap?.classList.toggle('open');
    langGlobeBtn.setAttribute('aria-expanded', String(!!isOpen));
    if (isOpen && langGlobeFlyout && langGlobeBtn) {
      const rect = langGlobeBtn.getBoundingClientRect();
      langGlobeFlyout.style.top  = (rect.bottom + 4) + 'px';
      // Align flyout right edge to button right edge; clamp to viewport left
      const flyoutW = langGlobeFlyout.offsetWidth || 140;
      langGlobeFlyout.style.left = Math.max(4, rect.right - flyoutW) + 'px';
    }
  });
  langGlobeFlyout?.addEventListener('click', () => {
    langGlobeWrap?.classList.remove('open');
    langGlobeBtn?.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('click', (e) => {
    if (!langGlobeWrap?.contains(e.target as Node)) {
      langGlobeWrap?.classList.remove('open');
      langGlobeBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  // Storage notice banner — show once, dismissed to localStorage
  const banner = document.getElementById('storageBanner');
  const dismissBtn = document.getElementById('storageBannerDismiss');
  if (banner && !localStorage.getItem('pdfturbo_storage_notice')) {
    banner.style.display = '';
    dismissBtn?.addEventListener('click', () => {
      banner.style.display = 'none';
      localStorage.setItem('pdfturbo_storage_notice', '1');
    });
  }
});
