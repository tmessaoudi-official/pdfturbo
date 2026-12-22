// @vitest-environment jsdom
/**
 * The notice about form fields that cannot be filled here named checkboxes and dropdowns, which can be. What it counts is
 * push buttons and signature fields. The count comes from the real overlay, the words from the real locale files.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { PageViewport, PDFPageProxy } from 'pdfjs-dist';
import { FormFieldOverlay } from '../../src/utils/formFieldOverlay';
import { initI18n, changeLanguage, t } from '../../src/utils/i18n';

const at = { subtype: 'Widget', rect: [0, 0, 50, 20] };
const FILLABLE = [
  { ...at, id: '1', fieldName: 'text', fieldType: 'Tx' },
  { ...at, id: '2', fieldName: 'check', fieldType: 'Btn', checkBox: true, exportValue: 'Yes' },
  { ...at, id: '3', fieldName: 'radio', fieldType: 'Btn', radioButton: true, buttonValue: 'a' },
  { ...at, id: '4', fieldName: 'list', fieldType: 'Ch', combo: true, options: [{ exportValue: 'a', displayValue: 'a' }] },
];
const NOT = [
  { ...at, id: '5', fieldName: 'send', fieldType: 'Btn', pushButton: true },
  { ...at, id: '6', fieldName: 'sign', fieldType: 'Sig' },
];

/** Each language: what is counted, and what must not be blamed. */
const WORDS = {
  en: { named: ['button', 'signature'], wrong: /checkbox|dropdown|only text/i },
  fr: { named: ['bouton', 'signature'], wrong: /case|liste|seuls les champs/i },
  ar: { named: ['زر', 'توقيع'], wrong: /تحديد|قائمة|قوائم|حقول النص/ },
};

async function unsupported(annotations: object[]): Promise<{ count: number; drawn: number }> {
  document.body.innerHTML = '<div id="c"></div>';
  const container = document.getElementById('c') as HTMLElement;
  const page = { getAnnotations: () => Promise.resolve(annotations) } as unknown as PDFPageProxy;
  const viewport = { scale: 1, convertToViewportPoint: (x: number, y: number) => [x, y] } as unknown as PageViewport;
  const { unsupportedCount } = await new FormFieldOverlay(container).render(page, viewport, { left: 0, top: 0 }, {}, () => {});
  return { count: unsupportedCount, drawn: container.querySelectorAll('input, select').length };
}

describe('the notice about fields that cannot be filled', () => {
  beforeEach(() => initI18n());

  it('counts push buttons and signature fields only; the rest are drawn to be filled', async () => {
    expect(await unsupported(FILLABLE)).toEqual({ count: 0, drawn: 4 });
    expect(await unsupported([...FILLABLE, ...NOT])).toEqual({ count: 2, drawn: 4 });
  });

  it.each(Object.entries(WORDS))('names them, and nothing that works (%s)', async (lang, { named, wrong }) => {
    await changeLanguage(lang);
    for (const count of [1, 5]) {
      const said = t('toast.unsupportedFields', { count });
      expect(said).toContain(String(count));
      for (const word of named) expect(said).toContain(word);
      expect(said).not.toMatch(wrong);
    }
  });
});
