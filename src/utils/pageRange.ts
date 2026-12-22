const SEPARATORS = /[,،;؛]/;
const ARABIC_DIGITS = /[٠-٩۰-۹]/g; // U+0660–0669 and U+06F0–06F9: the value is the code point's low four bits

/** The parts of a page list as typed, each with the pages it names, or null when it is neither a page nor a range. */
function readParts(spec: string): { text: string; range: [number, number] | null }[] {
  return spec.split(SEPARATORS).map(raw => raw.trim()).filter(Boolean).map(text => {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(text.replace(ARABIC_DIGITS, d => String(d.charCodeAt(0) & 0xf)));
    if (!m) return { text, range: null };
    const a = parseInt(m[1], 10), b = parseInt(m[2] ?? m[1], 10);
    return { text, range: [Math.min(a, b), Math.max(a, b)] };
  });
}

/** The parts of a page list nobody can read ("x", "9-", "1/3", "1 3"), as typed: the user is told before anything is extracted. */
export function unreadablePageParts(spec: string): string[] {
  return readParts(spec).filter(p => !p.range).map(p => p.text);
}

/**
 * Parse a 1-based page-range spec ("1-3,5,8-10") into sorted, de-duplicated,
 * 0-based page indices, clamped to the document's page count. Used by the
 * "Extract pages" feature (#59). Unreadable parts are left out — a caller
 * asks `unreadablePageParts` first; reversed ranges (e.g. "3-1") are swapped;
 * spaces around a number are tolerated. A comma or semicolon separates, Latin or Arabic, and the digits may be Arabic-Indic (٠-٩)
 * or extended (۰-۹): the Arabic dialog's own example is "1-3، 5، 8-10". Output is
 * always ascending document order — reordering is reorderPages' job.
 *
 * @param spec     user input, e.g. "1-3, 5, 8-10"
 * @param maxPages total page count (the valid 1-based range is [1, maxPages])
 * @returns sorted unique 0-based indices (possibly empty)
 */
export function parsePageRange(spec: string, maxPages: number): number[] {
  const out = new Set<number>();
  for (const { range } of readParts(spec)) {
    if (!range) continue;
    for (let n = Math.max(1, range[0]); n <= Math.min(maxPages, range[1]); n++) out.add(n - 1);
  }
  return [...out].sort((x, y) => x - y);
}
