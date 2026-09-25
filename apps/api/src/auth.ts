/**
 * Accounts and sessions. Passwords: scrypt (node:crypto, no native dependency). Sessions: a random
 * token in an HttpOnly, SameSite=Strict cookie; only its SHA-256 is stored. Sessions expire after
 * `idle` without use and at the latest after `max`. CSRF: SameSite=Strict plus the X-VNM-Request
 * header that app.ts requires on every state-changing request.
 */
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type BinaryLike, type ScryptOptions } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { DEFAULT_ROLE, permissionsOf, ROLES, serverIdsFor } from './access.js';
import { audit, actorOf } from './audit.js';
import { config } from './config.js';
import { publicUser, Server, Session, User, type ServerDoc, type UserDoc } from './models.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: UserDoc;
    sessionId?: string;
  }
}

export const COOKIE = 'vnm_session';

/* ---------- passwords ---------- */

const scrypt = (pw: BinaryLike, salt: BinaryLike, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((res, rej) => scryptCb(pw, salt, len, opts, (e, k) => (e ? rej(e) : res(k))));
const PARAMS = { N: 16384, r: 8, p: 1 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw.normalize('NFKC'), salt, 32, PARAMS);
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Used when the email is unknown, so a login takes as long either way (no user enumeration by timing). */
let dummyHash: Promise<string> | null = null;

/* ---------- sessions ---------- */

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

export function readCookie(req: Request, name = COOKIE): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

function setCookie(req: Request, res: Response, token: string, maxAgeMs: number) {
  const secure = config.cookieSecure ?? req.secure;
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`);
}
const clearCookie = (res: Response) => res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);

export async function createSession(req: Request, res: Response, user: UserDoc): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  await Session.create({
    tokenHash: sha(token),
    userId: user._id,
    expiresAt: new Date(now + config.sessionIdleMs),
    maxUntil: new Date(now + config.sessionMaxMs),
    userAgent: String(req.get('user-agent') ?? '').slice(0, 200),
    ip: req.ip,
  });
  setCookie(req, res, token, config.sessionIdleMs);
  return token;
}

/** Revokes every session of a user (password change, deactivation, role change), optionally keeping one. */
export async function revokeSessions(userId: Types.ObjectId | string, keepSessionId?: string): Promise<void> {
  await Session.deleteMany({ userId, ...(keepSessionId ? { _id: { $ne: keepSessionId } } : {}) });
}

/**
 * Loads the session from the cookie. Sets req.user for a valid session of an active user; refreshes
 * the idle expiry at most once a minute. Anything else leaves req.user unset.
 */
export async function sessionMiddleware(req: Request, res: Response, next: NextFunction) {
  try {
    const token = readCookie(req);
    if (token && token.length < 200) {
      const s = await Session.findOne({ tokenHash: sha(token) });
      const now = Date.now();
      if (s && s.expiresAt.getTime() > now && s.maxUntil.getTime() > now) {
        const u = (await User.findById(s.userId)) as UserDoc | null;
        if (u && u.status === 'active') {
          req.user = u;
          req.sessionId = String(s._id);
          if (s.expiresAt.getTime() - now < config.sessionIdleMs - 60_000) {
            const expiresAt = new Date(Math.min(now + config.sessionIdleMs, s.maxUntil.getTime()));
            await Session.updateOne({ _id: s._id }, { expiresAt });
            setCookie(req, res, token, expiresAt.getTime() - now);
          }
        }
      } else if (s) await Session.deleteOne({ _id: s._id });
    }
    next();
  } catch (e) {
    next(e);
  }
}

/** Everything under /api except the public auth endpoints needs a logged-in user. */
export function requireUser(req: Request, res: Response, next: NextFunction) {
  if (req.user) return next();
  res.status(401).json({ error: 'Please log in.', code: 'unauthenticated' });
}

/* ---------- login throttling ---------- */

const failures = new Map<string, { count: number; until: number }>();
const WINDOW = 15 * 60_000;
const LIMIT = 10;

function throttled(key: string): boolean {
  const f = failures.get(key);
  return !!f && f.until > Date.now() && f.count >= LIMIT;
}
function recordFailure(key: string) {
  const f = failures.get(key);
  const now = Date.now();
  failures.set(key, f && f.until > now ? { count: f.count + 1, until: f.until } : { count: 1, until: now + WINDOW });
  if (failures.size > 10_000) for (const [k, v] of failures) if (v.until < now) failures.delete(k);
}
export const resetLoginThrottle = () => failures.clear();

/* ---------- routes ---------- */

const email = z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.');
const password = z.string().min(10, 'Use at least 10 characters.').max(200, 'Use at most 200 characters.');
const name = z.string().trim().min(1, 'Enter your name.').max(100);

type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

export async function meView(u: UserDoc) {
  const ids = await serverIdsFor(u);
  const servers = ids === null ? await Server.find({}, { name: 1, host: 1 }) : await Server.find({ _id: { $in: ids } }, { name: 1, host: 1 });
  return { user: publicUser(u), roleLabel: ROLES[u.role]?.label ?? u.role, permissions: permissionsOf(u), allServers: ids === null, serverCount: servers.length };
}

export const authRouter = Router();

authRouter.get(
  '/me',
  h(async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please log in.', code: 'unauthenticated' });
    res.json(await meView(req.user));
  }),
);

/** Open signup: new accounts are Users with no servers until an admin assigns some. The first account becomes the admin. */
authRouter.post(
  '/signup',
  h(async (req, res) => {
    const body = z.object({ name, email, password }).parse(req.body);
    const key = `signup:${req.ip}`;
    if (throttled(key)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    if (await User.exists({ email: body.email })) {
      recordFailure(key);
      return res.status(409).json({ error: 'An account with this email already exists. Log in instead.' });
    }
    const first = (await User.estimatedDocumentCount()) === 0;
    let u: UserDoc;
    try {
      u = (await User.create({ email: body.email, name: body.name, passwordHash: await hashPassword(body.password), role: first ? 'admin' : DEFAULT_ROLE })) as UserDoc;
    } catch (e) {
      if ((e as { code?: number }).code === 11000) return res.status(409).json({ error: 'An account with this email already exists. Log in instead.' });
      throw e;
    }
    await createSession(req, res, u);
    await User.updateOne({ _id: u._id }, { lastLoginAt: new Date() });
    await audit('user.signup', `${u.email} signed up${first ? ' (first account: admin)' : ''}`, { actor: actorOf(u), req });
    res.status(201).json(await meView(u));
  }),
);

authRouter.post(
  '/login',
  h(async (req, res) => {
    const body = z.object({ email, password: z.string().min(1).max(200) }).parse(req.body);
    const key = `login:${req.ip}:${body.email}`;
    if (throttled(key)) return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
    const u = (await User.findOne({ email: body.email })) as UserDoc | null;
    dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
    const ok = await verifyPassword(body.password, u?.passwordHash ?? (await dummyHash));
    if (!u || !ok) {
      recordFailure(key);
      await audit('auth.login-failed', `Failed login for ${body.email}`, { req, details: { email: body.email } });
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    if (u.status !== 'active') return res.status(403).json({ error: 'This account is deactivated. Ask an administrator.' });
    failures.delete(key);
    await createSession(req, res, u);
    await User.updateOne({ _id: u._id }, { lastLoginAt: new Date() });
    await audit('auth.login', `${u.email} logged in`, { actor: actorOf(u), req });
    res.json(await meView(u));
  }),
);

authRouter.post(
  '/logout',
  h(async (req, res) => {
    const token = readCookie(req);
    if (token) await Session.deleteOne({ tokenHash: sha(token) });
    clearCookie(res);
    if (req.user) await audit('auth.logout', `${req.user.email} logged out`, { req });
    res.status(204).end();
  }),
);

authRouter.patch(
  '/me',
  h(async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please log in.', code: 'unauthenticated' });
    // Only the name: role, status and email are not self-service (no privilege escalation).
    const body = z.object({ name }).strict().parse(req.body);
    await User.updateOne({ _id: req.user._id }, { name: body.name });
    res.json(await meView((await User.findById(req.user._id)) as UserDoc));
  }),
);

authRouter.post(
  '/password',
  h(async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please log in.', code: 'unauthenticated' });
    const body = z.object({ current: z.string().min(1).max(200), next: password }).parse(req.body);
    if (!(await verifyPassword(body.current, req.user.passwordHash))) return res.status(400).json({ error: 'The current password is incorrect.' });
    await User.updateOne({ _id: req.user._id }, { passwordHash: await hashPassword(body.next) });
    await revokeSessions(req.user._id, req.sessionId); // other devices are logged out
    await audit('user.password', `${req.user.email} changed their password`, { req });
    res.status(204).end();
  }),
);

/** Servers the current user may open (all of them for admins). */
export async function visibleServers(u: UserDoc): Promise<ServerDoc[]> {
  const ids = await serverIdsFor(u);
  return (await Server.find(ids === null ? {} : { _id: { $in: ids } }).sort({ createdAt: 1 })) as ServerDoc[];
}
