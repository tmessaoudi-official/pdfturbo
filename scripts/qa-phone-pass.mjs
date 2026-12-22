// The phone pass of the QA sweep (mobile-editor-layout step 4): the BUILT app on real phone screens, driven by touch.
//
// The desktop crawl runs at 1440 px with a mouse, so for months the phone could show a 51 px strip of the page behind
// three rows of toolbar and every gate stayed green. What is checked here is what made it unusable, as numbers:
//   - the page gets most of the screen, and fits it, upright AND on its side;
//   - no visible control is smaller than a fingertip (44 px), in every state a phone user passes through;
//   - rotate, save-this-page and the rest are reached through a labelled sheet, and rotating refits the page;
//   - no console error, nothing wider than the screen, axe clean (WCAG 2.1 A/AA) in each of those states;
//   - the page is DRAWN on a browser without the 2025 features pdf.js's default build needs (scripts/pdfjs-legacy.mjs);
//   - the browser calls the app installable (built app only: a dev server has no manifest and no worker).
// Its own browser, so no second pdf.js document lives in the crawl's one (see qa-sweep.mjs "RESET IN-PAGE").
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';

const FINGER = 44;
const UA = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
/** `share`: the least part of the screen's height (upright) or area (sideways) the page area may have. */
export const PHONES = [
  { name: 'upright', width: 390, height: 760, lang: 'en', share: 0.75 },
  { name: 'small', width: 360, height: 600, lang: 'fr', share: 0.7 },
  { name: 'sideways', width: 854, height: 384, lang: 'en', share: 0.75 },
  { name: 'arabic', width: 390, height: 760, lang: 'ar', share: 0.75 },
];

/** A Word file with a heading, a few paragraphs and a table. */
function wordFile() {
  const p = text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cell = text => `<w:tc><w:tcPr/>${p(text)}</w:tc>`;
  const body = Array.from({ length: 12 }, (_, i) => p(`Paragraph ${i + 1} of a letter long enough to wrap on a phone.`)).join('');
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${cell('A')}${cell('B')}</w:tr></w:tbl>${p('End')}<w:sectPr/></w:body></w:document>`),
  }));
}

/** In the page: what a finger would find wrong. Handles on the page are bigger to hit than to see, hence the exception. */
function measure(finger) {
  const box = s => document.querySelector(s)?.getBoundingClientRect();
  const page = box('#canvasContainer'), canvas = box('#pdfCanvas');
  const name = e => e.id || e.dataset.target || e.getAttribute('aria-label') || String(e.className) || e.tagName;
  const small = [...document.querySelectorAll('button, a[href], input, select, textarea')]
    .filter(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    .filter(e => !e.classList.contains('skip-link') && !e.closest('.pdf-element, .textLayer, .form-field-layer'))
    // A checkbox is hit through its label, and a link inside a sentence is exempt (WCAG 2.5.8 "inline").
    .filter(e => !(e.type === 'checkbox' || e.type === 'radio') && !(e.tagName === 'A' && e.closest('p, span')))
    .filter(e => { const r = e.getBoundingClientRect(); return r.width < finger - 0.5 || r.height < finger - 0.5; })
    .map(e => { const r = e.getBoundingClientRect(); return `${name(e)} ${Math.round(r.width)}×${Math.round(r.height)}`; });
  return {
    share: page ? (page.width * page.height) / (innerWidth * innerHeight) : 0,
    fits: !!canvas && !!page && canvas.width > page.width * 0.85 && canvas.width <= page.width,
    canvas: canvas ? Math.round(canvas.width) : 0,
    overflow: document.documentElement.scrollWidth - innerWidth,
    small,
  };
}

async function audit(page) {
  const axePath = join('node_modules', 'axe-core', 'axe.min.js');
  if (!existsSync(axePath)) return ['axe-core is not installed: nothing was audited'];
  // Composited colours are read, so a fade must be over first; an endless animation must not hang the run.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))), new Promise(r => { setTimeout(r, 2000); }),
  ]));
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(readFileSync(axePath, 'utf8'));
  return page.evaluate(async () => (await window.axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
  })).violations.filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.id} (${v.nodes.map(n => n.target.join(' ')).slice(0, 3).join(', ')})`));
}

async function drive(browser, phone, { url, fixture, out, record, a11y }) {
  const { name, width, height, lang, share } = phone;
  const ctx = await browser.newContext({
    viewport: { width, height }, locale: lang, userAgent: UA, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true,
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => { delete window.showSaveFilePicker; });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(`uncaught: ${e.message}`));
  let shot = '';
  let step = 'boot';
  /** One state: a screenshot, the measurements, axe. */
  const look = async (state, { page: onPage = false } = {}) => {
    step = state;
    shot = `phone-${name}-${state}.png`;
    const bad = a11y ? await audit(page) : [];
    const m = await page.evaluate(measure, FINGER);
    await page.screenshot({ path: join(out, shot) });
    if (m.small.length) bad.push(`under ${FINGER} px: ${m.small.join(', ')}`);
    if (m.overflow > 0) bad.push(`${m.overflow} px wider than the screen`);
    if (onPage && m.share < share) bad.push(`the page area is ${Math.round(m.share * 100)} % of the screen, under ${share * 100} %`);
    if (onPage && !m.fits) bad.push(`the page is ${m.canvas} px wide: it does not fit the screen`);
    if (errors.length) bad.push(...errors.splice(0));
    record(bad.length ? 'FAIL' : 'PASS', `phone ${name}: ${state}`,
      bad.join(' | ') || (onPage ? `page area ${Math.round(m.share * 100)} % of the screen, fits` : 'targets, axe and console clean'), shot);
  };
  /**
   * Two real fingers spread over the page and closed again: the DOCUMENT gets bigger, the browser's own page never does
   * (that took the toolbars off the screen), the picture has the screen's pixels, and no mark is left behind.
   */
  const pinchZooms = async (state) => {
    step = `pinch while ${state}`;
    const see = () => page.evaluate(() => {
      const c = document.getElementById('pdfCanvas');
      return {
        width: c.offsetWidth, sharp: c.width / c.offsetWidth, browser: window.visualViewport.scale,
        undo: !document.getElementById('undoBtn').disabled, placed: document.querySelectorAll('.pdf-element').length,
      };
    });
    const cdp = await ctx.newCDPSession(page);
    const area = await page.locator('#pdfCanvas').boundingBox();
    const cx = area.x + area.width / 2;
    const y = area.y + Math.min(area.height, 300) / 2;
    const touch = (type, ...xs) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((x, id) => ({ x, y, id })) });
    const spread = async (from, to) => {
      await touch('touchStart', cx - from);
      await touch('touchStart', cx - from, cx + from);
      for (let i = 1; i <= 8; i++) {
        const d = from + (to - from) * i / 8;
        await touch('touchMove', cx - d, cx + d);
      }
      await touch('touchEnd');
    };
    const a = await see();
    await spread(30, 75);
    await page.waitForFunction(w => document.getElementById('pdfCanvas').offsetWidth > w * 1.5, a.width, { timeout: 5_000 }).catch(() => {});
    const b = await see();
    await spread(75, 30);
    const back = b.width * 30 / 75; // from where the zoom stopped: a wide screen reaches the app's largest zoom first
    await page.waitForFunction(w => Math.abs(document.getElementById('pdfCanvas').offsetWidth - w) < 8, back, { timeout: 5_000 }).catch(() => {});
    const c = await see();
    const bad = [
      !(b.width > a.width * 1.5) && `the page did not grow (${a.width} to ${b.width} px)`,
      b.browser !== 1 && `the browser zoomed its own page ${b.browser.toFixed(1)} times`,
      Math.abs(c.width - back) >= 8 && `closing the fingers gave ${c.width} px, expected ${Math.round(back)}`,
      a.sharp < 1.9 && `${a.sharp.toFixed(1)} canvas pixels per CSS pixel on a screen with 2`,
      (c.undo !== a.undo || c.placed !== a.placed) && 'the fingers left a mark on the page',
    ].filter(Boolean);
    record(bad.length ? 'FAIL' : 'PASS', `phone ${name}: ${step}`, bad.join(' | ') || `page ${a.width} to ${b.width} to ${c.width} px, sharp, nothing drawn`);
    await cdp.detach();
  };
  const more = page.locator('.phone-dock-btn').last();
  const closeTop = () => page.locator('.phone-sheet:not([hidden]) .phone-sheet-close').last().tap();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.locator('.phone-start-open').waitFor();
    await look('start');
    await page.locator('#storageBannerDismiss').tap();
    await page.setInputFiles('#fileInput', fixture);
    await page.waitForFunction(() => document.documentElement.classList.contains('phone-has-doc')
      && !document.getElementById('progress-overlay')?.classList.contains('active'), null, { timeout: 30_000 });
    await page.waitForTimeout(500);
    await look('page', { page: true });
    await pinchZooms('viewing');
    await page.locator('.phone-count').tap();
    await page.locator('.thumb-more').first().waitFor();
    await look('pages');
    await page.locator('.thumb-more').first().tap();
    await look('page actions');
    const wide = () => page.evaluate(() => { const c = document.getElementById('pdfCanvas'); return c.width > c.height; });
    const before = await wide();
    await page.locator('.phone-sheet-actions .phone-row').nth(1).tap(); // the second row: rotate right
    await page.waitForFunction(w => { const c = document.getElementById('pdfCanvas'); return (c.width > c.height) !== w; }, before);
    await page.locator('.phone-sheet-pages .phone-sheet-close').tap();
    await look('rotated', { page: true });
    await more.tap();
    await look('tools');
    await closeTop();
    await page.locator('.phone-bar .phone-icon-btn').first().tap();
    await look('menu');
    await closeTop();
    await page.locator('.phone-dock [data-target="addTextBtn"]').tap();
    const area = await page.locator('#pdfCanvas').boundingBox();
    await page.touchscreen.tap(area.x + area.width / 3, area.y + 60);
    await page.locator('.phone-strip').waitFor();
    await look('text');
    await page.locator('.phone-dock [data-target="freehandBtn"]').tap();
    await look('draw');
    await pinchZooms('drawing');
    // Turned while a document is open: it must fit the new shape. Two turns: back to where it was.
    await page.setViewportSize({ width: height, height: width });
    await page.waitForTimeout(700);
    const turned = await page.evaluate(measure, FINGER);
    record(turned.fits && turned.overflow <= 0 ? 'PASS' : 'FAIL', `phone ${name}: turned`, `page ${turned.canvas} px wide, ${turned.fits ? 'fits' : 'does NOT fit'}`);
    // The Word editor is opened from the phone's own menu: its text needs the screen as much as a page does.
    await page.setViewportSize({ width, height });
    step = 'opening a Word file';
    await page.locator('.phone-bar .phone-icon-btn').first().tap();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('.phone-sheet [data-target="fileMenuEditDocx"]').tap();
    await (await chooser).setFiles({ name: 'letter.docx', mimeType: 'application/octet-stream', buffer: wordFile() });
    await page.locator('.docx-editor-mount .ProseMirror').waitFor();
    await look('word');
    const part = () => page.evaluate(() => {
      const r = document.querySelector('.docx-editor-mount').getBoundingClientRect();
      const bar = document.querySelector('.docx-toolbar');
      return { share: (r.width * r.height) / (innerWidth * innerHeight), shut: document.querySelector('.docx-editor-close').getBoundingClientRect().right <= innerWidth, scrolls: bar.scrollWidth > bar.clientWidth };
    });
    const word = await part();
    // Under the keyboard, what is left is still mostly text.
    await page.evaluate(() => document.documentElement.style.setProperty('--phone-keyboard', '180px'));
    const typing = await part();
    const least = width > height ? 0.6 : 0.75;
    const bad = [
      word.share < least && `the text has ${Math.round(word.share * 100)} % of the screen, under ${least * 100} %`,
      typing.share > word.share - 0.15 && 'the text stays under the keyboard',
      !word.shut && 'the close button is off the screen',
    ].filter(Boolean);
    record(bad.length ? 'FAIL' : 'PASS', `phone ${name}: word text area`, bad.join(' | ') || `${Math.round(word.share * 100)} % of the screen, ${Math.round(typing.share * 100)} % above the keyboard`);
  } catch (e) {
    await page.screenshot({ path: join(out, `phone-${name}-broken.png`) }).catch(() => {});
    record('FAIL', `phone ${name}: after "${step}"`, `${String(e.message).split('\n')[0]}${errors.length ? ` | ${errors.join(' | ')}` : ''}`, `phone-${name}-broken.png`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

// Newer than many phones in use. Removed from the page and from the worker.
const STRIP = `for (const [o, k] of [
  [Map.prototype, 'getOrInsertComputed'], [Map.prototype, 'getOrInsert'], [WeakMap.prototype, 'getOrInsertComputed'],
  [WeakMap.prototype, 'getOrInsert'], [Math, 'sumPrecise'], [Promise, 'try'], [Uint8Array, 'fromBase64'],
  [Uint8Array.prototype, 'toBase64'], [Uint8Array, 'fromHex'], [Uint8Array.prototype, 'toHex'], [URL, 'parse'],
  [RegExp, 'escape'], [Error, 'isError'],
]) delete o[k];\n`;

async function olderBrowser(browser, { url, fixture, out, record, requireSw }) {
  if (!requireSw) { record('SKIP', 'phone: older browser', 'needs the built app: a dev server splits the worker into modules'); return; }
  // Without the app's service worker, which would answer for the worker script before the route below sees it.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const shot = 'phone-older-browser.png';
  try {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text().split('\n')[0]); });
    // Asked before any app script runs: the app puts its own replacements in afterwards.
    await page.addInitScript(`${STRIP} window.__stripped = !('getOrInsertComputed' in Map.prototype);`);
    let workers = 0;
    await ctx.route(/pdf-worker.*\.js/, async (route) => {
      const response = await route.fetch();
      workers++;
      await route.fulfill({ response, body: STRIP + await response.text() });
    });
    await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    const older = await page.evaluate(() => window.__stripped);
    await page.setInputFiles('#fileInput', fixture);
    const drawn = await page.waitForFunction(() => {
      const c = document.getElementById('pdfCanvas');
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let dark = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i] < 128) dark++;
      return dark > 100;
    }, null, { timeout: 20_000 }).then(() => true).catch(() => false);
    await page.screenshot({ path: join(out, shot) });
    const bad = [];
    if (!older || !workers) bad.push(`the check did not run on an older browser (page ${older}, worker ${workers})`);
    if (!drawn) bad.push('the page stays BLANK');
    bad.push(...new Set(errors));
    record(bad.length ? 'FAIL' : 'PASS', 'phone: older browser', bad.join(' | ') || 'the page is drawn without the 2025 browser features', shot);
  } catch (e) {
    record('FAIL', 'phone: older browser', String(e.message).split('\n')[0]);
  } finally {
    // A worker request still being answered when the context closes would throw outside every catch and end the sweep.
    await ctx.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await ctx.close().catch(() => {});
  }
}

/** Chrome's own answer to "can this be installed?", and the manifest it read. */
async function installable(browser, { url, record, requireSw }) {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    const cdp = await ctx.newCDPSession(page);
    const { url: manifest, errors, data } = await cdp.send('Page.getAppManifest');
    if (!manifest || !data) {
      record(requireSw ? 'FAIL' : 'SKIP', 'phone: installable', 'no manifest (dev server, or a build that lost it)');
      return;
    }
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    // This context is private by construction; that says nothing about the app.
    const bad = [...errors.map(e => e.message), ...installabilityErrors.map(e => e.errorId).filter(id => id !== 'in-incognito')];
    const icons = await page.evaluate(async (m) => {
      const { icons: list } = await (await fetch(m)).json();
      return Promise.all(list.map(async i => {
        const r = await fetch(new URL(i.src, m));
        const img = r.ok ? await createImageBitmap(await r.blob()).catch(() => null) : null;
        return { src: i.src, ok: !!img && `${img.width}x${img.height}` === i.sizes, purpose: i.purpose ?? 'any', width: img?.width ?? 0 };
      }));
    }, manifest);
    bad.push(...icons.filter(i => !i.ok).map(i => `icon ${i.src} is missing or not the size it claims`));
    if (!icons.some(i => i.ok && i.width >= 192 && i.purpose.includes('any'))) bad.push('no usable icon of 192 px or more');
    record(bad.length ? 'FAIL' : 'PASS', 'phone: installable', bad.join(' | ') || `Chrome reports no obstacle; ${icons.length} icons load at their size`);
  } catch (e) {
    record('FAIL', 'phone: installable', String(e.message).split('\n')[0]);
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function phonePass(chromium, launchOpts, options) {
  const browser = await chromium.launch(launchOpts);
  try {
    await Promise.all([...PHONES.map(p => drive(browser, p, options)), installable(browser, options), olderBrowser(browser, options)]);
  } finally {
    await browser.close().catch(() => {});
  }
}
