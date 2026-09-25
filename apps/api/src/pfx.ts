/**
 * `.pfx` / `.p12` bundles (FR-907): converted to the PEM certificate chain and private key Nginx
 * needs, on the VNM host, in memory. The password is only used here and never stored or logged.
 */
import { createPrivateKey, X509Certificate } from 'node:crypto';
import forge from 'node-forge';
import { ChangeRefused } from '@vnm/nginx';

const MAX_PFX = 100_000;

/** Returns the chain (leaf first, then the certificates that issued it) and the key, in PEM. */
export function pfxToPem(pfxBase64: string, password: string): { chain: string; key: string } {
  const der = Buffer.from(pfxBase64, 'base64');
  if (der.length === 0 || der.length > MAX_PFX) throw new ChangeRefused('That file is empty or too large to be a .pfx/.p12 certificate bundle.');
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der.toString('binary')), password);
  } catch (e) {
    const msg = (e as Error).message;
    if (/MAC could not be verified|Invalid password/i.test(msg)) throw new ChangeRefused('The .pfx password is wrong.');
    throw new ChangeRefused('The file could not be read as a .pfx/.p12 certificate bundle.');
  }

  const bags = (type: string) => p12.getBags({ bagType: type })[type] ?? [];
  const keyBags = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag!), ...bags(forge.pki.oids.keyBag!)];
  if (keyBags.length !== 1) throw new ChangeRefused(keyBags.length ? 'The .pfx file holds more than one private key; export only the one for this site.' : 'The .pfx file has no private key in it.');
  const bag = keyBags[0]!;
  // `bag.asn1` is the decrypted PKCS#8 structure for any key type (forge itself only parses RSA).
  const pkcs8 = bag.asn1 ? Buffer.from(forge.asn1.toDer(bag.asn1).getBytes(), 'binary') : null;
  let key: string;
  try {
    key = pkcs8
      ? createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }).export({ format: 'pem', type: 'pkcs8' }).toString()
      : forge.pki.privateKeyToPem(bag.key!);
  } catch {
    throw new ChangeRefused('The private key in the .pfx file could not be read.');
  }

  // Certificates are read from their DER bytes too: forge can't parse EC certificates.
  const certs = bags(forge.pki.oids.certBag!)
    .map((b) => (b.asn1 ? Buffer.from(forge.asn1.toDer(b.asn1).getBytes(), 'binary') : b.cert ? forge.pki.certificateToPem(b.cert) : null))
    .flatMap((raw) => {
      try {
        return raw ? [new X509Certificate(raw)] : [];
      } catch {
        return [];
      }
    });
  const leaf = certs.find((c) => {
    try {
      return c.checkPrivateKey(createPrivateKey(key));
    } catch {
      return false;
    }
  });
  if (!leaf) throw new ChangeRefused(certs.length ? 'None of the certificates in the .pfx file matches its private key.' : 'The .pfx file has no certificate in it.');
  // Order the rest as a chain: each certificate followed by the one that issued it.
  const chain = [leaf];
  const rest = certs.filter((c) => c !== leaf);
  for (let cur = leaf; ; ) {
    const i = rest.findIndex((c) => c.subject !== cur.subject && cur.checkIssued(c));
    if (i === -1) break;
    cur = rest.splice(i, 1)[0]!;
    if (cur.issuer === cur.subject) break; // a root CA does not belong in the served chain
    chain.push(cur);
  }
  return { chain: chain.map((c) => c.toString().trim()).join('\n') + '\n', key };
}
