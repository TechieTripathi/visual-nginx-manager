/** Server CRUD over HTTP (edit connection). Needs a local MongoDB (vnm_test_servers); skipped otherwise. */
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ssh/sessions.js', async () => (await import('./fakehost/fakehost.js')).sessionsMock);

const { createApp } = await import('../src/app.js');
const { encrypt, setMasterKeyForTests } = await import('../src/crypto.js');
const { Server } = await import('../src/models.js');
const { loginAs } = await import('./session.js');
let as: Awaited<ReturnType<typeof loginAs>>;

let mongoUp = true;
let http: HttpServer;
let base = '';

beforeAll(async () => {
  try {
    await mongoose.connect('mongodb://127.0.0.1:27017/vnm_test_servers', { serverSelectionTimeoutMS: 1500 });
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
});
beforeEach(async (t) => {
  if (!mongoUp) t.skip();
  await mongoose.connection.dropDatabase();
  as = await loginAs('admin');
});

const patch = (id: string, body: unknown) => as.fetch(`${base}/servers/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-vnm-request': '1' }, body: JSON.stringify(body) });

async function trustedServer() {
  return Server.create({
    name: 'prod',
    host: '203.0.113.5',
    port: 2222,
    username: 'deploy',
    authType: 'password',
    secret: encrypt('pw'),
    hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:abc', trustedAt: new Date() },
    privilege: 'sudo',
  });
}

describe('edit connection (PATCH /servers/:id)', () => {
  it('renames without touching port, host key or credentials', async () => {
    const s = await trustedServer();
    const r = await patch(String(s._id), { name: 'production' });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ name: 'production', port: 2222, hostKey: { fingerprint: 'SHA256:abc' }, privilege: 'sudo' });
    expect(JSON.stringify(body)).not.toContain('secret');
    const db = (await Server.findById(s._id))!;
    expect(db.port).toBe(2222);
    expect(db.secret).toBe(s.secret);
  });

  it('clears the trusted host key when the address changes', async () => {
    const s = await trustedServer();
    const body = await (await patch(String(s._id), { host: '203.0.113.9' })).json();
    expect(body).toMatchObject({ host: '203.0.113.9', port: 2222, hostKey: null, privilege: 'unknown' });
  });

  it('replaces credentials only when new ones are given, and validates input', async () => {
    const s = await trustedServer();
    await patch(String(s._id), { authType: 'password', password: 'new-pw' });
    const db = (await Server.findById(s._id))!;
    expect(db.secret).not.toBe(s.secret);
    expect((await patch(String(s._id), { username: 'bad;name' })).status).toBe(400);
    expect((await patch(String(s._id), { port: 70000 })).status).toBe(400);
  });
});
