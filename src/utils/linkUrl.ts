/**
 * Link-URL sanitiser for overlay-text hyperlinks.
 *
 * Security: only web-safe schemes are allowed into a baked PDF `/URI` action — a
 * `javascript:` (or `data:` / `vbscript:` / `file:`) URI in a link annotation is an
 * injection vector, so anything that is not http/https/mailto (or a bare domain we can
 * safely upgrade to https) is rejected.
 */

const ALLOWED = /^(https?:|mailto:)/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// A bare domain-like token: contains a dot, no scheme, no whitespace (e.g. example.com/x).
const BARE_DOMAIN = /^[^\s:]+\.[^\s:]+$/;

/** Whether every parenthesis of `s` pairs up, in order. */
function parensPair(s: string): boolean {
  let open = 0;
  for (const ch of s) {
    if (ch === '(') open++;
    else if (ch === ')' && --open < 0) return false;
  }
  return open === 0;
}

const percentEncode = (s: string) =>
  [...new TextEncoder().encode(s)].map(b => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');

/** The address as the browser would open it, or `url` itself when it is not one (`URL.canParse` is too recent here). */
function browserHref(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/**
 * `url` as it can stand in a PDF `/URI` string: ASCII, and nothing the string syntax gives a meaning to. A `/URI` is
 * 7-bit, a backslash starts an escape, and a parenthesis without its pair ends the string early or never, which lost the
 * whole link. An ordinary URL, paired parentheses included, comes back unchanged.
 */
export function toPdfUri(url: string): string {
  let out = url;
  if (/[^\x20-\x7e]|\\/.test(out)) {
    // The browser's own reading: the host in its network form, `\` as `/`. What it leaves (a mail link's backslash,
    // or an address it cannot parse) is percent-encoded as it stands.
    out = browserHref(out);
    out = out.replace(/[^\x20-\x7e]+|\\/g, percentEncode);
  }
  return parensPair(out) ? out : out.replace(/[()]/g, percentEncode);
}

/**
 * Returns a safe URL to embed, or `null` when the input is empty or uses a
 * non-web-safe scheme. A bare domain is upgraded to `https://`.
 */
export function sanitizeLinkUrl(raw: string): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (ALLOWED.test(s)) return s;
  if (HAS_SCHEME.test(s)) return null; // some other scheme → reject
  if (BARE_DOMAIN.test(s)) return `https://${s}`;
  return null;
}
