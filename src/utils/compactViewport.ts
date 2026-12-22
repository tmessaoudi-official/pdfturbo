/**
 * The ONE place that decides "this is a phone" (mobile-editor-layout step 4).
 *
 * A width test alone is wrong twice: a phone held sideways is 850 px wide and used to get the desktop toolbars with
 * 14 px page buttons, and a desktop window dragged narrow is not a touch screen. So: 640 px or less whatever the
 * pointer, or a finger-first screen (`pointer: coarse`) up to 960 px. Deliberately NOT a height test: the on-screen
 * keyboard changes the height, and a layout that flips while someone is typing destroys the field being typed in.
 *
 * `isPhoneUi()` reads the class the phone shell puts on <html>, not the media query, so code that sizes the page can
 * never disagree with the layout actually on screen (feature flag off, shell not started, unit tests).
 */
export const PHONE_QUERIES = ['(max-width: 640px)', '(pointer: coarse) and (max-width: 960px)'] as const;

const PHONE_CLASS = 'phone-ui';

export function matchesPhone(win: Pick<Window, 'matchMedia'> = window): boolean {
  if (typeof win.matchMedia !== 'function') return false; // jsdom
  return PHONE_QUERIES.some(q => win.matchMedia(q).matches);
}

export function isPhoneUi(): boolean {
  return document.documentElement.classList.contains(PHONE_CLASS);
}

export function setPhoneUi(on: boolean): void {
  document.documentElement.classList.toggle(PHONE_CLASS, on);
}

/** The left + right padding of `.canvas-container` that fit-to-width leaves free: phone.css and editor.css. */
export function fitGutter(): number {
  return isPhoneUi() ? 16 : 40;
}

/**
 * The zoom a freshly shown page starts at. The phone shell uses the true fit; a narrow window WITHOUT it keeps the old
 * 0.65 floor, which makes the page wider than the screen.
 */
export function openingScale(fitScale: number): number {
  return !isPhoneUi() && window.innerWidth <= 640 ? Math.max(fitScale, 0.65) : fitScale;
}
