import { createHash } from 'node:crypto';
import { analyze, dirname, join, logFormats, logSources, type Analysis, type ConfigFileInput, type LogSource } from '@vnm/nginx';
import { config } from './config.js';
import { certificateInfo, type CertificateInfo } from './certs.js';
import { classifyEnvironment, parseMarkers, type EnvironmentInfo } from './environment.js';
import type { Remote } from './ssh/remote.js';

export interface RemoteFile {
  path: string;
  realPath: string;
  /** File content; null when missing or not a readable regular file. */
  bytes: Buffer | null;
  /** Something (file, directory, link…) exists at the path. */
  exists: boolean;
}

export interface SnapshotFile {
  path: string;
  realPath: string;
  sha256: string;
  utf8: boolean;
  text: string;
  loaded: boolean;
  error?: string;
}

export interface NginxInfo {
  installed: boolean;
  running: boolean;
  binary?: string;
  version?: string;
  confPath?: string;
  masterPid?: number;
  workerPids?: number[];
  pidFile?: string;
  serviceManager?: 'systemd' | 'direct';
  errorLog?: string;
  testOutput?: string;
  /** --prefix from nginx -V (base for relative log paths). */
  prefix?: string;
}

export interface Listener {
  address: string;
  port: number;
  process?: string;
}

export interface DiscoveryResult {
  system: Record<string, string>;
  nginx: NginxInfo;
  listeners: Listener[];
  files: SnapshotFile[];
  analysis?: Analysis;
  problems: string[];
  environment: EnvironmentInfo;
  certificates: CertificateInfo[];
  logs: LogSource[];
  logFormats: Record<string, string>;
}

/** Reads each `ssl_certificate` file (never key files) and turns it into metadata (FR-408/409). */
async function collectCertificates(remote: Remote, analysis: Analysis, sudo: boolean, confDir: string): Promise<CertificateInfo[]> {
  const byPath = new Map<string, { id: string; name: string; domains: string[] }[]>();
  for (const w of analysis.model.websites.filter((x) => x.enabled)) {
    for (const s of analysis.model.servers.filter((x) => w.serverIds.includes(x.id) && x.ssl.certificate)) {
      const p = s.ssl.certificate!.startsWith('/') ? s.ssl.certificate! : join(confDir, s.ssl.certificate!);
      if (p.includes('$')) continue; // variable paths (e.g. $ssl_server_name) can't be read ahead of time
      const list = byPath.get(p) ?? [];
      if (!list.some((x) => x.id === w.id)) list.push({ id: w.id, name: w.name, domains: w.domains });
      byPath.set(p, list);
    }
  }
  if (!byPath.size) return [];
  const read = await readRemoteFiles(remote, [...byPath.keys()], sudo);
  const infos = read.map((f) => certificateInfo(f.path, f.bytes ? f.bytes.toString('utf8') : null, byPath.get(f.path) ?? [], config.letsencryptLive));
  const names = [...new Set(infos.map((i) => i.letsEncryptName).filter((n): n is string => !!n))];
  const markers = parseMarkers((await remote.script('certRenewal', names, { sudo })).stdout.toString());
  const timer = markers.some((m) => (m.key === 'timer' || m.key === 'snaptimer') && m.value === 'enabled');
  const cron = markers.some((m) => m.key === 'cron');
  const acme = markers.some((m) => m.key === 'acmesh');
  const configured = new Set(markers.filter((m) => m.key === 'renewal').map((m) => m.value));
  // systemd prints e.g. "Fri 2026-09-26 03:12:00 UTC" (empty or "n/a" when the timer is inactive).
  const nextRaw = markers.find((m) => (m.key === 'next' || m.key === 'snapnext') && m.value && m.value !== 'n/a')?.value;
  const next = nextRaw ? new Date(nextRaw.replace(/^\w{3} /, '')) : null;
  for (const i of infos) {
    if (i.letsEncryptName) {
      i.renewal = !configured.has(i.letsEncryptName)
        ? 'not configured (no certbot renewal file)'
        : timer
          ? 'certbot (systemd timer)'
          : cron
            ? 'certbot (cron)'
            : 'certbot renewal file exists, but no timer or cron was found';
      if (timer && next && !Number.isNaN(next.getTime())) i.nextRenewalCheck = next.toISOString();
    } else i.renewal = acme ? 'acme.sh (cron) — may apply' : 'not detected (renew it yourself)';
  }
  return infos;
}

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** Reads files byte-exact (base64 over SSH), with their resolved symlink targets. */
export async function readRemoteFiles(remote: Remote, paths: string[], sudo: boolean): Promise<RemoteFile[]> {
  if (paths.length === 0) return [];
  const r = await remote.script('readFiles', paths, { sudo, timeoutMs: 30_000 });
  const parts = r.stdout.toString('utf8').split('\0');
  const out: RemoteFile[] = [];
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const c = parts[i + 2]!;
    const bytes = c.startsWith('!') ? null : Buffer.from(c, 'base64');
    out.push({ path: parts[i]!, realPath: parts[i + 1]!, bytes, exists: c !== '!missing' });
  }
  // A failed or partial read must never look like "file missing" (drift check relies on this).
  if (r.code !== 0 || out.length !== paths.length) throw new Error(`Reading files on the server failed: ${r.stderr.trim() || 'incomplete output'}`);
  return out;
}

/** Lines "# configuration file <path>:" in `nginx -T` output give the list of loaded files (FR-402). */
export function loadedFilesFromDump(dump: string): string[] {
  const paths: string[] = [];
  for (const m of dump.matchAll(/^# configuration file (.+):$/gm)) if (!paths.includes(m[1]!)) paths.push(m[1]!);
  return paths;
}

export function parseProcesses(ps: string, preferredMaster?: number): { masterPid?: number; workerPids: number[] } {
  let masterPid: number | undefined;
  const workers: { pid: number; ppid: number }[] = [];
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [pid, ppid, args] = [Number(m[1]), Number(m[2]), m[3]!];
    // Several masters can be visible (e.g. nginx in Docker containers): prefer the one in our pid file.
    if (/^nginx: master process/.test(args) && (masterPid === undefined || pid === preferredMaster)) masterPid = pid;
    else if (/^nginx: worker process/.test(args)) workers.push({ pid, ppid });
  }
  return { ...(masterPid ? { masterPid } : {}), workerPids: workers.filter((w) => w.ppid === masterPid).map((w) => w.pid) };
}

export function parseListeners(ss: string): Listener[] {
  const out: Listener[] = [];
  for (const line of ss.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const local = cols[3]!;
    const i = local.lastIndexOf(':');
    const port = Number(local.slice(i + 1));
    if (!Number.isInteger(port)) continue;
    const proc = /users:\(\("([^"]+)"/.exec(line)?.[1];
    out.push({ address: local.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, ''), port, ...(proc ? { process: proc } : {}) });
  }
  return out;
}

export async function processInfo(remote: Remote, pidFile = '/run/nginx.pid') {
  const pid = Number((await remote.script('readPid', [pidFile])).stdout.toString().trim()) || undefined;
  const ps = await remote.run(['ps', '-eo', 'pid=,ppid=,args=']);
  return parseProcesses(ps.stdout.toString(), pid);
}

export async function discover(remote: Remote): Promise<DiscoveryResult> {
  const problems: string[] = [];
  const sudo = remote.canWrite;

  const sys = (await remote.script('systemInfo')).stdout.toString().split('\n');
  const system = {
    hostname: sys[0] ?? '',
    kernel: sys[1] ?? '',
    os: sys[2] ?? '',
    cpus: sys[3] ?? '',
    uptimeSeconds: sys[4] ?? '',
    memoryKb: sys[5] ?? '',
    /** The server's own IP addresses (`hostname -I`), used to check where domains point. */
    addresses: (sys[6] ?? '').trim(),
  };

  const listenersRes = await remote.run(['ss', sudo ? '-tlnpH' : '-tlnH'], { sudo });
  const listeners = parseListeners(listenersRes.stdout.toString());

  const bin = await remote.script('findNginx');
  if (bin.code !== 0) {
    const env = classifyEnvironment({ markers: parseMarkers((await remote.script('environment', [''], { sudo })).stdout.toString()), listeners, nginxInstalled: false });
    return { system, nginx: { installed: false, running: false }, listeners, files: [], problems: ['Nginx is not installed on the host.'], environment: env, certificates: [], logs: [], logFormats: {} };
  }
  const binary = bin.stdout.toString().trim().split('\n')[0]!;

  const v = await remote.run([binary, '-V']);
  const vOut = v.stderr + v.stdout.toString();
  const version = /nginx version: \S+?\/([\d.]+)/.exec(vOut)?.[1];
  const confPath = /--conf-path=(\S+)/.exec(vOut)?.[1] ?? '/etc/nginx/nginx.conf';
  const prefix = /--prefix=(\S+)/.exec(vOut)?.[1] ?? '/usr/share/nginx';
  const proc = await processInfo(remote);
  const serviceManager = (await remote.script('serviceManager')).stdout.toString().trim() === 'systemd' ? 'systemd' : 'direct';

  const nginx: NginxInfo = {
    installed: true,
    running: !!proc.masterPid,
    binary,
    ...(version ? { version } : {}),
    confPath,
    ...(proc.masterPid ? { masterPid: proc.masterPid } : {}),
    workerPids: proc.workerPids,
    serviceManager,
  };

  // Effective configuration: `nginx -T` for the list of files, then the files' own bytes.
  const dump = await remote.run([binary, '-T'], { sudo, timeoutMs: 30_000 });
  nginx.testOutput = dump.stderr.trim();
  let loadedPaths = loadedFilesFromDump(dump.stdout.toString('utf8'));
  if (dump.code !== 0) problems.push(`nginx -T failed: ${dump.stderr.trim().split('\n').slice(-2).join(' ')}`);
  if (loadedPaths.length === 0) {
    if (!sudo) problems.push('Reading the full configuration needs root. Connect as a sudo user to see everything.');
    loadedPaths = [confPath];
  }

  const loaded = await readRemoteFiles(remote, loadedPaths, sudo);

  // Candidate disabled sites: everything in sites-available/ next to a sites-enabled/ directory.
  const dirs = new Set<string>();
  for (const f of loaded) {
    const d = dirname(f.path);
    if (d.endsWith('/sites-enabled')) dirs.add(join(dirname(d), 'sites-available'));
  }
  const listed = (await remote.script('listDirs', [...dirs], { sudo })).stdout.toString('utf8').split('\0').filter(Boolean);
  // Link targets are read too (as their own entries), so disabling a site can be previewed: once its
  // sites-enabled link is gone, the file in sites-available is what remains.
  const seen = new Set(loaded.map((f) => f.path));
  const extra = await readRemoteFiles(remote, listed.filter((p) => !seen.has(p)), sudo);

  const files: SnapshotFile[] = [];
  const inputs: ConfigFileInput[] = [];
  for (const [f, isLoaded] of [...loaded.map((f) => [f, true] as const), ...extra.map((f) => [f, false] as const)]) {
    if (!f.bytes) {
      files.push({ path: f.path, realPath: f.realPath, sha256: '', utf8: false, text: '', loaded: isLoaded, error: 'not readable' });
      problems.push(`Could not read ${f.path}${sudo ? '' : ' (needs root)'}.`);
      continue;
    }
    const text = f.bytes.toString('utf8');
    const utf8 = Buffer.from(text, 'utf8').equals(f.bytes);
    files.push({ path: f.path, realPath: f.realPath, sha256: sha256(f.bytes), utf8, text, loaded: isLoaded });
    inputs.push({ path: f.path, realPath: f.realPath, text, utf8 });
  }

  let analysis = analyze({ mainPath: confPath, files: inputs });
  // Keep only files our own include resolution reaches (or disabled-site candidates): a comment line that
  // imitates an `nginx -T` file marker must not make VNM store or show an arbitrary file.
  const reachable = (f: { path: string }) =>
    analysis.config.loaded.has(f.path) || [...dirs].some((d) => dirname(f.path) === d);
  if (files.some((f) => !reachable(f))) {
    for (const f of files.filter((f) => !reachable(f))) problems.push(`Ignored ${f.path}: listed by nginx -T but not reached through include directives.`);
    files.splice(0, files.length, ...files.filter(reachable));
    analysis = analyze({ mainPath: confPath, files: inputs.filter(reachable) });
  }
  const mainErrorLog = analysis.config.tree.find((n) => n.d.name === 'error_log')?.d.args[0];
  nginx.errorLog = mainErrorLog && mainErrorLog.startsWith('/') ? mainErrorLog : '/var/log/nginx/error.log';
  const pidDirective = analysis.config.tree.find((n) => n.d.name === 'pid')?.d.args[0];
  nginx.pidFile = pidDirective?.startsWith('/') ? pidDirective : '/run/nginx.pid';
  const proc2 = await processInfo(remote, nginx.pidFile);
  if (proc2.masterPid) {
    nginx.masterPid = proc2.masterPid;
    nginx.workerPids = proc2.workerPids;
  }

  // Proxy targets on this machine that nothing listens on (FR-407).
  const local = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  for (const s of analysis.model.servers.filter((s) => s.enabled)) {
    for (const r of s.routes) {
      const t = r.target;
      if (!t || t.upstream || t.hasVariables || t.port === null || !local.has(t.host)) continue;
      const up = listeners.some((l) => l.port === t.port && ['127.0.0.1', '0.0.0.0', '*', '::', '::1'].includes(l.address));
      if (!up) {
        analysis.model.issues.push({
          severity: 'warning',
          message: `${s.domains[0] ?? '(default)'} ${r.path} → ${t.host}:${t.port}: nothing is listening on port ${t.port}`,
          source: r.source,
        });
      }
    }
  }

  nginx.prefix = prefix;
  const environment = classifyEnvironment({
    markers: parseMarkers((await remote.script('environment', [String(nginx.masterPid ?? '')], { sudo })).stdout.toString()),
    analysis,
    listeners,
    nginxInstalled: true,
  });
  const certificates = await collectCertificates(remote, analysis, sudo, dirname(confPath));
  const logs = logSources(analysis, prefix);
  return { system, nginx, listeners, files, analysis, problems, environment, certificates, logs, logFormats: logFormats(analysis) };
}

/** Rebuilds the parser analysis from a stored snapshot's files. */
export function analysisFromSnapshot(snapshot: { nginx?: NginxInfo | null; files: SnapshotFile[] }): Analysis {
  return analyze({
    mainPath: snapshot.nginx?.confPath ?? '/etc/nginx/nginx.conf',
    files: snapshot.files.filter((f) => !f.error).map((f) => ({ path: f.path, realPath: f.realPath, text: f.text, utf8: f.utf8 })),
  });
}
