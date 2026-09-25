import { X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { analyze, applyFileChanges, factsDiff, sameDiff, semanticDiff, type ConfigFileInput, type DiffEntry, type FactChange, type FileChange, type NginxModel } from '@vnm/nginx';
import { decrypt } from './crypto.js';
import { config } from './config.js';
import { processInfo, readRemoteFiles, sha256, type NginxInfo, type SnapshotFile } from './discovery.js';
import { log } from './log.js';
import { Change, Lock, Server, Snapshot, type ServerDoc } from './models.js';
import type { Remote } from './ssh/remote.js';
import { getSession } from './ssh/sessions.js';

/** A file operation of a change. `before: null` creates a file; `delete` removes one. */
/** A file operation of a change: create (before null), modify, delete, or link-only enable/disable. */
export type PlannedFile = FileChange;

type StepStatus = 'running' | 'ok' | 'warning' | 'failed' | 'skipped';

export const changeEvents = new EventEmitter();
changeEvents.setMaxListeners(100);

class StepFailed extends Error {}

const UPLOAD_PATH = /^\/tmp\/vnm\.[A-Za-z0-9]{8}\/content$/;

interface Ctx {
  changeId: string;
  serverId: string;
  server: ServerDoc;
  remote: Remote;
  nginx: NginxInfo;
  files: PlannedFile[];
  backupDir: string;
  /** Model of the configuration after the change (set once the written files are verified). */
  afterModel?: NginxModel;
  /** Model from the discovery the change was previewed against. */
  beforeModel?: NginxModel;
  /** Outcome of any rollback: "ok" only when restore, nginx -t and (if needed) reload all succeeded. */
  rollback: 'none' | 'ok' | 'failed';
  /** Step-name prefix for multi-phase changes, e.g. "3/3 Enable HTTPS: ". */
  prefix: string;
  /** File phases already applied and verified (for "partially applied"). */
  appliedPhases?: number;
  /** Websites (ids) the impact analysis says this change affects. */
  impactSites?: string[];
  /** SHA-256 fingerprint of the certificate certbot just issued (for the served-certificate check). */
  issuedFingerprint?: string;
}

async function step(changeId: string, name: string, status: StepStatus, detail = '') {
  const entry = { step: name, status, detail, at: new Date() };
  if (status === 'running') await Change.updateOne({ _id: changeId }, { $push: { steps: entry } });
  else {
    const r = await Change.updateOne({ _id: changeId, steps: { $elemMatch: { step: name, status: 'running' } } }, { $set: { 'steps.$[last].status': status, 'steps.$[last].detail': detail } }, {
      arrayFilters: [{ 'last.step': name, 'last.status': 'running' }],
    });
    if (r.matchedCount === 0) await Change.updateOne({ _id: changeId }, { $push: { steps: entry } });
  }
  // A running pipeline keeps its server lock alive (FR-1101).
  await Lock.updateOne({ changeId }, { expiresAt: new Date(Date.now() + config.lockTtlMs) });
  changeEvents.emit(changeId, { type: 'step', ...entry });
}

/** Runs `fn` as a named step, recording running → ok/warning/failed. */
async function run<T>(ctx: Ctx, stepName: string, fn: () => Promise<{ value?: T; detail?: string; warning?: boolean }>): Promise<T> {
  const name = ctx.prefix + stepName;
  await step(ctx.changeId, name, 'running');
  try {
    const r = await fn();
    await step(ctx.changeId, name, r.warning ? 'warning' : 'ok', r.detail ?? '');
    return r.value as T;
  } catch (e) {
    await step(ctx.changeId, name, 'failed', (e as Error).message);
    throw e;
  }
}

async function acquireLock(serverId: string, changeId: string): Promise<void> {
  const now = new Date();
  await Lock.deleteMany({ serverId, expiresAt: { $lt: now } });
  try {
    await Lock.create({ serverId, changeId, expiresAt: new Date(now.getTime() + config.lockTtlMs) });
  } catch {
    throw new StepFailed('Another change is in progress on this server. Try again when it finishes.');
  }
}

const releaseLock = (serverId: string, changeId: string) => Lock.deleteOne({ serverId, changeId });

export type FinalStatus = 'applied' | 'applied-with-warnings' | 'partially-applied' | 'failed' | 'rolled-back' | 'rollback-failed';

/**
 * The whole FR-11xx pipeline for one previewed change. Never throws; the outcome is stored on the change.
 * Returns false if the change was not in "previewed" state (e.g. a second click on Apply).
 */
export async function runChange(changeId: string): Promise<boolean> {
  // Atomic claim: only one caller can move a change from previewed to running.
  const change = await Change.findOneAndUpdate({ _id: changeId, status: 'previewed' }, { status: 'running' }, { returnDocument: 'after' });
  if (!change) return false;

  let status: FinalStatus = 'failed';
  let error = '';
  let locked = false;
  let ctx: Ctx | null = null;
  const serverId = String(change.serverId);

  try {
    const server = (await Server.findById(change.serverId)) as ServerDoc | null;
    const snapshot = await Snapshot.findById(change.snapshotId);
    if (!server || !snapshot) throw new StepFailed('The server or its discovery snapshot no longer exists.');
    const session = await getSession(server);
    if (!session.remote.canWrite) throw new StepFailed('This connection has no root access, so changes cannot be applied.');
    const nginx = snapshot.nginx as NginxInfo;
    ctx = {
      changeId,
      serverId,
      server,
      remote: session.remote,
      nginx: { ...nginx },
      files: change.files as PlannedFile[],
      backupDir: `${config.backupRoot}/${changeId}`,
      rollback: 'none',
      beforeModel: snapshot.model as NginxModel,
      prefix: '',
    };
    const c = ctx;

    await run(c, 'Lock server', async () => {
      await acquireLock(serverId, changeId);
      locked = true;
      return {};
    });

    const allPlanned = [...((change.files as PlannedFile[]) ?? []), ...(((change.phases as Phase[] | undefined) ?? []).flatMap((p) => p.files ?? []))];
    if (allPlanned.some((f) => f.encrypted && !f.after)) throw new StepFailed('This preview has expired and the uploaded private key was removed. Upload the certificate again.');

    const request = change.request as { kind?: string; action?: ServiceAction };
    if (request.kind === 'service' && request.action) {
      status = await serviceAction(c, request.action, snapshot.model as NginxModel);
      return true;
    }

    const phases: Phase[] = (change.phases as Phase[] | undefined)?.length
      ? (change.phases as Phase[])
      : [
          {
            title: '',
            files: change.files as PlannedFile[],
            expected: change.expected as DiffEntry[],
            ...(change.expectedFacts ? { expectedFacts: change.expectedFacts as FactChange[] } : {}),
            baseHashes: change.baseHashes as Record<string, string | null>,
          },
        ];
    // Every website the change may affect is checked afterwards, not only the one it was made from.
    c.impactSites = ((change.impact as { websites?: { id: string }[] } | undefined)?.websites ?? []).map((w) => w.id);
    const multi = phases.length > 1;
    let current: ConfigFileInput[] = (snapshot.files as SnapshotFile[]).filter((f) => !f.error).map((f) => ({ path: f.path, realPath: f.realPath, utf8: f.utf8, text: f.text }));
    let baseline: Baseline | null = null;
    const results: Array<'applied' | 'applied-with-warnings'> = [];

    for (const [i, phase] of phases.entries()) {
      c.prefix = multi ? `${i + 1}/${phases.length} ${phase.title}: ` : '';
      for (const d of phase.mkdirs ?? []) {
        const r = await c.remote.script('mkdirs', [d.mode, d.path], { sudo: true });
        if (r.code !== 0) throw new StepFailed(`Could not create ${d.path}: ${r.stderr.trim()}`);
      }
      if (phase.certbot) {
        await run(c, 'Issue certificate', () => issueCertificate(c, phase.certbot!));
        continue;
      }
      if (phase.reloadOnly) {
        const served = await reloadAndVerify(c, phase);
        results.push(served.warning ? 'applied-with-warnings' : 'applied');
        c.appliedPhases = results.length;
        continue;
      }
      c.files = phase.files ?? [];
      c.backupDir = `${config.backupRoot}/${changeId}${multi ? `-${i + 1}` : ''}`;
      c.rollback = 'none';
      baseline ??= await run(c, 'Health baseline', () => baselineChecks(c, snapshot.model as NginxModel));
      const outcome = await applyFilePhase(c, phase, current, baseline);
      if (outcome.status === 'rolled-back') {
        status = results.length ? 'partially-applied' : 'rolled-back';
        error = outcome.error;
        return true;
      }
      results.push(outcome.status);
      current = applyFileChanges(current, configOnly(c.files));
      c.appliedPhases = results.length;
    }
    status = results.includes('applied-with-warnings') ? 'applied-with-warnings' : 'applied';

    await session.remote.script('pruneBackups', [config.backupRoot, String(config.backupsToKeep)], { sudo: true }).catch(() => {});
  } catch (e) {
    error = (e as Error).message;
    // Report what really happened: a rollback only counts if restore, nginx -t and reload all succeeded.
    status =
      ctx?.rollback === 'failed'
        ? 'rollback-failed'
        : ctx?.appliedPhases
          ? 'partially-applied'
          : ctx?.rollback === 'ok'
            ? 'rolled-back'
            : 'failed';
    log.warn('change failed', { changeId, status, error });
  } finally {
    try {
      if (locked) await releaseLock(serverId, changeId);
      await Change.updateOne({ _id: changeId }, { status, error, appliedPhases: ctx?.appliedPhases ?? 0 });
    } catch (e) {
      log.error('could not record change outcome', { changeId, status, error: e });
    }
    changeEvents.emit(changeId, { type: 'done', status, error });
    // The private key has been written (or never will be): don't keep it, even encrypted (certificate spec §15).
    await purgeSecrets(changeId).catch((e) => log.error('could not remove the stored private key', { changeId, error: e }));
  }
  return true;
}

/** Removes uploaded private keys (stored encrypted until applied) from a change record. */
export async function purgeSecrets(changeId: unknown): Promise<void> {
  const c = await Change.findById(changeId);
  if (!c) return;
  const strip = (files?: PlannedFile[]) => files?.map((f) => (f.encrypted && f.after ? { ...f, after: '' } : f));
  const files = strip(c.files as PlannedFile[] | undefined) ?? [];
  const phases = (c.phases as Phase[] | undefined)?.map((p) => (p.files ? { ...p, files: strip(p.files) } : p));
  await Change.updateOne({ _id: c._id }, { files, ...(phases ? { phases } : {}) });
}

/** Previews with an uploaded key that were never applied expire after `maxAgeMs`; their key is removed. */
export async function expireStalePreviews(maxAgeMs = 60 * 60_000): Promise<number> {
  const stale = await Change.find({ status: 'previewed', createdAt: { $lt: new Date(Date.now() - maxAgeMs) }, 'files.encrypted': true }, { _id: 1 });
  for (const c of stale) {
    await Change.updateOne({ _id: c._id, status: 'previewed' }, { status: 'cancelled', error: 'Preview expired: the uploaded private key was removed after an hour. Upload the certificate again.' });
    await purgeSecrets(c._id);
  }
  return stale.length;
}

/** One step of a change. File phases go through the full safety pipeline; a certbot phase issues a certificate. */
export interface Phase {
  title: string;
  files?: PlannedFile[];
  expected?: DiffEntry[];
  /** Generic directive-level diff the phase must produce (G4, sees every directive). */
  expectedFacts?: FactChange[];
  baseHashes?: Record<string, string | null>;
  /** Directories to create first (e.g. the ACME webroot, a certificate folder). */
  mkdirs?: { path: string; mode: '0700' | '0755' }[];
  /** `certbot` arguments (built and validated by services.ts). */
  certbot?: string[];
  /**
   * After reload, these names must be served with this certificate (SHA-256 fingerprint; "issued" =
   * the one certbot issued earlier in this change), or the phase rolls back.
   */
  servedCertificate?: { fingerprint: string; domains: string[] };
  /** No files: reload Nginx and run the served-certificate check (renewals). */
  reloadOnly?: boolean;
}

/** Files that are Nginx configuration (certificates and keys are not parsed as config). */
const configOnly = (files: PlannedFile[]) => files.filter((f) => !f.nonConfig);

/** Content to write: private keys are stored encrypted in the change record and decrypted only here. */
const contentOf = (f: PlannedFile) => (f.encrypted ? decrypt(f.after) : f.after);

async function applyFilePhase(c: Ctx, phase: Phase, current: ConfigFileInput[], baseline: Baseline): Promise<{ status: 'applied' | 'applied-with-warnings' | 'rolled-back'; error: string }> {
  await run(c, 'Check for changes made outside VNM', () => driftCheck(c, phase.baseHashes ?? {}));
  await run(c, 'Back up files', () => backup(c));
  await Change.updateOne({ _id: c.changeId }, { backupDir: c.backupDir });

  try {
    await run(c, 'Write files', () => writeFiles(c));
    await run(c, 'Verify written configuration', () => verifyOnDisk(c, current, phase.expected ?? [], phase.expectedFacts));
    await run(c, 'Test configuration (nginx -t)', () => nginxTest(c));
  } catch (e) {
    // Nothing was reloaded: restore the files and prove the restored config is valid.
    await rollbackAfter(c, false, e);
    throw e;
  }

  if (!c.nginx.masterPid) {
    await step(c.changeId, c.prefix + 'Reload Nginx', 'skipped', 'Nginx is not running, so it was not reloaded. The new configuration will be used when Nginx starts.');
    return { status: 'applied-with-warnings', error: '' };
  }
  let health: Health;
  try {
    await run(c, 'Reload Nginx', () => reload(c));
    health = await run(c, 'Health checks', () => healthChecks(c, baseline));
  } catch (e) {
    // Reload failed, or the checks themselves broke: the new config is not verified, so undo it.
    await rollbackAfter(c, true, e);
    throw e;
  }
  if (health.rollback) {
    await rollbackAfter(c, true, new StepFailed(health.reason));
    await run(c, 'Re-check restored configuration', async () => {
      const again = await healthChecks(c, baseline);
      return { detail: again.detail, warning: again.warning };
    }).catch(() => {});
    return { status: 'rolled-back', error: health.reason };
  }
  if (phase.servedCertificate) {
    let served: { warning: boolean };
    try {
      served = await run(c, 'Check the certificate Nginx serves', () => servedCertificateCheck(c, phase.servedCertificate!));
    } catch (e) {
      await rollbackAfter(c, true, e);
      throw e;
    }
    if (served.warning) return { status: 'applied-with-warnings', error: '' };
  }
  return { status: health.warnings ? 'applied-with-warnings' : 'applied', error: '' };
}

/** certbot's failure output → what the user has to fix (certificate spec §4). */
export function explainCertbot(out: string): string {
  const domain = /(?:for|from http:\/\/)([a-z0-9.-]+\.[a-z]{2,})/i.exec(out)?.[1] ?? 'the domain';
  if (/NXDOMAIN|DNS problem|no valid A records|SERVFAIL/i.test(out)) return `Let's Encrypt could not validate ${domain} because its DNS records could not be found or do not point to this server.`;
  if (/Timeout during connect|timed out|Connection refused|likely firewall/i.test(out)) return `Let's Encrypt could not connect to ${domain} on port 80. Open port 80 (HTTP) in the server's firewall or cloud security group and try again.`;
  if (/Invalid response|unauthorized|404/i.test(out)) return `Let's Encrypt reached ${domain}, but the challenge file was not served. The domain may point to another server, a CDN/proxy in front of it, or another server block answers it.`;
  if (/too many (certificates|failed authorizations)|rateLimited|rate limit/i.test(out)) return "Let's Encrypt's rate limit was reached for this domain. Wait before trying again (limits reset within a week; failed attempts within an hour).";
  if (/CAA/i.test(out)) return `A CAA record in ${domain}'s DNS does not allow Let's Encrypt to issue certificates for it.`;
  return "certbot could not issue the certificate.";
}

async function reloadAndVerify(c: Ctx, phase: Phase): Promise<{ warning: boolean }> {
  if (!c.nginx.masterPid) {
    await step(c.changeId, c.prefix + 'Reload Nginx', 'skipped', 'Nginx is not running; the certificate will be used when it starts.');
    return { warning: true };
  }
  c.afterModel ??= c.beforeModel;
  await run(c, 'Reload Nginx', () => reload(c));
  if (!phase.servedCertificate) return { warning: false };
  return run(c, 'Check the certificate Nginx serves', () => servedCertificateCheck(c, phase.servedCertificate!));
}

const normFingerprint = (f: string) => f.replace(/^.*=/, '').replace(/[^0-9a-f]/gi, '').toUpperCase();

/**
 * Certificate spec §8: connects to Nginx over TLS (with SNI) for each name and compares the
 * served certificate with the new one. Returns the problem in `value`, or null when all match.
 */
async function servedCertificateCheck(c: Ctx, want: { fingerprint: string; domains: string[] }) {
  const names = new Set(want.domains);
  const probes: Probe[] = [];
  for (const s of c.afterModel!.servers.filter((x) => x.enabled)) {
    const domain = s.domains.find((d) => names.has(d) && /^[a-z0-9.-]+$/.test(d));
    if (!domain || probes.some((p) => p.domain === domain)) continue;
    const l = s.listen.find((x) => x.ssl && !x.unix && !x.proxyProtocol && x.port);
    if (!l) continue;
    const address = !l.address || l.address === '*' || l.address === '0.0.0.0' ? '127.0.0.1' : l.address === '::' || l.address === '[::]' ? '::1' : l.address.replace(/^\[|\]$/g, '');
    probes.push({ domain, port: l.port!, address, scheme: 'https' });
  }
  const lines: string[] = [];
  let warning = false;
  const fp = want.fingerprint === 'issued' ? c.issuedFingerprint : want.fingerprint;
  if (!fp) return { value: { warning: true }, detail: 'not checked (the issued certificate could not be read)', warning: true };
  const expected = normFingerprint(fp);
  for (const p of probes) {
    const addr = p.address.includes(':') ? `[${p.address}]` : p.address;
    const r = await c.remote.script('servedCert', [p.domain, String(p.port), addr], { timeoutMs: 15_000 });
    const got = r.stdout.toString().trim();
    if (got === 'skip') {
      warning = true;
      lines.push(`${p.domain}: not checked (openssl is not installed on the server)`);
    } else if (!got) {
      throw new StepFailed(`New certificate was NOT activated: ${p.domain} did not answer over HTTPS on port ${p.port}. The previous certificate and configuration have been restored.`);
    } else if (normFingerprint(got) !== expected) {
      throw new StepFailed(`New certificate was NOT activated: Nginx still serves a different certificate for ${p.domain} (fingerprint ${got.slice(0, 23)}…). The previous certificate and configuration have been restored.`);
    } else lines.push(`${p.domain}: new certificate`);
  }
  if (!probes.length) {
    warning = true;
    lines.push('no HTTPS listener to check');
  }
  return { value: { warning }, detail: lines.join('; '), warning };
}

/** FR-903: certbot certonly --webroot (never --nginx); the certificate file must exist afterwards. */
async function issueCertificate(c: Ctx, args: string[]) {
  const r = await c.remote.run(['certbot', ...args], { sudo: true, timeoutMs: 240_000 });
  if (r.code !== 0) {
    const out = r.stderr + '\n' + r.stdout.toString();
    const why = out.split('\n').filter((l) => /error|detail|problem|fail|unauthorized|timeout|dns/i.test(l)).slice(0, 6).join(' ').trim();
    throw new StepFailed(`${explainCertbot(out)} (certbot: ${why || r.stderr.trim().split('\n').slice(-3).join(' ')})`);
  }
  const name = args[args.indexOf('--cert-name') + 1]!;
  const live = `${config.letsencryptLive}/${name}`;
  const t = await c.remote.run(['cat', `${live}/fullchain.pem`], { sudo: true });
  if (t.code !== 0) throw new StepFailed(`certbot finished, but ${live}/fullchain.pem does not exist.`);
  try {
    c.issuedFingerprint = new X509Certificate(t.stdout.toString()).fingerprint256;
  } catch {
    c.issuedFingerprint = undefined; // unreadable: the served-certificate check reports it as not verified
  }
  return { detail: `certificate saved in ${live}/ (renewals reload Nginx automatically)` };
}

async function driftCheck(ctx: Ctx, base: Record<string, string | null>) {
  const paths = ctx.files.flatMap((f) => [f.path, ...(f.symlink ? [f.symlink.link] : [])]);
  const now = await readRemoteFiles(ctx.remote, paths, true);
  const changed: string[] = [];
  for (const f of now) {
    const expected = base[f.path];
    // Anything at a path that must not exist (directory, dangling link…) counts as drift.
    const actual = f.bytes ? sha256(f.bytes) : f.exists ? 'exists' : null;
    if (expected !== undefined && expected !== actual) changed.push(f.path);
  }
  if (changed.length) throw new StepFailed(`These files changed since the preview was made: ${changed.join(', ')}. Refresh and review the change again.`);
  return { detail: `${paths.length} file(s) unchanged since preview` };
}

interface Probe {
  domain: string;
  port: number;
  address: string;
  scheme: 'http' | 'https';
}

function probesFor(model: NginxModel, only?: Set<string>): { probes: Probe[]; skipped: string[] } {
  const probes: Probe[] = [];
  const skipped: string[] = [];
  for (const s of model.servers.filter((s) => s.enabled)) {
    const domain = s.domains.find((d) => /^[a-z0-9.-]+$/.test(d) && d.includes('.'));
    if (!domain || (only && !s.domains.some((d) => only.has(d)))) continue;
    const l = s.listen.find((l) => !l.unix && !l.proxyProtocol && l.port);
    if (!l) {
      skipped.push(`${domain} (unix or proxy_protocol listener)`);
      continue;
    }
    const address = !l.address || l.address === '*' || l.address === '0.0.0.0' ? '127.0.0.1' : l.address === '::' ? '::1' : l.address;
    probes.push({ domain, port: l.port!, address, scheme: l.ssl ? 'https' : 'http' });
  }
  return { probes: probes.slice(0, 25), skipped };
}

async function probe(remote: Remote, p: Probe): Promise<string> {
  const addr = p.address.includes(':') ? `[${p.address}]` : p.address;
  try {
    const r = await remote.script('httpCheck', [p.domain, String(p.port), addr, p.scheme], { timeoutMs: 10_000 });
    return r.stdout.toString().trim() || '000';
  } catch {
    return '000';
  }
}

type Baseline = Map<string, { probe: Probe; code: string }>;

async function baselineChecks(ctx: Ctx, model: NginxModel) {
  const { probes, skipped } = probesFor(model);
  const results: Baseline = new Map();
  for (const p of probes) results.set(`${p.scheme}://${p.domain}:${p.port}`, { probe: p, code: await probe(ctx.remote, p) });
  const ok = [...results.values()].filter((r) => r.code !== '000' && r.code !== 'skip').length;
  return { value: results, detail: `${ok}/${results.size} websites responding${skipped.length ? `; skipped ${skipped.join(', ')}` : ''}` };
}

async function backup(ctx: Ctx) {
  const existing = ctx.files.filter((f) => f.before !== null).map((f) => f.path);
  const links = ctx.files.filter((f) => f.delete && f.symlink).map((f) => f.symlink!.link);
  const r = await ctx.remote.script('backup', [ctx.backupDir, ...existing, ...links], { sudo: true });
  if (r.code !== 0) throw new StepFailed(`Backup failed: ${r.stderr.trim()}`);
  return { detail: `${existing.length + links.length} file(s) saved to ${ctx.backupDir}` };
}

async function writeFiles(ctx: Ctx) {
  for (const f of ctx.files) {
    if (f.delete) {
      const paths = f.linkOnly ? [f.symlink?.link ?? f.path] : [f.path, ...(f.symlink ? [f.symlink.link] : [])];
      const r = await ctx.remote.script('removeFiles', paths, { sudo: true });
      if (r.code !== 0) throw new StepFailed(`Could not remove ${paths.join(', ')}: ${r.stderr.trim()}`);
      continue;
    }
    if (f.linkOnly && f.symlink) {
      const l = await ctx.remote.script('symlink', [f.symlink.target, f.symlink.link], { sudo: true });
      if (l.code !== 0) throw new StepFailed(`Could not create ${f.symlink.link}: ${l.stderr.trim()}`);
      continue;
    }
    const up = await ctx.remote.script('upload', [], { stdin: contentOf(f) });
    const tmp = up.stdout.toString().trim();
    if (up.code !== 0 || !UPLOAD_PATH.test(tmp)) throw new StepFailed(`Upload failed: ${up.stderr.trim() || tmp}`);
    const w = await ctx.remote.script('atomicWrite', [tmp, f.path, f.mode ?? '0644'], { sudo: true });
    if (w.code !== 0) throw new StepFailed(`Writing ${f.path} failed: ${w.stderr.trim()}`);
    if (f.symlink) {
      const l = await ctx.remote.script('symlink', [f.symlink.target, f.symlink.link], { sudo: true });
      if (l.code !== 0) throw new StepFailed(`Could not enable the site (${f.symlink.link}): ${l.stderr.trim()}`);
    }
  }
  return {
    detail: ctx.files
      .map((f) => (f.linkOnly ? `${f.delete ? 'removed' : 'created'} link ${f.symlink?.link ?? f.path}` : f.delete ? `removed ${f.path}` : f.before === null ? `created ${f.path}` : `updated ${f.path}`))
      .join('; '),
  };
}

/** G4 after writing: the bytes on disk are what we planned, and they mean what the preview said. */
async function verifyOnDisk(ctx: Ctx, current: ConfigFileInput[], expected: DiffEntry[], expectedFacts?: FactChange[]) {
  const written = ctx.files.filter((f) => !f.delete);
  const disk = await readRemoteFiles(ctx.remote, written.map((f) => f.path), true);
  for (const f of written) {
    const d = disk.find((x) => x.path === f.path);
    if (!d?.bytes || d.bytes.toString('utf8') !== contentOf(f)) throw new StepFailed(`${f.path} on disk does not match what was written.`);
  }
  const gone = ctx.files.filter((f) => f.delete).flatMap((f) => (f.linkOnly ? [f.symlink?.link ?? f.path] : [f.path, ...(f.symlink ? [f.symlink.link] : [])]));
  for (const f of await readRemoteFiles(ctx.remote, gone, true)) if (f.exists) throw new StepFailed(`${f.path} still exists after removing it.`);
  const mainPath = ctx.nginx.confPath ?? '/etc/nginx/nginx.conf';
  const before = analyze({ mainPath, files: current });
  const after = analyze({ mainPath, files: applyFileChanges(current, configOnly(ctx.files)) });
  const actual = semanticDiff(before.model, after.model);
  if (!sameDiff(actual, expected)) throw new StepFailed('The written configuration does not match the previewed change.');
  if (expectedFacts && JSON.stringify(factsDiff(before.config, after.config)) !== JSON.stringify(expectedFacts)) {
    throw new StepFailed('The written configuration changes directives the preview did not show.');
  }
  ctx.afterModel = after.model;
  return { detail: 'files on disk match the preview' };
}

/** Analysis of a snapshot as if `planned` had been applied (used for previews and for verification). */
export function simulate(nginx: NginxInfo, snapshotFiles: SnapshotFile[], planned: PlannedFile[]) {
  const files = snapshotFiles.filter((f) => !f.error).map((f) => ({ path: f.path, realPath: f.realPath, utf8: f.utf8, text: f.text }));
  return analyze({ mainPath: nginx.confPath ?? '/etc/nginx/nginx.conf', files: applyFileChanges(files, configOnly(planned)) });
}

type ServiceAction = 'reload' | 'restart' | 'start' | 'stop';

async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  for (let waited = 0; waited < timeoutMs; waited += 500) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return check();
}

/** FR-1301/1302: reload, restart, start or stop Nginx, each verified. nginx -t runs before anything that loads config. */
async function serviceAction(c: Ctx, action: ServiceAction, model: NginxModel): Promise<FinalStatus> {
  const systemd = c.nginx.serviceManager === 'systemd';
  const bin = c.nginx.binary!;
  const master = async () => (await processInfo(c.remote, c.nginx.pidFile)).masterPid;
  const before = await master();
  c.nginx.masterPid = before;

  if (action === 'stop') {
    if (!before) throw new StepFailed('Nginx is already stopped.');
    await run(c, 'Stop Nginx', async () => {
      const r = await c.remote.run(systemd ? ['systemctl', 'stop', 'nginx'] : [bin, '-s', 'quit'], { sudo: true, timeoutMs: 30_000 });
      if (r.code !== 0) throw new StepFailed(`Stop command failed: ${r.stderr.trim()}`);
      if (!(await waitFor(async () => !(await master()), 15_000))) throw new StepFailed('Nginx is still running after the stop command.');
      return { detail: 'Nginx is stopped. All websites on this server are offline.' };
    });
    return 'applied';
  }

  if (action === 'start' && before) throw new StepFailed('Nginx is already running.');
  if (action === 'reload' && !before) throw new StepFailed('Nginx is not running, so it cannot be reloaded. Use Start.');
  await run(c, 'Test configuration (nginx -t)', () => nginxTest(c));

  if (action === 'reload') await run(c, 'Reload Nginx', () => reload(c));
  else {
    await run(c, action === 'start' ? 'Start Nginx' : 'Restart Nginx', async () => {
      if (action === 'restart' && !systemd) {
        const q = await c.remote.run([bin, '-s', 'quit'], { sudo: true });
        if (q.code !== 0) throw new StepFailed(`Stop part of restart failed: ${q.stderr.trim()}`);
        if (!(await waitFor(async () => !(await master()), 15_000))) throw new StepFailed('Nginx did not stop during restart.');
      }
      const cmd = systemd ? ['systemctl', action === 'start' ? 'start' : 'restart', 'nginx'] : [bin];
      const r = await c.remote.run(cmd, { sudo: true, timeoutMs: 30_000 });
      if (r.code !== 0) throw new StepFailed(`${action === 'start' ? 'Start' : 'Restart'} command failed: ${r.stderr.trim()}`);
      let now: number | undefined;
      const up = await waitFor(async () => {
        now = await master();
        return !!now && (action === 'start' || now !== before);
      }, 15_000);
      if (!up) throw new StepFailed(`Nginx is not running after the ${action}. Check its error log.`);
      c.nginx.masterPid = now;
      return { detail: `Nginx is running (master ${now})` };
    });
  }

  // Report which websites answer; nothing is rolled back because no configuration changed.
  const check = await run(c, 'Check websites', async () => {
    const { probes } = probesFor(model);
    const down: string[] = [];
    for (const p of probes) if ((await probe(c.remote, p)) === '000') down.push(p.domain);
    return {
      value: down.length > 0,
      detail: down.length ? `not responding: ${down.join(', ')}` : `${probes.length} website(s) responding`,
      warning: down.length > 0,
    };
  });
  return check ? 'applied-with-warnings' : 'applied';
}

/** Every path a change touches: files, links and link targets. */
function touchedPaths(files: PlannedFile[]): Set<string> {
  return new Set(files.flatMap((f) => [f.path, ...(f.symlink ? [f.symlink.link, f.symlink.target] : [])]));
}

async function nginxTest(ctx: Ctx) {
  const r = await ctx.remote.run([ctx.nginx.binary!, '-t'], { sudo: true });
  if (r.code !== 0) throw new StepFailed(`nginx -t failed: ${r.stderr.trim().split('\n').filter((l) => !/test failed/.test(l)).join(' ')}`);
  return { detail: 'syntax is ok' };
}

async function serverTime(remote: Remote): Promise<string> {
  return (await remote.run(['date', '+%Y/%m/%d %H:%M:%S'])).stdout.toString().trim();
}

async function reload(ctx: Ctx) {
  const before = await processInfo(ctx.remote, ctx.nginx.pidFile);
  const since = await serverTime(ctx.remote);
  const cmd = ctx.nginx.serviceManager === 'systemd' ? ['systemctl', 'reload', 'nginx'] : [ctx.nginx.binary!, '-s', 'reload'];
  const r = await ctx.remote.run(cmd, { sudo: true });
  if (r.code !== 0) throw new StepFailed(`Reload command failed: ${r.stderr.trim()}`);

  // Exit code 0 is not enough (FR-1107): same master, new workers, no [emerg] since the reload.
  const old = new Set(before.workerPids);
  for (let i = 0; i < 20; i++) {
    await new Promise((res) => setTimeout(res, 250));
    const now = await processInfo(ctx.remote, ctx.nginx.pidFile);
    if (!now.masterPid) throw new StepFailed('Nginx stopped running after the reload.');
    if (now.masterPid !== before.masterPid) throw new StepFailed('The Nginx master process changed unexpectedly during reload.');
    if (now.workerPids.some((p) => !old.has(p))) {
      const logText = (await ctx.remote.script('tailErrorLog', [ctx.nginx.errorLog ?? '/var/log/nginx/error.log'], { sudo: true })).stdout.toString();
      const emerg = logText.split('\n').find((l) => l.includes('[emerg]') && l.slice(0, 19) >= since);
      if (emerg) throw new StepFailed(`Nginx reported an error during reload: ${emerg.slice(20)}`);
      ctx.nginx.masterPid = now.masterPid;
      return { detail: `new workers started (master ${now.masterPid})` };
    }
  }
  throw new StepFailed('Nginx did not start new worker processes, so the new configuration is not active.');
}

interface Health {
  rollback: boolean;
  reason: string;
  warnings: boolean;
}

async function healthChecks(ctx: Ctx, baseline: Baseline): Promise<{ value: Health; detail: string; warning: boolean }> {
  // Servers this change touched, as they are after the change (none, for a delete or disable).
  const touched = touchedPaths(ctx.files);
  const hit = (s: { realFile: string; source: { file: string } }) => touched.has(s.realFile) || touched.has(s.source.file);
  const changedDomains = new Set([
    ...ctx.afterModel!.servers.filter(hit).flatMap((s) => s.domains),
    ...ctx.afterModel!.websites.filter((w) => ctx.impactSites?.includes(w.id)).flatMap((w) => w.domains),
  ]);
  const changed = probesFor(ctx.afterModel!, changedDomains).probes;
  // Websites the change removes or disables are expected to stop; they don't count as "broken".
  const intended = new Set((ctx.beforeModel?.servers ?? []).filter(hit).flatMap((s) => s.domains));

  const lines: string[] = [];
  let rollback = false;
  let reason = '';
  let warnings = false;

  for (const p of changed) {
    const code = await probe(ctx.remote, p);
    if (code === 'skip') {
      lines.push(`${p.domain}: skipped (curl not installed)`);
      warnings = true;
    } else if (code === '000') {
      rollback = true;
      reason = `${p.domain} stopped responding after the change`;
      lines.push(`${p.domain}: no response`);
    } else if (code === '502' || code === '504') {
      warnings = true;
      lines.push(`${p.domain}: ${code} — Nginx works, but the backend is not reachable`);
    } else lines.push(`${p.domain}: ${code}`);
  }

  // "Previously healthy" = answered with any HTTP status in the baseline (FR-1108/1109).
  let others = 0;
  for (const { probe: p, code } of baseline.values()) {
    if (code === '000' || code === 'skip' || changed.some((c) => c.domain === p.domain) || intended.has(p.domain)) continue;
    const now = await probe(ctx.remote, p);
    if (now === '000') {
      rollback = true;
      reason = `${p.domain} was working before the change and stopped responding`;
      lines.push(`${p.domain}: stopped responding`);
    } else others++;
  }
  lines.push(`${others} other website(s) still responding`);

  return { value: { rollback, reason, warnings }, detail: lines.join('; '), warning: rollback || warnings };
}

/** Rolls back after `cause`; if the rollback itself fails, reports both so the operator knows the server state. */
async function rollbackAfter(ctx: Ctx, reloadAfter: boolean, cause: unknown) {
  try {
    await rollback(ctx, reloadAfter);
    ctx.rollback = 'ok';
  } catch (r) {
    ctx.rollback = 'failed';
    throw new StepFailed(`${(cause as Error).message}. Restoring the previous configuration then failed: ${(r as Error).message} Check the server now.`);
  }
}

async function rollback(ctx: Ctx, reloadAfter: boolean) {
  await run(ctx, 'Restore previous configuration', async () => {
    const restore = ctx.files.filter((f) => f.before !== null).map((f) => f.path);
    const links = ctx.files.filter((f) => f.delete && f.symlink).map((f) => f.symlink!.link);
    const created = ctx.files.filter((f) => f.before === null).flatMap((f) => [f.path, ...(f.symlink ? [f.symlink.link] : [])]);
    const r = await ctx.remote.script('restore', [ctx.backupDir, ...restore, ...links, '--', ...created], { sudo: true });
    if (r.code !== 0) throw new StepFailed(`Restore failed: ${r.stderr.trim()}. Backup is in ${ctx.backupDir}.`);
    const t = await ctx.remote.run([ctx.nginx.binary!, '-t'], { sudo: true });
    if (t.code !== 0) throw new StepFailed(`Restored configuration does not pass nginx -t: ${t.stderr.trim()}`);
    return { detail: 'files restored from backup; nginx -t passes' };
  });
  if (reloadAfter) await run(ctx, 'Reload restored configuration', () => reload(ctx));
}
