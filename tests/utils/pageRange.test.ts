import { describe, it, expect } from 'vitest';
import { parsePageRange, unreadablePageParts } from '../../src/utils/pageRange';
import en from '../../locales/en.json';
import fr from '../../locales/fr.json';
import ar from '../../locales/ar.json';

describe('parsePageRange', () => {
  it('parses a mix of ranges and singles (1-based) into sorted 0-based indices', () => {
    expect(parsePageRange('1-3,5', 10)).toEqual([0, 1, 2, 4]);
    expect(parsePageRange('8-10', 10)).toEqual([7, 8, 9]);
  });

  it('swaps reversed ranges', () => {
    expect(parsePageRange('3-1', 10)).toEqual([0, 1, 2]);
  });

  it('clamps to the available page count', () => {
    expect(parsePageRange('8-12', 10)).toEqual([7, 8, 9]);
    expect(parsePageRange('0,11', 10)).toEqual([]); // 0 and 11 are out of [1,10]
  });

  it('dedupes overlapping selections', () => {
    expect(parsePageRange('1,1,2-3,3', 10)).toEqual([0, 1, 2]);
  });

  it('ignores invalid tokens and tolerates whitespace', () => {
    expect(parsePageRange('1,abc,,4', 10)).toEqual([0, 3]);
    expect(parsePageRange(' 2 - 4 , 6 ', 10)).toEqual([1, 2, 3, 5]);
  });

  it.each(Object.entries({ en, fr, ar }))('accepts the example the %s dialog shows', (_lang, locale) => {
    const example = locale.modal.extractPages.placeholder.replace(/^\D+/, ''); // without its "e.g."
    expect(parsePageRange(example, 20)).toEqual([0, 1, 2, 4, 7, 8, 9]);
  });

  it('takes Arabic commas, semicolons and digits, alone or mixed with Latin ones', () => {
    expect(parsePageRange('1-3, 5، 8', 10)).toEqual([0, 1, 2, 4, 7]);
    expect(parsePageRange('1; 3؛ 5', 10)).toEqual([0, 2, 4]);
    expect(parsePageRange('١-٣، ١٠', 10)).toEqual([0, 1, 2, 9]);
    expect(parsePageRange('۴-۶', 10)).toEqual([3, 4, 5]);
  });

  it('returns [] for empty or all-invalid input', () => {
    expect(parsePageRange('', 10)).toEqual([]);
    expect(parsePageRange('   ', 10)).toEqual([]);
    expect(parsePageRange('foo,-,9-', 10)).toEqual([]);
  });
});

describe('unreadablePageParts', () => {
  it('names the parts that are neither a page nor a range, as they were typed', () => {
    expect(unreadablePageParts('1, x, 3')).toEqual(['x']);
    expect(unreadablePageParts('1/3, 2 - , ٣ص، 5')).toEqual(['1/3', '2 -', '٣ص']);
  });

  it('finds nothing in a list that reads, empty parts and pages the document lacks included', () => {
    expect(unreadablePageParts(' 2 - 4 ,, ١-٣؛ 99 ')).toEqual([]);
    expect(unreadablePageParts('')).toEqual([]);
  });

  it('two numbers with only a space between them are not one page', () => {
    expect(parsePageRange('1 3', 20)).toEqual([]);
    expect(unreadablePageParts('1 3, 5')).toEqual(['1 3']);
  });
});
