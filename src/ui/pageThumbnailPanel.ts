import type { PDFRenderer } from '../infra/pdfRenderer';
import type { DocumentModel } from '../core/documentModel';
import type { ImageExportOptions } from '../export/exportService';
import { t } from '../utils/i18n';
import { isPhoneUi } from '../utils/compactViewport';
import { openActionSheet } from './phone/sheet';

/** A 1×1 transparent GIF: the empty tile shown until a thumbnail is rasterized. */
const BLANK_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * Image-export presets offered by the per-thumbnail 🖼 menu (G20). Each maps to
 * the `downloadPageAsImage` options: the default PNG (scale 2 — byte-identical to
 * the historic one-click export), a JPEG, and a high-resolution 300-DPI PNG
 * (scale ≈ 4.17 → clamped under the engine's [1,6] ceiling). `labelKey` is an
 * i18n key under `thumbnail.*`.
 */
const IMAGE_EXPORT_PRESETS: { labelKey: string; opts?: ImageExportOptions }[] = [
  { labelKey: 'thumbnail.imgPng' },
  { labelKey: 'thumbnail.imgJpeg', opts: { format: 'jpeg', quality: 0.92 } },
  { labelKey: 'thumbnail.imgPngHi', opts: { format: 'png', scale: 300 / 72 } },
];

/** Page rotation is a PDF rotation: a POSITIVE quarter turn is clockwise as seen. Every rotate control uses these two. */
const TURN_LEFT = -90;
const TURN_RIGHT = 90;

/** Edits closer together than this redraw a thumbnail once. */
const REFRESH_DELAY_MS = 250;

export class PageThumbnailPanel {
  private container: HTMLElement;
  private strip: HTMLElement;
  private renderer: PDFRenderer;
  private model: DocumentModel;
  private onNavigate: (index: number) => void;
  private onDelete: (pageId: string) => void;
  private onReorder: (newOrder: string[]) => void;
  private onRotate: (pageId: string, delta: number) => void;
  private onAddPdf: () => void;
  private onDownload: (index: number) => void;
  private onDownloadImage: (index: number, opts?: ImageExportOptions) => void;
  private _dragSrcIndex: number | null = null;
  // #QA-2026-06-23 P3 #1 — after a delete-triggered re-render (which wipes the strip via
  // innerHTML=''), restore keyboard focus to the thumbnail now occupying the deleted slot
  // instead of dropping it to <body>. Set by the × button, consumed at the end of render().
  private _focusSlotAfterRender: number | null = null;
  // The phone sheet's turn: after a rotate or a move, focus returns to the Actions button of the page acted on.
  private _focusActionsAfterRender: string | null = null;
  // G20 / F2b — the single currently-open popup (image-format preset menu OR the
  // mobile action menu), so opening one closes the other and an outside click or
  // Escape dismisses whichever is open.
  private _openMenu: HTMLElement | null = null;
  private _thumbCache: Map<string, string> = new Map(); // pageId → dataURL
  // #46 — lazy rasterization: only generate a thumbnail when its item nears the
  // viewport. One shared observer; recreated/disconnected per render.
  private _io: IntersectionObserver | null = null;
  // G17 — optional compositor that rasterizes the page WITH its overlay
  // annotations + ink (a thumbnail-scale analog of the PNG export). Injected by
  // the app (delegating to ExportService.renderThumbnailWithOverlays). When it
  // returns null (page has no overlays/ink) we fall back to the plain source
  // raster so an unedited thumbnail stays identical to the source-only path.
  private _overlayCompositor: ((index: number) => Promise<string | null>) | null = null;
  /** The elements and ink strokes drawn on a page, for telling whether its thumbnail is still true (`refreshChanged`). */
  private _overlaySource: ((pageId: string) => readonly object[]) | null = null;
  /** pageId → what its thumbnail, kept or being drawn, was made from. */
  private _drawnFrom: Map<string, unknown[]> = new Map();
  private _refreshTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: {
    container: HTMLElement;
    renderer: PDFRenderer;
    model: DocumentModel;
    onNavigate: (index: number) => void;
    onDelete: (pageId: string) => void;
    onReorder: (newOrder: string[]) => void;
    onRotate: (pageId: string, delta: number) => void;
    onAddPdf: () => void;
    onDownload: (index: number) => void;
    onDownloadImage: (index: number, opts?: ImageExportOptions) => void;
  }) {
    this.container = opts.container;
    this.renderer = opts.renderer;
    this.model = opts.model;
    this.onNavigate = opts.onNavigate;
    this.onDelete = opts.onDelete;
    this.onReorder = opts.onReorder;
    this.onRotate = opts.onRotate;
    this.onAddPdf = opts.onAddPdf;
    this.onDownload = opts.onDownload;
    this.onDownloadImage = opts.onDownloadImage;

    this.strip = document.createElement('div');
    this.strip.className = 'page-thumb-strip';
    this.container.appendChild(this.strip);
  }

  /**
   * Lazily create the shared IntersectionObserver that rasterizes a thumbnail
   * the first time its item nears the viewport. Returns null when the API is
   * unavailable (e.g. jsdom) — callers then fall back to eager generation.
   */
  private _ensureObserver(): IntersectionObserver | null {
    if (this._io) return this._io;
    if (typeof IntersectionObserver === 'undefined') return null;
    this._io = new IntersectionObserver((entries, obs) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const item = entry.target as HTMLElement;
        obs.unobserve(item);
        const img = item.querySelector('img.thumb-img') as HTMLImageElement | null;
        if (img) void this._loadThumb(Number(item.dataset.index), item.dataset.pageId ?? '', img);
      }
    }, { root: this.container, rootMargin: '300px' });
    return this._io;
  }

  /**
   * G17 — supply a compositor that renders a page WITH its overlay annotations +
   * ink. Called by the app once after construction; absent (default) reproduces
   * the source-only thumbnail behaviour exactly.
   */
  setOverlayCompositor(fn: (index: number) => Promise<string | null>): void {
    this._overlayCompositor = fn;
  }

  setOverlaySource(fn: (pageId: string) => readonly object[]): void {
    this._overlaySource = fn;
  }

  /**
   * Every field of everything drawn on the page, one level deep: elements are changed in place, and their nested values
   * (points) are replaced. Images are strings kept by reference, so comparing them costs nothing.
   */
  private _overlayState(pageId: string): unknown[] {
    return (this._overlaySource?.(pageId) ?? []).flatMap(o => Object.values(o) as unknown[]);
  }

  /**
   * Redraw, in place, each thumbnail whose page's elements or ink changed since it was drawn. Called after every edit, undo
   * and redo, whatever page it touched. A thumbnail kept past a redaction still showed the covered words.
   */
  refreshChanged(): void {
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => {
      if (!this.strip.isConnected) return; // the document was closed meanwhile
      for (const [pageId, drawn] of [...this._drawnFrom]) {
        const now = this._overlayState(pageId);
        if (now.length === drawn.length && now.every((v, i) => v === drawn[i])) continue;
        this.invalidateThumb(pageId);
        const item = [...this.strip.querySelectorAll<HTMLElement>('.thumb-item')].find(el => el.dataset.pageId === pageId);
        const img = item?.querySelector<HTMLImageElement>('img.thumb-img');
        if (item && img) this._requestThumb(item, img);
      }
    }, REFRESH_DELAY_MS);
  }

  /** Draw the tile's thumbnail when it nears the viewport; at once where there is no observer. */
  private _requestThumb(item: HTMLElement, img: HTMLImageElement): void {
    const io = this._ensureObserver();
    if (io) io.observe(item);
    else void this._loadThumb(Number(item.dataset.index), item.dataset.pageId ?? '', img);
  }

  /**
   * G20 — open the per-page image-export preset menu next to its 🖼 button. A
   * lightweight inline popup (no modal): one button per IMAGE_EXPORT_PRESET, each
   * invoking onDownloadImage with the preset's options. Reopening it on the same
   * (or another) button first closes the previous instance; an outside click or
   * Escape dismisses it. The menu lives on `document.body` and is positioned at
   * the button so the narrow thumbnail strip never clips it.
   */
  private _openImageMenu(anchor: HTMLElement, index: number): void {
    // Toggle: a second click on the same trigger closes the open menu.
    if (this._openMenu) { this._closeMenu(); return; }
    const menu = document.createElement('div');
    menu.className = 'thumb-img-menu';
    menu.setAttribute('role', 'menu');
    for (const preset of IMAGE_EXPORT_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.className = 'thumb-img-menu-item';
      btn.textContent = t(preset.labelKey);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._closeMenu();
        this.onDownloadImage(index, preset.opts);
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    // Inline-styled visuals (no CSS-file dependency): a compact light popup. Position
    // is computed separately so it flips above the anchor when there's no room below.
    Object.assign(menu.style, {
      display: 'flex',
      flexDirection: 'column',
      background: '#fff',
      border: '1px solid #cbd5e1',
      borderRadius: '6px',
      boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
      padding: '4px',
      gap: '2px',
    } as Partial<CSSStyleDeclaration>);
    this._positionMenu(menu, anchor);
    this._openMenu = menu;
    this._registerMenuDismiss();
  }

  /**
   * Position a body-anchored popup at `anchor` with `position:fixed`. Opens BELOW the
   * anchor by default, but flips ABOVE when there isn't room below — the thumbnail
   * strip sits at the viewport bottom, so the action/format menus would otherwise spill
   * into the footer. Also clamps horizontally so the menu stays fully on-screen.
   */
  private _positionMenu(menu: HTMLElement, anchor: HTMLElement): void {
    const rect = anchor.getBoundingClientRect();
    const menuH = menu.offsetHeight;
    const menuW = menu.offsetWidth;
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const openUp = rect.bottom + menuH + 4 > vh && rect.top - menuH - 4 >= 0;
    const top = openUp ? rect.top - menuH - 2 : rect.bottom + 2;
    let left = rect.left;
    if (left + menuW + 4 > vw) left = Math.max(4, vw - menuW - 4);
    Object.assign(menu.style, {
      position: 'fixed',
      top: `${top}px`,
      left: `${left}px`,
      zIndex: '1000',
    } as Partial<CSSStyleDeclaration>);
  }

  /**
   * F2b — mobile action menu. The five overlaid hover controls are hidden on narrow
   * viewports (CSS); a single ⋮ button opens this popup of full-height (≥44px) rows
   * so every page action gets a real touch target. Body-anchored + fixed-positioned
   * (the narrow overflow-x strip would clip an in-strip popup). Reuses the shared
   * single-open-menu state, so opening this closes any format menu and vice versa.
   */
  private _openActionMenu(anchor: HTMLElement, index: number, pageId: string): void {
    if (this._openMenu) { this._closeMenu(); return; } // toggle
    const menu = document.createElement('div');
    menu.className = 'thumb-action-menu';
    menu.setAttribute('role', 'menu');
    const rows: { icon: string; labelKey: string; isExportImg?: boolean; run: () => void }[] = [
      { icon: '↺', labelKey: 'thumbnail.rotateCcw', run: () => this.onRotate(pageId, TURN_LEFT) },
      { icon: '↻', labelKey: 'thumbnail.rotateCw', run: () => this.onRotate(pageId, TURN_RIGHT) },
      { icon: '📄', labelKey: 'thumbnail.exportPagePdf', run: () => this.onDownload(index) },
      { icon: '🖼', labelKey: 'thumbnail.exportPageImg', isExportImg: true, run: () => { this._closeMenu(); this._openImageMenu(anchor, index); } },
      { icon: '×', labelKey: 'thumbnail.deletePage', run: () => { this._focusSlotAfterRender = index; this.onDelete(pageId); } },
    ];
    for (const row of rows) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.className = 'thumb-action-menu-item';
      const ic = document.createElement('span');
      ic.className = 'thumb-action-icon';
      ic.textContent = row.icon;
      const lb = document.createElement('span');
      lb.textContent = t(row.labelKey, { page: index + 1 });
      btn.append(ic, lb);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        // export-img closes inside run() before opening the format menu; others close here.
        if (!row.isExportImg) this._closeMenu();
        row.run();
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    this._positionMenu(menu, anchor);
    this._openMenu = menu;
    this._registerMenuDismiss();
  }

  /** The phone layout's version of the menu above: a bottom sheet, with reordering, which touch cannot do by dragging. */
  private _openPageSheet(anchor: HTMLElement, index: number, pageId: string): void {
    const ids = this.model.pages.map(p => p.id);
    const stay = (run: () => void) => () => { this._focusActionsAfterRender = pageId; run(); };
    const move = (to: number) => stay(() => {
      ids.splice(to, 0, ...ids.splice(index, 1));
      this.onReorder(ids);
    });
    const page = { page: index + 1 };
    openActionSheet(t('phone.pageTitle', page), [
      { icon: 'rotateLeft', label: t('phone.rotateLeft'), run: stay(() => this.onRotate(pageId, TURN_LEFT)) },
      { icon: 'rotateRight', label: t('phone.rotateRight'), run: stay(() => this.onRotate(pageId, TURN_RIGHT)) },
      { icon: 'up', label: t('phone.moveEarlier'), disabled: index === 0, run: move(index - 1) },
      { icon: 'down', label: t('phone.moveLater'), disabled: index === ids.length - 1, run: move(index + 1) },
      { icon: 'file', label: t('phone.savePage'), run: () => this.onDownload(index) },
      ...IMAGE_EXPORT_PRESETS.map(p => ({
        icon: 'image' as const,
        label: t('phone.savePageAs', { format: t(p.labelKey) }),
        run: () => this.onDownloadImage(index, p.opts),
      })),
      { icon: 'trash', label: t('phone.deletePage'), danger: true, run: () => { this._focusSlotAfterRender = index; this.onDelete(pageId); } },
    ], anchor);
  }

  /** Register outside-click / Escape dismissal next tick (so the opening click
   * doesn't immediately close the menu). Shared by both popups. */
  private _registerMenuDismiss(): void {
    setTimeout(() => {
      document.addEventListener('click', this._onMenuOutside, { once: true });
      document.addEventListener('keydown', this._onMenuKey);
    }, 0);
  }

  private _closeMenu(): void {
    if (!this._openMenu) return;
    this._openMenu.remove();
    this._openMenu = null;
    document.removeEventListener('click', this._onMenuOutside);
    document.removeEventListener('keydown', this._onMenuKey);
  }

  // Arrow-bound so they keep `this` and can be removed by reference.
  private _onMenuOutside = (): void => { this._closeMenu(); };
  private _onMenuKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this._closeMenu();
  };

  /** Rasterize (or reuse the cached) thumbnail for one page into `img`. */
  private async _loadThumb(index: number, pageId: string, img: HTMLImageElement): Promise<void> {
    const cached = this._thumbCache.get(pageId);
    if (cached) { img.src = cached; return; }
    const drawnFrom = this._overlayState(pageId);
    this._drawnFrom.set(pageId, drawnFrom);
    // The page changed while this image was being drawn: a newer one is on its way, and this one must not replace it.
    const outdated = (): boolean => this._drawnFrom.get(pageId) !== drawnFrom;
    // G17 — prefer the overlay-aware raster; a null result means "no overlays on
    // this page", so fall through to the plain source thumbnail (unchanged path).
    if (this._overlayCompositor) {
      let composited: string | null;
      try {
        composited = await this._overlayCompositor(index);
      } catch {
        // A6 — the compositor rejects when a REDACTED page could not be rendered (see
        // ExportService.renderThumbnailWithOverlays). Falling through to the plain source raster
        // would show on screen exactly what the redaction hides, so show a visible placeholder
        // instead. Not cached: the next edit of the page, or the next render of the strip, tries again.
        if (!outdated()) this._showUnavailable(img, pageId);
        return;
      }
      if (outdated()) return;
      if (composited) { this._showThumb(img, pageId, composited); return; }
    }
    const url = await this.renderer.generateThumbnail(index);
    if (url && !outdated()) this._showThumb(img, pageId, url);
  }

  private _showThumb(img: HTMLImageElement, pageId: string, url: string): void {
    this._thumbCache.set(pageId, url);
    img.src = url;
    if (!img.classList.contains('thumb-img-unavailable')) return;
    // The tile said "preview unavailable" (below) for an earlier state of the page.
    img.classList.remove('thumb-img-unavailable');
    img.alt = t('thumbnail.pageAlt', { page: this.model.pages.findIndex(p => p.id === pageId) + 1 });
    img.parentElement?.removeAttribute('aria-describedby');
    img.parentElement?.querySelector('.thumb-unavailable')?.remove();
  }

  /** A6 — the "preview unavailable" tile for a redacted page whose composite failed. */
  private _showUnavailable(img: HTMLImageElement, pageId: string): void {
    const msg = t('thumbnail.previewUnavailable');
    img.src = BLANK_GIF;
    if (img.classList.contains('thumb-img-unavailable')) return; // already says so
    img.classList.add('thumb-img-unavailable');
    img.alt = msg;
    const note = document.createElement('span');
    note.className = 'thumb-unavailable';
    note.id = `thumb-unavailable-${pageId}`;
    note.textContent = msg;
    img.insertAdjacentElement('afterend', note);
    // The page button's aria-label REPLACES its content name, so without this a screen reader hears
    // only "Go to page N" and never learns the preview is missing.
    img.parentElement?.setAttribute('aria-describedby', note.id);
  }

  // oxlint-disable-next-line eslint/require-await -- Promise contract: callers (renderThumbnails, tests) await the returned Promise<void>
  async render(): Promise<void> {
    this._io?.disconnect();
    this.strip.innerHTML = '';
    const pages = this.model.pages;
    const current = this.model.currentPageIndex;

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const item = document.createElement('div');
      item.className = 'thumb-item' + (i === current ? ' thumb-active' : '');
      item.dataset.index = String(i);
      item.dataset.pageId = page.id;
      item.draggable = true;
      // M0 #8 — keyboard accessibility. The nav affordance is a REAL <button> nested in the tile
      // (see navBtn below), NOT role="button" on the tile itself. The tile also carries the
      // rotate/export/delete buttons, and a button-role tile containing buttons is an axe
      // `nested-interactive` violation (serious): its Enter/Space competed with the children's, and
      // a screen reader announced a button inside a button. Found by /qa-sweep against the live app
      // 2026-07-29 — the static a11y test cannot see it, because thumbnails need a loaded document.
      // The tile stays the drag-reorder surface and the positioning context for the overlays.

      // Thumbnail image
      const img = document.createElement('img');
      img.className = 'thumb-img';
      img.alt = t('thumbnail.pageAlt', { page: i + 1 });

      let needsThumb = false;
      if (this._thumbCache.has(page.id)) {
        img.src = this._thumbCache.get(page.id) ?? '';
      } else {
        img.src = BLANK_GIF; // blank placeholder
        needsThumb = true; // generated lazily (on intersect) after the item is appended
      }

      // Page number label
      const label = document.createElement('span');
      label.className = 'thumb-label';
      label.textContent = String(i + 1);

      // Delete button
      const del = document.createElement('button');
      del.className = 'thumb-delete';
      del.textContent = '×';
      del.title = t('thumbnail.deletePage');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        this._focusSlotAfterRender = i; // restore focus to this slot after the re-render (#QA P3 #1)
        this.onDelete(page.id);
      });

      // Rotate CCW (↺) and CW (↻) buttons
      const rotateCcw = document.createElement('button');
      rotateCcw.className = 'thumb-rotate thumb-rotate-ccw';
      rotateCcw.textContent = '↺';
      rotateCcw.title = t('thumbnail.rotateCcw');
      rotateCcw.addEventListener('click', (e) => { e.stopPropagation(); this.onRotate(page.id, TURN_LEFT); });

      const rotateCw = document.createElement('button');
      rotateCw.className = 'thumb-rotate thumb-rotate-cw';
      rotateCw.textContent = '↻';
      rotateCw.title = t('thumbnail.rotateCw');
      rotateCw.addEventListener('click', (e) => { e.stopPropagation(); this.onRotate(page.id, TURN_RIGHT); });

      // Per-page download buttons
      const dlPdfBtn = document.createElement('button');
      dlPdfBtn.className = 'thumb-dl thumb-dl-pdf';
      dlPdfBtn.textContent = '📄';
      dlPdfBtn.title = t('thumbnail.exportPagePdf', { page: i + 1 });
      dlPdfBtn.addEventListener('click', (e) => { e.stopPropagation(); this.onDownload(i); });

      const dlImgBtn = document.createElement('button');
      dlImgBtn.className = 'thumb-dl thumb-dl-img';
      dlImgBtn.textContent = '🖼';
      dlImgBtn.title = t('thumbnail.exportPageImg', { page: i + 1 });
      // G20 — open a small format/resolution preset menu instead of exporting the
      // one fixed PNG. Picking a preset calls onDownloadImage with its options;
      // the bare-default preset (no opts) reproduces the historic export exactly.
      dlImgBtn.addEventListener('click', (e) => { e.stopPropagation(); this._openImageMenu(dlImgBtn, i); });

      // F2b — mobile "more actions" trigger. Hidden on desktop via CSS (which keeps
      // its hover-reveal overlays); on ≤640px the five overlaid controls above are
      // hidden and this ⋮ opens the full-size action menu instead.
      const moreBtn = document.createElement('button');
      moreBtn.className = 'thumb-more';
      moreBtn.type = 'button';
      const dots = document.createElement('span');
      dots.textContent = '⋮';
      dots.setAttribute('aria-hidden', 'true');
      const word = document.createElement('span');
      word.className = 'thumb-more-label'; // phone layout only (phone.css)
      word.textContent = t('phone.pageActions');
      moreBtn.append(dots, word);
      moreBtn.title = t('thumbnail.moreActions');
      moreBtn.setAttribute('aria-label', t('phone.pageActionsAria', { page: i + 1 })); // starts with the visible word
      moreBtn.setAttribute('aria-haspopup', 'menu');
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isPhoneUi()) this._openPageSheet(moreBtn, i, page.id);
        else this._openActionMenu(moreBtn, i, page.id);
      });

      // The page-navigation control: a real button wrapping the thumbnail image. `.thumb-label`
      // stays a direct child of the tile so its `position: absolute` keeps anchoring to the tile.
      const navBtn = document.createElement('button');
      navBtn.type = 'button';
      navBtn.className = 'thumb-nav';
      navBtn.setAttribute('aria-label', t('thumbnail.goToPage', { page: i + 1 }));
      navBtn.appendChild(img);

      item.appendChild(navBtn);
      item.appendChild(label);
      item.appendChild(rotateCcw);
      item.appendChild(rotateCw);
      item.appendChild(dlPdfBtn);
      item.appendChild(dlImgBtn);
      item.appendChild(del);
      item.appendChild(moreBtn);

      // Navigate on click. Listening on the TILE (not navBtn) keeps the whole tile clickable,
      // including its padding, and catches the button's own bubbled click. The overlay buttons all
      // stopPropagation, so they never navigate.
      //
      // There is deliberately NO keydown handler: navBtn is a native button, so the browser fires a
      // click on Enter and Space and suppresses Space-scrolling itself. Adding the old hand-rolled
      // handler back would fire onNavigate TWICE per Enter press.
      item.addEventListener('click', () => this.onNavigate(i));

      // Drag-and-drop reorder
      item.addEventListener('dragstart', (e) => {
        // A long press starts a drag on Android: scrolling the page list must never reorder the document.
        if (isPhoneUi()) { e.preventDefault(); return; }
        this._dragSrcIndex = i;
        item.classList.add('thumb-dragging');
        e.dataTransfer?.setData('text/plain', String(i));
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('thumb-dragging');
        this._dragSrcIndex = null;
        this.strip.querySelectorAll('.thumb-item').forEach(el => el.classList.remove('thumb-over'));
      });
      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (this._dragSrcIndex !== null && this._dragSrcIndex !== i) {
          item.classList.add('thumb-over');
        }
      });
      item.addEventListener('dragleave', () => item.classList.remove('thumb-over'));
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        item.classList.remove('thumb-over');
        if (this._dragSrcIndex === null || this._dragSrcIndex === i) return;
        const newOrder = [...this.model.pages.map(p => p.id)];
        const [moved] = newOrder.splice(this._dragSrcIndex, 1);
        newOrder.splice(i, 0, moved);
        this.onReorder(newOrder);
      });

      this.strip.appendChild(item);

      if (needsThumb) {
        this._requestThumb(item, img);
      }
    }

    // "Add PDF" button at the end
    const addBtn = document.createElement('button');
    addBtn.className = 'thumb-add-btn';
    addBtn.title = t('thumbnail.addPagesTitle');
    const plusSpan = document.createElement('span');
    plusSpan.textContent = '+';
    const labelSpan = document.createElement('span');
    labelSpan.className = 'thumb-add-label';
    labelSpan.textContent = t('thumbnail.addPages');
    addBtn.append(plusSpan, labelSpan);
    addBtn.addEventListener('click', this.onAddPdf);
    this.strip.appendChild(addBtn);

    // #QA-2026-06-23 P3 #1 — restore focus after a delete re-render. The deleted slot index
    // is clamped to the last surviving thumbnail (deleting the end page focuses the new last).
    if (this._focusSlotAfterRender !== null) {
      // Focus the tile's nav BUTTON, not the tile: since the nested-interactive fix the tile is no
      // longer focusable (no role/tabindex), so focusing it would silently drop focus to <body> and
      // strand the keyboard user who just pressed Delete.
      const navs = this.strip.querySelectorAll<HTMLElement>('.thumb-item .thumb-nav');
      if (navs.length > 0) {
        const slot = Math.min(this._focusSlotAfterRender, navs.length - 1);
        navs[slot]?.focus();
      }
      this._focusSlotAfterRender = null;
    }
    if (this._focusActionsAfterRender !== null) {
      const id = this._focusActionsAfterRender;
      this._focusActionsAfterRender = null;
      const tile = [...this.strip.querySelectorAll<HTMLElement>('.thumb-item')].find(el => el.dataset.pageId === id);
      tile?.querySelector<HTMLElement>('.thumb-more')?.focus();
    }
  }

  /** Invalidate thumbnail cache for a page (call after page content changes) */
  invalidateThumb(pageId: string): void {
    this._thumbCache.delete(pageId);
    this._drawnFrom.delete(pageId);
  }

  /** Invalidate all thumbnails (call after zoom/source changes) */
  invalidateAll(): void {
    this._thumbCache.clear();
  }

  updateActive(): void {
    const current = this.model.currentPageIndex;
    this.strip.querySelectorAll('.thumb-item').forEach((el, i) => {
      el.classList.toggle('thumb-active', i === current);
    });
  }
}
