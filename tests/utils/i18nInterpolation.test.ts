// @vitest-environment jsdom
/**
 * Interpolated values are shown as they are (ruled 2026-12-22). i18next escaped them for HTML while every place that shows
 * one is plain text, so "Relevé d'identité" was read, and read aloud, as "Relevé d&#39;identité".
 *
 * What the escaping stood for is held here instead: `src/` never hands a string to a place that parses it as HTML.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.resetModules(); // i18next is a singleton: a fresh one per case
  localStorage.clear();
  localStorage.setItem('i18nextLng', 'en');
});

describe('interpolated values', () => {
  it.each(['reports/2026/q3.pdf', "Relevé d'identité & RIB.pdf", `<b>&"'`])('%s is shown as typed', async (name) => {
    const { initI18n, t } = await import('../../src/utils/i18n');
    await initI18n();
    expect(t('toast.pdfSaved', { name })).toBe(`Saved to ${name}`);
  });
});

/** Every write of a string that the browser would parse as HTML; emptying a node is no such write. */
const HTML_SINKS = /\.(?:inner|outer)HTML\s*\+?=(?!=)(?!\s*(['"`])\1\s*;)|\b(?:insertAdjacentHTML|createContextualFragment|setHTML(?:Unsafe)?|srcdoc|dangerouslySetInnerHTML)\b|\bdocument\.write(?:ln)?\b|\bparseFromString\(.*text\/html/g;
/** Where one is allowed, and why. */
const ALLOWED: Record<string, string> = {
  'docx/wordPaste.ts': 'pasted HTML, read in an inert document',
};

function sinks(source: string): string[] {
  return [...source.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '').matchAll(HTML_SINKS)].map(m => m[0]);
}

describe('no translated text reaches a place that parses HTML', () => {
  const root = resolve(__dirname, '../../src');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts')).map(f => f.replaceAll('\\', '/'));

  it('src/ holds no such write but the ones listed', () => {
    expect(files.length).toBeGreaterThan(150);
    expect(files.filter(f => !(f in ALLOWED) && sinks(readFileSync(join(root, f), 'utf8')).length > 0)).toEqual([]);
  });

  it('the files listed are there, hold one, and translate nothing in it', () => {
    for (const f of Object.keys(ALLOWED)) {
      const source = readFileSync(join(root, f), 'utf8');
      expect(sinks(source).length, f).toBeGreaterThan(0);
      expect(source, f).not.toMatch(/\bt\(/);
    }
  });

  it.each([
    'el.innerHTML = t("a");', 'el.innerHTML += x;', 'el.outerHTML = x', 'el.insertAdjacentHTML("beforeend", x)',
    'document.write(x)', 'frame.srcdoc = x', 'new DOMParser().parseFromString(x, "text/html")',
  ])('the scan sees %s', (code) => { expect(sinks(code)).toHaveLength(1); });
  it.each(["el.innerHTML = '';", 'if (el.innerHTML === x) {}', '// el.innerHTML = x', 'el.textContent = x'])('and lets %s by', (code) => {
    expect(sinks(code)).toEqual([]);
  });
});
