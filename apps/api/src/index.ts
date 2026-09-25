import mongoose from 'mongoose';
import { createApp } from './app.js';
import { config } from './config.js';
import { loadMasterKey } from './crypto.js';
import { log } from './log.js';
import { Change, Lock } from './models.js';

async function main() {
  loadMasterKey();
  await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 5000 });

  // A restart interrupts any running change. Its backup is on the server; mark it so the operator knows.
  const stuck = await Change.updateMany({ status: 'running' }, { status: 'failed', error: 'VNM restarted while this change was running. Check the server; the backup is kept.' });
  if (stuck.modifiedCount) log.warn('marked interrupted changes as failed', { count: stuck.modifiedCount });
  await Lock.deleteMany({});

  if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    log.warn('VNM is listening on a non-local address. It has no login yet: put it behind an authenticating reverse proxy with TLS.', { host: config.host });
  }
  createApp().listen(config.port, config.host, () => log.info(`VNM API on http://${config.host}:${config.port}`));
}

main().catch((e) => {
  log.error('failed to start', { error: e });
  process.exit(1);
});
