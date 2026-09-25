/**
 * Accounts, sessions, roles and server isolation over HTTP, against the TEST-ONLY simulated server.
 * Needs a local MongoDB (vnm_test_auth); skipped otherwise.
 */
import { randomBytes } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHost, destroyFakeHost, fake } from './fakehost/fakehost.js';

vi.mock('../src/ssh/sessions.js', async () => (await import('./fakehost/fakehost.js')).sessionsMock);

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const { encrypt, setMasterKeyForTests } = await import('../src/crypto.js');
const { Audit, Change, Server, Session, User } = await import('../src/models.js');
const { resetLoginThrottle } = await import('../src/auth.js');
const { runDiscovery } = await import('../src/services.js');

let mongoUp = true;
let http: HttpServer;
let base = '';

beforeAll(async () => {
  try {
    await mongoose.connect('mongodb://127.0.0.1:27017/vnm_test_auth', { serverSelectionTimeoutMS: 1500 });
  } catch {
    mongoUp = false;
    return;
  }
  setMasterKeyForTests(randomBytes(32));
  http = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api`;
});
afterAll(async () => {
  if (!mongoUp) return;
  http.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  destroyFakeHost();
});
beforeEach(async (t) => {
  if (!mongoUp) t.skip();
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Session.init()]);
  resetLoginThrottle();
});

/** A browser: keeps the session cookie between requests, like the web app. */
function browser() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'x-vnm-request': '1', 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) cookie = /Max-Age=0/.test(set) ? '' : set.split(';')[0]!;
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null, setCookie: set };
  };
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b: unknown = {}) => call('POST', p, b),
    patch: (p: string, b: unknown) => call('PATCH', p, b),
    put: (p: string, b: unknown) => call('PUT', p, b),
    del: (p: string) => call('DELETE', p),
    get cookie() {
      return cookie;
    },
    set cookie(c: string) {
      cookie = c;
    },
  };
}

const PW = 'correct horse battery';
async function signup(name: string, email: string) {
  const b = browser();
  const r = await b.post('/auth/signup', { name, email, password: PW });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return Object.assign(b, { id: r.body.user.id as string });
}

describe('signup, login, logout, sessions', () => {
  it('the first account is the admin; later signups are users; duplicates are refused', async () => {
    const a = browser();
    const r = await a.post('/auth/signup', { name: 'Ada', email: 'Ada@Example.com', password: PW });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ email: 'ada@example.com', role: 'admin' });
    expect(r.body.user.passwordHash).toBeUndefined();
    expect(r.setCookie).toMatch(/^vnm_session=[\w-]{40,}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    // Asking for a role at signup is ignored: no privilege escalation.
    const bob = await browser().post('/auth/signup', { name: 'Bob', email: 'bob@example.com', password: PW, role: 'admin' });
    expect(bob.body.user.role).toBe('user');
    expect((await browser().post('/auth/signup', { name: 'Bob 2', email: 'BOB@example.com', password: PW })).status).toBe(409);
    expect((await browser().post('/auth/signup', { name: 'Eve', email: 'eve@example.com', password: 'short' })).body.error).toContain('at least 10 characters');
    const stored = await User.findOne({ email: 'ada@example.com' });
    expect(stored!.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(stored!.passwordHash).not.toContain(PW);
  });

  it('login: the same error for a wrong password and an unknown email; the session survives requests', async () => {
    await signup('Ada', 'ada@example.com');
    const b = browser();
    const wrong = await b.post('/auth/login', { email: 'ada@example.com', password: 'nope nope nope' });
    const unknown = await b.post('/auth/login', { email: 'nobody@example.com', password: 'nope nope nope' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error).toBe(unknown.body.error);
    expect(JSON.stringify(await Audit.find({ action: 'auth.login-failed' }))).not.toContain('nope nope');
    expect((await b.get('/servers')).status).toBe(401);
    expect((await b.post('/auth/login', { email: 'ADA@example.com', password: PW })).status).toBe(200);
    expect((await b.get('/auth/me')).body).toMatchObject({ user: { email: 'ada@example.com' }, permissions: expect.arrayContaining(['users.manage']) });
    expect((await b.get('/servers')).status).toBe(200);
  });

  it('logout ends access at once; expired and forged sessions are rejected', async () => {
    const a = await signup('Ada', 'ada@example.com');
    const kept = a.cookie;
    expect((await a.post('/auth/logout')).status).toBe(204);
    expect(a.cookie).toBe('');
    a.cookie = kept; // replaying the old cookie after logout
    expect((await a.get('/servers')).status).toBe(401);

    const b = await signup('Bob', 'bob@example.com');
    await Session.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
    expect((await b.get('/auth/me')).status).toBe(401);
    const c = await signup('Cy', 'cy@example.com');
    await Session.updateMany({}, { maxUntil: new Date(Date.now() - 1000) });
    expect((await c.get('/servers')).status).toBe(401);
    c.cookie = 'vnm_session=forged';
    expect((await c.get('/servers')).body).toMatchObject({ code: 'unauthenticated' });
  });

  it('too many failed logins are throttled', async () => {
    await signup('Ada', 'ada@example.com');
    const b = browser();
    for (let i = 0; i < 10; i++) await b.post('/auth/login', { email: 'ada@example.com', password: 'wrong wrong' });
    expect((await b.post('/auth/login', { email: 'ada@example.com', password: PW })).status).toBe(429);
  });

  it('users can rename themselves and change their password, but not their role', async () => {
    await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    const other = browser();
    await other.post('/auth/login', { email: 'bob@example.com', password: PW });
    expect((await bob.patch('/auth/me', { name: 'Robert' })).body.user.name).toBe('Robert');
    expect((await bob.patch('/auth/me', { role: 'admin' })).status).toBe(400);
    expect((await bob.post('/auth/password', { current: 'wrong', next: 'a new long password' })).status).toBe(400);
    expect((await bob.post('/auth/password', { current: PW, next: 'a new long password' })).status).toBe(204);
    expect((await bob.get('/auth/me')).status).toBe(200); // this session stays
    expect((await other.get('/auth/me')).status).toBe(401); // other sessions end
  });
});

describe('roles', () => {
  it('users cannot reach admin APIs or manage servers; admins can', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    for (const r of [await bob.get('/admin/users'), await bob.get('/admin/stats'), await bob.get('/admin/audit'), await bob.patch(`/admin/users/${bob.id}`, { role: 'admin' })]) {
      expect(r.status).toBe(403);
    }
    expect((await bob.post('/servers', { name: 'x', host: '10.0.0.1', username: 'root', authType: 'password', password: 'x' })).status).toBe(403);
    expect((await admin.get('/admin/users')).body.map((u: { email: string }) => u.email)).toEqual(['ada@example.com', 'bob@example.com']);
    expect((await admin.patch(`/admin/users/${bob.id}`, { role: 'admin' })).body.role).toBe('admin');
    expect((await bob.get('/admin/users')).status).toBe(200); // the new role applies on the next request
  });

  it('keeps at least one active admin and refuses changing your own role', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    expect((await admin.patch(`/admin/users/${admin.id}`, { role: 'user' })).status).toBe(409);
    const bob = await signup('Bob', 'bob@example.com');
    await admin.patch(`/admin/users/${bob.id}`, { role: 'admin' });
    // Bob (admin) may demote Ada now that another admin exists…
    expect((await bob.patch(`/admin/users/${admin.id}`, { role: 'user' })).status).toBe(200);
    // …but not delete or disable himself, the last admin.
    expect((await bob.del(`/admin/users/${bob.id}`)).status).toBe(409);
  });

  it('deactivating a user ends their sessions immediately', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    expect((await admin.patch(`/admin/users/${bob.id}`, { status: 'disabled' })).status).toBe(200);
    expect((await bob.get('/servers')).status).toBe(401);
    expect((await browser().post('/auth/login', { email: 'bob@example.com', password: PW })).status).toBe(403);
  });
});

describe('server isolation', () => {
  beforeEach(() => {
    createFakeHost();
    config.backupRoot = join(fake.root, 'backups');
  });
  const newServer = (name: string) => Server.create({ name, host: '127.0.0.1', username: 'root', authType: 'password', secret: encrypt('x') });

  it('users see and open only assigned servers; others look like they do not exist', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    const a = await newServer('A');
    const b = await newServer('B');
    expect((await bob.get('/servers')).body).toEqual([]);
    expect((await admin.get('/servers')).body.map((s: { name: string }) => s.name)).toEqual(['A', 'B']);

    expect((await admin.put(`/admin/users/${bob.id}/servers`, { serverIds: [String(a._id)] })).status).toBe(200);
    expect((await bob.get('/servers')).body.map((s: { name: string }) => s.name)).toEqual(['A']);
    expect((await bob.get(`/servers/${a._id}`)).status).toBe(200);
    const missing = await bob.get(`/servers/${new mongoose.Types.ObjectId()}`);
    for (const path of ['', '/snapshot', '/certificates', '/logs', '/changes', '/file?path=/etc/nginx/nginx.conf', '/websites/x/https']) {
      const r = await bob.get(`/servers/${b._id}${path}`);
      expect(r.status, path).toBe(404);
      if (path === '') expect(r.body).toEqual(missing.body); // no way to tell "exists" from "not yours"
    }
    for (const [path, body] of [['/discover', {}], ['/changes', { kind: 'disable-website', websiteId: 'x' }], ['/service', { action: 'reload' }], ['/https', { websiteId: 'x', method: 'letsencrypt' }], ['/test', {}]] as const) {
      expect((await bob.post(`/servers/${b._id}${path}`, body)).status, path).toBe(404);
    }
    // Removing access takes effect on the very next request.
    await admin.put(`/admin/users/${bob.id}/servers`, { serverIds: [] });
    expect((await bob.get(`/servers/${a._id}`)).status).toBe(404);
  });

  it("changes of another server can't be read, applied, cancelled or streamed by id", async () => {
    await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    const b = await newServer('B');
    await runDiscovery(b as never);
    const c = await Change.create({ serverId: b._id, snapshotId: new mongoose.Types.ObjectId(), request: { kind: 'service', action: 'reload' }, summary: 'Reload B', diff: '', warnings: [], files: [], expected: [], baseHashes: {} });
    for (const r of [await bob.get(`/changes/${c._id}`), await bob.post(`/changes/${c._id}/apply`), await bob.post(`/changes/${c._id}/cancel`), await bob.post(`/changes/${c._id}/restore`), await bob.get(`/changes/${c._id}/events`)]) {
      expect(r.status).toBe(404);
    }
    expect((await Change.findById(c._id))!.status).toBe('previewed');
  });

  it('applying needs the permission for the change\'s risk: a user may reload but not stop Nginx', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    const a = await newServer('A');
    await admin.put(`/admin/users/${bob.id}/servers`, { serverIds: [String(a._id)] });
    await runDiscovery(a as never);
    const stop = await bob.post(`/servers/${a._id}/service`, { action: 'stop' });
    expect(stop.status).toBe(201);
    expect(stop.body).toMatchObject({ canApply: false, applyBlockedReason: expect.stringContaining('needs an administrator'), createdBy: { name: 'Bob' } });
    const refused = await bob.post(`/changes/${stop.body.id}/apply`, { confirm: stop.body.confirmText });
    expect(refused.status).toBe(403);
    expect((await Change.findById(stop.body.id))!.status).toBe('previewed');
    const reload = await bob.post(`/servers/${a._id}/service`, { action: 'reload' });
    expect(reload.body.canApply).toBe(true);
    expect((await bob.post(`/changes/${reload.body.id}/apply`, { confirm: reload.body.confirmText })).status).toBe(202);
    await vi.waitFor(async () => expect((await Change.findById(reload.body.id))!.status).not.toMatch(/previewed|running/), { timeout: 10_000 });
    expect((await Change.findById(reload.body.id))!.appliedBy).toMatchObject({ name: 'Bob', email: 'bob@example.com' });
    // Only admins manage the connection.
    expect((await bob.patch(`/servers/${a._id}`, { name: 'renamed' })).status).toBe(403);
    expect((await bob.post(`/servers/${a._id}/trust`, { fingerprint: 'SHA256:x' })).status).toBe(403);
  });

  it('a disabled server refuses work for everyone until enabled again', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    const a = await newServer('A');
    await admin.patch(`/admin/servers/${a._id}`, { disabled: true });
    expect((await admin.get(`/servers/${a._id}/snapshot`)).status).toBe(403);
    await admin.patch(`/admin/servers/${a._id}`, { disabled: false });
    expect((await admin.get(`/servers/${a._id}/snapshot`)).status).toBe(200);
  });

  it('role changes, server access and applies are in the audit log', async () => {
    const admin = await signup('Ada', 'ada@example.com');
    const bob = await signup('Bob', 'bob@example.com');
    const a = await newServer('A');
    await admin.put(`/admin/users/${bob.id}/servers`, { serverIds: [String(a._id)] });
    await admin.patch(`/admin/users/${bob.id}`, { role: 'admin' });
    const log = (await admin.get('/admin/audit')).body.entries.map((e: { action: string; summary: string; actor: { email: string } }) => [e.action, e.summary, e.actor?.email]);
    expect(log).toEqual(
      expect.arrayContaining([
        ['user.role', 'Changed role of bob@example.com: user → admin', 'ada@example.com'],
        ['server.access-granted', 'Gave bob@example.com access to A', 'ada@example.com'],
        ['user.signup', 'bob@example.com signed up', 'bob@example.com'],
      ]),
    );
    const stats = (await admin.get('/admin/stats')).body;
    expect(stats.users).toMatchObject({ total: 2, active: 2, byRole: { admin: 2, user: 0 } });
    expect(stats.servers).toMatchObject({ total: 1, neverConnected: expect.any(Number) });
  });
});
