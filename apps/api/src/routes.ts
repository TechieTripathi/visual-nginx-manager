import { ChangeRefused } from '@vnm/nginx';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { encrypt } from './crypto.js';
import { log, registerSecret } from './log.js';
import { Change, Lock, publicServer, Server, Snapshot, type ServerDoc } from './models.js';
import { changeEvents, runChange } from './pipeline.js';
import { createChange, createHttpsChange, createRestore, createServiceChange, domainCheck, latestSnapshot, NotReady, runDiscovery } from './services.js';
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

async function loadServer(id: string): Promise<ServerDoc> {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new HttpError(404, 'Server not found');
  const s = (await Server.findById(id)) as ServerDoc | null;
  if (!s) throw new HttpError(404, 'Server not found');
  return s;
}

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
  h(async (_req, res) => {
    const servers = (await Server.find().sort({ createdAt: 1 })) as ServerDoc[];
    res.json(servers.map(publicServer));
  }),
);

api.post(
  '/servers',
  h(async (req, res) => {
    const body = serverInput.parse(req.body);
    const creds = credentials(body);
    const s = await Server.create({ name: body.name, host: body.host, port: body.port, username: body.username, authType: body.authType, ...creds });
    res.status(201).json(publicServer(s as ServerDoc));
  }),
);

api.get(
  '/servers/:id',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
    res.json({ ...publicServer(s), sudoPasswordSet: hasSudoPassword(String(s._id)) });
  }),
);

api.patch(
  '/servers/:id',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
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
    res.json(publicServer((await Server.findById(s._id)) as ServerDoc));
  }),
);

api.delete(
  '/servers/:id',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
    forgetServer(String(s._id));
    await Promise.all([Snapshot.deleteMany({ serverId: s._id }), Change.deleteMany({ serverId: s._id }), Lock.deleteMany({ serverId: s._id })]);
    await Server.deleteOne({ _id: s._id });
    res.status(204).end();
  }),
);

/** FR-104: reachability, host key, authentication and access level, reported separately. */
api.post(
  '/servers/:id/test',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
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
    const s = await loadServer(String(req.params.id));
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
    const s = await loadServer(String(req.params.id));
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
    const s = await loadServer(String(req.params.id));
    const snap = await runDiscovery(s);
    res.status(201).json({ id: String(snap._id), finishedAt: snap.finishedAt });
  }),
);

api.get(
  '/servers/:id/snapshot',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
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
      canWrite: session?.remote.canWrite ?? false,
      privilege: session?.privilege ?? s.privilege,
    });
  }),
);

api.get(
  '/servers/:id/file',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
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
    const s = await loadServer(String(req.params.id));
    const domain = z.string().trim().min(1).max(253).parse(req.query.domain);
    res.json(await domainCheck(s, domain));
  }),
);

/** FR-1301/1302: reload, restart, start or stop Nginx. Creates a change to preview and apply like any other. */
api.post(
  '/servers/:id/service',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
    const { action } = z.object({ action: z.enum(['reload', 'restart', 'start', 'stop']) }).parse(req.body);
    res.status(201).json(publicChange(await createServiceChange(s, action)));
  }),
);

/** FR-902/903: enable HTTPS with Let's Encrypt or the operator's own certificate. Creates a change to preview. */
api.post(
  '/servers/:id/https',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
    // Register the key first, so it is redacted even from validation errors.
    registerSecret(typeof req.body?.privateKey === 'string' ? req.body.privateKey : undefined);
    const body = z
      .object({
        websiteId: z.string().max(100),
        method: z.enum(['letsencrypt', 'custom']),
        email: z.string().trim().max(254).optional(),
        certificate: z.string().max(100_000).optional(),
        privateKey: z.string().max(20_000).optional(),
        redirect: z.boolean().default(true),
      })
      .parse(req.body);
    const c = await createHttpsChange(s, { ...body, ...(body.email ? { email: body.email } : { email: undefined }) });
    res.status(201).json(publicChange(c));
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

function publicChange(c: InstanceType<typeof Change>) {
  return {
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
    createdAt: (c as unknown as { createdAt: Date }).createdAt,
  };
}

api.post(
  '/servers/:id/changes',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
    const request = changeRequest.parse(req.body);
    const c = await createChange(s, request as never);
    res.status(201).json(publicChange(c));
  }),
);

api.get(
  '/servers/:id/changes',
  h(async (req, res) => {
    const s = await loadServer(String(req.params.id));
    const list = await Change.find({ serverId: s._id, status: { $ne: 'previewed' } }).sort({ createdAt: -1 }).limit(100);
    res.json(list.map(publicChange));
  }),
);

async function loadChange(id: string) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new HttpError(404, 'Change not found');
  const c = await Change.findById(id);
  if (!c) throw new HttpError(404, 'Change not found');
  return c;
}

api.get('/changes/:id', h(async (req, res) => res.json(publicChange(await loadChange(String(req.params.id))))));

api.post(
  '/changes/:id/apply',
  h(async (req, res) => {
    const c = await loadChange(String(req.params.id));
    if (c.status !== 'previewed') throw new HttpError(409, `This change is already ${c.status}.`);
    // Stop/restart and deleting a website need the name typed (FR-1302, US-606).
    if (c.confirmText) {
      const { confirm } = z.object({ confirm: z.string().optional() }).parse(req.body ?? {});
      if (confirm !== c.confirmText) throw new HttpError(400, `Type "${c.confirmText}" to confirm.`);
    }
    const server = await loadServer(String(c.serverId));
    // Runs in the background: the pipeline finishes even if the browser goes away.
    void runChange(String(c._id))
      .then(async (ran) => {
        if (ran) await runDiscovery(server);
      })
      .catch((e) => log.warn('change run or re-discovery failed', { error: e }));
    res.status(202).json({ id: String(c._id) });
  }),
);

api.post(
  '/changes/:id/cancel',
  h(async (req, res) => {
    const c = await loadChange(String(req.params.id));
    if (c.status === 'previewed') await Change.updateOne({ _id: c._id }, { status: 'cancelled' });
    res.status(204).end();
  }),
);

api.post(
  '/changes/:id/restore',
  h(async (req, res) => {
    const c = await loadChange(String(req.params.id));
    const server = await loadServer(String(c.serverId));
    const r = await createRestore(server, String(c._id));
    res.status(201).json(publicChange(r));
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
    req.on('close', cleanup);

    const c = await loadChange(id).catch((e) => {
      cleanup();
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
  if (err instanceof ChangeRefused || err instanceof NotReady) return res.status(422).json({ error: err.message });
  if (err instanceof HostKeyUnknown) return res.status(409).json({ error: 'Confirm the server host key first (Test connection).', hostKey: err.key });
  if (err instanceof HostKeyChanged) return res.status(409).json({ error: err.message, hostKey: err.key, expected: err.expected });
  if (err instanceof SshError) return res.status(502).json({ error: err.message });
  if (err instanceof CommandRefused) return res.status(403).json({ error: err.message });
  log.error('unhandled error', { error: err });
  res.status(500).json({ error: 'Unexpected error. Nothing was changed on the server by this request.' });
}
