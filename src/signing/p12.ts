/**
 * PKCS#12 (.p12 / .pfx) loading via node-forge — DYNAMICALLY IMPORTED so the
 * ~85 KB forge crypto lib becomes a lazy chunk and never bloats the main bundle.
 *
 * Everything stays in the browser: the container bytes and passphrase are passed
 * straight into forge in-memory and never serialised out.
 */

import { SignError } from './types';

/** Material extracted from a PKCS#12 container, ready to feed a CMS signer. */
export interface P12Material {
  /** The signer's private key (node-forge `pki.PrivateKey`). */
  privateKey: unknown;
  /** The signer's leaf certificate (node-forge `pki.Certificate`). */
  certificate: unknown;
  /** The full certificate chain (leaf first), for embedding in the CMS. */
  chain: unknown[];
  /** The common name (CN) of the leaf certificate subject, if present. */
  commonName?: string;
}

// Minimal structural shape of the slice of node-forge we touch. Kept local so we
// never import forge's types statically (which would defeat the lazy chunk).
interface ForgeLike {
  util: {
    createBuffer(input: string, encoding?: string): { getBytes(): string };
    decodeUtf8(bytes: string): string;
  };
  asn1: { fromDer(bytes: unknown): unknown; Type: { UTF8: number } };
  pkcs12: {
    pkcs12FromAsn1(asn1: unknown, password?: string): ForgeP12;
    pkcs12FromAsn1(asn1: unknown, strict: boolean, password?: string): ForgeP12;
  };
  pki: {
    oids: Record<string, string>;
  };
}

interface ForgeP12 {
  getBags(filter: { bagType?: string; localKeyId?: unknown }): Record<string, ForgeBag[] | undefined>;
}

interface ForgeBag {
  key?: unknown;
  cert?: unknown;
}

/** An RSA key half as forge exposes it: the private and the public key both carry the modulus and the exponent. */
interface ForgeRsaNumbers {
  n?: { equals(other: unknown): boolean };
  e?: { equals(other: unknown): boolean };
}

/** Convert raw bytes to the binary "string" node-forge expects for DER input. */
function bytesToBinaryString(bytes: Uint8Array): string {
  // Avoid String.fromCharCode(...spread) on large arrays (stack overflow); chunk it.
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)) as number[]);
  }
  return out;
}

/**
 * Parse and unlock a PKCS#12 container, returning the signing key + cert chain.
 *
 * The signer is the certificate that carries the private key's own public key, wherever it stands in the container: a
 * CA certificate or a second identity may come first, and a signature attributed to one of those verifies nowhere.
 *
 * @param p12 raw container bytes (never leaves the browser)
 * @param passphrase container passphrase ('' if unprotected)
 * @throws {SignError} INVALID_P12 | WRONG_PASSPHRASE | NO_PRIVATE_KEY | UNSUPPORTED_KEY | NO_CERTIFICATE
 */
export async function loadP12(p12: Uint8Array, passphrase: string): Promise<P12Material> {
  // DYNAMIC IMPORT — lazy crypto chunk. Do NOT hoist to a top-level static import.
  const forge = (await import('node-forge')) as unknown as ForgeLike & { default?: ForgeLike };
  const f: ForgeLike = forge.default ?? forge;

  let p12Obj: ForgeP12;
  try {
    const der = f.util.createBuffer(bytesToBinaryString(p12), 'binary');
    const asn1 = f.asn1.fromDer(der);
    // forge accepts (asn1, password) or (asn1, strict, password); use the strict form.
    p12Obj = f.pkcs12.pkcs12FromAsn1(asn1, false, passphrase);
  } catch (cause) {
    // M3 #33: nothing key-secret has been derived yet on this path (parse failed),
    // and the passphrase is an immutable JS string that cannot be scrubbed. The
    // .p12 container bytes are zeroed by the caller's finally on every path,
    // including this one — see signingHandler.sign().
    // forge throws a generic Error on both malformed DER and MAC mismatch. We map
    // the common "Invalid password" / MAC message to WRONG_PASSPHRASE, else INVALID_P12.
    const msg = cause instanceof Error ? cause.message : String(cause);
    if (/mac|password|invalid pkcs#12/i.test(msg)) {
      throw new SignError('WRONG_PASSPHRASE', 'Incorrect passphrase or corrupted PKCS#12 file.', {
        cause,
      });
    }
    throw new SignError('INVALID_P12', 'Could not parse the PKCS#12 (.p12) file.', { cause });
  }

  const oids = f.pki.oids;
  const keyBags = [oids.pkcs8ShroudedKeyBag, oids.keyBag].flatMap((bagType) => p12Obj.getBags({ bagType })[bagType] ?? []);
  if (keyBags.length === 0) {
    throw new SignError('NO_PRIVATE_KEY', 'No private key found in the PKCS#12 container.');
  }
  const keys = keyBags.map((b) => b.key).filter((k) => k !== undefined && k !== null);
  if (keys.length === 0) {
    // forge leaves `key` null for a key it cannot decode, i.e. anything but RSA.
    throw new SignError('UNSUPPORTED_KEY', 'The private key in the PKCS#12 container is not an RSA key.');
  }

  const certBags = p12Obj.getBags({ bagType: oids.certBag });
  const certs = (certBags[oids.certBag] ?? []).filter(
    (b): b is ForgeBag & { cert: unknown } => b.cert !== undefined && b.cert !== null,
  );
  if (certs.length === 0) {
    throw new SignError('NO_CERTIFICATE', 'No certificate found in the PKCS#12 container.');
  }

  const all = certs.map((b) => b.cert);
  for (const privateKey of keys) {
    const leaf = all.find((cert) => isKeyOf(privateKey, cert));
    if (!leaf) continue;
    for (const other of keys) if (other !== privateKey) scrubForgeKey(other);
    return {
      privateKey,
      certificate: leaf,
      chain: [leaf, ...all.filter((c) => c !== leaf)],
      commonName: extractCommonName(f, leaf),
    };
  }
  throw new SignError('NO_CERTIFICATE', 'No certificate in the PKCS#12 container matches its private key.');
}

/** Whether the certificate's public key is the private key's own (same modulus and exponent). */
function isKeyOf(privateKey: unknown, cert: unknown): boolean {
  const key = privateKey as ForgeRsaNumbers;
  const pub = (cert as { publicKey?: ForgeRsaNumbers }).publicKey;
  return !!key.n && !!key.e && !!pub?.n && !!pub.e && key.n.equals(pub.n) && key.e.equals(pub.e);
}

/** RSA private-key components node-forge exposes (jsbn BigIntegers). */
const _FORGE_KEY_COMPONENTS = ['d', 'p', 'q', 'dP', 'dQ', 'qInv', 'n', 'e'] as const;

/**
 * Best-effort scrub of a node-forge RSA private key. Each component is a jsbn
 * BigInteger whose digits live in a `.data` number[]; we overwrite those digits
 * in place — genuinely clearing the secret from memory, not merely dropping a
 * reference — then null the field. Best-effort because forge may have made
 * transient copies during CMS production; this still shrinks the residency
 * window. Safe no-op on null / non-object / partial keys.
 */
export function scrubForgeKey(key: unknown): void {
  if (!key || typeof key !== 'object') return;
  const k = key as Record<string, { data?: number[] } | null>;
  for (const field of _FORGE_KEY_COMPONENTS) {
    const comp = k[field];
    if (comp && Array.isArray(comp.data)) comp.data.fill(0);
    k[field] = null;
  }
}

/**
 * Scrub the signing key material after use: clear the forge private key (above)
 * and drop the reference. The .p12 container bytes are zeroed separately by the
 * caller; the passphrase is an immutable JS string and cannot be scrubbed.
 */
export function scrubP12Material(material: P12Material): void {
  scrubForgeKey(material.privateKey);
  material.privateKey = null;
}

/** Best-effort extraction of the subject CN from a forge certificate. */
function extractCommonName(f: ForgeLike, cert: unknown): string | undefined {
  const c = cert as { subject?: { getField(sn: string): { value?: string; valueTagClass?: number } | null } };
  try {
    const field = c.subject?.getField('CN');
    // A parsed UTF8String still holds its UTF-8 bytes, one per character.
    const value = field?.value && field.valueTagClass === f.asn1.Type.UTF8 ? f.util.decodeUtf8(field.value) : field?.value;
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}
