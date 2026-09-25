/**
 * Read-only features on the TEST-ONLY simulated server, through the HTTP API: environment detection
 * (and write refusal), certificates, and logs (read, search, download, live tail).
 * Needs a local MongoDB (vnm_test_observe); skipped otherwise.
 */
import { execFileSync, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { confDir, createFakeHost, destroyFakeHost, fake } from './fakehost/fakehost.js';

vi.mock('../src/ssh/sessions.js', async () => (await import('./fakehost/fakehost.js')).sessionsMock);

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const { encrypt, setMasterKeyForTests } = await import('../src/crypto.js');
const { Change, Server } = await import('../src/models.js');
const { createChange, runDiscovery } = await import('../src/services.js');
const { loginAs } = await import('./session.js');
let as: Awaited<ReturnType<typeof loginAs>>;

let mongoUp = true;
let http: HttpServer;
let base = '';
let server: InstanceType<typeof Server>;

beforeAll(async () => {
  try {
    await mongoose.connect('mongodb://127.0.0.1:27017/vnm_test_observe', { serverSelectionTimeoutMS: 1500 });
  } catch {
    mongoUp = false;
    return;
  }
  setMasterKeyForTests(randomBytes(32));
  http = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api`;
});
afterAll(async () => {
  if (!mongoUp) return;
  http.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  destroyFakeHost();
});

const logDir = () => join(fake.root, 'logs');
const accessLog = () => join(logDir(), 'secure.access.log');

/** An HTTPS site with a real self-signed certificate and its own logs. */
function addSecureSite(extra = '') {
  const ssl = join(fake.root, 'ssl');
  mkdirSync(ssl, { recursive: true });
  mkdirSync(logDir(), { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${ssl}/secure.key`, '-out', `${ssl}/secure.crt`, '-days', '10', '-subj', '/CN=secure.lab.test', '-addext', 'subjectAltName=DNS:secure.lab.test'], { stdio: 'ignore' });
  writeFileSync(
    join(confDir(), 'sites-available', 'secure.lab.test.conf'),
    `${extra}server {
    listen 443 ssl;
    server_name secure.lab.test www.secure.lab.test;
    ssl_certificate ${ssl}/secure.crt;
    ssl_certificate_key ${ssl}/secure.key;
    access_log ${accessLog()};
    error_log ${join(logDir(), 'secure.error.log')};
    location / { proxy_pass http://127.0.0.1:3000; }
}
`,
  );
  symlinkSync(join(confDir(), 'sites-available', 'secure.lab.test.conf'), join(confDir(), 'sites-enabled', 'secure.lab.test.conf'));
  writeFileSync(
    accessLog(),
    [
      '203.0.113.9 - - [25/Sep/2026:12:31:02 +0000] "GET /api/users HTTP/1.1" 200 512 "-" "curl/8.5"',
      '203.0.113.9 - - [25/Sep/2026:12:31:03 +0000] "POST /login HTTP/1.1" 401 12 "-" "curl/8.5"',
      '198.51.100.1 - - [25/Sep/2026:12:31:04 +0000] "GET /x?q=\\"; rm -rf / HTTP/1.1" 404 0 "-" "evil"',
    ].join('\n') + '\n',
  );
  writeFileSync(join(logDir(), 'secure.error.log'), '2026/09/25 12:31:05 [error] 1#1: *1 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.9, server: secure.lab.test, request: "GET / HTTP/1.1"\n');
}

beforeEach(async (t) => {
  if (!mongoUp) t.skip();
  createFakeHost();
  config.backupRoot = join(fake.root, 'backups');
  await mongoose.connection.dropDatabase();
  server = await Server.create({ name: 'fake', host: '127.0.0.1', username: 'root', authType: 'password', secret: encrypt('x') });
  as = await loginAs('admin');
});

const get = (path: string) => as.fetch(`${base}/servers/${server._id}${path}`);
const q = encodeURIComponent;

describe('certificates', () => {
  it('reads certificate metadata (never the PEM or key) with expiry and coverage', async () => {
    addSecureSite();
    await runDiscovery(server as never);
    const body = await (await get('/certificates')).json();
    const cert = body.certificates.find((c: { path: string }) => c.path.endsWith('secure.crt'));
    expect(cert).toMatchObject({ state: 'ok', subject: 'secure.lab.test', names: ['secure.lab.test'], selfSigned: true, renewal: 'not detected (renew it yourself)' });
    expect(cert.expiry.level).toBe('soon');
    expect(cert.expiry.daysLeft).toBeLessThanOrEqual(10);
    expect(cert.websites[0].uncovered).toEqual(['www.secure.lab.test']);
    const raw = JSON.stringify(await mongoose.connection.db!.collection('snapshots').findOne({}));
    expect(raw).not.toContain('BEGIN CERTIFICATE');
    expect(raw).not.toContain('PRIVATE KEY');
  });

  it('refuses a "certificate" file that contains a private key, and keeps nothing of it', async () => {
    addSecureSite();
    const crt = join(fake.root, 'ssl', 'secure.crt');
    writeFileSync(crt, readFileSync(crt, 'utf8') + readFileSync(join(fake.root, 'ssl', 'secure.key'), 'utf8'));
    await runDiscovery(server as never);
    const cert = (await (await get('/certificates')).json()).certificates[0];
    expect(cert.state).toBe('invalid');
    expect(cert.error).toContain('private key');
    expect(JSON.stringify(await mongoose.connection.db!.collection('snapshots').findOne({}))).not.toContain('PRIVATE KEY');
  });
});

describe('logs', () => {
  it('lists the configured log files with the sites that write them', async () => {
    addSecureSite();
    await runDiscovery(server as never);
    const { sources } = await (await get('/logs')).json();
    const a = sources.find((s: { path: string }) => s.path === accessLog());
    expect(a).toMatchObject({ kind: 'access', format: 'combined', global: false });
    expect(a.size).toBeGreaterThan(100);
    expect(sources.some((s: { kind: string; global: boolean }) => s.kind === 'error' && s.global)).toBe(true);
  });

  it('reads and parses the last lines; search is a plain string, never a command', async () => {
    addSecureSite();
    await runDiscovery(server as never);
    const all = await (await get(`/logs/read?path=${q(accessLog())}&lines=2`)).json();
    expect(all.lines.map((l: { status: number }) => l.status)).toEqual([401, 404]);
    expect(all.lines[0]).toMatchObject({ method: 'POST', path: '/login', ip: '203.0.113.9' });
    const marker = join(fake.root, 'pwned');
    const hit = await (await get(`/logs/read?path=${q(accessLog())}&search=${q(`"; touch ${marker}; echo "`)}`)).json();
    expect(hit.lines).toEqual([]);
    expect(existsSync(marker)).toBe(false);
    const literal = await (await get(`/logs/read?path=${q(accessLog())}&search=${q('"; rm -rf /')}`)).json();
    expect(literal.lines.map((l: { status: number }) => l.status)).toEqual([404]);
    const err = await (await get(`/logs/read?path=${q(join(logDir(), 'secure.error.log'))}`)).json();
    expect(err.lines[0]).toMatchObject({ level: 'error', host: 'secure.lab.test' });
  });

  it('refuses any file that is not a configured log', async () => {
    addSecureSite();
    await runDiscovery(server as never);
    for (const p of ['/etc/shadow', `${accessLog()}/../../ssl/secure.key`, join(fake.root, 'ssl', 'secure.key')]) {
      expect((await get(`/logs/read?path=${q(p)}`)).status).toBe(403);
      expect((await get(`/logs/download?path=${q(p)}`)).status).toBe(403);
    }
  });

  it('downloads the log as a file', async () => {
    addSecureSite();
    await runDiscovery(server as never);
    const r = await get(`/logs/download?path=${q(accessLog())}`);
    expect(r.headers.get('content-disposition')).toContain('secure.access.log');
    expect(await r.text()).toContain('POST /login');
  });

  it('live tail delivers new lines and stops the remote tail when the viewer leaves', async () => {
    addSecureSite();
    await runDiscovery(server as never);
    const ctrl = new AbortController();
    const r = await as.fetch(`${base}/servers/${server._id}/logs/stream?path=${q(accessLog())}`, { signal: ctrl.signal });
    const reader = r.body!.getReader();
    const events: string[] = [];
    const readUntil = async (pred: () => boolean) => {
      const t0 = Date.now();
      while (!pred() && Date.now() - t0 < 5000) {
        const { value } = await reader.read();
        events.push(new TextDecoder().decode(value));
      }
    };
    await readUntil(() => events.join('').includes('"start"'));
    await new Promise((res) => setTimeout(res, 400)); // let tail -F open the file
    appendFileSync(accessLog(), '192.0.2.1 - - [25/Sep/2026:12:40:00 +0000] "GET /live HTTP/1.1" 200 5 "-" "t"\n');
    await readUntil(() => events.join('').includes('/live'));
    expect(events.join('')).toContain('"path":"/live"');
    ctrl.abort();
    await new Promise((res) => setTimeout(res, 800));
    const left = execSync('ps -eo args=').toString().split('\n').filter((l) => l.startsWith('tail ') && l.includes(accessLog()));
    expect(left).toEqual([]);
  });
});

describe('environment (FR-404)', () => {
  it('detects a hosting-panel marker and refuses every change, also at apply time', async () => {
    await runDiscovery(server as never);
    const snapModel = (await (await get('/snapshot')).json()) as { environment: { manager: string }; canWrite: boolean; model: { servers: { domains: string[]; routes: { id: string }[] }[] } };
    expect(snapModel.environment.manager).toBe('native');
    expect(snapModel.canWrite).toBe(true);
    const routeId = snapModel.model.servers.find((s) => s.domains.includes('api.lab.test'))!.routes[0]!.id;
    const previewed = await createChange(server as never, { kind: 'set-proxy-target', routeId, target: { scheme: 'http', host: '127.0.0.1', port: 4000 } });

    addSecureSite('# This file was generated by cPanel. DO NOT EDIT: changes will be overwritten.\n');
    await runDiscovery(server as never);
    const snap = await (await get('/snapshot')).json();
    expect(snap.environment).toMatchObject({ manager: 'panel', name: 'cPanel', canModify: false });
    expect(snap.canWrite).toBe(false);
    await expect(createChange(server as never, { kind: 'set-proxy-target', routeId, target: { scheme: 'http', host: '127.0.0.1', port: 4001 } })).rejects.toThrow(/managed by cPanel/);
    const apply = await as.fetch(`${base}/changes/${previewed._id}/apply`, { method: 'POST', headers: { 'x-vnm-request': '1', 'content-type': 'application/json' }, body: '{}' });
    expect(apply.status).toBe(409);
    expect((await Change.findById(previewed._id))!.status).toBe('previewed');
  });
});
