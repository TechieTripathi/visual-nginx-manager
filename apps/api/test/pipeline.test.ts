/**
 * The change pipeline end to end on the TEST-ONLY simulated server (./fakehost). Needs a local
 * MongoDB (database vnm_test_pipeline); skipped when none is running.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { confDir, createFakeHost, destroyFakeHost, fake, reloads, siteFile, state } from './fakehost/fakehost.js';

vi.mock('../src/ssh/sessions.js', async () => (await import('./fakehost/fakehost.js')).sessionsMock);
const reachFail = vi.hoisted(() => ({ domains: new Set<string>() }));
vi.mock('../src/reach.js', () => ({ reachPort80: async (d: string) => (reachFail.domains.has(d) ? { ok: false, reason: 'the connection timed out (a firewall may block port 80)' } : { ok: true }) }));
vi.mock('../src/dns.js', () => ({
  checkDomain: async (domain: string) => ({ domain, status: 'points-here', addresses: ['192.0.2.10'], serverAddresses: ['192.0.2.10'], message: `${domain} → 192.0.2.10 (this server).`, nameservers: null }),
}));

const sslDir = mkdtempSync(join(tmpdir(), 'vnmssl'));
process.env.VNM_SSL_DIR = sslDir;
const { config } = await import('../src/config.js');
const { encrypt, setMasterKeyForTests } = await import('../src/crypto.js');
const { Change, Server } = await import('../src/models.js');
const { expireStalePreviews, runChange } = await import('../src/pipeline.js');
const { createChange, createHttpsChange, createRenewChange, createRestore, createServiceChange, runDiscovery, websiteHttps } = await import('../src/services.js');

let mongoUp = true;
let server: InstanceType<typeof Server>;
const API = () => siteFile('api.lab.test.conf');

beforeAll(async () => {
  try {
    await mongoose.connect('mongodb://127.0.0.1:27017/vnm_test_pipeline', { serverSelectionTimeoutMS: 1500 });
  } catch {
    mongoUp = false;
  }
  setMasterKeyForTests(randomBytes(32));
});
afterAll(async () => {
  if (mongoUp) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  destroyFakeHost();
  rmSync(sslDir, { recursive: true, force: true });
});
beforeEach(async (t) => {
  if (!mongoUp) t.skip();
  createFakeHost();
  config.backupRoot = join(fake.root, 'backups');
  config.letsencryptLive = process.env.VNM_LETSENCRYPT_LIVE!;
  await mongoose.connection.dropDatabase();
  server = await Server.create({ name: 'fake', host: '127.0.0.1', username: 'root', authType: 'password', secret: encrypt('x') });
});

type Model = { websites: { id: string; name: string }[]; servers: { domains: string[]; routes: { id: string; path: string }[] }[] };
const discover = async () => (await runDiscovery(server as never)).model as Model;
const site = async (name: string) => (await discover()).websites.find((w) => w.name === name)!;
const route = async (domain: string, path: string) => (await discover()).servers.find((s) => s.domains.includes(domain))!.routes.find((r) => r.path === path)!;
const apply = async (c: { _id: unknown }) => {
  await runChange(String(c._id));
  return (await Change.findById(c._id))!;
};
const proxyChange = async (port: number) => createChange(server as never, { kind: 'set-proxy-target', routeId: (await route('api.lab.test', '/')).id, target: { scheme: 'http', host: '127.0.0.1', port } });

describe('pipeline: core safety', () => {
  it('applies a change with backup, verified reload, and records impact and risk', async () => {
    const before = readFileSync(API(), 'utf8');
    const c = await proxyChange(4000);
    expect(c.impact).toMatchObject({ scope: 'site', websites: [expect.objectContaining({ name: 'api.lab.test' })] });
    expect(c.risk).toMatchObject({ level: 'medium' });
    expect((c.expectedFacts as unknown[]).length).toBe(1);
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    expect(readFileSync(API(), 'utf8')).toBe(before.replace('proxy_pass http://127.0.0.1:3000;', 'proxy_pass http://127.0.0.1:4000;'));
    expect(readFileSync(join(d.backupDir!, 'files', API()), 'utf8')).toBe(before);
    expect(reloads()).toEqual(['reload']);
  });

  it('never reloads when nginx -t fails, and restores the file byte-for-byte', async () => {
    const before = readFileSync(API(), 'utf8');
    const c = await proxyChange(4100);
    writeFileSync(state('fail-test'), '127.0.0.1:4100');
    const d = await apply(c);
    expect(d.status).toBe('rolled-back');
    expect(d.error).toContain('nginx -t failed');
    expect(readFileSync(API(), 'utf8')).toBe(before);
    expect(reloads()).toEqual([]);
  });

  it('rolls back and reloads again when a previously healthy site stops responding', async () => {
    const before = readFileSync(API(), 'utf8');
    const c = await proxyChange(4000);
    writeFileSync(state('break-on-reload'), '');
    const d = await apply(c);
    expect(d.status).toBe('rolled-back');
    expect(readFileSync(API(), 'utf8')).toBe(before);
    expect(reloads()).toEqual(['reload', 'reload']);
  });

  it('refuses when the file changed after the preview (drift)', async () => {
    const c = await proxyChange(4000);
    writeFileSync(API(), readFileSync(API(), 'utf8') + '# edited by hand\n');
    const d = await apply(c);
    expect(d.status).toBe('failed');
    expect(d.error).toContain('changed since the preview');
    expect(reloads()).toEqual([]);
  });

  it('runs a change only once even if Apply is sent twice', async () => {
    const c = await proxyChange(4000);
    expect((await Promise.all([runChange(String(c._id)), runChange(String(c._id))])).sort()).toEqual([false, true]);
    expect((await Change.findById(c._id))!.status).toBe('applied');
    expect(reloads()).toEqual(['reload']);
  });

  it('reports rollback-failed when the restored config also fails nginx -t', async () => {
    const c = await proxyChange(4100);
    writeFileSync(state('fail-test'), 'proxy_pass');
    const d = await apply(c);
    expect(d.status).toBe('rollback-failed');
    expect(reloads()).toEqual([]);
  });

  it('catches directive changes the preview did not show (generic facts check)', async () => {
    const before = readFileSync(API(), 'utf8');
    const c = await proxyChange(4000);
    await Change.updateOne({ _id: c._id }, { expectedFacts: [] }); // pretend the preview promised nothing
    const d = await apply(c);
    expect(d.status).toBe('rolled-back');
    expect(d.error).toContain('changes directives the preview did not show');
    expect(readFileSync(API(), 'utf8')).toBe(before);
    expect(reloads()).toEqual([]);
  });
});

describe('pipeline: websites and routes', () => {
  it('disables (link only) and restores', async () => {
    const d = await apply(await createChange(server as never, { kind: 'disable-website', websiteId: (await site('api.lab.test')).id }));
    expect(d.status, d.error ?? '').toBe('applied');
    expect(existsSync(join(confDir(), 'sites-enabled/api.lab.test.conf'))).toBe(false);
    expect(existsSync(API())).toBe(true);
    await discover();
    const r = await apply(await createRestore(server as never, String(d._id)));
    expect(r.status, r.error ?? '').toBe('applied');
    expect(lstatSync(join(confDir(), 'sites-enabled/api.lab.test.conf')).isSymbolicLink()).toBe(true);
  });

  it('enables a disabled site', async () => {
    const d = await apply(await createChange(server as never, { kind: 'enable-website', websiteId: (await site('old.lab.test')).id }));
    expect(d.status, d.error ?? '').toBe('applied');
    expect(lstatSync(join(confDir(), 'sites-enabled/old.lab.test.conf')).isSymbolicLink()).toBe(true);
  });

  it('deletes a website (typed confirmation) and restores it byte-identical', async () => {
    const before = readFileSync(siteFile('static.lab.test.conf'), 'utf8');
    const c = await createChange(server as never, { kind: 'delete-website', websiteId: (await site('static.lab.test')).id });
    expect(c.confirmText).toBe('static.lab.test');
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    expect(existsSync(siteFile('static.lab.test.conf'))).toBe(false);
    await discover();
    const r = await apply(await createRestore(server as never, String(d._id)));
    expect(r.status, r.error ?? '').toBe('applied');
    expect(readFileSync(siteFile('static.lab.test.conf'), 'utf8')).toBe(before);
  });

  it('removes a route', async () => {
    const d = await apply(await createChange(server as never, { kind: 'remove-route', routeId: (await route('app.lab.test', '/api/')).id }));
    expect(d.status, d.error ?? '').toBe('applied');
    expect(readFileSync(siteFile('app.lab.test.conf'), 'utf8')).not.toContain('location /api/');
  });
});

describe('pipeline: Nginx service', () => {
  it('stop, start, restart, reload — each verified; stop refused when already stopped', async () => {
    await discover();
    for (const action of ['stop', 'start', 'restart', 'reload'] as const) {
      const d = await apply(await createServiceChange(server as never, action));
      expect(d.status, `${action}: ${d.error ?? ''}`).toBe('applied');
      expect(existsSync(state('stopped'))).toBe(action === 'stop');
    }
    writeFileSync(state('stopped'), '');
    const d = await apply(await createServiceChange(server as never, 'stop'));
    expect(d.status).toBe('failed');
    expect(d.error).toContain('already stopped');
  });
});

describe('pipeline: HTTPS', () => {
  it("Let's Encrypt: challenge location → certbot --webroot --deploy-hook → 443 + redirect", async () => {
    const d = await apply(await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'letsencrypt', email: 'ops@example.com', redirect: true }));
    expect(d.status, d.error ?? '').toBe('applied');
    const args = readFileSync(state('certbot-args'), 'utf8');
    expect(args).toContain('certonly --webroot -w /var/www/vnm-acme --cert-name api.lab.test -d api.lab.test');
    expect(args).toContain('--deploy-hook systemctl reload nginx');
    const conf = readFileSync(API(), 'utf8');
    expect(conf).toContain('listen 443 ssl;');
    expect(conf).toContain('return 301 https://$host$request_uri;');
  });

  it('certbot failure leaves only the challenge location (partially applied); restore undoes it', async () => {
    const before = readFileSync(API(), 'utf8');
    writeFileSync(state('certbot-fail'), '');
    const d = await apply(await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'letsencrypt', redirect: true }));
    expect(d.status).toBe('partially-applied');
    expect(d.error).toContain("Let's Encrypt reached api.lab.test, but the challenge file was not served");
    expect(readFileSync(API(), 'utf8')).toContain('/.well-known/acme-challenge/');
    await discover();
    const r = await apply(await createRestore(server as never, String(d._id)));
    expect(r.status, r.error ?? '').toBe('applied');
    expect(readFileSync(API(), 'utf8')).toBe(before);
  });

  it('own certificate: key 0600, never stored in plain text', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'vnmcert'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${tmp}/k`, '-out', `${tmp}/c`, '-days', '30', '-subj', '/CN=api.lab.test', '-addext', 'subjectAltName=DNS:api.lab.test'], { stdio: 'ignore' });
    const key = readFileSync(`${tmp}/k`, 'utf8');
    mkdirSync(sslDir, { recursive: true });
    const c = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', certificate: readFileSync(`${tmp}/c`, 'utf8'), privateKey: key, redirect: false });
    const body = key.split('\n')[1]!;
    expect(JSON.stringify(await mongoose.connection.db!.collection('changes').findOne({ _id: c._id }))).not.toContain(body);
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    const keyPath = /ssl_certificate_key ([^;]+);/.exec(readFileSync(API(), 'utf8'))![1]!;
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    rmSync(tmp, { recursive: true, force: true });
  });
});

describe('pipeline: replace certificate / existing / .pfx', () => {
  /** A self-signed certificate (and key) for `names`, optionally bundled as a password-protected .pfx. */
  const makeCert = (names: string[], password?: string) => {
    const tmp = mkdtempSync(join(tmpdir(), 'vnmcert'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${tmp}/k`, '-out', `${tmp}/c`, '-days', '60', '-subj', `/CN=${names[0]}`, '-addext', `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}`], { stdio: 'ignore' });
    if (password) execFileSync('openssl', ['pkcs12', '-export', '-in', `${tmp}/c`, '-inkey', `${tmp}/k`, '-out', `${tmp}/p.pfx`, '-passout', `pass:${password}`], { stdio: 'ignore' });
    const out = { certificate: readFileSync(`${tmp}/c`, 'utf8'), privateKey: readFileSync(`${tmp}/k`, 'utf8'), pfx: password ? readFileSync(`${tmp}/p.pfx`).toString('base64') : undefined };
    rmSync(tmp, { recursive: true, force: true });
    return out;
  };
  const certPaths = () => {
    const conf = readFileSync(API(), 'utf8');
    return { cert: /ssl_certificate ([^;]+);/.exec(conf)![1]!, key: /ssl_certificate_key ([^;]+);/.exec(conf)![1]! };
  };
  /** api.lab.test with HTTPS from an uploaded certificate, rediscovered. */
  const withHttps = async (names = ['api.lab.test']) => {
    mkdirSync(sslDir, { recursive: true });
    const d = await apply(await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(names), redirect: true }));
    expect(d.status, d.error ?? '').toBe('applied');
    await discover();
    return certPaths();
  };

  it('replaces the certificate of an HTTPS site: new files, config switched, old files kept', async () => {
    const old = await withHttps();
    const conf = readFileSync(API(), 'utf8');
    const c = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(['api.lab.test']), redirect: true });
    expect(c.request).toMatchObject({ kind: 'replace-certificate' });
    expect(c.summary).toContain('Replace certificate for api.lab.test');
    expect(((c.phases as { expectedFacts: { name: string }[] }[])[0]!.expectedFacts).every((f) => f.name.startsWith('ssl_certificate'))).toBe(true);
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    const now = certPaths();
    expect(now.cert).not.toBe(old.cert);
    expect(readFileSync(API(), 'utf8')).toBe(conf.replace(old.cert, now.cert).replace(old.key, now.key));
    expect(statSync(now.key).mode & 0o777).toBe(0o600);
    expect(statSync(now.cert).mode & 0o777).toBe(0o644);
    expect(existsSync(old.cert) && existsSync(old.key)).toBe(true);
  });

  it('never reloads when nginx -t rejects the new certificate, and puts the config back', async () => {
    await withHttps();
    const conf = readFileSync(API(), 'utf8');
    const c = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(['api.lab.test']), redirect: true });
    writeFileSync(state('fail-test'), (c.files as { path: string }[])[0]!.path);
    const reloadsBefore = reloads().length;
    const d = await apply(c);
    expect(d.status).toBe('rolled-back');
    expect(d.error).toContain('nginx -t failed');
    expect(readFileSync(API(), 'utf8')).toBe(conf);
    expect(reloads().length).toBe(reloadsBefore);
  });

  it('uses a certificate already on the server, with the key taken from the configuration', async () => {
    const old = await withHttps(['api.lab.test', 'app.lab.test', 'www.app.lab.test']);
    // A certificate that doesn't cover the site is refused, whatever its file is called.
    await expect(createHttpsChange(server as never, { websiteId: (await site('static.lab.test')).id, method: 'existing', certificatePath: old.cert, redirect: false })).rejects.toThrow(/does not cover static.lab.test/);
    const c = await createHttpsChange(server as never, { websiteId: (await site('app.lab.test')).id, method: 'existing', certificatePath: old.cert, redirect: false });
    expect(c.files).toHaveLength(1); // only the config: nothing is uploaded
    expect(c.certificate).toMatchObject({ current: [], next: { path: old.cert, names: ['api.lab.test', 'app.lab.test', 'www.app.lab.test'], source: 'Already on the server' } });
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    const app = readFileSync(siteFile('app.lab.test.conf'), 'utf8');
    expect(app).toContain(`ssl_certificate ${old.cert};`);
    expect(app).toContain(`ssl_certificate_key ${old.key};`);
    await expect(createHttpsChange(server as never, { websiteId: (await site('static.lab.test')).id, method: 'existing', certificatePath: '/etc/shadow', redirect: false })).rejects.toThrow(/not among the ones found/);
  });

  it('accepts a password-protected .pfx; a wrong password is refused and nothing is kept', async () => {
    await withHttps();
    const bundle = makeCert(['api.lab.test'], 'pa ss;word');
    await expect(createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'pfx', pfx: bundle.pfx!, pfxPassword: 'nope', redirect: true })).rejects.toThrow(/password is wrong/);
    const c = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'pfx', pfx: bundle.pfx!, pfxPassword: 'pa ss;word', redirect: true });
    const raw = JSON.stringify(await mongoose.connection.db!.collection('changes').findOne({ _id: c._id }));
    expect(raw).not.toContain('pa ss;word');
    expect(raw).not.toContain(bundle.privateKey.split('\n')[1]!);
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    expect(readFileSync(certPaths().cert, 'utf8').trim()).toBe(bundle.certificate.trim());
  });

  it('analysis: current certificate with source, the options that work, and why the others do not', async () => {
    const before = await websiteHttps(server as never, (await site('api.lab.test')).id);
    expect(before).toMatchObject({ mode: 'enable', https: false, current: [], options: { letsencrypt: { ok: true }, upload: { ok: true } } });
    expect(before.detected).toContain('1 HTTP server block');
    const old = await withHttps();
    const now = await websiteHttps(server as never, (await site('api.lab.test')).id);
    expect(now).toMatchObject({ mode: 'replace', https: true, httpToHttps: true, affected: { serverBlocks: 1, certificates: 1 }, external: null });
    expect(now.current[0]).toMatchObject({ path: old.cert, source: { kind: 'vnm', label: 'Uploaded with VNM' } });
    expect(now.options.letsencrypt.ok).toBe(true); // an uploaded certificate can be replaced by Let's Encrypt
    expect(now.options.renew).toMatchObject({ ok: false });
    expect(now.options.upload.ok).toBe(true);
    expect(now.detected).toEqual(expect.arrayContaining(['1 HTTPS server block', 'HTTP → HTTPS redirect', 'Existing certificate']));
  });

  it('replacing a certificate another tool manages needs explicit consent', async () => {
    // A certificate issued by acme.sh (path convention), used by api.lab.test.
    const acme = join(fake.root, 'root', '.acme.sh', 'api.lab.test_ecc');
    mkdirSync(acme, { recursive: true });
    const first = makeCert(['api.lab.test']);
    writeFileSync(join(acme, 'fullchain.cer'), first.certificate);
    writeFileSync(join(acme, 'api.lab.test.key'), first.privateKey);
    writeFileSync(API(), readFileSync(API(), 'utf8').replace(/listen 80;\n\s*listen \[::\]:80;/, `listen 443 ssl;\n    ssl_certificate ${acme}/fullchain.cer;\n    ssl_certificate_key ${acme}/api.lab.test.key;`));
    const id = (await site('api.lab.test')).id;
    const h = await websiteHttps(server as never, id);
    expect(h.external).toMatchObject({ label: 'acme.sh' });
    const next = makeCert(['api.lab.test']);
    await expect(createHttpsChange(server as never, { websiteId: id, method: 'custom', ...next, redirect: true })).rejects.toThrow(/managed by acme.sh.*Confirm/);
    const c = await createHttpsChange(server as never, { websiteId: id, method: 'custom', ...next, redirect: true, acknowledgeExternal: true });
    expect(c.request).toMatchObject({ kind: 'replace-certificate' });
  });

  it('rolls back with "NOT activated" when Nginx keeps serving the old certificate', async () => {
    const old = await withHttps();
    const conf = readFileSync(API(), 'utf8');
    const c = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(['api.lab.test']), redirect: true });
    expect(c.certificate).toMatchObject({ current: [{ path: old.cert, source: 'Uploaded with VNM' }], next: { source: 'Uploaded', names: ['api.lab.test'] }, serverBlocks: 1 });
    writeFileSync(state('served-cert'), old.cert); // e.g. another block or a stale worker still presents it
    const d = await apply(c);
    expect(d.status).toBe('rolled-back');
    expect(d.error).toMatch(/^New certificate was NOT activated: Nginx still serves a different certificate for api.lab.test.*previous certificate and configuration have been restored/);
    expect(readFileSync(API(), 'utf8')).toBe(conf);
    expect(existsSync(old.cert)).toBe(true);
    expect((d.steps as { step: string; status: string }[]).find((x) => x.step.includes('certificate Nginx serves'))?.status).toBe('failed');
  });

  it('checks the served certificate after a successful replacement', async () => {
    await withHttps();
    const d = await apply(await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(['api.lab.test']), redirect: true }));
    expect(d.status, d.error ?? '').toBe('applied');
    expect((d.steps as { step: string; status: string; detail: string }[]).find((x) => x.step.includes('certificate Nginx serves'))).toMatchObject({ status: 'ok', detail: 'api.lab.test: new certificate' });
  });

  it("replaces an uploaded certificate with Let's Encrypt: challenge location in the redirect block → certbot → switch → served check", async () => {
    await withHttps();
    const id = (await site('api.lab.test')).id;
    expect((await websiteHttps(server as never, id)).options.letsencrypt.ok).toBe(true);
    const c = await createHttpsChange(server as never, { websiteId: id, method: 'letsencrypt', email: 'ops@example.com', redirect: true });
    expect((c.phases as { title: string }[]).map((p) => p.title)).toEqual(['Challenge location', 'Certificate', 'Replace certificate']);
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    const conf = readFileSync(API(), 'utf8');
    expect(conf).toContain(`ssl_certificate ${config.letsencryptLive}/api.lab.test/fullchain.pem;`);
    expect(conf).toContain('location ^~ /.well-known/acme-challenge/');
    expect((d.steps as { step: string; detail: string }[]).find((x) => x.step.includes('certificate Nginx serves'))?.detail).toBe('api.lab.test: new certificate');
    await discover();
    const again = await websiteHttps(server as never, id);
    expect(again.options.letsencrypt).toMatchObject({ ok: false, reason: expect.stringContaining('Renew now') });
    expect(again.options.renew).toMatchObject({ ok: true, path: `${config.letsencryptLive}/api.lab.test/fullchain.pem` });
    await expect(createHttpsChange(server as never, { websiteId: id, method: 'letsencrypt', redirect: true })).rejects.toThrow(/Renew now/);
  });

  it('Renew now: certbot --force-renewal for the same name, reload, and the renewed certificate is served', async () => {
    const d0 = await apply(await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'letsencrypt', redirect: true }));
    expect(d0.status, d0.error ?? '').toBe('applied');
    await discover();
    const live = `${config.letsencryptLive}/api.lab.test/fullchain.pem`;
    const before = readFileSync(live, 'utf8');
    const conf = readFileSync(API(), 'utf8');
    const c = await createRenewChange(server as never, live);
    expect((c.phases as { title: string }[]).map((p) => p.title)).toEqual(['Certificate', 'Activate']); // challenge location already there
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    expect(readFileSync(state('certbot-args'), 'utf8')).toContain('--cert-name api.lab.test -d api.lab.test --non-interactive --agree-tos --force-renewal');
    expect(readFileSync(live, 'utf8')).not.toBe(before);
    expect(readFileSync(API(), 'utf8')).toBe(conf); // the config keeps pointing at the same live path
    expect((d.steps as { step: string; detail: string }[]).find((x) => x.step.includes('certificate Nginx serves'))?.detail).toBe('api.lab.test: new certificate');
  });

  it('only Let\'s Encrypt certificates can be renewed', async () => {
    const old = await withHttps();
    await expect(createRenewChange(server as never, old.cert)).rejects.toThrow(/Only Let's Encrypt certificates/);
  });

  it("Let's Encrypt pre-checks: a conflicting port-80 block is refused; port 80 unreachable from here is a warning", async () => {
    const id = (await site('api.lab.test')).id;
    reachFail.domains.add('api.lab.test');
    const c = await createHttpsChange(server as never, { websiteId: id, method: 'letsencrypt', redirect: true });
    expect(c.warnings.join(' ')).toContain('Could not reach http://api.lab.test from this computer: the connection timed out');
    reachFail.domains.clear();
    // A second block for the same name in another file: Nginx would pick one of them for port 80.
    writeFileSync(join(confDir(), 'sites-available', 'zz-dup.conf'), 'server {\n    listen 80;\n    server_name api.lab.test;\n    return 404;\n}\n');
    symlinkSync(join(confDir(), 'sites-available', 'zz-dup.conf'), join(confDir(), 'sites-enabled', 'zz-dup.conf'));
    const w = (await discover()).websites.find((x) => x.name === 'api.lab.test')!;
    await expect(createHttpsChange(server as never, { websiteId: w.id, method: 'letsencrypt', redirect: true })).rejects.toThrow(/2 server blocks answer api.lab.test on port 80 .*zz-dup.conf/);
  });

  it('the encrypted key is removed from the change record once written; stale previews expire', async () => {
    const c = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(['api.lab.test']), redirect: true });
    const stored = async (id: unknown) => ((await Change.findById(id))!.files as { encrypted?: boolean; after: string }[]).find((f) => f.encrypted)!;
    expect((await stored(c._id)).after).not.toBe('');
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    expect((await stored(c._id)).after).toBe('');
    expect(statSync(certPaths().key).size).toBeGreaterThan(100); // …after it was written to the server
    // A preview nobody applies: after an hour it is cancelled and its key removed.
    await discover();
    const old = await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...makeCert(['api.lab.test']), redirect: true });
    await Change.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
    expect(await expireStalePreviews()).toBe(1);
    const expired = (await Change.findById(old._id))!;
    expect(expired.status).toBe('cancelled');
    expect((await stored(old._id)).after).toBe('');
  });

  it('an uploaded certificate that is already on the server is reused, not copied', async () => {
    const bundle = makeCert(['api.lab.test', 'app.lab.test', 'www.app.lab.test']);
    mkdirSync(sslDir, { recursive: true });
    const d = await apply(await createHttpsChange(server as never, { websiteId: (await site('api.lab.test')).id, method: 'custom', ...bundle, redirect: true }));
    expect(d.status, d.error ?? '').toBe('applied');
    const first = certPaths();
    await discover();
    // The same certificate uploaded again, for another site.
    const c = await createHttpsChange(server as never, { websiteId: (await site('app.lab.test')).id, method: 'custom', ...bundle, redirect: false });
    expect(c.warnings.join(' ')).toContain(`already on the server at ${first.cert}`);
    expect((c.files as { path: string }[]).every((f) => !f.path.endsWith('.pem'))).toBe(true);
    expect(JSON.stringify(await mongoose.connection.db!.collection('changes').findOne({ _id: c._id }))).not.toContain(bundle.privateKey.split('\n')[1]!);
    const d2 = await apply(c);
    expect(d2.status, d2.error ?? '').toBe('applied');
    expect(readFileSync(siteFile('app.lab.test.conf'), 'utf8')).toContain(`ssl_certificate_key ${first.key};`);
  });

  it('Renew now on a site certbot set up itself (if-redirect on port 80): the redirect block is untouched', async () => {
    // What `certbot --nginx` leaves behind, with a certificate in certbot's live folder.
    const live = join(config.letsencryptLive, 'api.lab.test');
    mkdirSync(live, { recursive: true });
    const le = makeCert(['api.lab.test']);
    writeFileSync(join(live, 'fullchain.pem'), le.certificate);
    writeFileSync(join(live, 'privkey.pem'), le.privateKey);
    const redirectBlock =
      'server {\n    if ($host = api.lab.test) {\n        return 301 https://$host$request_uri;\n    } # managed by Certbot\n\n    listen 80;\n    server_name api.lab.test;\n    return 404; # managed by Certbot\n}\n';
    writeFileSync(
      API(),
      `server {\n    server_name api.lab.test;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n\n    listen 443 ssl; # managed by Certbot\n    ssl_certificate ${live}/fullchain.pem; # managed by Certbot\n    ssl_certificate_key ${live}/privkey.pem; # managed by Certbot\n}\n${redirectBlock}`,
    );
    await discover();
    const c = await createRenewChange(server as never, join(live, 'fullchain.pem'));
    expect((c.phases as { title: string }[]).map((p) => p.title)).toEqual(['Challenge location', 'Certificate', 'Activate']);
    const d = await apply(c);
    expect(d.status, d.error ?? '').toBe('applied');
    const conf = readFileSync(API(), 'utf8');
    expect(conf.endsWith(redirectBlock)).toBe(true); // certbot's block, byte for byte
    expect(conf).toContain('    location ^~ /.well-known/acme-challenge/ {\n        root /var/www/vnm-acme;\n    }\n}\nserver {\n    if ($host');
    expect(readFileSync(state('certbot-args'), 'utf8')).toContain('--force-renewal');
    expect((d.steps as { step: string; detail: string }[]).find((x) => x.step.includes('certificate Nginx serves'))?.detail).toBe('api.lab.test: new certificate');
  });
});
