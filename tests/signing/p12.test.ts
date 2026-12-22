/**
 * M1 #15 — signing error-path coverage for loadP12. The PKCS#12 loader maps forge's
 * generic failures to typed SignErrorCodes the UI branches on; those paths had no
 * direct test. We generate a REAL self-signed .p12 (certGen) so the wrong-passphrase
 * path exercises a genuine MAC mismatch, not a mock. Runs in jsdom (node-forge is
 * pure JS). ALREADY_SIGNED / INVALID_PAGE / INVALID_RECT are covered by preflight.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { loadP12 } from '../../src/signing/p12';
import { generateSelfSignedP12, type CertIdentity } from '../../src/signing/certGen';
import { SignError } from '../../src/signing/types';
import { PdfSigner } from '../../src/signing/pdfSigner';
import { verifyAllSignatures } from '../../src/signing/cmsVerify';
import { makeCert, packP12, signerCertificateIndex } from './identities';

const IDENTITY: CertIdentity = {
  commonName: 'Test Signer',
  organization: 'PDFturbo',
  email: 'signer@example.test',
  country: 'FR',
  validityYears: 1,
};

describe('loadP12 — error-path contract (M1 #15)', () => {
  it('loads a valid container with the correct passphrase (control)', async () => {
    const { p12 } = await generateSelfSignedP12(IDENTITY, 'correct-pw');
    const material = await loadP12(p12, 'correct-pw');
    expect(material.privateKey).toBeTruthy();
    expect(material.certificate).toBeTruthy();
    expect(material.commonName).toBe('Test Signer');
  });

  it('throws WRONG_PASSPHRASE on a real MAC mismatch', async () => {
    const { p12 } = await generateSelfSignedP12(IDENTITY, 'correct-pw');
    const err = await loadP12(p12, 'wrong-pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignError);
    expect((err as SignError).code).toBe('WRONG_PASSPHRASE');
  });

  it('throws INVALID_P12 on malformed (non-DER) bytes', async () => {
    const err = await loadP12(new Uint8Array([1, 2, 3, 4, 5]), '').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignError);
    expect((err as SignError).code).toBe('INVALID_P12');
  });

  it('throws INVALID_P12 on empty bytes', async () => {
    const err = await loadP12(new Uint8Array(0), '').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignError);
    expect((err as SignError).code).toBe('INVALID_P12');
  });
});

/** `openssl pkcs12 -export` of a throwaway self-signed P-256 identity (CN "EC Signer"), password "pw". */
const EC_P12 = [
  'MIIDggIBAzCCA0gGCSqGSIb3DQEHAaCCAzkEggM1MIIDMTCCAicGCSqGSIb3DQEHBqCCAhgwggIUAgEAMIICDQYJKoZIhvcNAQcBMBwGCiqGSI',
  'b3DQEMAQMwDgQIwnIvXSBDWlwCAggAgIIB4B4g1OuZeNuR26c+RnOQKLHhV8Vz6bAmkTUjAq7I/PIqiguimG79OkCxub5DkPz/tO+vgErjzAM7',
  '7BqdNEjYsb/FG8SmNUKZSsYw0bHORPMNmBMnps4+0ScXbVGC/5Xmi6VmPRY+ePIKSqwAfR0I7rr+TegCpyl4VMdzHh30cFCtEmudaI3yKdsPAS',
  'uTNeX8bktZcU/GfyMg2qRbuqzVb7/moNOgwZiDPFJ53Gi0q3rP8UG+y1cou7uOLnct8iaBQaJf1iD4/86OK3fH5Q+UAt+gZ3hX646qjSmN0UsH',
  'UvDHSuAhAsovT6x26Xet+MmriT0s/9ZZsW9M4nlZDcChMb90Lai7QylU0ueAL7IsoQ3YVJzM09qJaf6DTuvHp02Ch+Ydynr3n0pC58vsNBLMC+',
  'FnNlcmIjD3kYjy4+TXxkW2q27UoS8eA+WC4mfE9mH/5Pxk63XmJWg3OxwusulchiNKuoqjZ0negbGRVtWCwkanNYfBVFmyXfDJv/uCt0oryuID',
  'tMCGwhB6yqSJeVl+CpUOC3r5lbqephPTZN70h68I3+k0b01YhqprdcvpxGBnb5qCNd0Mj9Y4bqojINJYBxm8x/phh7Y+uWeDM0UVZzkdaDZDtN',
  'j3IJB4qyiBi9u+JTCCAQIGCSqGSIb3DQEHAaCB9ASB8TCB7jCB6wYLKoZIhvcNAQwKAQKggbQwgbEwHAYKKoZIhvcNAQwBAzAOBAgo4bjGSeIj',
  'JAICCAAEgZDzNdCqGsIBSTbKvKN4au++ukBqvh1kxomh8fxTZ/9bDni/xcuBa1oXnjJovnLTOMaqYHe8P8vrloqQ0V551o0gQkbs+PTYDK8XTB',
  'SqCXDTy08grrU6aX6IpIJyCNhD2ytTX4Is+gzCjHzk47WZ/+wMzvutpPQblb39FK4hd4FC/y8UJtNFZu2p9TZ0OBXWqYYxJTAjBgkqhkiG9w0B',
  'CRUxFgQUMGpFXMwILVEuOLG/hB++vbvNkrEwMTAhMAkGBSsOAwIaBQAEFNzi8DpXCICneV/PE1fy1RowMVOqBAjW1BPxa1mtcQICCAA=',
].join('');

describe('loadP12 — which certificate signs (signing-4)', () => {
  const ca = makeCert([{ name: 'commonName', value: 'Root CA' }]);
  const leaf = makeCert([{ name: 'commonName', value: 'Leaf Signer' }], ca);
  const other = makeCert([{ name: 'commonName', value: 'Other Identity' }], ca);

  async function sign(p12: Uint8Array) {
    const { PDFDocument } = await import('@cantoo/pdf-lib');
    const doc = await PDFDocument.create();
    doc.addPage([420, 595]);
    return new PdfSigner().sign(await doc.save({ useObjectStreams: false }), {
      p12, passphrase: 'pw', page: 0, rect: { x: 20, y: 20, width: 200, height: 80 },
    });
  }

  it.each([
    ['leaf first (control)', [leaf, ca]],
    ['CA first', [ca, leaf]],
    ['another identity and the CA first', [other, ca, leaf]],
  ])('%s: the certificate of the private key signs, is named, and leads the chain', async (_n, order) => {
    const p12 = packP12(leaf.keys.privateKey, order.map((c) => c.cert));
    const material = await loadP12(p12, 'pw');
    expect(material.commonName).toBe('Leaf Signer');
    expect(material.chain).toHaveLength(order.length);
    expect(material.chain[0]).toBe(material.certificate);
    const { bytes, signerCommonName } = await sign(p12);
    expect(signerCommonName).toBe('Leaf Signer');
    expect(await verifyAllSignatures(bytes)).toEqual([
      expect.objectContaining({ digestMatches: true, signatureValid: true, signerCommonName: 'Leaf Signer' }),
    ]);
    expect(signerCertificateIndex(bytes)).toBe(0);
  });

  it('no certificate for the private key: a typed error, never a signature under someone else\'s name', async () => {
    const err = await loadP12(packP12(leaf.keys.privateKey, [ca.cert]), 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignError);
    expect((err as SignError).code).toBe('NO_CERTIFICATE');
  });
});

describe('loadP12 — an elliptic-curve identity (signing-13)', () => {
  it('says the key type is not supported, not that the file has no key', async () => {
    const p12 = Uint8Array.from(atob(EC_P12), (c) => c.charCodeAt(0));
    const err = await loadP12(p12, 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignError);
    expect((err as SignError).code).toBe('UNSUPPORTED_KEY');
  });
});
