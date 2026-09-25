import { ChangeRefused, lineParser } from '@vnm/nginx';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { encrypt } from './crypto.js';
import { log, registerSecret } from './log.js';
import { Change, Lock, publicServer, Server, Snapshot, UserServer, type ServerDoc, type UserDoc } from './models.js';
import { can, Forbidden, NotFound, permissionForRisk, requirePermission, serverForUser, type Permission } from './access.js';
import { audit } from './audit.js';
import { visibleServers } from './auth.js';
import { config } from './config.js';
import { changeEvents, purgeSecrets, runChange } from './pipeline.js';
import { allowedLog, certificatesView, downloadLog, DOWNLOAD_BYTES, logSources, MAX_LINES, readLog, statLogs } from './observe.js';
import { assertModifiable, createChange, createHttpsChange, createRenewChange, websiteHttps, createRestore, createServiceChange, domainCheck, latestSnapshot, NotReady, runDiscovery } from './services.js';
import type { EnvironmentInfo } from './environment.js';
import { SCRIPTS } from './ssh/scripts.js';
import type { Types } from 'mongoose';
import { checkPrivateKey, checkTcp, connect, HostKeyChanged, HostKeyUnknown, SshError } from './ssh/connection.js';
import { CommandRefused } from './ssh/remote.js';
import { closeSession, forgetServer, getSession, hasSudoPassword, setSudoPassword, targetFor } from './ssh/sessions.js';

export const api = Router();

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

const hostName = z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.:[\]-]+$/, 'invalid host');
const serverInput = z.object({
  name: z.string().trim().min(1).max(100),
  host: hostName,
  port: z.coerce.number().int().min(1).max(65535).default(22),
  username: z.string().trim().min(1).max(64).regex(/^[a-z_][a-z0-9_.-]*\$?$/i, 'invalid username'),
  authType: z.enum(['key', 'password']),
  privateKey: z.string().max(20_000).optional(),
  passphrase: z.string().max(1024).optional(),
  password: z.string().max(1024).optional(),
});

/** Edits: every field optional and no defaults, so an omitted field is left as it is (never reset). */
const serverUpdate = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  host: hostName.optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().trim().min(1).max(64).regex(/^[a-z_][a-z0-9_.-]*\$?$/i, 'invalid username').optional(),
  authType: z.enum(['key', 'password']).optional(),
  privateKey: z.string().max(20_000).optional(),
  passphrase: z.string().max(1024).optional(),
  password: z.string().max(1024).optional(),
});

/**
 * The server a request is about, if the logged-in user may open it (404 otherwise, also for servers
 * that exist but aren't assigned). Every server-scoped route goes through this.
 */
async function loadServer(req: Request, id = String(req.params.id), opts: { allowDisabled?: boolean } = {}): Promise<ServerDoc> {
  return serverForUser(req.user!, id, opts);
}

const userOf = (req: Request): UserDoc => req.user!;

function credentials(body: z.infer<typeof serverInput> | z.infer<typeof serverUpdate>) {
  if (body.authType === 'key') {
    if (!body.privateKey) throw new HttpError(400, 'A private key is required.');
    const problem = checkPrivateKey(body.privateKey, body.passphrase || undefined);
    if (problem) throw new HttpError(400, problem);
    registerSecret(body.privateKey);
    registerSecret(body.passphrase);
    return { secret: encrypt(body.privateKey), passphrase: body.passphrase ? encrypt(body.passphrase) : undefined };
  }
  if (!body.password) throw new HttpError(400, 'A password is required.');
  registerSecret(body.password);
  return { secret: encrypt(body.password), passphrase: undefined };
}

/* ---------- servers ---------- */

api.get(
  '/servers',
  h(async (req, res) => {
    res.json((await visibleServers(userOf(req))).map(publicServer));
  }),
);

api.post(
  '/servers',
  h(async (req, res) => {
    requirePermission(userOf(req), 'servers.manage', 'add servers');
    const body = serverInput.parse(req.body);
    const creds = credentials(body);
    const s = await Server.create({ name: body.name, host: body.host, port: body.port, username: body.username, authType: body.authType, ...creds });
    await audit('server.create', `Added server ${body.name} (${body.username}@${body.host}:${body.port})`, { req, server: s });
    res.status(201).json(publicServer(s as ServerDoc));
  }),
);

api.get(
  '/servers/:id',
  h(async (req, res) => {
    const s = await loadServer(req);
    res.json({ ...publicServer(s), sudoPasswordSet: hasSudoPassword(String(s._id)) });
  }),
);

api.patch(
  '/servers/:id',
  h(async (req, res) => {
    requirePermission(userOf(req), 'servers.manage', 'edit servers');
    const s = await loadServer(req, undefined, { allowDisabled: true });
    const body = serverUpdate.parse(req.body);
    const update: Record<string, unknown> = {};
    for (const k of ['name', 'host', 'port', 'username'] as const) if (body[k] !== undefined) update[k] = body[k];
    // A different address is a different machine: its host key must be confirmed again.
    if ((body.host && body.host !== s.host) || (body.port && body.port !== s.port)) {
      update.hostKey = {};
      update.privilege = 'unknown';
    }
    if (body.authType && (body.privateKey || body.password)) Object.assign(update, { authType: body.authType, ...credentials(body) });
    await Server.updateOne({ _id: s._id }, update);
    forgetServer(String(s._id));
    await audit('server.edit', `Edited server ${s.name}: ${Object.keys(update).filter((k) => !['secret', 'passphrase'].includes(k)).join(', ') || 'credentials'}${update.secret ? ' (credentials replaced)' : ''}`, { req, server: s });
    res.json(publicServer((await Server.findById(s._id)) as ServerDoc));
  }),
);

api.delete(
  '/servers/:id',
  h(async (req, res) => {
    requirePermission(userOf(req), 'servers.manage', 'remove servers');
    const s = await loadServer(req, undefined, { allowDisabled: true });
    forgetServer(String(s._id));
    await Promise.all([Snapshot.deleteMany({ serverId: s._id }), Change.deleteMany({ serverId: s._id }), Lock.deleteMany({ serverId: s._id }), UserServer.deleteMany({ serverId: s._id })]);
    await Server.deleteOne({ _id: s._id });
    await audit('server.delete', `Removed server ${s.name} (${s.host})`, { req, server: s });
    res.status(204).end();
  }),
);

/** FR-104: reachability, host key, authentication and access level, reported separately. */
api.post(
  '/servers/:id/test',
  h(async (req, res) => {
    const s = await loadServer(req);
    const result: Record<string, unknown> = {};
    const tcp = await checkTcp(s.host, s.port ?? 22);
    result.reachable = tcp ? { ok: false, message: tcp } : { ok: true, message: `${s.host}:${s.port} is reachable` };
    if (tcp) return res.json(result);

    closeSession(String(s._id));
    try {
      const session = await getSession(s);
      result.hostKey = { status: 'trusted', ...session.conn.hostKey };
      result.auth = { ok: true, message: `Logged in as ${s.username}` };
      result.privilege = { level: session.privilege, canWrite: session.remote.canWrite, message: session.privilegeDetail };
    } catch (e) {
      if (e instanceof HostKeyUnknown) result.hostKey = { status: 'unknown', ...e.key };
      else if (e instanceof HostKeyChanged) result.hostKey = { status: 'changed', expected: e.expected, ...e.key };
      else if (e instanceof SshError) result.auth = { ok: false, message: e.message };
      else throw e;
    }
    res.json(result);
  }),
);

/** Trust on first use: the fingerprint the user confirmed must be the one the server presents now. */
api.post(
  '/servers/:id/trust',
  h(async (req, res) => {
    requirePermission(userOf(req), 'servers.manage', 'confirm server host keys');
    const s = await loadServer(req);
    const { fingerprint, replace } = z.object({ fingerprint: z.string().startsWith('SHA256:'), replace: z.boolean().optional() }).parse(req.body);
    if (s.hostKey?.fingerprint && !replace) throw new HttpError(409, 'A host key is already trusted for this server.');

    let presented: { algorithm: string; fingerprint: string } | null = null;
    try {
      const conn = await connect({ ...targetFor(s), trustedFingerprint: fingerprint });
      presented = conn.hostKey;
      conn.close();
    } catch (e) {
      if (e instanceof HostKeyChanged || e instanceof HostKeyUnknown) presented = e.key;
      else if (!(e instanceof SshError && e.stage === 'auth')) throw e;
      else presented = { algorithm: '', fingerprint };
    }
    if (presented.fingerprint !== fingerprint) throw new HttpError(409, `The server now presents ${presented.fingerprint}, not the fingerprint you confirmed. Nothing was trusted.`);

    await Server.updateOne({ _id: s._id }, { hostKey: { algorithm: presented.algorithm, fingerprint, trustedAt: new Date() } });
    log.info('host key trusted', { server: String(s._id), fingerprint, replaced: !!replace });
    closeSession(String(s._id));
    res.json(publicServer((await Server.findById(s._id)) as ServerDoc));
  }),
);

api.post(
  '/servers/:id/sudo-password',
  h(async (req, res) => {
    requirePermission(userOf(req), 'changes.medium', 'give VNM the sudo password');
    const s = await loadServer(req);
    // sudo reads only one line: a newline would leave the rest on the command's stdin.
    const { password } = z.object({ password: z.string().min(1).max(1024).regex(/^[^\r\n\0]*$/, 'must be a single line') }).parse(req.body);
    registerSecret(password);
    if (!(await setSudoPassword(s, password))) throw new HttpError(400, 'sudo did not accept that password.');
    res.json({ ok: true });
  }),
);

/* ---------- discovery ---------- */

api.post(
  '/servers/:id/discover',
  h(async (req, res) => {
    const s = await loadServer(req);
    const snap = await runDiscovery(s);
    res.status(201).json({ id: String(snap._id), finishedAt: snap.finishedAt });
  }),
);

api.get(
  '/servers/:id/snapshot',
  h(async (req, res) => {
    const s = await loadServer(req);
    const snap = await latestSnapshot(s._id);
    if (!snap) return res.json(null);
    const session = await getSession(s).catch(() => null);
    res.json({
      id: String(snap._id),
      finishedAt: snap.finishedAt,
      system: snap.system,
      nginx: snap.nginx,
      listeners: snap.ports,
      model: snap.model,
      problems: snap.problems,
      files: snap.files.map((f) => ({ path: f.path, realPath: f.realPath, loaded: f.loaded, utf8: f.utf8, error: f.error, lines: f.text ? f.text.split('\n').length : 0 })),
      // Read-only when the connection has no root access or another system manages Nginx (FR-404).
      canWrite: (session?.remote.canWrite ?? false) && (snap.environment as EnvironmentInfo | undefined)?.canModify !== false,
      privilege: session?.privilege ?? s.privilege,
      environment: snap.environment ?? null,
      certificates: certificatesView(snap),
      // False for discoveries made before VNM read certificates and logs: the UI asks for a Refresh.
      observed: snap.certificates !== undefined && snap.certificates !== null,
      /** Expiry alert thresholds (days): expiring, soon, critical. */
      alertDays: config.alertDays,
      logs: logSources(snap),
    });
  }),
);

/* ---------- certificates & logs (read-only) ---------- */

api.get(
  '/servers/:id/certificates',
  h(async (req, res) => {
    const s = await loadServer(req);
    const snap = await latestSnapshot(s._id);
    res.json({ certificates: snap ? certificatesView(snap) : [], discoveredAt: snap?.finishedAt ?? null });
  }),
);

async function logContext(req: Request) {
  const s = await loadServer(req);
  const snap = await latestSnapshot(s._id);
  if (!snap) throw new HttpError(409, 'Run discovery first.');
  const session = await getSession(s);
  return { s, snap, session, sudo: session.remote.canWrite };
}

function sourceOr403(snap: Parameters<typeof allowedLog>[0], path: unknown) {
  const p = z.string().min(1).max(4096).parse(path);
  const source = allowedLog(snap, p);
  // Only files the Nginx configuration writes to: never an arbitrary path.
  if (!source) throw new HttpError(403, 'That file is not a log file of this Nginx configuration.');
  return source;
}

api.get(
  '/servers/:id/logs',
  h(async (req, res) => {
    const { snap, session, sudo } = await logContext(req);
    res.json({ sources: await statLogs(session.remote, logSources(snap), sudo) });
  }),
);

api.get(
  '/servers/:id/logs/read',
  h(async (req, res) => {
    const { snap, session, sudo } = await logContext(req);
    const source = sourceOr403(snap, req.query.path);
    const q = z
      .object({ lines: z.coerce.number().int().min(1).max(MAX_LINES).default(1000), search: z.string().max(200).default(''), previous: z.enum(['0', '1']).default('0') })
      .parse(req.query);
    if (/[\r\n\0]/.test(q.search)) throw new HttpError(400, 'Search must be a single line.');
    res.json(await readLog(session.remote, snap, source, { lines: q.lines, search: q.search, previous: q.previous === '1' }, sudo));
  }),
);

api.get(
  '/servers/:id/logs/download',
  h(async (req, res) => {
    const { snap, session, sudo } = await logContext(req);
    const source = sourceOr403(snap, req.query.path);
    const { file, data } = await downloadLog(session.remote, source, req.query.previous === '1', sudo);
    const name = file.split('/').pop()!.replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-VNM-Truncated', data.length >= DOWNLOAD_BYTES ? '1' : '0');
    res.send(data);
  }),
);

/** Live tail over SSE. At most 3 per server; each ends after 30 minutes or when the viewer leaves. */
const liveStreams = new Map<string, number>();
const MAX_STREAMS = 3;

api.get(
  '/servers/:id/logs/stream',
  h(async (req, res) => {
    const { s, snap, session, sudo } = await logContext(req);
    const source = sourceOr403(snap, req.query.path);
    const id = String(s._id);
    if ((liveStreams.get(id) ?? 0) >= MAX_STREAMS) throw new HttpError(429, `At most ${MAX_STREAMS} live logs per server. Close another live view first.`);
    liveStreams.set(id, (liveStreams.get(id) ?? 0) + 1);

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    const parse = lineParser(source, (snap.logFormats ?? {}) as Record<string, string>);
    let partial = '';
    const pending: ReturnType<typeof parse>[] = [];
    let done = false;
    const handle = session.remote.stream(
      ['sh', '-c', SCRIPTS.tailLog, 'sh', source.path],
      { sudo },
      (chunk) => {
        partial += chunk.toString('utf8');
        const lines = partial.split('\n');
        partial = lines.pop()!;
        for (const l of lines) if (l) pending.push(parse(l));
        if (pending.length > 1000) pending.splice(0, pending.length - 1000); // the browser only keeps the newest anyway
      },
      (code) => {
        send({ type: 'end', code });
        cleanup();
      },
    );
    const flush = setInterval(() => pending.length && send({ type: 'lines', lines: pending.splice(0) }), 250);
    const beat = setInterval(() => res.write(': ping\n\n'), 15_000);
    const limit = setTimeout(() => {
      send({ type: 'end', reason: 'Live view stopped after 30 minutes. Start it again to continue.' });
      cleanup();
    }, 30 * 60_000);
    function cleanup() {
      if (done) return;
      done = true;
      clearInterval(flush);
      clearInterval(beat);
      clearTimeout(limit);
      handle.close();
      liveStreams.set(id, Math.max(0, (liveStreams.get(id) ?? 1) - 1));
      res.end();
    }
    // The response closes when the browser goes away (req 'close' fires as soon as the request is read).
    res.on('close', cleanup);
    send({ type: 'start', path: source.path });
  }),
);

api.get(
  '/servers/:id/file',
  h(async (req, res) => {
    const s = await loadServer(req);
    const path = z.string().min(1).parse(req.query.path);
    const snap = await latestSnapshot(s._id);
    const f = snap?.files.find((x) => x.path === path);
    if (!f) throw new HttpError(404, 'File not in the latest discovery.');
    res.json({ path: f.path, realPath: f.realPath, text: f.text, utf8: f.utf8 });
  }),
);

/** FR-902: does this domain point to the server? Used live by the Add website form. */
api.get(
  '/servers/:id/dns',
  h(async (req, res) => {
    const s = await loadServer(req);
    const domain = z.string().trim().min(1).max(253).parse(req.query.domain);
    res.json(await domainCheck(s, domain));
  }),
);

/** FR-1301/1302: reload, restart, start or stop Nginx. Creates a change to preview and apply like any other. */
api.post(
  '/servers/:id/service',
  h(async (req, res) => {
    const s = await loadServer(req);
    const { action } = z.object({ action: z.enum(['reload', 'restart', 'start', 'stop']) }).parse(req.body);
    res.status(201).json(await created(req, await createServiceChange(s, action)));
  }),
);

/** Certificate spec §10: renew a Let's Encrypt certificate now (creates a change to preview). */
api.post(
  '/servers/:id/certificates/renew',
  h(async (req, res) => {
    const s = await loadServer(req);
    const { path } = z.object({ path: z.string().min(1).max(4096) }).parse(req.body);
    res.status(201).json(await created(req, await createRenewChange(s, path)));
  }),
);

/** HTTPS analysis of one website: blocks, current certificates (source, expiry, sharing), and the options that would work. */
api.get(
  '/servers/:id/websites/:wid/https',
  h(async (req, res) => {
    res.json(await websiteHttps(await loadServer(req), String(req.params.wid)));
  }),
);

/**
 * FR-902/903/907: enable HTTPS (Let's Encrypt or the operator's own certificate), or replace the
 * certificate of a site that already has it (PEM, .pfx/.p12, or a certificate already on the server).
 * Creates a change to preview.
 */
api.post(
  '/servers/:id/https',
  h(async (req, res) => {
    const s = await loadServer(req);
    // Register secrets first, so they are redacted even from validation errors.
    for (const k of ['privateKey', 'pfx', 'pfxPassword']) registerSecret(typeof req.body?.[k] === 'string' ? req.body[k] : undefined);
    const body = z
      .object({
        websiteId: z.string().max(100),
        method: z.enum(['letsencrypt', 'custom', 'pfx', 'existing']),
        email: z.string().trim().max(254).optional(),
        certificate: z.string().max(100_000).optional(),
        privateKey: z.string().max(20_000).optional(),
        chain: z.string().max(100_000).optional(),
        pfx: z.string().max(140_000).regex(/^[A-Za-z0-9+/=\s]*$/, 'The .pfx file must be sent as base64.').optional(),
        pfxPassword: z.string().max(1_000).optional(),
        certificatePath: z.string().max(4096).optional(),
        redirect: z.boolean().default(true),
        acknowledgeExternal: z.boolean().optional(),
      })
      .parse(req.body);
    const c = await createHttpsChange(s, { ...body, ...(body.email ? { email: body.email } : { email: undefined }) });
    res.status(201).json(await created(req, c));
  }),
);

/* ---------- changes ---------- */

const target = z.object({
  scheme: z.enum(['http', 'https']).default('http'),
  host: z.string().trim().min(1).max(253),
  port: z.coerce.number().int(),
  path: z.string().max(200).optional(),
});
const changeRequest = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set-proxy-target'), routeId: z.string().max(100), target }),
  z.object({ kind: z.literal('create-reverse-proxy'), domain: z.string().max(253), target, directory: z.string().max(500).optional() }),
  z.object({ kind: z.literal('remove-route'), routeId: z.string().max(100) }),
  z.object({ kind: z.literal('disable-website'), websiteId: z.string().max(100) }),
  z.object({ kind: z.literal('enable-website'), websiteId: z.string().max(100) }),
  z.object({ kind: z.literal('delete-website'), websiteId: z.string().max(100) }),
]);

type ChangeDoc = InstanceType<typeof Change>;

/** Permission needed to apply a change: from its risk; Nginx stop/start by action (FR-1302). */
export function permissionFor(c: ChangeDoc): Permission {
  const r = c.request as { kind?: string; action?: string } | undefined;
  if (r?.kind === 'service') return r.action === 'stop' ? 'changes.high' : r.action === 'reload' ? 'changes.low' : 'changes.medium';
  return permissionForRisk((c.risk as { level?: 'low' | 'medium' | 'high' } | undefined)?.level);
}

/** A freshly previewed change: remember who made it, audit-free (nothing happened on the server yet). */
async function created(req: Request, c: ChangeDoc) {
  const u = userOf(req);
  if (!can(u, 'changes.low')) {
    await Change.deleteOne({ _id: c._id }); // a role without change permissions leaves no preview behind
    requirePermission(u, 'changes.low', 'prepare changes');
  }
  await Change.updateOne({ _id: c._id }, { createdBy: { id: u._id, name: u.name, email: u.email } });
  c.set('createdBy', { id: u._id, name: u.name, email: u.email });
  return publicChange(c, u);
}

function publicChange(c: ChangeDoc, viewer?: UserDoc) {
  const needs = permissionFor(c);
  return {
    createdBy: c.createdBy?.name ? { name: c.createdBy.name, email: c.createdBy.email } : undefined,
    appliedBy: c.appliedBy?.name ? { name: c.appliedBy.name, email: c.appliedBy.email } : undefined,
    /** Whether the viewer's role may apply it, and why not (the API checks again on Apply). */
    ...(viewer ? { canApply: can(viewer, needs), ...(can(viewer, needs) ? {} : { applyBlockedReason: `Applying ${needs === 'changes.high' ? 'high-risk' : needs === 'changes.medium' ? 'medium-risk' : 'low-risk'} changes needs an administrator.` }) } : {}),
    id: String(c._id),
    serverId: String(c.serverId),
    summary: c.summary,
    diff: c.diff,
    warnings: c.warnings,
    files: ((c.files as { path: string; before: string | null; delete?: boolean; symlink?: unknown }[]) ?? []).map((f) => ({
      path: f.path,
      action: f.delete ? 'delete' : f.before === null ? 'create' : 'modify',
      symlink: f.symlink,
    })),
    status: c.status,
    steps: c.steps,
    error: c.error,
    backupDir: c.backupDir,
    restoreOf: c.restoreOf ? String(c.restoreOf) : undefined,
    confirmText: c.confirmText ?? undefined,
    kind: (c.request as { kind?: string } | undefined)?.kind,
    impact: c.impact ?? undefined,
    risk: c.risk ?? undefined,
    certificate: c.certificate ?? undefined,
    createdAt: (c as unknown as { createdAt: Date }).createdAt,
  };
}

api.post(
  '/servers/:id/changes',
  h(async (req, res) => {
    const s = await loadServer(req);
    const request = changeRequest.parse(req.body);
    const c = await createChange(s, request as never);
    res.status(201).json(await created(req, c));
  }),
);

api.get(
  '/servers/:id/changes',
  h(async (req, res) => {
    const s = await loadServer(req);
    const list = await Change.find({ serverId: s._id, status: { $ne: 'previewed' } }).sort({ createdAt: -1 }).limit(100);
    res.json(list.map((c) => publicChange(c, userOf(req))));
  }),
);

/** A change, if the logged-in user may open its server (404 otherwise, like a missing change). */
async function loadChange(req: Request, id = String(req.params.id)) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new HttpError(404, 'Change not found');
  const c = await Change.findById(id);
  if (!c) throw new HttpError(404, 'Change not found');
  try {
    await serverForUser(userOf(req), String(c.serverId), { allowDisabled: true });
  } catch (e) {
    if (e instanceof NotFound) throw new HttpError(404, 'Change not found');
    throw e;
  }
  return c;
}

api.get('/changes/:id', h(async (req, res) => res.json(publicChange(await loadChange(req), userOf(req)))));

api.post(
  '/changes/:id/apply',
  h(async (req, res) => {
    const c = await loadChange(req);
    if (c.status !== 'previewed') throw new HttpError(409, `This change is already ${c.status}.`);
    // Re-check at apply time: the environment may have been detected after this preview was made.
    try {
      assertModifiable(await latestSnapshot(c.serverId as Types.ObjectId));
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
    // Stop/restart and deleting a website need the name typed (FR-1302, US-606).
    if (c.confirmText) {
      const { confirm } = z.object({ confirm: z.string().optional() }).parse(req.body ?? {});
      if (confirm !== c.confirmText) throw new HttpError(400, `Type "${c.confirmText}" to confirm.`);
    }
    const server = await loadServer(req, String(c.serverId));
    const u = userOf(req);
    const needs = permissionFor(c);
    if (!can(u, needs)) throw new Forbidden(`Applying ${needs === 'changes.high' ? 'high-risk' : needs === 'changes.medium' ? 'medium-risk' : 'low-risk'} changes needs an administrator.`);
    await Change.updateOne({ _id: c._id }, { appliedBy: { id: u._id, name: u.name, email: u.email } });
    await audit('change.apply', `Applied: ${c.summary}`, { req, server, details: { changeId: String(c._id), risk: (c.risk as { level?: string } | undefined)?.level } });
    // Runs in the background: the pipeline finishes even if the browser goes away.
    void runChange(String(c._id))
      .then(async (ran) => {
        const done = await Change.findById(c._id);
        if (done && ran) await audit(`change.${done.status}`, `${done.status === 'applied' || done.status === 'applied-with-warnings' ? 'Change applied' : `Change ${done.status}`}: ${done.summary}${done.error ? ` — ${done.error}` : ''}`, { actor: { id: u._id, name: u.name, email: u.email }, server, details: { changeId: String(c._id) } });
        if (ran) await runDiscovery(server);
      })
      .catch((e) => log.warn('change run or re-discovery failed', { error: e }));
    res.status(202).json({ id: String(c._id) });
  }),
);

api.post(
  '/changes/:id/cancel',
  h(async (req, res) => {
    const c = await loadChange(req);
    requirePermission(userOf(req), 'changes.low', 'cancel changes');
    if (c.status === 'previewed') {
      await Change.updateOne({ _id: c._id }, { status: 'cancelled' });
      await purgeSecrets(c._id);
    }
    res.status(204).end();
  }),
);

api.post(
  '/changes/:id/restore',
  h(async (req, res) => {
    const c = await loadChange(req);
    const server = await loadServer(req, String(c.serverId));
    const r = await createRestore(server, String(c._id));
    res.status(201).json(await created(req, r));
  }),
);

/** Live pipeline progress over Server-Sent Events. Replays past steps first, so reconnecting is safe. */
api.get(
  '/changes/:id/events',
  h(async (req, res) => {
    const id = String(req.params.id);
    // Subscribe before reading the stored state, so a "done" between the two can't be missed.
    const live: { type: string }[] = [];
    let replayed = false;
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
    const cleanup = () => {
      clearInterval(heartbeat);
      changeEvents.off(id, onEvent);
      res.end();
    };
    const onEvent = (e: { type: string }) => {
      if (!replayed) return void live.push(e);
      send(e);
      if (e.type === 'done') cleanup();
    };
    changeEvents.on(id, onEvent);
    res.on('close', cleanup);

    const c = await loadChange(req, id).catch((e) => {
      // Not found / not yours: stop listening, and let the error handler answer (404), without a stream.
      clearInterval(heartbeat);
      changeEvents.off(id, onEvent);
      throw e;
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    for (const s of c.steps) send({ type: 'step', ...s.toObject() });
    replayed = true;
    if (c.status !== 'running' || live.some((e) => e.type === 'done')) {
      const fresh = await Change.findById(id);
      send({ type: 'done', status: fresh?.status ?? c.status, error: fresh?.error ?? c.error });
      return cleanup();
    }
    for (const e of live) send(e);
  }),
);

/* ---------- errors ---------- */

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') });
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof Forbidden) return res.status(403).json({ error: err.message, code: 'forbidden' });
  if (err instanceof NotFound) return res.status(404).json({ error: err.message });
  if (err instanceof ChangeRefused || err instanceof NotReady) return res.status(422).json({ error: err.message, ...('details' in err && Array.isArray(err.details) ? { details: err.details } : {}) });
  if (err instanceof HostKeyUnknown) return res.status(409).json({ error: 'Confirm the server host key first (Test connection).', hostKey: err.key });
  if (err instanceof HostKeyChanged) return res.status(409).json({ error: err.message, hostKey: err.key, expected: err.expected });
  if (err instanceof SshError) return res.status(502).json({ error: err.message });
  if (err instanceof CommandRefused) return res.status(403).json({ error: err.message });
  log.error('unhandled error', { error: err });
  res.status(500).json({ error: 'Unexpected error. Nothing was changed on the server by this request.' });
}
