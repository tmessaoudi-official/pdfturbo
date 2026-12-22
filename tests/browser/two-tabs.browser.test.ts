/**
 * Two tabs, one saved session (ruled 2026-12-22): only the first one saves, and the other never touches what it saved.
 * A tab here is a frame of the same origin that loads the app's own modules: two of them share nothing but the browser.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { until } from './_appHarness';

type Modules = typeof import('../../src/infra/storage') & typeof import('../../src/infra/sessionLock') & typeof import('../../src/core/sessionManager');
interface Tab { frame: HTMLIFrameElement; app: Modules }
let tabs: Tab[] = [];

async function openTab(): Promise<Tab> {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const win = frame.contentWindow as Window & { app?: Modules };
  const script = win.document.createElement('script');
  script.type = 'module';
  script.textContent = ['infra/storage', 'infra/sessionLock', 'core/sessionManager']
    .map((m, i) => `import * as m${i} from '${location.origin}/src/${m}.ts';`).join('') + 'window.app = { ...m0, ...m1, ...m2 };';
  win.document.body.append(script);
  await until('the modules of the tab', () => win.app);
  const tab = { frame, app: win.app as Modules };
  tabs = [...tabs, tab];
  return tab;
}
/** What is stored, read past the module: a tab that does not save is answered nothing. */
const stored = (): Promise<unknown[]> => new Promise((resolve, reject) => {
  const open = indexedDB.open('pdf-editor');
  open.onerror = () => { reject(open.error); };
  open.onsuccess = () => {
    const all = open.result.transaction('state').objectStore('state').getAll();
    all.onsuccess = () => { open.result.close(); resolve(all.result.map((s: { elements: unknown[] }) => s.elements)); };
  };
});
const state = (mark: string) => ({ elements: [{ mark }], pages: [{ id: 'p' }], sourcePdfs: [] }) as never;
/** What a tab says when it would save an open document `times` times. */
async function saidWhenSaving(tab: Tab, times: number): Promise<string[]> {
  let said: string[] = [];
  const model = { pageCount: 1, sourcePdfs: new Map(), pages: [{ id: 'p' }], watermark: {}, bates: {}, currentPageIndex: 0 };
  const manager = new tab.app.SessionManager();
  const errors = { warn: (k: string) => { said = [...said, k]; }, silent: (e: unknown) => { said = [...said, String(e)]; } };
  for (let i = 0; i < times; i++) {
    manager.schedule(() => ({ documentModel: model, elements: [], formValues: {}, inkLayer: { toJSON: () => ({}) }, errors }) as never);
    await new Promise(r => { setTimeout(r, 900); });
  }
  return said;
}

afterEach(() => { for (const t of tabs) t.frame.remove(); tabs = []; });

describe('the saved session with the app open twice', () => {
  it('the second tab neither reads, replaces nor clears it, before or after the first one closes', async () => {
    const first = await openTab();
    await first.app.saveState(state('first'));
    const second = await openTab();
    await second.app.saveState(state('second'));
    await second.app.clearState();
    expect([await stored(), await second.app.loadState()]).toEqual([[[{ mark: 'first' }]], null]);
    first.frame.remove();
    await new Promise(r => { setTimeout(r, 200); });
    await second.app.clearState();
    expect(await stored()).toEqual([[{ mark: 'first' }]]);
    second.frame.remove();
    // A tab opened now is alone: it has the session, and may clear it.
    const third = await openTab();
    expect((await third.app.loadState())?.elements).toEqual([{ mark: 'first' }]);
    await third.app.clearState();
    expect(await stored()).toEqual([]);
  });

  it('the second tab says once for a document that its work is not saved; the first one says nothing', async () => {
    const first = await openTab();
    expect(await saidWhenSaving(first, 1)).toEqual([]);
    expect(await stored()).toHaveLength(1);
    const second = await openTab();
    expect(await second.app.ownsSession()).toBe(false);
    expect(await saidWhenSaving(second, 2)).toEqual(['toast.sessionInOtherTab']);
    await first.app.clearState();
  });
});
