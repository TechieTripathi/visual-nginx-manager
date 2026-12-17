/**
 * TEST-ONLY simulated server. VNM's real shell scripts run in a local shell against a temp directory
 * that looks like /etc/nginx, with fake `nginx`, `systemctl`, `ps`, `ss`, `curl`, `openssl`, `certbot` and `mkdir` on PATH.
 * A real Nginx on the machine running the tests is never touched (see `isolate`).
 * Tests replace SSH sessions with `vi.mock('../src/ssh/sessions.js', …sessionsMock)`; the app itself
 * has no way to use this.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExecResult, RawExec, RawStream } from '../../src/ssh/remote.js';
import { Remote } from '../../src/ssh/remote.js';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const bin = fileURLToPath(new URL('./', import.meta.url));
const fixtures = join(repo, 'packages/nginx/test/fixtures');

export const ENABLED = ['api.lab.test.conf', 'app.lab.test.conf', 'static.lab.test.conf', 'redirect.lab.test.conf'];

/** Mutable, so the session mock (created at import time) always sees the current test's host. */
export const fake = { root: '' };

export const confDir = () => join(fake.root, 'etc/nginx');
export const state = (f: string) => join(fake.root, 'state', f);
export const siteFile = (name: string) => join(confDir(), 'sites-available', name);
export const reloads = () => (existsSync(state('reloads')) ? readFileSync(state('reloads'), 'utf8').split('\n').filter(Boolean) : []);

/** Fresh simulated server. `mainExtra` is inserted at the top of http {}. */
export function createFakeHost(opts: { mainExtra?: string; sites?: Record<string, string> } = {}): string {
  if (fake.root) rmSync(fake.root, { recursive: true, force: true });
  fake.root = mkdtempSync(join(tmpdir(), 'vnmfake'));
  mkdirSync(join(fake.root, 'state'));
  writeFileSync(state('gen'), '0');
  const C = confDir();
  mkdirSync(join(C, 'sites-enabled'), { recursive: true });
  cpSync(join(fixtures, 'sites-available'), join(C, 'sites-available'), { recursive: true });
  cpSync(join(fixtures, 'snippets'), join(C, 'snippets'), { recursive: true });
  for (const [name, text] of Object.entries(opts.sites ?? {})) writeFileSync(join(C, 'sites-available', name), text);
  let main = readFileSync(join(fixtures, 'nginx.conf'), 'utf8')
    .replaceAll('/etc/nginx/', `${C}/`)
    .replace(/^\s*include .*modules-enabled.*\n/m, '')
    .replace(/^\s*include .*mime\.types;\n/m, '');
  if (opts.mainExtra) main = main.replace('http {\n', `http {\n${opts.mainExtra}\n`);
  writeFileSync(join(C, 'nginx.conf'), main);
  for (const s of [...ENABLED, ...Object.keys(opts.sites ?? {})]) symlinkSync(join(C, 'sites-available', s), join(C, 'sites-enabled', s));
  process.env.VNM_LETSENCRYPT_LIVE = join(fake.root, 'le-live');
  return fake.root;
}

export function destroyFakeHost(): void {
  if (fake.root) rmSync(fake.root, { recursive: true, force: true });
  fake.root = '';
}

/**
 * VNM looks for Nginx in fixed places before PATH, so on a machine with Nginx installed the tests would
 * run, reload and stop the real one. Hide those paths, and refuse any other command that names one.
 * Also hide what environment detection reads from the machine itself (containers, Docker, hosting panels):
 * inside a dev container, VNM would rightly call the fake server read-only.
 */
const REAL_NGINX = /\/usr\/(?:local\/)?(?:nginx\/)?s?bin\/nginx\b/;
function isolate(command: string): string {
  const safe = command.replace(new RegExp(`for p in (?:${REAL_NGINX.source}\\s*)+;`), 'for p in /nonexistent/nginx;');
  if (REAL_NGINX.test(safe)) throw new Error(`Test command would use the real Nginx: ${safe}`);
  return safe
    .replaceAll('/.dockerenv', '/nonexistent/dockerenv')
    .replaceAll('/proc/$pid/cgroup', '/nonexistent/cgroup')
    .replaceAll('command -v docker', 'command -v vnm-no-docker')
    .replace(/for d in \/usr\/local\/cpanel [^;]*;/, 'for d in /nonexistent/panel;');
}

export const exec: RawExec = (command, stdin, timeoutMs) =>
  new Promise<ExecResult>((resolve, reject) => {
    const p = spawn('sh', ['-c', isolate(command)], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VNM_FAKE_ROOT: fake.root } });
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

/** Long-running command: stdin stays open until close(), like the real SSH channel. */
export const stream: RawStream = (command, stdinPrefix, onData, onExit) => {
  const p = spawn('sh', ['-c', isolate(command)], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VNM_FAKE_ROOT: fake.root } });
  p.stdout.on('data', onData);
  p.on('close', (code) => onExit(code));
  if (stdinPrefix) p.stdin.write(stdinPrefix);
  return { close: () => p.stdin.end() };
};

const session = {
  conn: { exec, stream, hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:fake' }, close() {}, onClose() {} },
  remote: new Remote(exec, 'root', undefined, 20_000, stream),
  privilege: 'root' as const,
  privilegeDetail: 'test-only simulated server',
};

/** Drop-in replacement for ../../src/ssh/sessions.js in tests. */
export const sessionsMock = {
  getSession: async () => session,
  closeSession() {},
  forgetServer() {},
  hasSudoPassword: () => false,
  setSudoPassword: async () => true,
  targetFor: () => ({}),
};
