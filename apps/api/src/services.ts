import { ChangeRefused, planChange, semanticDiff, type ChangeRequest } from '@vnm/nginx';
import { createTwoFilesPatch } from 'diff';
import type { Types } from 'mongoose';
import { analysisFromSnapshot, discover, sha256, type NginxInfo, type SnapshotFile } from './discovery.js';
import { checkDomain } from './dns.js';
import { Change, Snapshot, type ServerDoc } from './models.js';
import { simulate, type PlannedFile } from './pipeline.js';
import { getSession } from './ssh/sessions.js';

export async function runDiscovery(server: ServerDoc) {
  const startedAt = new Date();
  const session = await getSession(server);
  const result = await discover(session.remote);
  return Snapshot.create({
    serverId: server._id,
    startedAt,
    finishedAt: new Date(),
    system: result.system,
    nginx: result.nginx,
    ports: result.listeners,
    files: result.files,
    model: result.analysis?.model ?? null,
    problems: result.problems,
  });
}

export const latestSnapshot = (serverId: Types.ObjectId) => Snapshot.findOne({ serverId }).sort({ finishedAt: -1 });

function unifiedDiff(files: PlannedFile[]): string {
  return files
    .map((f) => {
      if (f.linkOnly) return `# ${f.delete ? 'Remove' : 'Create'} symlink ${f.symlink?.link} -> ${f.symlink?.target}\n# (the file itself is not changed)\n`;
      return createTwoFilesPatch(f.before === null ? '/dev/null' : f.path, f.delete ? '/dev/null' : f.path, f.before ?? '', f.delete ? '' : f.after, '', '', { context: 3 });
    })
    .join('\n');
}

/** Drift baseline: what each touched path must look like when the change is applied (null = must not exist). */
function baseHashes(files: PlannedFile[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of files) {
    const hash = f.before === null ? null : sha256(f.before);
    out[f.path] = hash;
    // Symlinks are read through to their target, so an existing link hashes like the file.
    if (f.symlink) out[f.symlink.link] = hash;
  }
  return out;
}

export class NotReady extends Error {}

export async function createChange(server: ServerDoc, request: ChangeRequest) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');
  const analysis = analysisFromSnapshot(snap as never);
  const plan = planChange(analysis, request);
  const files: PlannedFile[] = plan.changes;

  const session = await getSession(server);
  const warnings = [...plan.warnings];
  if (!session.remote.canWrite) warnings.push('This connection is read-only: you can preview, but not apply.');
  if ('target' in request) {
    const target = request.target;
    const listening = (snap.ports as { port: number }[] | null)?.some((l) => l.port === target.port);
    if (['127.0.0.1', 'localhost', '[::1]'].includes(target.host) && !listening) warnings.push(`Nothing is currently listening on ${target.host}:${target.port}.`);
  }
  // Deleting a live website needs its name typed on Apply (checked again by the API).
  const confirmText = request.kind === 'delete-website' ? (analysis.model.websites.find((w) => w.id === request.websiteId)?.name ?? '') : undefined;
  if (request.kind === 'create-reverse-proxy') {
    const dns = await domainCheck(server, request.domain);
    if (dns.status !== 'points-here') warnings.push(`DNS: ${dns.message}`);
    else if (dns.addresses.length > dns.addresses.filter((a) => dns.serverAddresses.includes(a)).length) warnings.push(`DNS: ${dns.message}`);
    if (dns.nameservers?.status === 'warning') warnings.push(`Nameservers: ${dns.nameservers.message}`);
  }

  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request,
    summary: plan.summary,
    diff: unifiedDiff(files),
    warnings,
    files,
    expected: plan.expected,
    baseHashes: baseHashes(files),
    ...(confirmText ? { confirmText } : {}),
  });
}

export type ServiceAction = 'reload' | 'restart' | 'start' | 'stop';

const SERVICE_TEXT: Record<ServiceAction, { summary: string; warning: string }> = {
  reload: { summary: 'Reload Nginx', warning: 'Applies the configuration on disk without dropping connections. nginx -t runs first.' },
  restart: { summary: 'Restart Nginx', warning: 'Restart stops and starts Nginx: every website on this server is briefly unavailable. nginx -t runs first.' },
  start: { summary: 'Start Nginx', warning: 'Starts Nginx with the configuration on disk. nginx -t runs first.' },
  stop: { summary: 'Stop Nginx', warning: 'Stop takes EVERY website on this server offline until Nginx is started again.' },
};

/** FR-1301/1302: a service action is recorded and run like a change, without file edits. */
export async function createServiceChange(server: ServerDoc, action: ServiceAction) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.nginx) throw new NotReady('Run discovery first.');
  if (!(snap.nginx as NginxInfo).installed) throw new ChangeRefused('Nginx is not installed on this server.');
  const t = SERVICE_TEXT[action];
  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request: { kind: 'service', action },
    summary: `${t.summary} on ${server.name}`,
    diff: '',
    warnings: [t.warning],
    files: [],
    expected: [],
    baseHashes: {},
    ...(action === 'stop' || action === 'restart' ? { confirmText: server.name } : {}),
  });
}

/** Checks where `domain` points, compared with this server's addresses from the latest discovery. */
export async function domainCheck(server: ServerDoc, domain: string) {
  const snap = await latestSnapshot(server._id);
  const ips = String((snap?.system as { addresses?: string } | undefined)?.addresses ?? '')
    .split(/\s+/)
    .filter(Boolean);
  return checkDomain(domain, { host: server.host, interfaceIps: ips });
}

/** FR-1402: restore = a new change that puts back the files a previous change modified, through the full pipeline. */
export async function createRestore(server: ServerDoc, originalId: string) {
  const original = await Change.findById(originalId);
  if (!original || String(original.serverId) !== String(server._id)) throw new ChangeRefused('Change not found.');
  if (!['applied', 'applied-with-warnings'].includes(original.status)) throw new ChangeRefused('Only applied changes can be restored.');
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');

  if ((original.request as { kind?: string })?.kind === 'service') throw new ChangeRefused('Nginx start/stop actions are not restored; use the Nginx controls instead.');
  const extra = (f: PlannedFile) => ({ ...(f.symlink ? { symlink: f.symlink } : {}), ...(f.linkOnly ? { linkOnly: true } : {}) });
  const files: PlannedFile[] = (original.files as PlannedFile[]).map((f) => {
    if (f.before === null) return { path: f.path, before: f.after, after: '', delete: true, ...extra(f) };
    if (f.delete) return { path: f.path, before: null, after: f.before, ...extra(f) };
    return { path: f.path, before: f.after, after: f.before };
  });

  const snapFiles = snap.files as unknown as SnapshotFile[];
  for (const f of files.filter((f) => f.before !== null)) {
    const current = snapFiles.find((s) => s.realPath === f.path) ?? snapFiles.find((s) => s.path === f.path);
    if (!current || current.text !== f.before) throw new ChangeRefused(`${f.path} has changed since that change was applied, so it can't be restored automatically.`);
  }

  const before = analysisFromSnapshot(snap as never);
  const after = simulate(snap.nginx as NginxInfo, snapFiles, files);
  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request: { kind: 'restore', changeId: originalId },
    summary: `Restore: undo "${original.summary}"`,
    diff: unifiedDiff(files),
    warnings: [],
    files,
    expected: semanticDiff(before.model, after.model),
    baseHashes: baseHashes(files),
    restoreOf: original._id,
  });
}
