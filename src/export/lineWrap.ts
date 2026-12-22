/** Where a text box breaks a long line: the places a browser's textarea breaks it. */

/** Offsets in `line` a new row may start at: after spaces, after a hyphen before a letter, after a dash. */
function breakOffsets(line: string): number[] {
  const at: number[] = [];
  for (const m of line.matchAll(/[ \t]+|[\p{L}\p{N}]-(?=\p{L})|[\u2013\u2014](?=[^ \t])/gu)) {
    const end = m.index + m[0].length;
    if (end < line.length) at.push(end);
  }
  return at;
}

/** Offsets a word too long for a row of its own may be cut at: never inside a character or before its marks. */
function characterOffsets(word: string): number[] {
  const at: number[] = [];
  let i = 0;
  for (const ch of word) {
    if (i && !/[\p{M}\u200c\u200d]/u.test(ch) && word[i - 1] !== '\u200d') at.push(i);
    i += ch.length;
  }
  at.push(word.length);
  return at;
}

const dropTail = (s: string): string => s.replace(/[ \t]+$/, '');

/**
 * `line` cut into rows no wider than `max`. Spaces at a cut hang past the edge, so they never make a row too wide and are
 * dropped; a line that fits comes back untouched. A row always takes one character, however narrow the box.
 */
export function wrapLine(line: string, max: number, widthOf: (s: string) => number): string[] {
  const fits = (s: string) => widthOf(dropTail(s)) <= max + 0.01;
  if (!(max > 0) || fits(line)) return [line];
  const words = [...breakOffsets(line), line.length];
  const rows: string[] = [];
  let start = 0, next = 0;
  while (start < line.length) {
    while (words[next] <= start) next++;
    let end = 0;
    for (; next < words.length && fits(line.slice(start, words[next])); next++) end = words[next];
    if (!end) {
      const word = line.slice(start, words[next]);
      for (const cut of characterOffsets(word)) {
        if (end && !fits(word.slice(0, cut))) break;
        end = start + cut;
      }
    }
    rows.push(end < line.length ? dropTail(line.slice(start, end)) : line.slice(start));
    start = end;
  }
  return rows;
}
