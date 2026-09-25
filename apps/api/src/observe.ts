/**
 * Read-only views: certificates (FR-408/409, US-704) and logs (FR-1201–1203). Log paths are only ever
 * the ones the configuration writes to (from the latest discovery), never arbitrary files.
 */
import { lineParser, type LogSource, type ParsedLine } from '@vnm/nginx';
import { certificateSource, expiryOf, type CertificateInfo } from './certs.js';
import { config } from './config.js';
import type { Remote } from './ssh/remote.js';

export const MAX_LINES = 5000;
export const DOWNLOAD_BYTES = 10 * 1024 * 1024;

export interface SnapshotLike {
  certificates?: unknown;
  logs?: unknown;
  logFormats?: unknown;
  environment?: unknown;
}

/** Certificates with days remaining, alert level and source, computed now (not at discovery time). */
export function certificatesView(snap: SnapshotLike, now = new Date()) {
  const environment = (snap.environment ?? null) as { canModify: boolean; name?: string; manager?: string } | null;
  return ((snap.certificates ?? []) as CertificateInfo[]).map((c) => ({
    ...c,
    expiry: expiryOf(c.validTo, now, config.alertDays),
    source: certificateSource(c, { sslDir: config.sslDir, letsencryptLive: config.letsencryptLive, environment }),
  }));
}

export function logSources(snap: SnapshotLike): LogSource[] {
  return (snap.logs ?? []) as LogSource[];
}

/** The log source for `path`, or undefined if the configuration doesn't write to it. */
export function allowedLog(snap: SnapshotLike, path: string): LogSource | undefined {
  return logSources(snap).find((s) => s.path === path);
}

export async function statLogs(remote: Remote, sources: LogSource[], sudo: boolean) {
  if (!sources.length) return [];
  const out = (await remote.script('logStat', sources.map((s) => s.path), { sudo })).stdout.toString();
  const stats = new Map(out.split('\n').filter(Boolean).map((l) => {
    const [p, size, mtime] = l.split('\t');
    return [p!, { size: size === '-' ? null : Number(size), modified: mtime === '-' ? null : new Date(Number(mtime) * 1000).toISOString() }];
  }));
  return sources.map((s) => ({ ...s, ...(stats.get(s.path) ?? { size: null, modified: null }) }));
}

export interface ReadOptions {
  lines: number;
  search: string;
  /** Read the previous (rotated) file, <path>.1. */
  previous: boolean;
}

export async function readLog(remote: Remote, snap: SnapshotLike, source: LogSource, opts: ReadOptions, sudo: boolean): Promise<{ file: string; lines: ParsedLine[]; missing: boolean }> {
  const file = opts.previous ? `${source.path}.1` : source.path;
  const n = Math.max(1, Math.min(MAX_LINES, Math.floor(opts.lines)));
  const r = await remote.script('readLog', [file, String(n), opts.search], { sudo, timeoutMs: 30_000 });
  if (r.code === 3) return { file, lines: [], missing: true };
  if (r.code !== 0) throw new Error(`Could not read ${file}: ${r.stderr.trim() || `exit ${r.code}`}`);
  const parse = lineParser(source, (snap.logFormats ?? {}) as Record<string, string>);
  return { file, lines: r.stdout.toString('utf8').split('\n').filter((l) => l.length).map(parse), missing: false };
}

export async function downloadLog(remote: Remote, source: LogSource, previous: boolean, sudo: boolean): Promise<{ file: string; data: Buffer }> {
  const file = previous ? `${source.path}.1` : source.path;
  const r = await remote.script('downloadLog', [file, String(DOWNLOAD_BYTES)], { sudo, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`Could not read ${file}: ${r.stderr.trim() || `exit ${r.code}`}`);
  return { file, data: r.stdout };
}
