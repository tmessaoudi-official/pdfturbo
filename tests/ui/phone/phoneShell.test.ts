/**
 * The phone layout, on the REAL index.html markup: nothing a desktop user can do may be missing on a phone, and the
 * desktop DOM must come back exactly as it was. What it looks like (sizes, what covers what) needs a real browser:
 * tests/browser/phone-layout.browser.test.ts and the phone pass of scripts/qa-sweep.mjs.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PDFTurboApp } from '../../../src/core/pdfTurboApp';
import type { Installer, InstallState } from '../../../src/ui/pwaInstall';
import { initI18n, t } from '../../../src/utils/i18n';
import { DOCK, MENU, NOT_ON_PHONE, PhoneShell, TOOLS } from '../../../src/ui/phone/phoneShell';
import { openActionSheet, Sheet } from '../../../src/ui/phone/sheet';

const BODY = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8')
  .replace(/^[\s\S]*<body>/, '').replace(/<\/body>[\s\S]*$/, '').replace(/<script[\s\S]*?<\/script>/g, '');

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const settle = (): Promise<void> => new Promise(r => { setTimeout(r, 0); });

interface Fake {
  app: PDFTurboApp;
  changed(): void;
  installer: Installer & { set(s: InstallState): void };
}

function fake(pages: number): Fake {
  const listeners: (() => void)[] = [];
  const installs: (() => void)[] = [];
  let state: InstallState = 'manual';
  const app = {
    documentModel: { pageCount: pages, currentPageIndex: 0 },
    currentFilename: 'contract.pdf',
    mode: 'select',
    selectedElement: null as { id: number; type: string } | null,
    isFitMode: true,
    fitToWidth: vi.fn(() => Promise.resolve()),
    setMode: vi.fn(),
    selectElement: vi.fn(),
    removeElement: vi.fn(),
    reportError: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), silent: vi.fn() },
    uiController: { onChange: (fn: () => void) => { listeners.push(fn); } },
    ui: {
      shapeWidth: byId('shapeWidth'),
      pageThumbnailContainer: byId('pageThumbnailContainer'),
      recentFilesList: byId('recentFilesList'),
      fileMenuWrap: byId('fileMenuWrap'),
    },
  };
  return {
    app: app as unknown as PDFTurboApp,
    changed: () => listeners.forEach(fn => fn()),
    installer: {
      state: () => state,
      prompt: vi.fn(() => Promise.resolve(false)),
      onChange: (fn) => { installs.push(fn); },
      set: (s) => { state = s; installs.forEach(fn => fn()); },
    },
  };
}

let phone = true;
let mediaListeners: (() => void)[] = [];

beforeAll(async () => { await initI18n({ lng: 'en', store: false }); });
beforeEach(() => {
  document.body.innerHTML = BODY;
  document.documentElement.className = '';
  phone = true;
  mediaListeners = [];
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return phone; },
    addEventListener: (_: string, fn: () => void) => { mediaListeners.push(fn); },
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

function start(pages = 3): Fake & { shell: PhoneShell } {
  // What enableUI() does when a document opens.
  if (pages) for (const b of document.querySelectorAll<HTMLButtonElement>('.toolbar button')) b.disabled = false;
  const f = fake(pages);
  const shell = new PhoneShell(f.app, f.installer);
  shell.start();
  return { ...f, shell };
}

const row = (target: string): HTMLButtonElement | null => document.querySelector(`.phone-sheet [data-target="${target}"]`);
const more = (): void => (document.querySelector('.phone-dock') as HTMLElement).querySelector<HTMLButtonElement>('button:last-child')?.click();
const menu = (): void => document.querySelector<HTMLButtonElement>('.phone-bar .phone-icon-btn')?.click();

describe('every desktop control has a place on the phone', () => {
  it('each toolbar control is on the bar, in the dock, a sheet, or moved in whole — or excused by name', () => {
    const desktop = [...document.querySelectorAll<HTMLElement>('.toolbar button[id], .toolbar input[id], .toolbar select[id]')]
      .filter(el => el.getAttribute('type') !== 'file')
      .map(el => el.id);
    expect(desktop.length).toBeGreaterThan(80);
    start();
    const proxied = new Set([...DOCK, ...TOOLS.flatMap(g => g.items), ...MENU.flatMap(g => g.items)].map(p => p.target));
    for (const b of document.querySelectorAll<HTMLElement>('.phone-bar [data-target], .phone-float [data-target]')) proxied.add(b.dataset.target ?? '');
    const missing = desktop.filter(id =>
      !proxied.has(id) && !(id in NOT_ON_PHONE) && !byId(id).closest('.phone-float') && id !== 'pageInput' && id !== 'redactColor');
    expect(missing).toEqual([]);
  });

  it('no entry points at a control that does not exist, and no excuse is stale', () => {
    const targets = [...DOCK, ...TOOLS.flatMap(g => g.items), ...MENU.flatMap(g => g.items)].map(p => p.target);
    expect(targets.filter(id => !byId(id))).toEqual([]);
    expect(new Set(targets).size).toBe(targets.length);
    expect(Object.keys(NOT_ON_PHONE).filter(id => !byId(id) || targets.includes(id))).toEqual([]);
  });

  it('every label is translated: no key shows as text', () => {
    start();
    more();
    expect(document.body.textContent).not.toMatch(/\bphone\.[a-z]/);
    menu();
    expect(document.body.textContent).not.toMatch(/\bphone\.[a-z]/);
  });
});

describe('the phone controls stand for the desktop ones', () => {
  it('a dock button clicks its tool, letting go of the selection first', () => {
    const { app } = start();
    const order: string[] = [];
    (app.selectElement as ReturnType<typeof vi.fn>).mockImplementation(() => { order.push('deselect'); });
    byId('freehandBtn').addEventListener('click', () => { order.push('tool'); });
    document.querySelector<HTMLButtonElement>('.phone-dock [data-target="freehandBtn"]')?.click();
    expect(order).toEqual(['deselect', 'tool']);
  });

  it('Select keeps the selection', () => {
    const { app } = start();
    document.querySelector<HTMLButtonElement>('.phone-dock [data-target="selectBtn"]')?.click();
    expect(app.selectElement).not.toHaveBeenCalled();
  });

  it('a sheet row closes the sheet BEFORE it clicks, inside the same tap (file pickers need the tap)', () => {
    start();
    menu();
    let sheetOpen: boolean | null = null;
    byId('fileMenuOpen').addEventListener('click', () => { sheetOpen = !!document.querySelector('.phone-sheet-menu'); });
    row('fileMenuOpen')?.click();
    expect(sheetOpen).toBe(false);
  });

  it('disabled and pressed follow the desktop button after a change', async () => {
    const { changed } = start();
    const undo = document.querySelector<HTMLButtonElement>('.phone-bar [data-target="undoBtn"]');
    byId<HTMLButtonElement>('undoBtn').disabled = true;
    byId('highlightBtn').setAttribute('aria-pressed', 'true');
    changed();
    await settle();
    expect(undo?.disabled).toBe(true);
    expect(document.querySelector('.phone-dock [data-target="highlightBtn"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a feature switched off at start-up is not offered', () => {
    byId('signBtn').style.display = 'none';
    byId('compressBtn').style.display = 'none';
    byId('fileMenuEditDocx').remove();
    start();
    more();
    expect(row('signBtn')).toBeNull();
    expect(row('signersBtn')).not.toBeNull();
    menu();
    expect(row('compressBtn')).toBeNull();
    expect(row('fileMenuEditDocx')).toBeNull();
  });

  it('with no document: Save, undo and the tools are gone or dead, Open works', () => {
    start(0);
    expect(document.querySelector<HTMLElement>('.phone-save')?.hidden).toBe(true);
    expect(document.documentElement.classList.contains('phone-has-doc')).toBe(false);
    const open = vi.fn();
    byId('fileMenuOpen').addEventListener('click', open);
    document.querySelector<HTMLButtonElement>('.phone-start-open')?.click();
    expect(open).toHaveBeenCalledOnce();
    menu();
    expect(row('fileMenuLockPdf')?.disabled).toBe(true); // its desktop button is never disabled
    expect(row('fileMenuBlankPage')?.disabled).toBe(false);
  });
});

describe('the format strip', () => {
  const strip = (): HTMLElement => document.querySelector('.phone-strip') as HTMLElement;
  const pagebar = (): HTMLElement => document.querySelector('.phone-pagebar') as HTMLElement;

  it('is away until something can be formatted, and takes the page buttons’ place', async () => {
    const { app, changed } = start();
    expect(strip().hidden).toBe(true);
    expect(pagebar().hidden).toBe(false);
    app.selectedElement = { id: 4, type: 'text' } as never;
    changed();
    await settle();
    expect(strip().hidden).toBe(false);
    expect(strip().dataset.format).toBe('text');
    expect(pagebar().hidden).toBe(true);
  });

  it.each([['shape', 'color'], ['redaction', 'color'], ['image', 'none'], ['signature', 'none']])(
    'a selected %s shows the %s controls and can be deleted', async (type, scope) => {
      const { app, changed } = start();
      app.selectedElement = { id: 9, type } as never;
      changed();
      await settle();
      expect(strip().dataset.format).toBe(scope);
      strip().querySelector<HTMLButtonElement>('.phone-strip-delete')?.click();
      expect(app.removeElement).toHaveBeenCalledWith(9);
      expect(app.selectElement).toHaveBeenCalledWith(null);
    });

  it('is there while the text of the page is edited, and goes with the editor', async () => {
    const { app } = start();
    app.mode = 'editText';
    const input = document.createElement('input');
    input.className = 'true-edit-input'; // what the edit-text tool puts over the word
    document.body.appendChild(input);
    await settle();
    expect([strip().hidden, strip().dataset.format, pagebar().hidden]).toEqual([false, 'text', true]);
    expect(strip().classList.contains('phone-has-selection')).toBe(false); // nothing to delete or copy
    input.remove();
    await settle();
    expect([strip().hidden, pagebar().hidden]).toEqual([true, false]);
  });

  it('drawing shows the colours and a way out; the chip says what to do', async () => {
    const { app, changed } = start();
    app.mode = 'drawFreehand';
    changed();
    await settle();
    expect(strip().dataset.format).toBe('color');
    expect(document.querySelector('.phone-chip-label')?.textContent).toBe(t('phone.hint.drawFreehand'));
    document.querySelector<HTMLButtonElement>('.phone-chip-done')?.click();
    expect(app.setMode).toHaveBeenCalledWith('select');
  });
});

describe('leaving the phone layout puts the desktop back', () => {
  it('the document is the same, node for node, as before', () => {
    const before = document.body.innerHTML;
    const nodes = ['formattingGroup', 'cropControls', 'shapeWidth', 'pageThumbnailContainer', 'recentFilesList'].map(byId);
    const homes = nodes.map(n => n.parentElement);
    const f = fake(3);
    const shell = new PhoneShell(f.app, f.installer);
    shell.start();
    expect(document.documentElement.classList.contains('phone-ui')).toBe(true);
    expect(byId('formattingGroup').closest('.phone-strip')).not.toBeNull();
    menu(); // an open sheet, holding a borrowed list, must not strand it
    phone = false;
    mediaListeners[0]();
    expect(document.documentElement.classList.contains('phone-ui')).toBe(false);
    expect(nodes.map(n => n.parentElement)).toEqual(homes);
    expect(document.body.innerHTML).toBe(before);
  });

  it('does nothing at all on a desktop screen', () => {
    phone = false;
    const before = document.documentElement.outerHTML;
    start(0);
    expect(document.documentElement.outerHTML).toBe(before);
  });

  it('refits the page both ways, but not one the user zoomed', () => {
    const { app, shell } = start();
    expect(app.fitToWidth).toHaveBeenCalledTimes(1);
    shell.leave();
    expect(app.fitToWidth).toHaveBeenCalledTimes(2);
    (app as { isFitMode: boolean }).isFitMode = false;
    shell.enter();
    expect(app.fitToWidth).toHaveBeenCalledTimes(2);
  });
});

describe('install', () => {
  it('shows the browser’s dialog, or the steps where there is none', async () => {
    const { installer } = start(0);
    document.querySelector<HTMLButtonElement>('.phone-start-install')?.click();
    expect(installer.prompt).toHaveBeenCalledOnce();
    await settle();
    expect(document.querySelectorAll('.phone-steps li').length).toBe(2);
  });

  it('gives the iPhone its own steps', async () => {
    const { installer } = start(0);
    installer.set('manual-ios');
    document.querySelector<HTMLButtonElement>('.phone-start-install')?.click();
    await settle();
    expect(document.querySelectorAll('.phone-steps li').length).toBe(3);
  });

  it('is not offered inside the installed app', async () => {
    const { installer } = start(0);
    installer.set('installed');
    await settle();
    expect(document.documentElement.classList.contains('phone-installed')).toBe(true);
    menu();
    expect(document.querySelector('.phone-sheet-menu')?.textContent).not.toContain(t('phone.install'));
  });
});

describe('Sheet', () => {
  it('Escape closes the top sheet only, and never reaches the app’s shortcuts', () => {
    const onDocument = vi.fn();
    document.addEventListener('keydown', onDocument);
    const under = new Sheet({ text: 'Under' });
    under.open();
    const top = openActionSheet('Top', [{ icon: 'file', label: 'x', run: vi.fn() }]);
    top.root.querySelector('button')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(top.isOpen).toBe(false);
    expect(under.isOpen).toBe(true);
    under.root.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
    expect(onDocument).not.toHaveBeenCalled();
    document.removeEventListener('keydown', onDocument);
  });

  it('a tap beside the panel closes it and the focus returns', () => {
    const from = byId<HTMLButtonElement>('fileMenuBtn');
    const sheet = new Sheet({ text: 'S' });
    sheet.open(from);
    expect(sheet.root.contains(document.activeElement)).toBe(true);
    sheet.body.click();
    expect(sheet.isOpen).toBe(true);
    sheet.root.click();
    expect(sheet.isOpen).toBe(false);
    expect(document.activeElement).toBe(from);
  });

  it('Android’s Back closes it, and closing it any other way releases Back', () => {
    const made: { onclose: (() => void) | null; destroy: () => void }[] = [];
    vi.stubGlobal('CloseWatcher', class { onclose: (() => void) | null = null; destroy = vi.fn(); constructor() { made.push(this); } });
    const sheet = new Sheet({ text: 'S' });
    sheet.open();
    made[0].onclose?.();
    expect(sheet.isOpen).toBe(false);
    sheet.open();
    sheet.close();
    expect(made[1].destroy).toHaveBeenCalledOnce();
  });
});
