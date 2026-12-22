/** Test identities built with node-forge at run time (no secrets), and the CMS read back out of a signed PDF. */
import forge from 'node-forge';

export interface TestCert { cert: forge.pki.Certificate; keys: forge.pki.rsa.KeyPair }

let serial = 1;

/** One certificate, self-signed or signed by `issuer`. `pad` adds that many bytes to it (a long-chain certificate). */
export function makeCert(attrs: forge.pki.CertificateField[], issuer?: TestCert, pad = 0): TestCert {
  const keys = forge.pki.rsa.generateKeyPair(1024); // speed: these tests are about structure, not strength
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = `0${serial++}`.slice(-2);
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 3.15e10);
  cert.setSubject(attrs);
  cert.setIssuer(issuer ? issuer.cert.subject.attributes : attrs);
  if (pad) cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: 'x'.repeat(pad) }] }]);
  cert.sign(issuer ? issuer.keys.privateKey : keys.privateKey, forge.md.sha256.create());
  return { cert, keys };
}

export function packP12(key: forge.pki.rsa.PrivateKey, certs: forge.pki.Certificate[], passphrase = 'pw'): Uint8Array {
  const asn1 = forge.pkcs12.toPkcs12Asn1(key, certs, passphrase, { algorithm: '3des' });
  return Uint8Array.from(forge.asn1.toDer(asn1).getBytes(), (c) => c.charCodeAt(0));
}

export const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

/** The CMS DER (its zero padding dropped) cut out by the file's own ByteRange, as a forge ASN.1 tree. */
export function cmsOf(signed: Uint8Array): forge.asn1.Asn1 {
  const s = latin1(signed);
  const m = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(s);
  if (!m) throw new Error('no ByteRange');
  const der = forge.util.hexToBytes(s.slice(Number(m[1]) + Number(m[2]) + 1, Number(m[3]) - 1));
  // parseAllBytes: the slot is zero-padded after the CMS (the option is missing from @types/node-forge).
  return (forge.asn1.fromDer as unknown as (d: string, o: object) => forge.asn1.Asn1)(der, { parseAllBytes: false });
}

const kids = (n: forge.asn1.Asn1): forge.asn1.Asn1[] => n.value as forge.asn1.Asn1[];
const der = (n: forge.asn1.Asn1): string => forge.asn1.toDer(n).toHex();

/**
 * How a validator finds the signer: SignerInfo's issuer and serial number, compared as DER with those of the
 * certificates embedded in the same CMS. Returns the index of the matching certificate, -1 when none matches.
 */
export function signerCertificateIndex(signed: Uint8Array): number {
  const signedData = kids(kids(kids(cmsOf(signed))[1])[0]);
  const certs = kids(signedData.find((n) => n.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && Number(n.type) === 0) as forge.asn1.Asn1);
  const signerInfo = kids(kids(signedData[signedData.length - 1])[0]);
  const [issuer, serialNumber] = kids(signerInfo[1]);
  return certs.findIndex((c) => {
    const tbs = kids(kids(c)[0]);
    const at = tbs[0].tagClass === forge.asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;
    return der(tbs[at]) === der(serialNumber) && der(tbs[at + 2]) === der(issuer);
  });
}
