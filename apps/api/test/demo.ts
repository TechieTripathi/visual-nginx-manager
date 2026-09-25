/**
 * `npm run demo`: the full VNM app against a simulated server (no SSH, no real Nginx, nothing outside
 * a temp directory is touched). Uses the `vnm_demo` MongoDB database, reset on every start.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { encrypt, loadMasterKey } from '../src/crypto.js';
import { log } from '../src/log.js';
import { Server } from '../src/models.js';
import { setSessionFactoryForTests } from '../src/ssh/sessions.js';
import { createFakeHost } from './fakehost/fakehost.js';

const keyDir = mkdtempSync(join(tmpdir(), 'vnmdemo-key'));
loadMasterKey(join(keyDir, 'master.key'));
await mongoose.connect(process.env.VNM_DEMO_MONGO_URL ?? 'mongodb://127.0.0.1:27017/vnm_demo', { serverSelectionTimeoutMS: 5000 });
await mongoose.connection.dropDatabase();

const host = createFakeHost();
config.backupRoot = join(host.root, 'backups');

const demo = await Server.create({
  name: 'demo-server',
  host: '127.0.0.1',
  port: config.port, // "Reachable" check connects to the demo API itself
  username: 'root',
  authType: 'password',
  secret: encrypt('demo'),
  hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:demo-fake-host', trustedAt: new Date() },
});
// Only demo-server is simulated. Any server you add yourself uses real SSH, even in demo mode.
setSessionFactoryForTests((server, realSsh) => (String(server._id) === String(demo._id) ? host.session() : realSsh(server)));
log.warn('Demo mode: the database is reset on every start. Servers you add here are not kept; use `npm run dev` for real servers.');

createApp().listen(config.port, config.host, () => {
  log.info(`VNM demo API on http://${config.host}:${config.port} — simulated server files in ${host.confDir}`);
  log.info('Open the web UI at http://127.0.0.1:5173');
});

const cleanup = () => {
  rmSync(host.root, { recursive: true, force: true });
  rmSync(keyDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
