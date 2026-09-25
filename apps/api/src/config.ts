import { homedir } from 'node:os';
import { join } from 'node:path';

export const config = {
  host: process.env.VNM_HOST ?? '127.0.0.1',
  port: Number(process.env.VNM_PORT ?? 5170),
  mongoUrl: process.env.VNM_MONGO_URL ?? 'mongodb://127.0.0.1:27017/vnm',
  /** 32-byte key file used to encrypt stored credentials. Created on first start if missing. */
  masterKeyFile: process.env.VNM_MASTER_KEY_FILE ?? join(homedir(), '.config', 'vnm', 'master.key'),
  /** Where the API serves the built web UI from, in production. */
  webDist: process.env.VNM_WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
  commandTimeoutMs: 20_000,
  lockTtlMs: 10 * 60_000,
  /** Remote directory for backups (FR-1105). */
  backupRoot: '/var/lib/vnm/backups',
  backupsToKeep: 20,
  /** Where uploaded certificates go on the server, and where certbot keeps its live certificates. */
  sslDir: process.env.VNM_SSL_DIR ?? '/etc/ssl/vnm',
  letsencryptLive: process.env.VNM_LETSENCRYPT_LIVE ?? '/etc/letsencrypt/live',
};
