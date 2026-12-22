/**
 * In-browser self-signed certificate generation for e-signing — "generate a
 * cert on the spot" (no .p12 upload needed). node-forge is DYNAMICALLY IMPORTED
 * so the crypto lib stays a lazy chunk.
 *
 * Produces an RSA-2048 key + self-signed X.509 certificate packaged as a
 * PKCS#12 container whose bytes feed the existing PdfSigner unchanged (it only
 * wants `{ p12, passphrase }`). Also emits the PEM public certificate so the
 * signer can share it for trust.
 *
 * TRUST CAVEAT (surfaced in the UI): a self-signed cert is cryptographically
 * valid but NOT chained to a CA — validators (Adobe, etc.) show "validity
 * unknown / not trusted" until the recipient explicitly trusts this certificate.
 * Everything stays in the browser; nothing is uploaded.
 */

import { SignError } from './types';
import { loadP12, scrubForgeKey, scrubP12Material } from './p12';

/** X.509 subject fields collected from the UI. Only commonName is required. */
export interface CertIdentity {
  /** Common Name (CN) — the signer's name; required. */
  commonName: string;
  /** Organization (O) — optional. */
  organization?: string;
  /** Email address (emailAddress attr + rfc822 subjectAltName) — optional. */
  email?: string;
  /** Two-letter ISO country code (C) — optional. */
  country?: string;
  /** Validity in years from now; defaults to 1, clamped to [1, 30]. */
  validityYears?: number;
}

/** A freshly generated signing identity. */
export interface GeneratedCert {
  /** PKCS#12 (.p12) container bytes (key + self-signed cert), protected by `passphrase`. */
  p12: Uint8Array;
  /** PEM-encoded public certificate (shareable for trust). */
  pem: string;
  /** The passphrase protecting the PKCS#12 (echoed back for download/import). */
  passphrase: string;
}

// Minimal structural slice of node-forge we touch — kept local so forge's types
// never load statically (which would defeat the lazy chunk), mirroring p12.ts/cms.ts.
interface ForgeCertGenLike {
  pki: {
    rsa: {
      generateKeyPair(
        opts: { bits: number; e?: number },
        cb: (err: Error | null, keypair: ForgeKeyPair) => void,
      ): void;
    };
    createCertificate(): ForgeCertificate;
    certificateToPem(cert: ForgeCertificate): string;
    oids: Record<string, string>;
  };
  md: { sha256: { create(): unknown } };
  pkcs12: {
    toPkcs12Asn1(
      key: unknown,
      cert: unknown,
      password: string,
      opts?: { algorithm?: string; generateLocalKeyId?: boolean; friendlyName?: string },
    ): unknown;
  };
  asn1: { Type: { UTF8: number }; toDer(obj: unknown): { getBytes(): string } };
}

interface ForgeKeyPair {
  privateKey: unknown;
  publicKey: unknown;
}

interface ForgeAttr {
  name?: string;
  shortName?: string;
  value: string;
  /** ASN.1 string type; forge's default is PrintableString, written one byte per UTF-16 unit. */
  valueTagClass?: number;
}

interface ForgeCertificate {
  publicKey: unknown;
  serialNumber: string;
  validity: { notBefore: Date; notAfter: Date };
  setSubject(attrs: ForgeAttr[]): void;
  setIssuer(attrs: ForgeAttr[]): void;
  setExtensions(exts: Array<Record<string, unknown>>): void;
  sign(key: unknown, md?: unknown): void;
}

/** Convert a node-forge binary string to bytes (chunked — avoids stack overflow). */
function binaryStringToBytes(bin: string): Uint8Array {
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

/** A positive, even-length hex serial with a leading 00 so the high bit never marks it negative. */
function randomSerialHex(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '00';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** Validate the identity before any expensive keygen. */
export function validateCertIdentity(identity: CertIdentity): void {
  if (!identity.commonName || !identity.commonName.trim()) {
    throw new SignError('NO_CERTIFICATE', 'A name (Common Name) is required to generate a certificate.');
  }
  if (identity.country && !/^[A-Za-z]{2}$/.test(identity.country.trim())) {
    throw new SignError('NO_CERTIFICATE', 'Country must be a 2-letter ISO code (e.g. FR).');
  }
}

/**
 * Generate an RSA-2048 key + self-signed X.509 cert and package it as PKCS#12.
 * @throws {SignError} NO_CERTIFICATE on invalid identity, SIGN_FAILED on crypto error.
 */
export async function generateSelfSignedP12(identity: CertIdentity, passphrase: string): Promise<GeneratedCert> {
  validateCertIdentity(identity);
  const forge = (await import('node-forge')) as unknown as ForgeCertGenLike & { default?: ForgeCertGenLike };
  const f: ForgeCertGenLike = forge.default ?? forge;

  try {
    const keys = await new Promise<ForgeKeyPair>((resolve, reject) => {
      f.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 }, (err, kp) => (err ? reject(err) : resolve(kp)));
    });

    const cert = f.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = randomSerialHex();
    const now = new Date();
    const years = Math.min(30, Math.max(1, Math.floor(identity.validityYears ?? 1)));
    cert.validity.notBefore = now;
    cert.validity.notAfter = new Date(now.getFullYear() + years, now.getMonth(), now.getDate());

    // UTF8String, or any name outside Latin-1 breaks the DER lengths and the whole container is unreadable.
    const UTF8 = f.asn1.Type.UTF8;
    const attrs: ForgeAttr[] = [{ name: 'commonName', value: identity.commonName.trim(), valueTagClass: UTF8 }];
    if (identity.organization?.trim()) {
      attrs.push({ name: 'organizationName', value: identity.organization.trim(), valueTagClass: UTF8 });
    }
    if (identity.country?.trim()) attrs.push({ shortName: 'C', value: identity.country.trim().toUpperCase() });
    const email = identity.email?.trim();
    const asciiEmail = !!email && /^[\x21-\x7e]+$/.test(email);
    if (email) attrs.push({ name: 'emailAddress', value: email, ...(asciiEmail ? {} : { valueTagClass: UTF8 }) });
    cert.setSubject(attrs);
    cert.setIssuer(attrs); // self-signed: issuer === subject

    const exts: Array<Record<string, unknown>> = [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
      { name: 'extKeyUsage', emailProtection: true, clientAuth: true },
    ];
    // An rfc822Name is IA5String (RFC 5280 §4.2.1.6): an address it cannot hold stays in the subject only.
    if (asciiEmail) exts.push({ name: 'subjectAltName', altNames: [{ type: 1, value: email }] });
    cert.setExtensions(exts);
    cert.sign(keys.privateKey, f.md.sha256.create());

    const p12Asn1 = f.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], passphrase, {
      algorithm: '3des',
      generateLocalKeyId: true,
      friendlyName: identity.commonName.trim(),
    });
    const p12 = binaryStringToBytes(f.asn1.toDer(p12Asn1).getBytes());
    const pem = f.pki.certificateToPem(cert);
    // The key is now packaged into the .p12 bytes — clear the generated private
    // key digits from memory before returning (best-effort; mirrors the signer).
    scrubForgeKey(keys.privateKey);
    // Open it the way the signer will: the caller downloads these files, and must never hand out an unusable one.
    scrubP12Material(await loadP12(p12, passphrase));
    return { p12, pem, passphrase };
  } catch (err) {
    throw new SignError('SIGN_FAILED', 'Certificate generation failed.', { cause: err });
  }
}
