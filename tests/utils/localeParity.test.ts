// The three languages say the same things (review-remediation TEST-8). Until 2026-12-22 only a Claude hook compared the
// keys, so an edit made outside a Claude session could ship a raw key, or drop the number out of a message, unnoticed.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const read = (lng: string): string => readFileSync(`locales/${lng}.json`, 'utf8');

function flat(node: Record<string, unknown>, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('_')) continue; // developer notes
    if (typeof v === 'object' && v !== null) for (const [a, b] of flat(v as Record<string, unknown>, `${prefix}${k}.`)) out.set(a, b);
    else out.set(prefix + k, String(v));
  }
  return out;
}

const en = flat(JSON.parse(read('en')) as Record<string, unknown>);
const holes = (s: string): string[] => [...s.matchAll(/\{\{\s*([\w-]+)/g)].map(m => m[1]).sort();

/** Every key as written, so a key that appears twice in one object is seen (JSON.parse keeps the last and says nothing). */
function doubled(json: string): string[] {
  const path: { name: string; seen: Set<string> }[] = [];
  const twice: string[] = [];
  let name = '';
  for (const m of json.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?|[{}]/g)) {
    if (m[0] === '{') path.push({ name, seen: new Set() });
    else if (m[0] === '}') path.pop();
    else if (m[2]) {
      name = m[1];
      const here = path[path.length - 1];
      if (here.seen.has(name)) twice.push([...path.slice(1).map(p => p.name), name].join('.'));
      here.seen.add(name);
    }
  }
  return twice;
}

describe('locales', () => {
  it('has texts to compare', () => { expect(en.size).toBeGreaterThan(400); });

  it.each(['fr', 'ar'])('%s has the keys of en, none empty, with the same {{holes}}', (lng) => {
    const other = flat(JSON.parse(read(lng)) as Record<string, unknown>);
    expect([...en.keys()].filter(k => !other.has(k)), 'missing').toEqual([]);
    expect([...other.keys()].filter(k => !en.has(k)), 'extra').toEqual([]);
    expect([...other].filter(([, v]) => !v.trim()).map(([k]) => k), 'empty').toEqual([]);
    expect([...en].filter(([k, v]) => holes(v).join() !== holes(other.get(k) ?? '').join()).map(([k]) => k), 'holes').toEqual([]);
  });

  it.each(['en', 'fr', 'ar'])('%s writes no key twice', (lng) => { expect(doubled(read(lng))).toEqual([]); });

  it('the doubled-key reader sees one', () => {
    expect(doubled('{"a":{"b":"x: {y}","c":"1","b":"2"},"c":"\\"d\\": 1"}')).toEqual(['a.b']);
  });

  it('every key the pages and the code name exists', () => {
    const named = new Map<string, string>();
    for (const page of ['index.html', 'pad.html']) {
      for (const m of readFileSync(page, 'utf8').matchAll(/data-i18n(?:-[a-z]+)?="([\w.]+)"/g)) named.set(m[1], page);
    }
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'));
    const roots = new Set([...en.keys()].map(k => k.split('.')[0]));
    for (const f of files) {
      // t('a.b'), warn('toast.x'), a key kept in a table: any whole string that starts like a key of ours.
      for (const m of readFileSync(join('src', f), 'utf8').matchAll(/(?<![\w/.-])'([a-z]\w*(?:\.\w+)+)'/g)) {
        if (!/\.(?:html|js|json|css)$/.test(m[1]) && roots.has(m[1].split('.')[0])) named.set(m[1], f);
      }
    }
    expect(named.size).toBeGreaterThan(400);
    const known = (k: string): boolean => en.has(k) || en.has(`${k}_one`) || en.has(`${k}_other`) || [...en.keys()].some(e => e.startsWith(`${k}.`));
    expect([...named].filter(([k]) => !known(k)).map(([k, f]) => `${k} (${f})`)).toEqual([]);
  });
});
