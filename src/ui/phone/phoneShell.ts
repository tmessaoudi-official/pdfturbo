import type { PDFTurboApp } from '../../core/pdfTurboApp';
import type { Installer } from '../pwaInstall';
import type { ToolMode } from '../../types/tools';
import { matchesPhone, PHONE_QUERIES, setPhoneUi } from '../../utils/compactViewport';
import { changeLanguage, getCurrentLang, t } from '../../utils/i18n';
import { icon, type IconName } from './icons';
import { refreshRecentFiles } from '../binders/modalBinder';
import { actionRow, onSystemBack, openActionSheet, Sheet } from './sheet';

/**
 * The phone layout (mobile-editor-layout step 4).
 *
 * The desktop toolbars wrap to 390 px on a phone and left the PDF 51 px of a 700 px screen. This shell replaces them
 * there: one bar on top, one dock below, everything else in sheets, and the page in all the space between.
 *
 * It owns NO behaviour. Every control CLICKS the desktop button it stands for, so ids, handlers, feature flags, undo and
 * the desktop markup stay the single source; a button that is disabled, pressed or switched off there is so here. The
 * few widgets that hold live state (the text formatting group, the crop margins, the page strip) are MOVED in while the
 * shell is on and put back when it goes, so there is never a second copy to keep in step.
 */

interface Proxy {
  /** The desktop control this stands for. */
  target: string;
  icon: IconName;
  key: string;
  /** Needs an open document even though its desktop button is never disabled (its handler just returns). */
  needsDoc?: boolean;
}

export const DOCK: Proxy[] = [
  { target: 'selectBtn', icon: 'select', key: 'phone.select' },
  { target: 'addTextBtn', icon: 'text', key: 'phone.text' },
  { target: 'addSignatureBtn', icon: 'sign', key: 'phone.sign' },
  { target: 'freehandBtn', icon: 'draw', key: 'phone.draw', needsDoc: true },
  { target: 'highlightBtn', icon: 'highlight', key: 'phone.highlight' },
];

/** The More sheet: every tool the dock has no room for. */
export const TOOLS: { key: string; items: Proxy[] }[] = [
  { key: 'phone.groupAdd', items: [
    { target: 'editTextBtn', icon: 'editText', key: 'phone.editText' },
    { target: 'addImageBtn', icon: 'image', key: 'phone.image' },
    { target: 'commentBtn', icon: 'comment', key: 'phone.comment' },
    { target: 'addCodeBtn', icon: 'code', key: 'phone.code' },
    { target: 'arrowBtn', icon: 'arrow', key: 'phone.arrow' },
    { target: 'rectBtn', icon: 'rect', key: 'phone.rect' },
    { target: 'circleBtn', icon: 'circle', key: 'phone.circle' },
    { target: 'fillBucketBtn', icon: 'fill', key: 'phone.fill' },
    { target: 'eraserBtn', icon: 'eraser', key: 'phone.eraser' },
    { target: 'pasteBtn', icon: 'paste', key: 'phone.paste' },
  ] },
  { key: 'phone.groupPage', items: [
    { target: 'redactBtn', icon: 'redact', key: 'phone.redact' },
    { target: 'cropBtn', icon: 'crop', key: 'phone.crop' },
    { target: 'watermarkBtn', icon: 'watermark', key: 'phone.watermark' },
    { target: 'batesBtn', icon: 'numbers', key: 'phone.numbers' },
    { target: 'findBtn', icon: 'find', key: 'phone.find' },
    { target: 'ocrBtn', icon: 'scan', key: 'phone.ocr' },
  ] },
  { key: 'phone.groupSign', items: [
    { target: 'signersBtn', icon: 'people', key: 'phone.signers' },
    { target: 'signBtn', icon: 'certificate', key: 'phone.certificate' },
  ] },
];

/** The ☰ menu: files, what can be saved, and the app itself. */
export const MENU: { key: string; items: Proxy[] }[] = [
  { key: 'phone.groupFile', items: [
    { target: 'fileMenuOpen', icon: 'open', key: 'phone.open' },
    { target: 'fileMenuBlankPage', icon: 'filePlus', key: 'phone.blankPage' },
    { target: 'fileMenuEditDocx', icon: 'word', key: 'phone.editWord' },
    { target: 'fileMenuClearAnnotations', icon: 'eraser', key: 'phone.clearAnnotations' },
    { target: 'fileMenuResetSession', icon: 'reset', key: 'phone.resetSession' },
    { target: 'fileMenuClose', icon: 'close', key: 'phone.closeDocument' },
  ] },
  { key: 'phone.groupSave', items: [
    { target: 'downloadBtn', icon: 'save', key: 'phone.savePdf' },
    { target: 'previewExportBtn', icon: 'eye', key: 'phone.preview' },
    { target: 'fileMenuLockPdf', icon: 'lock', key: 'phone.lock', needsDoc: true },
    { target: 'compressBtn', icon: 'compress', key: 'phone.compress' },
    { target: 'extractPagesBtn', icon: 'scissors', key: 'phone.extract' },
    { target: 'exportDocxBtn', icon: 'word', key: 'phone.toWord' },
    { target: 'exportXlsxBtn', icon: 'sheet', key: 'phone.toExcel' },
    { target: 'exportTableBtn', icon: 'sheet', key: 'phone.toCsv' },
    { target: 'exportMdBtn', icon: 'file', key: 'phone.toMarkdown' },
    { target: 'flattenBtn', icon: 'flatten', key: 'phone.flatten' },
    { target: 'sanitizeBtn', icon: 'shield', key: 'phone.sanitize' },
    { target: 'exportXfdfBtn', icon: 'upload', key: 'phone.xfdfOut' },
    { target: 'importXfdfBtn', icon: 'open', key: 'phone.xfdfIn' },
  ] },
];

/** Desktop controls the phone does without, each with its reason. The unit test fails on any other one left out. */
export const NOT_ON_PHONE: Record<string, string> = {
  fileMenuBtn: 'opens the desktop file menu, replaced by ☰',
  fileMenuInstall: 'the menu has its own row, which also explains the manual steps',
  textModeBtn: 'the split button face; its two tools are in the dock and in More',
  textChevronBtn: 'opens the desktop text flyout',
  drawBtn: 'opens the desktop shapes flyout',
  exportChevronBtn: 'opens the desktop export flyout',
  annotateBtn: 'a hidden stub',
  redactEyedropperBtn: 'always hidden (merged into the one colour picker)',
  colorEyedropperBtn: 'no phone browser has the EyeDropper API',
  helpBtn: 'a list of keyboard shortcuts',
  settingsBtn: 'its only setting resets the desktop toolbar order',
  alignBtn: 'cycles what the four alignment buttons beside it set directly',
  firstPage: 'the Pages sheet goes to any page',
  lastPage: 'the Pages sheet goes to any page',
};

/** Which controls of the format strip apply: the text set, only the colours, or none. */
type FormatScope = 'text' | 'color' | 'none';

const COLOR_MODES: ReadonlySet<ToolMode> = new Set<ToolMode>([
  'drawArrow', 'drawRect', 'drawEllipse', 'drawFreehand', 'fillBucket', 'drawRedaction',
]);

const $ = (id: string): HTMLElement | null => document.getElementById(id);

/** A feature switched off at start-up hides its desktop button; the phone shows nothing for it. */
const available = (b: HTMLElement | null): b is HTMLElement => !!b && !b.hidden && b.style.display !== 'none';

function el(tag: string, className: string, attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** `data-i18n*` keeps the text right after a language change: `applyTranslations()` walks the whole document. */
function i18nText(tag: string, className: string, key: string): HTMLElement {
  const node = el(tag, className, { 'data-i18n': key });
  node.textContent = t(key);
  return node;
}

function iconButton(name: IconName, key: string, className = 'phone-icon-btn'): HTMLButtonElement {
  const btn = el('button', className, { type: 'button', 'data-i18n-aria': key, 'aria-label': t(key) }) as HTMLButtonElement;
  btn.appendChild(icon(name));
  return btn;
}

/** Moves `node` into `home` and returns how to put it back exactly where it was. */
function borrow(node: HTMLElement | null, home: HTMLElement): () => void {
  if (!node?.parentNode) return () => {};
  const marker = document.createComment(`phone: ${node.id}`);
  node.parentNode.replaceChild(marker, node);
  home.appendChild(node);
  return () => marker.parentNode?.replaceChild(node, marker);
}

export class PhoneShell {
  private _active = false;
  private _undo: (() => void)[] = [];
  private _queued = false;
  private _bar!: { name: HTMLElement; undo: HTMLButtonElement; redo: HTMLButtonElement; save: HTMLButtonElement; menu: HTMLButtonElement };
  private _dock = new Map<HTMLButtonElement, Proxy>();
  private _more!: HTMLButtonElement;
  private _strip!: HTMLElement;
  private _lineWidth!: HTMLElement;
  private _chip!: { root: HTMLElement; label: HTMLElement };
  private _pagebar!: { root: HTMLElement; count: HTMLButtonElement; prev: HTMLButtonElement; next: HTMLButtonElement; zoom: HTMLElement };
  private _pages!: Sheet;
  private _start!: HTMLElement;
  private _sheet: Sheet | null = null;

  constructor(private readonly _app: PDFTurboApp, private readonly _installer: Installer) {}

  /** Follow the screen: on when it is a phone's, off (everything put back) when it is not. */
  start(): void {
    const sync = (): void => { if (matchesPhone()) this.enter(); else this.leave(); };
    for (const q of PHONE_QUERIES) window.matchMedia(q).addEventListener('change', sync);
    this._app.uiController.onChange(() => this._queueRefresh());
    this._installer.onChange(() => this._queueRefresh());
    sync();
  }

  get active(): boolean { return this._active; }

  enter(): void {
    if (this._active) return;
    this._active = true;
    setPhoneUi(true);
    const frame = document.querySelector<HTMLElement>('.container');
    if (!frame) return;
    this._buildBar(frame);
    this._buildDock(frame);
    this._buildFloating(frame);
    this._buildPages();
    this._buildStart();
    this._undo.push(this._watchKeyboard(), this._watchDialogs(), this._watchTextEdit());
    this.refresh();
    this._refit();
  }

  leave(): void {
    if (!this._active) return;
    this._active = false;
    this._sheet?.destroy();
    this._sheet = null;
    this._pages.close();
    // Newest first: a borrowed node must be back in the desktop DOM before the element holding it goes.
    for (const fn of this._undo.reverse()) fn();
    this._undo = [];
    this._dock.clear();
    setPhoneUi(false);
    this._refit();
  }

  /** The page was fitted to the other layout's width. */
  private _refit(): void {
    if (this._app.documentModel.pageCount && this._app.isFitMode) {
      this._app.fitToWidth().catch((e: unknown) => this._app.reportError.error('toast.renderFailed', e));
    }
  }

  private _own(node: HTMLElement): void { this._undo.push(() => node.remove()); }

  // ── Building ───────────────────────────────────────────────────────────────

  private _buildBar(frame: HTMLElement): void {
    const bar = el('div', 'phone-bar', { role: 'toolbar', 'data-i18n-aria': 'phone.barAria', 'aria-label': t('phone.barAria') });
    const menu = iconButton('menu', 'phone.menu');
    menu.setAttribute('aria-haspopup', 'dialog');
    menu.addEventListener('click', () => this._openMenu());
    const name = el('span', 'phone-doc-name');
    const undo = this._press('undo', 'phone.undo', 'undoBtn');
    const redo = this._press('redo', 'phone.redo', 'redoBtn');
    const save = el('button', 'phone-save', { type: 'button' }) as HTMLButtonElement;
    save.append(icon('save'), i18nText('span', '', 'phone.save'));
    save.addEventListener('click', () => $('downloadBtn')?.click());
    bar.append(menu, name, undo, redo, save);
    frame.prepend(bar);
    this._own(bar);
    this._bar = { name, undo, redo, save, menu };
  }

  /** Pick a tool: what was selected is let go first, or a colour chosen for the new drawing would recolour it. */
  private _use(target: HTMLElement): void {
    if (target.hasAttribute('aria-pressed') && target.id !== 'selectBtn') this._app.selectElement(null);
    target.click();
  }

  /** An icon button that clicks a desktop one. */
  private _press(name: IconName, key: string, target: string): HTMLButtonElement {
    const btn = iconButton(name, key);
    btn.dataset.target = target;
    btn.addEventListener('click', () => $(target)?.click());
    return btn;
  }

  private _buildDock(frame: HTMLElement): void {
    const dock = el('div', 'phone-dock', { role: 'toolbar', 'data-i18n-aria': 'phone.dockAria', 'aria-label': t('phone.dockAria') });
    for (const p of DOCK) {
      const btn = this._dockButton(p.icon, p.key);
      btn.dataset.target = p.target;
      btn.addEventListener('click', () => { const target = $(p.target); if (target) this._use(target); });
      this._dock.set(btn, p);
      dock.appendChild(btn);
    }
    this._more = this._dockButton('more', 'phone.more');
    this._more.setAttribute('aria-haspopup', 'dialog');
    this._more.addEventListener('click', () => this._openTools());
    dock.appendChild(this._more);
    frame.appendChild(dock);
    this._own(dock);
  }

  private _dockButton(name: IconName, key: string): HTMLButtonElement {
    const btn = el('button', 'phone-dock-btn', { type: 'button' }) as HTMLButtonElement;
    btn.append(icon(name), i18nText('span', '', key));
    return btn;
  }

  /** What floats over the page: the active-tool chip, the page and zoom buttons, the format strip. */
  private _buildFloating(frame: HTMLElement): void {
    const float = el('div', 'phone-float');

    const chip = el('div', 'phone-chip');
    const label = el('span', 'phone-chip-label', { role: 'status' });
    const done = el('button', 'phone-chip-done', { type: 'button' });
    done.append(icon('check'), i18nText('span', '', 'phone.done'));
    done.addEventListener('click', () => this._app.setMode('select'));
    chip.append(label, done);
    this._chip = { root: chip, label };

    const bar = el('div', 'phone-pagebar', { role: 'group', 'data-i18n-aria': 'phone.pagebarAria', 'aria-label': t('phone.pagebarAria') });
    const prev = this._press('prev', 'phone.prevPage', 'prevPage');
    const next = this._press('next', 'phone.nextPage', 'nextPage');
    const count = el('button', 'phone-count', { type: 'button', 'aria-haspopup': 'dialog' }) as HTMLButtonElement;
    count.addEventListener('click', () => this._openPages());
    const zoom = el('span', 'phone-zoom');
    zoom.append(
      this._press('minus', 'phone.zoomOut', 'zoomOutBtn'),
      this._press('fit', 'phone.fit', 'fitBtn'),
      this._press('plus', 'phone.zoomIn', 'zoomInBtn'),
    );
    bar.append(prev, count, next, zoom);
    this._pagebar = { root: bar, count, prev, next, zoom };

    // The strip formats the text being typed: a tap on it must not take the focus, which would drop the keyboard.
    const strip = el('div', 'phone-strip', { role: 'toolbar', 'data-i18n-aria': 'phone.stripAria', 'aria-label': t('phone.stripAria') });
    const remove = iconButton('trash', 'phone.deleteSelected', 'phone-icon-btn phone-strip-selection phone-strip-delete');
    remove.addEventListener('click', () => {
      const sel = this._app.selectedElement;
      if (!sel) return;
      this._app.removeElement(sel.id);
      this._app.selectElement(null);
    });
    const copy = this._press('copy', 'phone.copySelected', 'copyBtn');
    copy.classList.add('phone-strip-selection');
    this._lineWidth = el('label', 'phone-line-width');
    this._lineWidth.appendChild(i18nText('span', '', 'phone.lineWidth'));
    strip.append(remove, copy, this._lineWidth);
    strip.addEventListener('mousedown', (e) => { if ((e.target as Element).closest('button')) e.preventDefault(); });
    this._strip = strip;

    float.append(chip, bar, strip);
    frame.appendChild(float);
    this._own(float);
    this._undo.push(
      borrow($('shapeWidth'), this._lineWidth),
      borrow($('formattingGroup'), strip),
      borrow($('cropControls'), strip),
    );
  }

  private _buildPages(): void {
    this._pages = new Sheet({ key: 'phone.pages' }, 'phone-sheet-pages');
    this._undo.push(() => this._pages.root.remove(), borrow(this._app.ui.pageThumbnailContainer, this._pages.body));
    // Picking a page is the end of the errand. Every other button in there stops its click from getting this far.
    this._pages.body.addEventListener('click', (e) => {
      if ((e.target as Element).closest('.thumb-item')) this._pages.close();
    });
  }

  private _buildStart(): void {
    const start = el('div', 'phone-start');
    const open = el('button', 'phone-start-open', { type: 'button' });
    open.append(icon('open'), i18nText('span', '', 'phone.startOpen'));
    open.addEventListener('click', () => $('fileMenuOpen')?.click());
    this._start = start;
    start.append(i18nText('p', 'phone-start-title', 'phone.startTitle'), open);
    for (const [target, name, key] of [
      ['fileMenuBlankPage', 'filePlus', 'phone.blankPage'],
      ['fileMenuEditDocx', 'word', 'phone.editWord'],
    ] as const) {
      if (!available($(target))) continue;
      const row = actionRow({ icon: name, label: t(key), run: () => $(target)?.click() });
      (row.lastElementChild as HTMLElement).dataset.i18n = key;
      start.appendChild(row);
    }
    const install = actionRow({ icon: 'install', label: t('phone.install'), run: () => this._install(install) });
    (install.lastElementChild as HTMLElement).dataset.i18n = 'phone.install';
    install.classList.add('phone-start-install');
    start.append(install, i18nText('p', 'phone-start-note', 'phone.startNote'));
    $('emptyState')?.appendChild(start);
    this._own(start);
  }

  // ── State ──────────────────────────────────────────────────────────────────

  /** One refresh per batch of changes: a mode switch alone reports several. */
  private _queueRefresh(): void {
    if (this._queued || !this._active) return;
    this._queued = true;
    queueMicrotask(() => { this._queued = false; if (this._active) this.refresh(); });
  }

  /** Re-read everything from the desktop controls and the app. */
  refresh(): void {
    const app = this._app;
    const hasDoc = app.documentModel.pageCount > 0;
    const root = document.documentElement;
    root.classList.toggle('phone-has-doc', hasDoc);
    this._start.dir = root.dir; // the page area is always left-to-right

    this._bar.name.textContent = hasDoc ? (app.currentFilename ?? t('phone.untitled')) : 'PDFturbo';
    this._bar.save.hidden = !hasDoc;
    for (const b of [this._bar.undo, this._bar.redo]) b.hidden = !hasDoc;
    this._mirror(this._bar.undo, hasDoc);
    this._mirror(this._bar.redo, hasDoc);

    for (const [btn, p] of this._dock) {
      this._mirror(btn, hasDoc);
      btn.hidden = !available($(p.target));
    }
    this._more.disabled = !hasDoc;
    // A tool picked from More must show somewhere in the dock, or nothing looks active.
    const inDock = [...this._dock.values()].some(p => $(p.target)?.getAttribute('aria-pressed') === 'true');
    this._more.classList.toggle('phone-pressed', hasDoc && !inDock);

    const mode = app.mode;
    this._chip.root.hidden = !hasDoc || mode === 'select';
    const hint = mode === 'select' ? '' : t(`phone.hint.${mode}`);
    if (this._chip.label.textContent !== hint) this._chip.label.textContent = hint; // a live region: only real changes

    const sel = app.selectedElement;
    // While a word of the page is edited nothing is selected, and the text set belongs to that word.
    const scope: FormatScope = sel?.type === 'text' || document.querySelector('body > .true-edit-input') ? 'text'
      : sel?.type === 'shape' || sel?.type === 'redaction' || (!sel && COLOR_MODES.has(mode)) ? 'color' : 'none';
    this._strip.dataset.format = scope;
    this._strip.classList.toggle('phone-has-selection', !!sel);
    this._lineWidth.hidden = (app.ui.shapeWidth as HTMLInputElement).disabled;
    this._strip.hidden = !hasDoc || (!sel && scope === 'none' && mode !== 'crop');

    // The strip takes the page buttons' place: two rows over the page would be the old problem again.
    this._pagebar.root.hidden = !hasDoc || !this._strip.hidden;
    const { count, prev, next } = this._pagebar;
    const pages = `${app.documentModel.currentPageIndex + 1} / ${app.documentModel.pageCount}`;
    count.textContent = pages;
    count.setAttribute('aria-label', t('phone.countAria', { pages })); // starts with the visible text (Label in Name)
    prev.hidden = next.hidden = app.documentModel.pageCount < 2;
    this._mirror(prev, hasDoc);
    this._mirror(next, hasDoc);

    root.classList.toggle('phone-strip-on', !this._strip.hidden);
    root.classList.toggle('phone-installed', this._installer.state() === 'installed');
    if (!hasDoc) this._pages.close();
  }

  private _mirror(btn: HTMLButtonElement, hasDoc: boolean): void {
    const target = $(btn.dataset.target ?? '') as HTMLButtonElement | null;
    btn.disabled = !hasDoc || !target || target.disabled;
    const pressed = target?.getAttribute('aria-pressed');
    if (pressed) btn.setAttribute('aria-pressed', pressed);
  }

  // ── Sheets ─────────────────────────────────────────────────────────────────

  /** An empty sheet in place of the last one; the caller fills it, then opens it, in the same tap. */
  private _fresh(key: string, modifier: string, giveBack?: () => void): Sheet {
    this._sheet?.destroy();
    const sheet = new Sheet({ key }, modifier);
    this._sheet = sheet;
    sheet.onClosed = () => { giveBack?.(); sheet.root.remove(); if (this._sheet === sheet) this._sheet = null; };
    return sheet;
  }

  private _groups(sheet: Sheet, groups: typeof MENU, listClass: string): void {
    const hasDoc = this._app.documentModel.pageCount > 0;
    for (const g of groups) {
      const items = g.items.filter(p => available($(p.target)));
      if (!items.length) continue;
      sheet.body.appendChild(i18nText('h3', 'phone-group-title', g.key));
      const list = el('div', listClass);
      for (const p of items) {
        const target = $(p.target) as HTMLButtonElement;
        const row = actionRow({
          icon: p.icon, label: t(p.key),
          disabled: target.disabled || (!!p.needsDoc && !hasDoc),
          run: () => { sheet.close(); this._use(target); },
        });
        row.dataset.target = p.target;
        const pressed = target.getAttribute('aria-pressed') ?? (target.classList.contains('active') ? 'true' : null);
        if (pressed) row.setAttribute('aria-pressed', pressed);
        list.appendChild(row);
      }
      sheet.body.appendChild(list);
    }
  }

  private _openTools(): void {
    const sheet = this._fresh('phone.moreTitle', 'phone-sheet-tools');
    this._groups(sheet, TOOLS, 'phone-tiles');
    sheet.open(this._more);
  }

  private _openMenu(): void {
    let giveBack = (): void => {};
    const sheet = this._fresh('phone.menu', 'phone-sheet-menu', () => giveBack());
    this._groups(sheet, MENU, 'phone-list');

    // The File menu's own recent-files list, right under Open. Every button in it finishes the errand.
    const recents = this._app.ui.recentFilesList;
    const slot = el('div', 'phone-recents');
    slot.addEventListener('click', () => sheet.close());
    sheet.body.querySelector('[data-target="fileMenuOpen"]')?.after(slot);
    giveBack = borrow(recents, slot);
    void refreshRecentFiles(this._app);

    sheet.body.appendChild(i18nText('h3', 'phone-group-title', 'phone.groupApp'));
    const app = el('div', 'phone-list');
    if (this._installer.state() !== 'installed') {
      app.appendChild(actionRow({ icon: 'install', label: t('phone.install'), run: () => { sheet.close(); this._install(this._bar.menu); } }));
    }
    const langs = el('div', 'phone-langs', { role: 'group', 'aria-label': t('phone.language') });
    for (const [code, name] of [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']]) {
      const btn = el('button', 'phone-lang', { type: 'button', lang: code, 'aria-pressed': String(getCurrentLang() === code) });
      btn.textContent = name;
      btn.addEventListener('click', () => { sheet.close(); void changeLanguage(code); });
      langs.appendChild(btn);
    }
    app.appendChild(langs);
    sheet.body.appendChild(app);

    sheet.body.appendChild(i18nText('h3', 'phone-group-title', 'phone.groupAbout'));
    const about = el('div', 'phone-list');
    for (const a of document.querySelectorAll<HTMLAnchorElement>('.app-footer a')) {
      const link = el('a', 'phone-row', { href: a.getAttribute('href') ?? '' });
      const label = document.createElement('span');
      label.textContent = a.textContent;
      link.append(icon('link'), label);
      about.appendChild(link);
    }
    const note = el('p', 'phone-start-note');
    note.textContent = `${t('footer.privacyBadge')} · ${$('appVersion')?.textContent ?? ''}`;
    sheet.body.append(about, note);
    sheet.open(this._bar.menu);
  }

  private _openPages(): void {
    this._pages.open(this._pagebar.count);
    this._pages.body.querySelector('.thumb-active')?.scrollIntoView?.({ block: 'center' });
  }

  private _install(from: HTMLElement): void {
    void this._installer.prompt().then(shown => {
      if (shown) return;
      const ios = this._installer.state() === 'manual-ios';
      const sheet = openActionSheet(t('phone.install'), [], from);
      const steps = document.createElement('ol');
      steps.className = 'phone-steps';
      for (const key of ios ? ['phone.installIos1', 'phone.installIos2', 'phone.installIos3'] : ['phone.installOther1', 'phone.installOther2']) {
        steps.appendChild(i18nText('li', '', key));
      }
      sheet.body.appendChild(steps);
    });
  }

  // ── The phone itself ───────────────────────────────────────────────────────

  /**
   * The on-screen keyboard covers the bottom of the page without resizing it, dock and strip included. Lift what floats
   * by the keyboard's height, so the formatting of the text being typed stays in reach.
   */
  private _watchKeyboard(): () => void {
    const vv = window.visualViewport;
    if (!vv) return () => {};
    const root = document.documentElement;
    const sync = (): void => {
      const covered = vv.scale > 1.05 ? 0 : Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      root.classList.toggle('phone-keyboard', covered > 120); // browser bars sliding in and out stay under that
      root.style.setProperty('--phone-keyboard', `${Math.round(covered)}px`);
    };
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    sync();
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      root.classList.remove('phone-keyboard');
      root.style.removeProperty('--phone-keyboard');
    };
  }

  /** The edit-text tool lays its editor over the word, as a child of the body, and takes it away again. */
  private _watchTextEdit(): () => void {
    const isEditor = (n: Node): boolean => n instanceof Element && n.classList.contains('true-edit-input');
    const mo = new MutationObserver((records) => {
      if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(isEditor))) this._queueRefresh();
    });
    mo.observe(document.body, { childList: true });
    return () => mo.disconnect();
  }

  /** Android's Back closes an open desktop dialog, through the same Escape key path that already closes each properly. */
  private _watchDialogs(): () => void {
    const dialogs = [...document.querySelectorAll<HTMLElement>('body > [role="dialog"]:not(.phone-sheet)')];
    const open = new Map<HTMLElement, () => void>();
    const sync = (): void => {
      for (const d of dialogs) {
        const shown = d.isConnected && getComputedStyle(d).display !== 'none';
        if (shown && !open.has(d)) {
          open.set(d, onSystemBack(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))));
        } else if (!shown && open.has(d)) {
          open.get(d)?.();
          open.delete(d);
        }
      }
    };
    const mo = new MutationObserver(sync);
    for (const d of dialogs) mo.observe(d, { attributes: true, attributeFilter: ['class', 'style'] });
    return () => { mo.disconnect(); for (const fn of open.values()) fn(); };
  }
}
