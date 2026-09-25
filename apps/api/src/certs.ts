import { createPrivateKey, X509Certificate } from 'node:crypto';

const CERT_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
const KEY_BLOCK = /-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----[\s\S]+?-----END \1-----/;

export interface CertificateCheck {
  errors: string[];
  warnings: string[];
  subject: string;
  issuer: string;
  validTo: string;
  names: string[];
  /** Normalized PEM chain (leaf first) and key, as they will be written. */
  chain: string;
  key: string;
}

/** Does certificate name `pattern` (e.g. "*.example.com") cover `domain`? Wildcards cover exactly one label. */
export function covers(pattern: string, domain: string): boolean {
  const p = pattern.toLowerCase();
  const d = domain.toLowerCase();
  if (p === d) return true;
  if (!p.startsWith('*.')) return false;
  const rest = d.slice(d.indexOf('.') + 1);
  return d.includes('.') && rest === p.slice(2);
}

/** Checks a user-supplied certificate and key before anything is sent to the server. */
export function checkCustomCertificate(chainPem: string, keyPem: string, domains: string[], now = new Date()): CertificateCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const blocks = chainPem.match(CERT_BLOCK) ?? [];
  const keyMatch = KEY_BLOCK.exec(keyPem);
  const empty: CertificateCheck = { errors, warnings, subject: '', issuer: '', validTo: '', names: [], chain: '', key: '' };

  if (blocks.length === 0) {
    errors.push('No certificate found. Paste the certificate in PEM format (-----BEGIN CERTIFICATE-----), followed by any intermediate certificates.');
    return empty;
  }
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(keyPem)) {
    errors.push('The private key is protected with a passphrase. Nginx needs an unencrypted key (e.g. `openssl pkey -in key.pem -out plain.pem`).');
    return empty;
  }
  if (!keyMatch) {
    errors.push('No private key found. Paste the key in PEM format (-----BEGIN PRIVATE KEY-----).');
    return empty;
  }

  let leaf: X509Certificate;
  const certs: X509Certificate[] = [];
  try {
    for (const b of blocks) certs.push(new X509Certificate(b));
    leaf = certs[0]!;
  } catch (e) {
    errors.push(`The certificate could not be read: ${(e as Error).message}`);
    return empty;
  }
  try {
    if (!leaf.checkPrivateKey(createPrivateKey(keyMatch[0]))) errors.push('The private key does not belong to this certificate.');
  } catch (e) {
    errors.push(`The private key could not be read: ${(e as Error).message}`);
  }

  const validFrom = new Date(leaf.validFrom);
  const validTo = new Date(leaf.validTo);
  if (validTo < now) errors.push(`The certificate expired on ${validTo.toDateString()}.`);
  else if (validFrom > now) errors.push(`The certificate is not valid until ${validFrom.toDateString()}.`);
  else if (validTo.getTime() - now.getTime() < 14 * 86_400_000) warnings.push(`The certificate expires soon (${validTo.toDateString()}).`);

  const sans = (leaf.subjectAltName ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('DNS:'))
    .map((s) => s.slice(4));
  const cn = /CN=([^\n,]+)/.exec(leaf.subject)?.[1];
  const names = sans.length ? sans : cn ? [cn] : [];
  const missing = domains.filter((d) => !names.some((n) => covers(n, d)));
  if (missing.length) warnings.push(`The certificate does not cover ${missing.join(', ')} (it is for ${names.join(', ') || 'no names'}). Browsers will show an error for those.`);
  if (leaf.issuer === leaf.subject) warnings.push('This is a self-signed certificate: browsers will show a security warning.');
  for (let i = 1; i < certs.length; i++) {
    if (!certs[i - 1]!.checkIssued(certs[i]!)) {
      warnings.push('The certificates are not in order (each one should be followed by the certificate that issued it). Some clients may reject the chain.');
      break;
    }
  }
  if (certs.length === 1 && leaf.issuer !== leaf.subject) warnings.push('Only one certificate was pasted. If your provider gave you an intermediate ("CA bundle"), paste it after your certificate.');

  return {
    errors,
    warnings,
    subject: cn ?? leaf.subject,
    issuer: /O=([^\n,]+)/.exec(leaf.issuer)?.[1] ?? /CN=([^\n,]+)/.exec(leaf.issuer)?.[1] ?? leaf.issuer,
    validTo: validTo.toISOString(),
    names,
    chain: blocks.join('\n') + '\n',
    key: keyMatch[0] + '\n',
  };
}
