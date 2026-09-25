/**
 * Admin API: dashboard numbers, users (role, status, server access), servers (access, disable),
 * roles, audit log and system settings. Every route checks its permission server-side; the admin
 * pages in the web app only mirror these checks.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS, requirePermission, ROLES, type Permission } from './access.js';
import { audit } from './audit.js';
import { revokeSessions } from './auth.js';
import { config } from './config.js';
import { Audit, publicServer, publicUser, Server, Session, User, UserServer, type ServerDoc, type UserDoc } from './models.js';
import { forgetServer } from './ssh/sessions.js';

type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
const guard = (p: Permission, what: string) => (req: Request, _res: Response, next: NextFunction) => {
  try {
    requirePermission(req.user!, p, what);
    next();
  } catch (e) {
    next(e);
  }
};

class AdminError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const oid = z.string().regex(/^[a-f0-9]{24}$/, 'invalid id');
const me = (req: Request) => req.user!;
const DAY = 86_400_000;

async function loadUser(id: string): Promise<UserDoc> {
  const u = oid.safeParse(id).success ? ((await User.findById(id)) as UserDoc | null) : null;
  if (!u) throw new AdminError(404, 'User not found');
  return u;
}
async function loadServer(id: string): Promise<ServerDoc> {
  const s = oid.safeParse(id).success ? ((await Server.findById(id)) as ServerDoc | null) : null;
  if (!s) throw new AdminError(404, 'Server not found');
  return s;
}

/** Refuses changes that would leave no active admin (nobody could manage VNM any more). */
async function keepAnAdmin(target: UserDoc, next: { role?: string; status?: string; deleted?: boolean }) {
  const losesAdmin = target.role === 'admin' && target.status === 'active' && (next.deleted || (next.role && next.role !== 'admin') || next.status === 'disabled');
  if (!losesAdmin) return;
  const others = await User.countDocuments({ _id: { $ne: target._id }, role: 'admin', status: 'active' });
  if (others === 0) throw new AdminError(409, 'This is the only active admin. Make another user an admin first.');
}

const serverStatus = (s: ServerDoc, now = Date.now()) =>
  s.disabled ? 'disabled' : !s.lastConnectedAt ? 'never-connected' : now - new Date(s.lastConnectedAt).getTime() < DAY ? 'connected-recently' : 'not-connected-recently';

export const adminRouter = Router();

/* ---------- dashboard ---------- */

adminRouter.get(
  '/stats',
  guard('users.manage', 'see the admin dashboard'),
  h(async (_req, res) => {
    const [users, servers, recentUsers, recent] = await Promise.all([
      User.find({}, { role: 1, status: 1, createdAt: 1 }),
      Server.find() as unknown as Promise<ServerDoc[]>,
      User.find({ createdAt: { $gte: new Date(Date.now() - 7 * DAY) } }).sort({ createdAt: -1 }).limit(10),
      Audit.find({ action: { $not: /^auth\./ } }).sort({ at: -1 }).limit(10),
    ]);
    const byRole = Object.fromEntries(Object.keys(ROLES).map((r) => [r, users.filter((u) => u.role === r).length]));
    const status = servers.map((s) => serverStatus(s));
    const activeSessions = await Session.distinct('userId', { expiresAt: { $gt: new Date() } });
    res.json({
      users: { total: users.length, active: users.filter((u) => u.status === 'active').length, disabled: users.filter((u) => u.status === 'disabled').length, byRole, signedInNow: activeSessions.length },
      servers: {
        total: servers.length,
        connectedRecently: status.filter((x) => x === 'connected-recently').length,
        notConnectedRecently: status.filter((x) => x === 'not-connected-recently').length,
        neverConnected: status.filter((x) => x === 'never-connected').length,
        disabled: status.filter((x) => x === 'disabled').length,
      },
      recentSignups: recentUsers.map((u) => publicUser(u as UserDoc)),
      recentActivity: recent.map(publicAudit),
    });
  }),
);

/* ---------- users ---------- */

adminRouter.get(
  '/users',
  guard('users.manage', 'manage users'),
  h(async (req, res) => {
    const q = z.object({ q: z.string().max(100).optional(), role: z.string().max(40).optional(), status: z.enum(['active', 'disabled']).optional() }).parse(req.query);
    const filter: Record<string, unknown> = {};
    if (q.role) filter.role = q.role;
    if (q.status) filter.status = q.status;
    if (q.q) {
      const re = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ email: re }, { name: re }];
    }
    const users = (await User.find(filter).sort({ createdAt: 1 }).limit(500)) as UserDoc[];
    const counts = await UserServer.aggregate<{ _id: Types.ObjectId; n: number }>([{ $group: { _id: '$userId', n: { $sum: 1 } } }]);
    const n = new Map(counts.map((c) => [String(c._id), c.n]));
    res.json(users.map((u) => ({ ...publicUser(u), serverCount: n.get(String(u._id)) ?? 0 })));
  }),
);

adminRouter.get(
  '/users/:uid',
  guard('users.manage', 'manage users'),
  h(async (req, res) => {
    const u = await loadUser(String(req.params.uid));
    const access = await UserServer.find({ userId: u._id });
    const sessions = await Session.countDocuments({ userId: u._id, expiresAt: { $gt: new Date() } });
    res.json({ ...publicUser(u), servers: access.map((a) => ({ serverId: String(a.serverId), assignedAt: a.assignedAt })), activeSessions: sessions });
  }),
);

adminRouter.patch(
  '/users/:uid',
  guard('users.manage', 'manage users'),
  h(async (req, res) => {
    const u = await loadUser(String(req.params.uid));
    const body = z.object({ role: z.string().refine((r) => r in ROLES, 'unknown role').optional(), status: z.enum(['active', 'disabled']).optional(), name: z.string().trim().min(1).max(100).optional() }).strict().parse(req.body);
    if (String(u._id) === String(me(req)._id) && (body.role || body.status)) throw new AdminError(409, 'You cannot change your own role or status. Ask another admin.');
    await keepAnAdmin(u, body);
    await User.updateOne({ _id: u._id }, body);
    if (body.status === 'disabled') await revokeSessions(u._id); // loses access immediately
    if (body.role && body.role !== u.role) await audit('user.role', `Changed role of ${u.email}: ${u.role} → ${body.role}`, { req, details: { userId: String(u._id), from: u.role, to: body.role } });
    if (body.status && body.status !== u.status) await audit('user.status', `${body.status === 'disabled' ? 'Deactivated' : 'Activated'} ${u.email}`, { req, details: { userId: String(u._id) } });
    if (body.name && body.name !== u.name) await audit('user.edit', `Renamed ${u.email}: ${u.name} → ${body.name}`, { req });
    res.json(publicUser((await User.findById(u._id)) as UserDoc));
  }),
);

adminRouter.delete(
  '/users/:uid',
  guard('users.manage', 'manage users'),
  h(async (req, res) => {
    const u = await loadUser(String(req.params.uid));
    if (String(u._id) === String(me(req)._id)) throw new AdminError(409, 'You cannot delete your own account.');
    await keepAnAdmin(u, { deleted: true });
    await Promise.all([Session.deleteMany({ userId: u._id }), UserServer.deleteMany({ userId: u._id }), User.deleteOne({ _id: u._id })]);
    await audit('user.delete', `Deleted user ${u.email}`, { req, details: { userId: String(u._id) } });
    res.status(204).end();
  }),
);

/** Sets exactly which servers a user may open (replaces the previous assignments). */
adminRouter.put(
  '/users/:uid/servers',
  guard('users.manage', 'manage server access'),
  h(async (req, res) => {
    const u = await loadUser(String(req.params.uid));
    const { serverIds } = z.object({ serverIds: z.array(oid).max(1000) }).parse(req.body);
    const exists = new Set((await Server.find({ _id: { $in: serverIds } }, { _id: 1 })).map((s) => String(s._id)));
    const unknown = serverIds.filter((id) => !exists.has(id));
    if (unknown.length) throw new AdminError(400, 'Some servers no longer exist. Refresh and try again.');
    const before = new Set((await UserServer.find({ userId: u._id })).map((a) => String(a.serverId)));
    const want = new Set(serverIds);
    const added = [...want].filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !want.has(id));
    await UserServer.deleteMany({ userId: u._id, serverId: { $in: removed } });
    if (added.length) await UserServer.insertMany(added.map((serverId) => ({ userId: u._id, serverId, assignedBy: me(req)._id })), { ordered: false });
    const names = new Map((await Server.find({ _id: { $in: [...added, ...removed] } }, { name: 1 })).map((s) => [String(s._id), s.name]));
    for (const id of added) await audit('server.access-granted', `Gave ${u.email} access to ${names.get(id)}`, { req, server: { _id: id, name: names.get(id) }, details: { userId: String(u._id) } });
    for (const id of removed) await audit('server.access-removed', `Removed ${u.email}'s access to ${names.get(id) ?? 'a server'}`, { req, server: { _id: id, name: names.get(id) }, details: { userId: String(u._id) } });
    res.json({ serverIds: [...want] });
  }),
);

/* ---------- servers ---------- */

adminRouter.get(
  '/servers',
  guard('servers.manage', 'manage servers'),
  h(async (_req, res) => {
    const servers = (await Server.find().sort({ createdAt: 1 })) as ServerDoc[];
    const access = await UserServer.find();
    const users = new Map((await User.find({ _id: { $in: access.map((a) => a.userId) } }, { name: 1, email: 1 })).map((u) => [String(u._id), { id: String(u._id), name: u.name, email: u.email }]));
    res.json(
      servers.map((s) => ({
        ...publicServer(s),
        status: serverStatus(s),
        users: access.filter((a) => String(a.serverId) === String(s._id)).map((a) => users.get(String(a.userId))).filter(Boolean),
      })),
    );
  }),
);

/** Sets exactly which (non-admin) users may open a server. */
adminRouter.put(
  '/servers/:sid/users',
  guard('users.manage', 'manage server access'),
  h(async (req, res) => {
    const s = await loadServer(String(req.params.sid));
    const { userIds } = z.object({ userIds: z.array(oid).max(5000) }).parse(req.body);
    const exists = new Set((await User.find({ _id: { $in: userIds } }, { _id: 1 })).map((u) => String(u._id)));
    if (userIds.some((id) => !exists.has(id))) throw new AdminError(400, 'Some users no longer exist. Refresh and try again.');
    const before = new Set((await UserServer.find({ serverId: s._id })).map((a) => String(a.userId)));
    const want = new Set(userIds);
    const added = [...want].filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !want.has(id));
    await UserServer.deleteMany({ serverId: s._id, userId: { $in: removed } });
    if (added.length) await UserServer.insertMany(added.map((userId) => ({ userId, serverId: s._id, assignedBy: me(req)._id })), { ordered: false });
    const emails = new Map((await User.find({ _id: { $in: [...added, ...removed] } }, { email: 1 })).map((u) => [String(u._id), u.email]));
    for (const id of added) await audit('server.access-granted', `Gave ${emails.get(id)} access to ${s.name}`, { req, server: s, details: { userId: id } });
    for (const id of removed) await audit('server.access-removed', `Removed ${emails.get(id) ?? 'a deleted user'}'s access to ${s.name}`, { req, server: s, details: { userId: id } });
    res.json({ userIds: [...want] });
  }),
);

adminRouter.patch(
  '/servers/:sid',
  guard('servers.manage', 'manage servers'),
  h(async (req, res) => {
    const s = await loadServer(String(req.params.sid));
    const { disabled } = z.object({ disabled: z.boolean() }).strict().parse(req.body);
    await Server.updateOne({ _id: s._id }, { disabled });
    if (disabled) forgetServer(String(s._id)); // close the SSH session and forget the sudo password
    await audit(disabled ? 'server.disable' : 'server.enable', `${disabled ? 'Disabled' : 'Enabled'} server ${s.name}`, { req, server: s });
    res.json(publicServer((await Server.findById(s._id)) as ServerDoc));
  }),
);

/* ---------- roles, audit, settings ---------- */

adminRouter.get(
  '/roles',
  guard('users.manage', 'see roles'),
  h(async (_req, res) => {
    const counts = await User.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$role', n: { $sum: 1 } } }]);
    res.json({
      permissions: Object.entries(PERMISSIONS).map(([id, description]) => ({ id, description })),
      roles: Object.entries(ROLES).map(([id, r]) => ({ id, ...r, users: counts.find((c) => c._id === id)?.n ?? 0 })),
    });
  }),
);

function publicAudit(a: InstanceType<typeof Audit>) {
  return {
    id: String(a._id),
    at: a.at,
    action: a.action,
    summary: a.summary,
    actor: a.actor?.email ? { name: a.actor.name, email: a.actor.email } : null,
    server: a.serverId ? { id: String(a.serverId), name: a.serverName } : null,
    details: a.details ?? undefined,
    ip: a.ip,
  };
}

adminRouter.get(
  '/audit',
  guard('audit.view', 'read the audit log'),
  h(async (req, res) => {
    const q = z
      .object({ action: z.string().max(60).optional(), actor: z.string().max(254).optional(), serverId: oid.optional(), before: z.coerce.date().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    const filter: Record<string, unknown> = {};
    if (q.action) filter.action = new RegExp(`^${q.action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    if (q.actor) filter['actor.email'] = q.actor.toLowerCase();
    if (q.serverId) filter.serverId = q.serverId;
    if (q.before) filter.at = { $lt: q.before };
    const rows = await Audit.find(filter).sort({ at: -1 }).limit(q.limit + 1);
    res.json({ entries: rows.slice(0, q.limit).map(publicAudit), more: rows.length > q.limit });
  }),
);

adminRouter.get(
  '/settings',
  guard('audit.view', 'see system settings'),
  h(async (_req, res) => {
    // Read-only view of the effective settings; they are changed through VNM_* environment variables.
    res.json([
      { name: 'Listen address', value: `${config.host}:${config.port}`, env: 'VNM_HOST, VNM_PORT' },
      { name: 'Session idle timeout', value: `${config.sessionIdleMs / 3600_000} hours`, env: 'VNM_SESSION_IDLE_HOURS' },
      { name: 'Session maximum length', value: `${config.sessionMaxMs / DAY} days`, env: 'VNM_SESSION_MAX_DAYS' },
      { name: 'Secure cookies', value: config.cookieSecure === undefined ? 'when served over HTTPS' : config.cookieSecure ? 'always' : 'never', env: 'VNM_COOKIE_SECURE' },
      { name: 'Behind a reverse proxy', value: config.trustProxy ?? 'no', env: 'VNM_TRUST_PROXY' },
      { name: 'Certificate alert days', value: config.alertDays.join(' / '), env: 'VNM_CERT_ALERT_DAYS' },
      { name: 'Uploaded certificate folder', value: config.sslDirForced ? config.sslDir : `server convention, else ${config.sslDir}`, env: 'VNM_SSL_DIR' },
      { name: 'Backups on servers', value: `${config.backupRoot} (keeps ${config.backupsToKeep})`, env: '' },
      { name: "Let's Encrypt staging", value: process.env.VNM_LE_STAGING ? 'yes (test certificates)' : 'no', env: 'VNM_LE_STAGING' },
    ]);
  }),
);

export function adminErrors(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (err instanceof AdminError) return res.status(err.status).json({ error: err.message });
  next(err);
}
