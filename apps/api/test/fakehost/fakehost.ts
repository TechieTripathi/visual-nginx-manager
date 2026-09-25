/**
 * A simulated server: VNM's real shell scripts run locally against a temp directory laid out like
 * /etc/nginx, with fake `nginx`, `ps` and `curl` on PATH. Used by tests and by `npm run demo`.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExecResult, RawExec } from '../../src/ssh/remote.js';
import { Remote } from '../../src/ssh/remote.js';
import type { Session } from '../../src/ssh/sessions.js';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const fakeBin = fileURLToPath(new URL('./', import.meta.url));

export interface FakeHost {
  root: string;
  confDir: string;
  state: (f: string) => string;
  exec: RawExec;
  session: () => Promise<Session>;
}

export function createFakeHost(): FakeHost {
  const root = mkdtempSync(join(tmpdir(), 'vnmtest'));
  const C = join(root, 'etc/nginx');
  mkdirSync(join(root, 'state'));
  writeFileSync(join(root, 'state/gen'), '0');
  mkdirSync(join(C, 'sites-enabled'), { recursive: true });
  cpSync(join(repo, 'lab/nginx/sites-available'), join(C, 'sites-available'), { recursive: true });
  cpSync(join(repo, 'lab/nginx/snippets'), join(C, 'snippets'), { recursive: true });
  const main = readFileSync(join(repo, 'packages/nginx/test/fixtures/nginx.conf'), 'utf8')
    .replaceAll('/etc/nginx/', `${C}/`)
    .replace(/^\s*include .*modules-enabled.*\n/m, '')
    .replace(/^\s*include .*mime\.types;\n/m, '');
  writeFileSync(join(C, 'nginx.conf'), main);
  for (const s of ['api.lab.test.conf', 'app.lab.test.conf', 'static.lab.test.conf', 'redirect.lab.test.conf']) {
    symlinkSync(`../sites-available/${s}`, join(C, 'sites-enabled', s));
  }

  const exec: RawExec = (command, stdin, timeoutMs) =>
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

  return {
    root,
    confDir: C,
    state: (f) => join(root, 'state', f),
    exec,
    session: async () => ({
      conn: { exec, hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:demo-fake-host' }, close() {}, onClose() {} },
      remote: new Remote(exec, 'root'),
      privilege: 'root',
      privilegeDetail: 'simulated server (demo)',
    }),
  };
}
