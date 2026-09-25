import { homedir } from 'node:os';
import { join } from 'node:path';

/** "30,14,7" → [30, 14, 7] (expiring, soon, critical), falling back to the default on bad input. */
function alertDays(raw: string | undefined): [number, number, number] {
  const n = (raw ?? '').split(',').map((x) => Number(x.trim()));
  return n.length === 3 && n.every((x) => Number.isInteger(x) && x > 0) && n[0]! > n[1]! && n[1]! > n[2]! ? (n as [number, number, number]) : [30, 14, 7];
}

export const config = {
  host: process.env.VNM_HOST ?? '127.0.0.1',
  port: Number(process.env.VNM_PORT ?? 5170),
  mongoUrl: process.env.VNM_MONGO_URL ?? 'mongodb://127.0.0.1:27017/vnm',
  /** 32-byte key file used to encrypt stored credentials. Created on first start if missing. */
  masterKeyFile: process.env.VNM_MASTER_KEY_FILE ?? join(homedir(), '.config', 'vnm', 'master.key'),
  /** Where the API serves the built web UI from, in production. */
  webDist: process.env.VNM_WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
  commandTimeoutMs: 20_000,
  /** A session ends after this long without use (VNM_SESSION_IDLE_HOURS, default 12)… */
  sessionIdleMs: Number(process.env.VNM_SESSION_IDLE_HOURS ?? 12) * 3600_000,
  /** …and at the latest this long after login (VNM_SESSION_MAX_DAYS, default 7). */
  sessionMaxMs: Number(process.env.VNM_SESSION_MAX_DAYS ?? 7) * 86_400_000,
  /** Secure cookie flag: "1"/"0" forces it; unset = only when the request came over HTTPS. */
  cookieSecure: process.env.VNM_COOKIE_SECURE === undefined ? undefined : process.env.VNM_COOKIE_SECURE === '1',
  /** Behind a reverse proxy (e.g. "1" or "loopback"): trust X-Forwarded-For/Proto for client IP and HTTPS. */
  trustProxy: process.env.VNM_TRUST_PROXY,
  lockTtlMs: 10 * 60_000,
  /** Remote directory for backups (FR-1105). */
  backupRoot: '/var/lib/vnm/backups',
  backupsToKeep: 20,
  /**
   * Where uploaded certificates go on the server. Set VNM_SSL_DIR to force it; otherwise VNM follows
   * the server's own convention (e.g. /etc/nginx/ssl) and falls back to this. See certs.ts#storageRoot.
   */
  sslDir: process.env.VNM_SSL_DIR ?? '/etc/ssl/vnm',
  sslDirForced: !!process.env.VNM_SSL_DIR,
  /** Certificate expiry alert thresholds in days: expiring, soon, critical (US-704). VNM_CERT_ALERT_DAYS="30,14,7". */
  alertDays: alertDays(process.env.VNM_CERT_ALERT_DAYS),
  letsencryptLive: process.env.VNM_LETSENCRYPT_LIVE ?? '/etc/letsencrypt/live',
};
