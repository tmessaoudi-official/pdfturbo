// The sweep is the deploy gate's only look at the running app. Three ways it used to report success over nothing
// (whole-app audit, 2026-12-22): axe that could not run was a warning, only the WCAG 2.0 rules ran under a "2.1" label,
// and an export that saved no file passed. Wiring only; its behaviour is proven by running it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sweep = readFileSync('scripts/qa-sweep.mjs', 'utf8');

describe('qa-sweep fails closed', () => {
  it('an accessibility audit that did not run is a FAIL, never a WARN', () => {
    expect(sweep).not.toMatch(/record\('WARN', 'a11y/);
    expect(sweep.match(/NO_AXE\)/g)).toHaveLength(2); // the editor and the pad / information pages
    expect(sweep).toContain("record('FAIL', 'a11y (WCAG 2.1 AA)', `axe did not run:");
  });

  it('every axe run uses the 2.0 and the 2.1 tags', () => {
    expect(sweep).toContain("const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];");
    expect(sweep.match(/axe\.run\(/g)).toHaveLength(2);
    expect(sweep.match(/}\), AXE_TAGS\)|violations, AXE_TAGS\)/g)).toHaveLength(2);
  });

  it('every scenario that presses Download waits for the file and reads how it begins', () => {
    expect(sweep.match(/click\('#downloadBtn'\)/g)).toHaveLength(4);
    expect(sweep.match(/await saves\(pg, \(\) => pg\.click\('#downloadBtn'\), '%PDF-'\)/g)).toHaveLength(4);
  });

  it('the shortcuts are read from the help table, and the app is reloaded with the network off', () => {
    expect(sweep).toContain("pg.$$eval('#helpModal tr td:first-child'");
    expect(sweep).toContain('await offlinePass(ctx);');
    expect(sweep).toContain('await ctx.setOffline(true);');
  });

  it('the four information pages are opened', () => {
    expect(sweep).toContain('await staticPagesPass(ctx);');
    for (const p of ['accessibility', 'privacy', 'terms', 'mentions-legales']) expect(sweep).toContain(`'${p}'`);
  });
});
