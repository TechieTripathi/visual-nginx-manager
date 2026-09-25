import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCustomCertificate, covers } from '../src/certs.js';
import { Remote } from '../src/ssh/remote.js';

const dir = mkdtempSync(join(tmpdir(), 'vnmcert'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A self-signed certificate + key for `names`, made with openssl. */
function makeCert(name: string, names: string[], days = 90) {
  const key = join(dir, `${name}.key`);
  const crt = join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', crt, '-days', String(days), '-subj', `/CN=${names[0]}`, '-addext', `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}`], { stdio: 'ignore' });
  return { cert: readFileSync(crt, 'utf8'), key: readFileSync(key, 'utf8') };
}

describe('custom certificate checks', () => {
  const good = makeCert('good', ['shop.example.com', 'www.shop.example.com']);

  it('accepts a matching certificate and key, and normalizes them', () => {
    const r = checkCustomCertificate(good.cert, good.key, ['shop.example.com', 'www.shop.example.com']);
    expect(r.errors).toEqual([]);
    expect(r.names).toEqual(['shop.example.com', 'www.shop.example.com']);
    expect(r.warnings.join()).toContain('self-signed');
    expect(r.chain.startsWith('-----BEGIN CERTIFICATE-----')).toBe(true);
    expect(r.key).toContain('PRIVATE KEY-----');
  });

  it('rejects a key that belongs to another certificate', () => {
    const other = makeCert('other', ['other.example.com']);
    const mismatch = checkCustomCertificate(good.cert, other.key, ['shop.example.com']);
    expect(mismatch.errors.join()).toContain('does not match the uploaded private key');
    expect(mismatch.details.join(' ')).toMatch(/private key: .*certificate key: /);
    expect(mismatch.details.join(' ')).not.toContain('PRIVATE KEY');
  });

  it('warns when the certificate does not cover a domain', () => {
    expect(checkCustomCertificate(good.cert, good.key, ['api.example.com']).warnings.join()).toContain('does not cover api.example.com');
  });

  it('rejects missing, garbled and passphrase-protected input', () => {
    expect(checkCustomCertificate('hello', good.key, []).errors.join()).toContain('No certificate found');
    expect(checkCustomCertificate(good.cert, 'nope', []).errors.join()).toContain('No private key found');
    expect(checkCustomCertificate(good.cert, '-----BEGIN ENCRYPTED PRIVATE KEY-----\nx\n-----END ENCRYPTED PRIVATE KEY-----', []).errors.join()).toContain('passphrase');
  });

  it('matches wildcards one label deep only', () => {
    expect(covers('*.example.com', 'a.example.com')).toBe(true);
    expect(covers('*.example.com', 'a.b.example.com')).toBe(false);
    expect(covers('*.example.com', 'example.com')).toBe(false);
  });
});

describe('certbot allowlist (D7: never the nginx plugin)', () => {
  const r = new Remote(async () => ({ code: 0, stdout: Buffer.alloc(0), stderr: '' }), 'root');
  it('allows certonly --webroot and --version', () => {
    expect(() => r.build(['certbot', 'certonly', '--webroot', '-w', '/var/www/vnm-acme', '-d', 'a.com'])).not.toThrow();
    expect(() => r.build(['certbot', '--version'])).not.toThrow();
  });
  it.each([
    [['certbot', '--nginx', '-d', 'a.com']],
    [['certbot', 'certonly', '--nginx', '-d', 'a.com']],
    [['certbot', 'certonly', '--webroot', '--pre-hook', 'rm -rf /']],
    [['certbot', 'certonly', '--standalone']],
    [['certbot', 'renew']],
  ])('refuses %j', (argv) => {
    expect(() => r.build(argv)).toThrow(/only allowed/);
  });
});
