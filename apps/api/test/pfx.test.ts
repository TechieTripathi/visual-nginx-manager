import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCustomCertificate } from '../src/certs.js';
import { pfxToPem } from '../src/pfx.js';

const dir = mkdtempSync(join(tmpdir(), 'vnmpfx'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });

/** root CA → intermediate → leaf (RSA), bundled with the whole chain in the legacy .pfx encryption. */
function bundle() {
  writeFileSync(join(dir, 'ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  writeFileSync(join(dir, 'leaf.ext'), 'subjectAltName=DNS:shop.example.com\n');
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'root.key', '-out', 'root.crt', '-days', '90', '-subj', '/CN=Test Root', '-addext', 'basicConstraints=critical,CA:TRUE');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'int.key', '-out', 'int.csr', '-subj', '/CN=Test Intermediate');
  ssl('x509', '-req', '-in', 'int.csr', '-CA', 'root.crt', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'int.crt', '-days', '60', '-extfile', 'ca.ext');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=shop.example.com');
  ssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'int.crt', '-CAkey', 'int.key', '-CAcreateserial', '-out', 'leaf.crt', '-days', '30', '-extfile', 'leaf.ext');
  writeFileSync(join(dir, 'extra.crt'), readFileSync(join(dir, 'root.crt'), 'utf8') + readFileSync(join(dir, 'int.crt'), 'utf8'));
  ssl('pkcs12', '-export', '-legacy', '-in', 'leaf.crt', '-inkey', 'leaf.key', '-certfile', 'extra.crt', '-out', 'b.pfx', '-passout', 'pass:pw');
  return readFileSync(join(dir, 'b.pfx')).toString('base64');
}

describe('.pfx / .p12 import', () => {
  it('returns the leaf, then its intermediate (not the root), and the matching key', () => {
    const { chain, key } = pfxToPem(bundle(), 'pw');
    const certs = chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!.map((p) => new X509Certificate(p));
    expect(certs.map((c) => c.subject)).toEqual(['CN=shop.example.com', 'CN=Test Intermediate']);
    const check = checkCustomCertificate(chain, key, ['shop.example.com']);
    expect(check.errors).toEqual([]);
    expect(check.warnings.join(' ')).not.toContain('not in order');
  });

  it('explains a wrong password and files that are not bundles', () => {
    expect(() => pfxToPem(bundle(), 'wrong')).toThrow(/password is wrong/);
    expect(() => pfxToPem(Buffer.from('not a pfx').toString('base64'), 'pw')).toThrow(/could not be read/);
    expect(() => pfxToPem('', 'pw')).toThrow(/empty or too large/);
  });
});
