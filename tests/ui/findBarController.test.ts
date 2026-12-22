import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FindBarController, type IFindBarContext } from '../../src/ui/findBarController';
import type { AppDOMRefs } from '../../src/ui/uiController';
import { SearchManager } from '../../src/core/searchManager';
import { TextSearchHandler } from '../../src/handlers/textSearchHandler';

Element.prototype.scrollIntoView = vi.fn();

function makeUI() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return {
    container,
    findBar: Object.assign(document.createElement('div'), { style: { display: 'none' } }),
    findInput: document.createElement('input'),
    replaceInput: document.createElement('input'),
    findCount: document.createElement('span'),
    canvas: document.createElement('canvas'),
  } as unknown as Pick<AppDOMRefs, 'container' | 'findBar' | 'findInput' | 'replaceInput' | 'findCount' | 'canvas'>;
}

function makeSearchManager(matches: Array<{ x: number; y: number; width: number; height: number; elementId?: number }> = [], currentIndex = 0) {
  return {
    matches,
    count: matches.length,
    currentIndex,
    currentMatch: matches[currentIndex] ?? null,
    caseSensitive: false,
    regex: false,
    clear: vi.fn(),
    run: vi.fn().mockResolvedValue(true),
    next: vi.fn(),
    prev: vi.fn(),
  };
}

function makeCtx(overrides: Partial<IFindBarContext> = {}): IFindBarContext {
  const sm = makeSearchManager();
  return {
    ui: makeUI() as unknown as AppDOMRefs,
    elements: [],
    documentModel: { currentPage: { id: 'p1' } } as unknown as IFindBarContext['documentModel'],
    zoomScale: 1.0,
    searchManager: sm as unknown as IFindBarContext['searchManager'],
    textSearch: {} as unknown as IFindBarContext['textSearch'],
    addHighlightForMatch: vi.fn(),
    autosave: vi.fn(),
    rebuildElementLayer: vi.fn(),
    navigateToMatchPage: vi.fn().mockResolvedValue(undefined),
    reportError: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), silent: vi.fn() },
    replaceOverlayText: vi.fn().mockReturnValue(1),
    ...overrides,
  };
}

describe('FindBarController.open', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('sets findBar display to empty string', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    ctrl.open();
    expect(ctx.ui.findBar.style.display).toBe('');
  });

  it('does not call search when findInput is empty', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    ctrl.open();
    expect(ctx.searchManager.run).not.toHaveBeenCalled();
  });
});

describe('FindBarController.close', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('hides findBar', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    ctrl.open();
    ctrl.close();
    expect(ctx.ui.findBar.style.display).toBe('none');
  });

  it('clears searchManager state', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    ctrl.close();
    expect(ctx.searchManager.clear).toHaveBeenCalled();
  });

  it('clears findCount text', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    ctx.ui.findCount.textContent = '1 / 3';
    ctrl.close();
    expect(ctx.ui.findCount.textContent).toBe('');
  });
});

describe('FindBarController.search', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('calls searchManager.run with correct params', async () => {
    const ctx = makeCtx();
    ctx.ui.findInput.value = 'hello';
    const ctrl = new FindBarController(ctx);
    await ctrl.search();
    expect(ctx.searchManager.run).toHaveBeenCalledWith('hello', expect.objectContaining({
      documentModel: ctx.documentModel,
      elements: ctx.elements,
      zoomScale: ctx.zoomScale,
    }));
  });

  it('does not show matches when settled is false', async () => {
    const sm = makeSearchManager([{ x: 0, y: 0, width: 10, height: 10 }]);
    sm.run = vi.fn().mockResolvedValue(false);
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'] });
    const ctrl = new FindBarController(ctx);
    await ctrl.search();
    expect(ctx.ui.container.querySelectorAll('.search-match').length).toBe(0);
  });

  // QUAL-1: closing or replacing the document releases its pdf.js documents, so a multi-page search
  // still reading pages rejects. That failure belongs to a document that is gone — dropped only then.
  it('a search whose document is replaced mid-run settles quietly (QUAL-1)', async () => {
    let fail!: (e: unknown) => void;
    const sm = makeSearchManager();
    sm.run = vi.fn(() => new Promise<boolean>((_res, rej) => { fail = rej; }));
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'] });
    ctx.ui.findInput.value = 'hello';
    const searching = new FindBarController(ctx).search();
    (ctx as { documentModel: unknown }).documentModel = { currentPage: null }; // resetDocumentModel
    fail(new Error('Worker was destroyed'));
    await expect(searching).resolves.toBeUndefined();
  });

  it('control: the same failure while the document is still open escapes (QUAL-1)', async () => {
    const sm = makeSearchManager();
    sm.run = vi.fn().mockRejectedValue(new Error('Worker was destroyed'));
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'] });
    ctx.ui.findInput.value = 'hello';
    await expect(new FindBarController(ctx).search()).rejects.toThrow('Worker was destroyed');
  });
});

describe('FindBarController.nextMatch / prevMatch', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('nextMatch calls searchManager.next when count > 0', () => {
    const sm = makeSearchManager([{ x: 0, y: 0, width: 10, height: 10 }]);
    sm.count = 1;
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'] });
    const ctrl = new FindBarController(ctx);
    ctrl.nextMatch();
    expect(sm.next).toHaveBeenCalled();
  });

  it('prevMatch does nothing when count is 0', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    void ctrl.prevMatch();
    expect(ctx.searchManager.prev).not.toHaveBeenCalled();
  });

  it('nextMatch navigates to the match page when it differs from the displayed page (G13)', async () => {
    const match = { pageId: 'p2', x: 0, y: 0, width: 10, height: 10 };
    const sm = makeSearchManager([match]);
    sm.count = 1;
    sm.currentMatch = match;
    // displayed page is p1, match lives on p2
    const ctx = makeCtx({
      searchManager: sm as unknown as IFindBarContext['searchManager'],
      documentModel: { currentPage: { id: 'p1' } } as unknown as IFindBarContext['documentModel'],
    });
    const ctrl = new FindBarController(ctx);
    await ctrl.nextMatch();
    expect(sm.next).toHaveBeenCalled();
    expect(ctx.navigateToMatchPage).toHaveBeenCalledWith('p2');
  });

  it('nextMatch does NOT navigate when the match is on the displayed page (single-page unchanged)', async () => {
    const match = { pageId: 'p1', x: 0, y: 0, width: 10, height: 10 };
    const sm = makeSearchManager([match]);
    sm.count = 1;
    sm.currentMatch = match;
    const ctx = makeCtx({
      searchManager: sm as unknown as IFindBarContext['searchManager'],
      documentModel: { currentPage: { id: 'p1' } } as unknown as IFindBarContext['documentModel'],
    });
    const ctrl = new FindBarController(ctx);
    await ctrl.nextMatch();
    expect(ctx.navigateToMatchPage).not.toHaveBeenCalled();
  });
});

describe('FindBarController.highlightCurrentMatch', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('calls addHighlightForMatch with current match and the MATCH\'s own pageId (G13)', () => {
    // G13: highlight on the match's own page, not the displayed page — they may
    // differ momentarily during cross-page navigation.
    const match = { pageId: 'p2', x: 10, y: 20, width: 50, height: 15 };
    const sm = makeSearchManager([match]);
    sm.count = 1;
    sm.currentMatch = match;
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'] });
    const ctrl = new FindBarController(ctx);
    ctrl.highlightCurrentMatch();
    expect(ctx.addHighlightForMatch).toHaveBeenCalledWith(match, 'p2');
  });

  it('does nothing when there is no current match', () => {
    const ctx = makeCtx();
    const ctrl = new FindBarController(ctx);
    ctrl.highlightCurrentMatch();
    expect(ctx.addHighlightForMatch).not.toHaveBeenCalled();
  });
});

describe('FindBarController.clearMatches', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('removes all .search-match elements from container', () => {
    const ctx = makeCtx();
    const div = document.createElement('div');
    div.className = 'search-match';
    ctx.ui.container.appendChild(div);
    const ctrl = new FindBarController(ctx);
    ctrl.clearMatches();
    expect(ctx.ui.container.querySelectorAll('.search-match').length).toBe(0);
  });
});

describe('FindBarController find & replace (Option 3 #1)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('replaceCurrent replaces in the current overlay element and re-runs the search', () => {
    const sm = makeSearchManager([{ x: 0, y: 0, width: 10, height: 10, elementId: 7 }], 0);
    const replaceOverlayText = vi.fn().mockReturnValue(1);
    const ctx = makeCtx({
      searchManager: sm as unknown as IFindBarContext['searchManager'],
      elements: [{ id: 7, text: 'foo foo' } as unknown as IFindBarContext['elements'][number]],
      replaceOverlayText,
    });
    ctx.ui.findInput.value = 'foo';
    ctx.ui.replaceInput.value = 'bar';
    new FindBarController(ctx).replaceCurrent();
    expect(replaceOverlayText).toHaveBeenCalledWith([{ elementId: 7, newText: 'bar bar' }]);
    expect(sm.run).toHaveBeenCalled(); // re-ran search
  });

  it('replaceCurrent on a SOURCE-text match (no elementId) is a no-op with a hint', () => {
    const sm = makeSearchManager([{ x: 0, y: 0, width: 10, height: 10 }], 0); // no elementId
    const replaceOverlayText = vi.fn();
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'], replaceOverlayText });
    ctx.ui.findInput.value = 'x'; ctx.ui.replaceInput.value = 'y';
    new FindBarController(ctx).replaceCurrent();
    expect(replaceOverlayText).not.toHaveBeenCalled();
    expect(ctx.reportError.info).toHaveBeenCalledWith('toast.replaceSourceSkipped');
  });

  it('replaceAll edits every distinct overlay element once, skipping source matches', () => {
    const sm = makeSearchManager([
      { x: 0, y: 0, width: 10, height: 10, elementId: 1 },
      { x: 0, y: 0, width: 10, height: 10 },          // source match — skipped
      { x: 0, y: 0, width: 10, height: 10, elementId: 2 },
    ], 0);
    const replaceOverlayText = vi.fn().mockReturnValue(2);
    const ctx = makeCtx({
      searchManager: sm as unknown as IFindBarContext['searchManager'],
      elements: [
        { id: 1, text: 'a A' } as unknown as IFindBarContext['elements'][number],
        { id: 2, text: 'AA' } as unknown as IFindBarContext['elements'][number],
      ],
      replaceOverlayText,
    });
    ctx.ui.findInput.value = 'a'; ctx.ui.replaceInput.value = 'z';
    new FindBarController(ctx).replaceAll();
    expect(replaceOverlayText).toHaveBeenCalledWith([
      { elementId: 1, newText: 'z z' },
      { elementId: 2, newText: 'zz' },
    ]);
  });

  it('replaceAll with no overlay matches warns and does not edit', () => {
    const sm = makeSearchManager([{ x: 0, y: 0, width: 10, height: 10 }], 0); // source only
    const replaceOverlayText = vi.fn();
    const ctx = makeCtx({ searchManager: sm as unknown as IFindBarContext['searchManager'], replaceOverlayText });
    ctx.ui.findInput.value = 'x'; ctx.ui.replaceInput.value = 'y';
    new FindBarController(ctx).replaceAll();
    expect(replaceOverlayText).not.toHaveBeenCalled();
    expect(ctx.reportError.info).toHaveBeenCalledWith('toast.replaceNoOverlay');
  });
});

describe('FindBarController.refresh — the text under the marks changed (trueedit-15)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  /** Two pages; each word of a page is an item 10 wide, the first at x = 0. */
  function setup(words: Record<'p1' | 'p2', string[]>) {
    const doc = { getPage: (n: number) => Promise.resolve({
      rotate: 0, userUnit: 1,
      getViewport: () => ({ transform: [1, 0, 0, 1, 0, 0] }),
      getTextContent: () => Promise.resolve({ items: words[n === 1 ? 'p1' : 'p2'].map((str, i) => ({ str, transform: [10, 0, 0, 10, i * 10, 0], width: 10, height: 10 })) }),
    }) };
    const pages = [{ id: 'p1', sourcePdfId: 's', sourcePageNum: 1, rotation: 0 }, { id: 'p2', sourcePdfId: 's', sourcePageNum: 2, rotation: 0 }];
    const textSearch = new TextSearchHandler();
    const ctx = makeCtx({
      searchManager: new SearchManager(), textSearch,
      documentModel: { currentPage: pages[0], pages, sourcePdfs: new Map([['s', { doc }]]) } as unknown as IFindBarContext['documentModel'],
    });
    ctx.ui.findInput.value = 'cat';
    ctx.ui.findBar.style.display = '';
    const ctrl = new FindBarController(ctx);
    const marks = () => [...ctx.ui.container.querySelectorAll<HTMLElement>('.search-match')]
      .map(m => parseFloat(m.style.left) + (m.classList.contains('search-match-active') ? ' active' : ''));
    return { ctx, ctrl, marks, edited: async () => { textSearch.clearCache(); await ctrl.refresh(); } };
  }

  it('drops the mark of the edited word and stays at the place reached', async () => {
    const words = { p1: ['cat', 'cat', 'dog', 'cat'], p2: ['cat'] };
    const { ctx, ctrl, marks, edited } = setup(words);
    await ctrl.search();
    await ctrl.nextMatch();
    expect(marks()).toEqual(['0', '10 active', '30']);
    words.p1[1] = 'cow';
    await edited();
    expect(marks()).toEqual(['0', '30 active']);
    expect(ctx.ui.findCount.textContent).toBe('2 / 3');
  });

  it('does not step onto a page that is not shown: the next match is still one step away', async () => {
    const words = { p1: ['cat', 'cat'], p2: ['cat'] };
    const { ctx, ctrl, marks, edited } = setup(words);
    await ctrl.search();
    await ctrl.nextMatch();
    words.p1[1] = 'cow';
    await edited();
    expect(marks()).toEqual(['0 active']);
    await ctrl.nextMatch();
    expect(ctx.navigateToMatchPage).toHaveBeenCalledWith('p2');
  });

  it('does nothing while the bar is closed or empty', async () => {
    const { ctx, marks, edited } = setup({ p1: ['cat'], p2: [] });
    ctx.ui.findBar.style.display = 'none';
    await edited();
    ctx.ui.findBar.style.display = '';
    ctx.ui.findInput.value = '';
    await edited();
    expect(marks()).toEqual([]);
    expect(ctx.ui.findCount.textContent).toBe('');
  });
});
