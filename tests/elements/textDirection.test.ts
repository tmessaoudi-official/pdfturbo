import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resolveDirection, TextElement } from '../../src/elements/textElement';
import { initI18n } from '../../src/utils/i18n';

beforeAll(async () => { await initI18n({ lng: 'en', store: false }); });

afterEach(() => { document.documentElement.removeAttribute('dir'); });

describe('the direction of a text box with no letter in it', () => {
  it.each(['', ' ', '12/05/2026', '+33 6 12 34'])('%j follows the interface: left-to-right in English, right-to-left in Arabic', (text) => {
    expect(resolveDirection('auto', text)).toBe('ltr');
    document.documentElement.dir = 'rtl';
    expect(resolveDirection('auto', text)).toBe('rtl');
  });

  it('letters still decide, whatever the interface', () => {
    document.documentElement.dir = 'rtl';
    expect(resolveDirection('auto', '12 pages')).toBe('ltr');
    document.documentElement.dir = 'ltr';
    expect(resolveDirection('auto', '100 مرحبا')).toBe('rtl');
    expect(resolveDirection('rtl', '')).toBe('rtl');
  });

  it('the field has a name for a screen reader', () => {
    const div = new TextElement(0, 0, 'p1').render(document.body, { left: 0, top: 0 }, 1);
    expect(div.querySelector('input, textarea')?.getAttribute('aria-label')).toBe('Text');
  });
});
