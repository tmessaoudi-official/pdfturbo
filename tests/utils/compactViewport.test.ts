import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitGutter, matchesPhone, openingScale, setPhoneUi } from '../../src/utils/compactViewport';

/** Answers the two media features the predicate uses. */
const screen = (width: number, coarse: boolean): Pick<Window, 'matchMedia'> => ({
  matchMedia: (q: string) => {
    const max = Number(/max-width: (\d+)px/.exec(q)?.[1]);
    return { matches: width <= max && (!q.includes('coarse') || coarse) } as MediaQueryList;
  },
});

afterEach(() => { setPhoneUi(false); vi.unstubAllGlobals(); });

describe('matchesPhone', () => {
  it.each([
    ['a phone upright', 390, true, true],
    ['a phone on its side', 854, true, true],
    ['a big phone on its side', 956, true, true],
    ['a narrow desktop window', 600, false, true],
    ['a desktop window', 1280, false, false],
    ['a half-width desktop window', 800, false, false],
    ['a large tablet', 1180, true, false],
  ])('%s (%i px)', (_n, width, coarse, phone) => { expect(matchesPhone(screen(width, coarse))).toBe(phone); });

  it('is no phone where media queries are missing', () => { expect(matchesPhone({} as Window)).toBe(false); });
});

describe('the fit', () => {
  it('phone layout: the true fit and the thin margin', () => {
    vi.stubGlobal('innerWidth', 390);
    setPhoneUi(true);
    expect(openingScale(0.4)).toBe(0.4);
    expect(fitGutter()).toBe(16);
  });
  it('without it, unchanged: 40 px, and the old floor on a narrow window only', () => {
    vi.stubGlobal('innerWidth', 390);
    expect(openingScale(0.4)).toBe(0.65);
    vi.stubGlobal('innerWidth', 1280);
    expect(openingScale(0.4)).toBe(0.4);
    expect(fitGutter()).toBe(40);
  });
});
