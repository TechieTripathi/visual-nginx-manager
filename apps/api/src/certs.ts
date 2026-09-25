import { createPrivateKey, X509Certificate } from 'node:crypto';
import { ChangeRefused } from '@vnm/nginx';

/** A refusal with technical details for "Show technical details" (never key material). */
export class CertificateRejected extends ChangeRefused {
  constructor(
    message: string,
    public details: string[],
  ) {
    super(message);
  }
}

const CERT_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
const KEY_BLOCK = /-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----[\s\S]+?-----END \1-----/;

export interface CertificateCheck {
  /** Plain-language problems that block the upload. */
  errors: string[];
  warnings: string[];
  /** Technical details (parser messages, key types), shown behind "Show technical details". */
  details: string[];
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  /** SHA-256 fingerprint of the leaf certificate ("AB:CD:…"). */
  fingerprint: string;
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
    const details: string[] = [];
  const empty: CertificateCheck = { errors, warnings, details, subject: '', issuer: '', validFrom: '', validTo: '', fingerprint: '', names: [], chain: '', key: '' };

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
    errors.push('The certificate file could not be read. Make sure it is the certificate in PEM format, not a key or a .pfx file.');
    details.push(`certificate parser: ${(e as Error).message}`);
    return empty;
  }
  try {
    const key = createPrivateKey(keyMatch[0]);
    details.push(`private key: ${key.asymmetricKeyType ?? 'unknown type'}${key.asymmetricKeyDetails?.modulusLength ? ` ${key.asymmetricKeyDetails.modulusLength} bit` : ''}${key.asymmetricKeyDetails?.namedCurve ? ` ${key.asymmetricKeyDetails.namedCurve}` : ''}`);
    details.push(`certificate key: ${leaf.publicKey.asymmetricKeyType ?? 'unknown type'}${leaf.publicKey.asymmetricKeyDetails?.modulusLength ? ` ${leaf.publicKey.asymmetricKeyDetails.modulusLength} bit` : ''}${leaf.publicKey.asymmetricKeyDetails?.namedCurve ? ` ${leaf.publicKey.asymmetricKeyDetails.namedCurve}` : ''}`);
    if (!leaf.checkPrivateKey(key)) errors.push('The uploaded certificate does not match the uploaded private key.');
  } catch (e) {
    errors.push('The private key could not be read. Make sure it is the key in PEM format (-----BEGIN PRIVATE KEY-----).');
    details.push(`key parser: ${(e as Error).message}`);
  }
  details.push(`subject: ${leaf.subject.replace(/\n/g, ', ')}`, `issuer: ${leaf.issuer.replace(/\n/g, ', ')}`, `SHA-256: ${leaf.fingerprint256}`, `certificates in chain: ${certs.length}`);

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
    details,
    validFrom: validFrom.toISOString(),
    fingerprint: leaf.fingerprint256,
    subject: cn ?? leaf.subject,
    issuer: /O=([^\n,]+)/.exec(leaf.issuer)?.[1] ?? /CN=([^\n,]+)/.exec(leaf.issuer)?.[1] ?? leaf.issuer,
    validTo: validTo.toISOString(),
    names,
    chain: blocks.join('\n') + '\n',
    key: keyMatch[0] + '\n',
  };
}

/** Metadata of a certificate file referenced by `ssl_certificate` (never contains key material). */
export interface CertificateInfo {
  path: string;
  state: 'ok' | 'missing' | 'unreadable' | 'invalid';
  subject?: string;
  names: string[];
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  fingerprint?: string;
  selfSigned?: boolean;
  chainLength?: number;
  /** Let's Encrypt certificate name when the file is under /etc/letsencrypt/live/<name>/. */
  letsEncryptName?: string;
  /** How it renews: "certbot (systemd timer)", "certbot (cron)", "acme.sh", or "not detected". */
  renewal?: string;
  /** When certbot's timer next runs (it renews certificates within 30 days of expiry). */
  nextRenewalCheck?: string;
  /** Websites using it, and the names of theirs it does not cover. */
  websites: { id: string; name: string; uncovered: string[] }[];
  error?: string;
}

export type ExpiryLevel = 'valid' | 'expiring' | 'soon' | 'critical' | 'expired';

export const DEFAULT_ALERT_DAYS: [number, number, number] = [30, 14, 7];

/** Days left and alert level (US-704), relative to `now`; thresholds are expiring / soon / critical days. */
export function expiryOf(validTo: string | undefined, now = new Date(), [expiring, soon, critical]: readonly [number, number, number] = DEFAULT_ALERT_DAYS): { daysLeft: number; level: ExpiryLevel } | null {
  if (!validTo) return null;
  const daysLeft = Math.floor((new Date(validTo).getTime() - now.getTime()) / 86_400_000);
  const level: ExpiryLevel = daysLeft < 0 ? 'expired' : daysLeft <= critical ? 'critical' : daysLeft <= soon ? 'soon' : daysLeft <= expiring ? 'expiring' : 'valid';
  return { daysLeft, level };
}

/** Reads a certificate file's PEM. Anything containing a private key is rejected and not kept. */
export function certificateInfo(path: string, pem: string | null, websites: { id: string; name: string; domains: string[] }[], letsencryptLive = '/etc/letsencrypt/live'): CertificateInfo {
  const live = letsencryptLive.replace(/\/+$/, '') + '/';
  const le = path.startsWith(live) ? /^([A-Za-z0-9._-]+)\//.exec(path.slice(live.length))?.[1] : undefined;
  const base: CertificateInfo = { path, state: 'ok', names: [], websites: websites.map((w) => ({ id: w.id, name: w.name, uncovered: [] })), ...(le ? { letsEncryptName: le } : {}) };
  if (pem === null) return { ...base, state: 'missing', error: 'The file does not exist or cannot be read.' };
  if (/PRIVATE KEY-----/.test(pem)) return { ...base, state: 'invalid', error: 'This file contains a private key. VNM does not read or store private keys.' };
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (!blocks.length) return { ...base, state: 'invalid', error: 'No PEM certificate found in the file.' };
  try {
    const leaf = new X509Certificate(blocks[0]!);
    const sans = (leaf.subjectAltName ?? '').split(',').map((x) => x.trim()).filter((x) => x.startsWith('DNS:')).map((x) => x.slice(4));
    const cn = /CN=([^\n,]+)/.exec(leaf.subject)?.[1];
    const names = sans.length ? sans : cn ? [cn] : [];
    return {
      ...base,
      ...(cn ? { subject: cn } : {}),
      names,
      issuer: /O=([^\n,]+)/.exec(leaf.issuer)?.[1] ?? /CN=([^\n,]+)/.exec(leaf.issuer)?.[1] ?? leaf.issuer,
      validFrom: new Date(leaf.validFrom).toISOString(),
      validTo: new Date(leaf.validTo).toISOString(),
      fingerprint: leaf.fingerprint256,
      selfSigned: leaf.issuer === leaf.subject,
      chainLength: blocks.length,
      websites: websites.map((w) => ({ id: w.id, name: w.name, uncovered: w.domains.filter((d) => d !== '_' && !names.some((n) => covers(n, d))) })),
    };
  } catch (e) {
    return { ...base, state: 'invalid', error: `The certificate could not be read: ${(e as Error).message}` };
  }
}

export type CertificateSourceKind = 'letsencrypt' | 'vnm' | 'server' | 'external';

/** Where a certificate came from, and so how VNM treats it (certificate spec §13/§14). */
export interface CertificateSource {
  kind: CertificateSourceKind;
  /** e.g. "Let's Encrypt (certbot)", "Uploaded with VNM", "acme.sh", "CloudPanel". */
  label: string;
  /** Another tool renews or rewrites it: VNM inspects only, and replacing needs explicit consent. */
  external: boolean;
  /** Whether something renews it automatically (null = unknown). */
  autoRenew: boolean | null;
  /** What renewing means for this source, shown to the user. */
  renewalNote: string;
}

/** VNM's own layout for uploaded certificates: <root>/<name>/<yyyymmddhhmmss>-<hex>/fullchain.pem. */
const VNM_LAYOUT = /\/[A-Za-z0-9._*-]+\/\d{14}-[0-9a-f]{6}\/fullchain\.pem$/;

/** Folders where servers commonly keep hand-installed certificates for Nginx (certificate spec §9). */
const CONVENTIONS = ['/etc/nginx/ssl', '/etc/nginx/certs', '/etc/nginx/certificates', '/etc/nginx/tls', '/etc/ssl/nginx'];

/**
 * Where to store an uploaded certificate on this server: the folder its existing hand-installed
 * certificates already use (e.g. /etc/nginx/ssl), else `fallback` (/etc/ssl/vnm). VNM adds
 * <name>/<timestamp>/ below it, so nothing existing is ever overwritten.
 */
export function storageRoot(certs: Pick<CertificateInfo, 'path'>[], fallback: string): string {
  const counts = new Map<string, number>();
  for (const c of certs) {
    const root = CONVENTIONS.find((d) => c.path.startsWith(d + '/'));
    if (root) counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback;
}

/** Path conventions of tools that manage certificates themselves. */
const EXTERNAL_PATHS: [RegExp, string][] = [
  [/\/\.acme\.sh\//, 'acme.sh'],
  [/^\/etc\/nginx\/ssl-certificates\//, 'CloudPanel'],
  [/^\/(usr\/local|opt)\/psa\//, 'Plesk'],
  [/^\/www\/server\/panel\//, 'aaPanel'],
  [/^\/var\/cpanel\//, 'cPanel'],
  [/^\/usr\/local\/directadmin\//, 'DirectAdmin'],
  [/^\/home\/[^/]+\/conf\/web\//, 'Hestia/Vesta'],
  [/^\/var\/lib\/caddy\//, 'Caddy'],
  [/^\/etc\/ssl\/virtualmin\//, 'Virtualmin'],
];

export function certificateSource(
  c: Pick<CertificateInfo, 'path' | 'renewal'>,
  opts: { sslDir: string; letsencryptLive: string; environment?: { canModify: boolean; name?: string; manager?: string } | null },
): CertificateSource {
  const under = (dir: string) => c.path.startsWith(dir.replace(/\/+$/, '') + '/');
  if (opts.environment && !opts.environment.canModify) {
    const who = opts.environment.name ?? (opts.environment.manager === 'docker' ? 'Docker' : 'another tool');
    return { kind: 'external', label: `Managed by ${who}`, external: true, autoRenew: null, renewalNote: `${who} manages this server's Nginx; renew the certificate there.` };
  }
  const tool = EXTERNAL_PATHS.find(([re]) => re.test(c.path))?.[1];
  if (tool) return { kind: 'external', label: tool, external: true, autoRenew: tool === 'acme.sh' ? /acme\.sh/.test(c.renewal ?? '') || null : null, renewalNote: `${tool} renews this certificate; VNM does not.` };
  if (under(opts.letsencryptLive) || under('/etc/letsencrypt/live')) {
    const auto = /^certbot \((systemd timer|cron)\)/.test(c.renewal ?? '');
    return {
      kind: 'letsencrypt',
      label: "Let's Encrypt (certbot)",
      external: false,
      autoRenew: auto,
      renewalNote: auto
        ? 'certbot renews it automatically before it expires.'
        : "This certificate is managed by Let's Encrypt but automatic renewal could not be detected. Turn on certbot's timer on the server (sudo systemctl enable --now certbot.timer, or snap.certbot.renew.timer for the snap package), or use Renew now before it expires.",
    };
  }
  if (under(opts.sslDir) || VNM_LAYOUT.test(c.path)) return { kind: 'vnm', label: 'Uploaded with VNM', external: false, autoRenew: false, renewalNote: 'Renew it yourself: get a new certificate from your provider and use Replace certificate.' };
  return { kind: 'server', label: 'Installed on the server', external: false, autoRenew: false, renewalNote: 'Not installed by VNM and no renewal was detected. Replace it before it expires.' };
}
