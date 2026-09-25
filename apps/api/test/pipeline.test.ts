/**
 * End-to-end pipeline test without SSH or Docker: VNM's real scripts run in a local shell against a
 * temp directory that looks like /etc/nginx, with fake `nginx`, `ps` and `curl` on PATH.
 * Needs a local MongoDB (uses the `vnm_test` database); skipped if none is running.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { encrypt, setMasterKeyForTests } from '../src/crypto.js';
import { Change, Server, type ServerDoc } from '../src/models.js';
import { runChange } from '../src/pipeline.js';
import { createChange, createRestore, runDiscovery } from '../src/services.js';
import type { ExecResult, RawExec } from '../src/ssh/remote.js';
import { Remote } from '../src/ssh/remote.js';
import { setSessionFactoryForTests } from '../src/ssh/sessions.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const fakeBin = fileURLToPath(new URL('./fakehost/', import.meta.url));

let root: string;
const C = () => join(root, 'etc/nginx');
const state = (f: string) => join(root, 'state', f);

const localExec: RawExec = (command, stdin, timeoutMs) =>
  new Promise<ExecResult>((resolve, reject) => {
    const p = spawn('sh', ['-c', command], { env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, VNM_FAKE_ROOT: root } });
    const out: Buffer[] = [];
    let err = '';
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err });
    });
    p.stdin.end(stdin ?? undefined);
  });

function buildFakeServerTree() {
  root = mkdtempSync(join(tmpdir(), 'vnmtest'));
  mkdirSync(join(root, 'state'));
  writeFileSync(state('gen'), '0');
  mkdirSync(join(C(), 'sites-enabled'), { recursive: true });
  cpSync(join(repo, 'lab/nginx/sites-available'), join(C(), 'sites-available'), { recursive: true });
  cpSync(join(repo, 'lab/nginx/snippets'), join(C(), 'snippets'), { recursive: true });
  const main = readFileSync(join(repo, 'packages/nginx/test/fixtures/nginx.conf'), 'utf8')
    .replaceAll('/etc/nginx/', `${C()}/`)
    .replace(/^\s*include .*modules-enabled.*\n/m, '')
    .replace(/^\s*include .*mime\.types;\n/m, '');
  writeFileSync(join(C(), 'nginx.conf'), main);
  for (const s of ['api.lab.test.conf', 'app.lab.test.conf', 'static.lab.test.conf', 'redirect.lab.test.conf']) {
    symlinkSync(`../sites-available/${s}`, join(C(), 'sites-enabled', s));
  }
  config.backupRoot = join(root, 'backups');
}

let mongoUp = true;
let server: ServerDoc;

beforeAll(async () => {
  try {
    await mongoose.connect('mongodb://127.0.0.1:27017/vnm_test', { serverSelectionTimeoutMS: 1500 });
  } catch {
    mongoUp = false;
  }
  setMasterKeyForTests(randomBytes(32));
  setSessionFactoryForTests(async () => ({
    conn: { exec: localExec, hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:test' }, close() {}, onClose() {} },
    remote: new Remote(localExec, 'root'),
    privilege: 'root',
    privilegeDetail: 'fake host',
  }));
});

afterAll(async () => {
  if (mongoUp) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

beforeEach(async (t) => {
  if (!mongoUp) t.skip();
  if (root) rmSync(root, { recursive: true, force: true });
  buildFakeServerTree();
  await mongoose.connection.dropDatabase();
  server = (await Server.create({ name: 'fake', host: '127.0.0.1', username: 'root', authType: 'password', secret: encrypt('x') })) as ServerDoc;
});

const API = () => join(C(), 'sites-available/api.lab.test.conf');
const reloads = () => (existsSync(state('reloads')) ? readFileSync(state('reloads'), 'utf8').split('\n').filter(Boolean).length : 0);

async function proxyChange(port: number) {
  const snap = await runDiscovery(server);
  const model = snap.model as { servers: { domains: string[]; routes: { id: string }[] }[] };
  const api = model.servers.find((s) => s.domains.includes('api.lab.test'))!;
  return createChange(server, { kind: 'set-proxy-target', routeId: api.routes[0]!.id, target: { scheme: 'http', host: '127.0.0.1', port } });
}

async function apply(id: unknown) {
  await runChange(String(id));
  return (await Change.findById(id))!;
}

describe('change pipeline on a fake host', () => {
  it('discovers websites through the real scripts', async () => {
    const snap = await runDiscovery(server);
    const model = snap.model as { websites: { name: string; enabled: boolean }[] };
    expect(model.websites.map((w) => w.name).sort()).toEqual(['api.lab.test', 'app.lab.test', 'old.lab.test', 'redirect.lab.test', 'static.lab.test']);
    expect(snap.nginx).toMatchObject({ installed: true, running: true, version: '1.24.0', masterPid: 100 });
  });

  it('applies a proxy target change: one line changed, backup taken, reload verified', async () => {
    const before = readFileSync(API(), 'utf8');
    const change = await proxyChange(4000);
    const done = await apply(change._id);
    expect(done.status, done.error ?? '').toBe('applied');

    const after = readFileSync(API(), 'utf8');
    expect(after).toBe(before.replace('proxy_pass http://127.0.0.1:3000;', 'proxy_pass http://127.0.0.1:4000;'));
    expect(lstatSync(join(C(), 'sites-enabled/api.lab.test.conf')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(done.backupDir!, 'files', API()), 'utf8')).toBe(before);
    expect(reloads()).toBe(1);
    expect(done.steps.map((s) => `${s.step}:${s.status}`)).toContain('Reload Nginx:ok');
  });

  it('never reloads when nginx -t fails, and restores the file byte-for-byte (NFR-301)', async () => {
    const before = readFileSync(API(), 'utf8');
    const change = await proxyChange(4000);
    writeFileSync(state('fail-test'), '127.0.0.1:4000');
    const done = await apply(change._id);
    expect(done.status).toBe('rolled-back');
    expect(done.error).toContain('nginx -t failed');
    expect(readFileSync(API(), 'utf8')).toBe(before);
    expect(reloads()).toBe(0);
  });

  it('rolls back and reloads again when a previously healthy site stops responding', async () => {
    const before = readFileSync(API(), 'utf8');
    const change = await proxyChange(4000);
    writeFileSync(state('break-on-reload'), '');
    const done = await apply(change._id);
    expect(done.status).toBe('rolled-back');
    expect(readFileSync(API(), 'utf8')).toBe(before);
    expect(reloads()).toBe(2);
    expect(done.steps.find((s) => s.step === 'Re-check restored configuration')?.status).toBe('ok');
  });

  it('refuses to apply when the file changed after the preview (drift)', async () => {
    const change = await proxyChange(4000);
    writeFileSync(API(), readFileSync(API(), 'utf8') + '# edited by hand\n');
    const done = await apply(change._id);
    expect(done.status).toBe('failed');
    expect(done.error).toContain('changed since the preview');
    expect(readFileSync(API(), 'utf8')).toContain('127.0.0.1:3000');
    expect(reloads()).toBe(0);
  });

  it('creates a reverse-proxy site with a sites-enabled link, and restore removes both', async () => {
    await runDiscovery(server);
    const change = await createChange(server, { kind: 'create-reverse-proxy', domain: 'new.lab.test', target: { scheme: 'http', host: '127.0.0.1', port: 3000 } });
    const done = await apply(change._id);
    expect(done.status, done.error ?? '').toBe('applied');
    const file = join(C(), 'sites-available/new.lab.test.conf');
    const link = join(C(), 'sites-enabled/new.lab.test.conf');
    expect(readFileSync(file, 'utf8')).toContain('server_name new.lab.test;');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);

    await runDiscovery(server);
    const restore = await createRestore(server, String(done._id));
    const undone = await apply(restore._id);
    expect(undone.status, undone.error ?? '').toBe('applied');
    expect(existsSync(file)).toBe(false);
    expect(existsSync(link)).toBe(false);
  });
});
