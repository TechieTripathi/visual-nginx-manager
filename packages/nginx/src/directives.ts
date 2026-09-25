/**
 * What VNM knows about individual directives: where they may appear, how they are inherited,
 * what kind of value they take, and Nginx's built-in default. Used to resolve effective values
 * and to validate what VNM writes.
 */
import type { ContextKind } from './scope.js';

/**
 * - normal: inherited from outer contexts unless the directive is set again.
 * - array: like normal, but defining it *once* at a level replaces *all* inherited occurrences
 *   (add_header, proxy_set_header, …). A classic source of "my header disappeared" bugs.
 * - none: never inherited (e.g. proxy_pass, return).
 */
export type Inherit = 'normal' | 'array' | 'none';
export type ValueType = 'size' | 'time' | 'flag' | 'number' | 'string' | 'list';

export interface DirectiveInfo {
  name: string;
  contexts: ContextKind[];
  inherit: Inherit;
  type: ValueType;
  /** Nginx built-in default (as written in config), if any. */
  default?: string;
  /** Plain-language name for the UI. */
  label: string;
}

const H: ContextKind[] = ['http', 'server', 'location'];
const HS: ContextKind[] = ['http', 'server'];
const d = (name: string, contexts: ContextKind[], inherit: Inherit, type: ValueType, label: string, def?: string): DirectiveInfo => ({
  name,
  contexts,
  inherit,
  type,
  label,
  ...(def !== undefined ? { default: def } : {}),
});

const LIST: DirectiveInfo[] = [
  // Global
  d('worker_processes', ['main'], 'none', 'string', 'Worker processes', '1'),
  d('worker_rlimit_nofile', ['main'], 'none', 'number', 'Open-file limit per worker'),
  d('worker_connections', ['events'], 'none', 'number', 'Connections per worker', '512'),
  d('multi_accept', ['events'], 'none', 'flag', 'Accept many connections at once', 'off'),
  // Request bodies and timeouts
  d('client_max_body_size', H, 'normal', 'size', 'Upload size limit', '1m'),
  d('client_body_timeout', H, 'normal', 'time', 'Client body timeout', '60s'),
  d('client_header_timeout', HS, 'normal', 'time', 'Client header timeout', '60s'),
  d('client_body_buffer_size', H, 'normal', 'size', 'Client body buffer', '16k'),
  d('large_client_header_buffers', HS, 'normal', 'string', 'Large header buffers', '4 8k'),
  d('keepalive_timeout', H, 'normal', 'time', 'Keep-alive timeout', '75s'),
  d('send_timeout', H, 'normal', 'time', 'Send timeout', '60s'),
  d('sendfile', H, 'normal', 'flag', 'sendfile', 'off'),
  d('tcp_nopush', H, 'normal', 'flag', 'tcp_nopush', 'off'),
  d('server_tokens', H, 'normal', 'flag', 'Show Nginx version', 'on'),
  // Proxying
  d('proxy_pass', ['location', 'if', 'limit_except', 'server'], 'none', 'string', 'Backend'),
  d('proxy_http_version', H, 'normal', 'string', 'Backend HTTP version', '1.0'),
  d('proxy_set_header', H, 'array', 'list', 'Headers sent to the backend'),
  d('proxy_read_timeout', H, 'normal', 'time', 'Backend read timeout', '60s'),
  d('proxy_send_timeout', H, 'normal', 'time', 'Backend send timeout', '60s'),
  d('proxy_connect_timeout', H, 'normal', 'time', 'Backend connect timeout', '60s'),
  d('proxy_buffering', H, 'normal', 'flag', 'Response buffering', 'on'),
  d('proxy_request_buffering', H, 'normal', 'flag', 'Request buffering', 'on'),
  d('proxy_cache', H, 'normal', 'string', 'Cache zone', 'off'),
  d('proxy_cache_valid', H, 'array', 'list', 'Cache duration'),
  d('proxy_cache_bypass', H, 'normal', 'list', 'Cache bypass'),
  d('proxy_no_cache', H, 'normal', 'list', 'Do not cache'),
  d('proxy_cache_key', H, 'normal', 'string', 'Cache key', '$scheme$proxy_host$request_uri'),
  d('proxy_cache_path', ['http'], 'none', 'list', 'Cache storage'),
  // Headers, compression
  d('add_header', [...H, 'if'], 'array', 'list', 'Response headers'),
  d('gzip', [...H, 'if'], 'normal', 'flag', 'Compression', 'off'),
  d('gzip_types', H, 'normal', 'list', 'Compressed types', 'text/html'),
  d('gzip_min_length', H, 'normal', 'number', 'Minimum size to compress', '20'),
  d('gzip_comp_level', H, 'normal', 'number', 'Compression level', '1'),
  // Rate limiting
  d('limit_req_zone', ['http'], 'none', 'list', 'Rate-limit zone'),
  d('limit_req', H, 'array', 'list', 'Rate limit'),
  d('limit_req_status', H, 'normal', 'number', 'Rate-limit status code', '503'),
  // Files
  d('root', [...H, 'if'], 'normal', 'string', 'Document root', 'html'),
  d('index', H, 'normal', 'list', 'Index files', 'index.html'),
  d('try_files', ['server', 'location'], 'none', 'list', 'File lookup'),
  d('autoindex', H, 'normal', 'flag', 'Directory listing', 'off'),
  // Logs
  d('access_log', [...H, 'if', 'limit_except'], 'array', 'list', 'Access log', 'logs/access.log combined'),
  d('error_log', ['main', ...H], 'normal', 'list', 'Error log', 'logs/error.log error'),
  // TLS
  d('ssl_certificate', HS, 'array', 'string', 'Certificate'),
  d('ssl_certificate_key', HS, 'array', 'string', 'Certificate key'),
  d('ssl_protocols', HS, 'normal', 'list', 'TLS versions', 'TLSv1.2 TLSv1.3'),
  d('ssl_ciphers', HS, 'normal', 'string', 'TLS ciphers', 'HIGH:!aNULL:!MD5'),
  d('ssl_session_cache', HS, 'normal', 'string', 'TLS session cache', 'none'),
  d('ssl_session_timeout', HS, 'normal', 'time', 'TLS session timeout', '5m'),
  // PHP
  d('fastcgi_pass', ['location', 'if'], 'none', 'string', 'PHP-FPM backend'),
  d('fastcgi_param', H, 'array', 'list', 'FastCGI parameters'),
  d('fastcgi_read_timeout', H, 'normal', 'time', 'PHP read timeout', '60s'),
  d('fastcgi_index', H, 'normal', 'string', 'FastCGI index file'),
];

export const DIRECTIVES: ReadonlyMap<string, DirectiveInfo> = new Map(LIST.map((x) => [x.name, x]));

export function directiveInfo(name: string): DirectiveInfo | undefined {
  return DIRECTIVES.get(name);
}

const SIZE = /^(\d+)([kKmMgG]?)$/;
const TIME = /^(?:(\d+)(ms|s|m|h|d|w|M|y)?)+$/;

/** "1m" → 1048576 bytes. Returns null if not a size. */
export function parseSize(v: string): number | null {
  const m = SIZE.exec(v.trim());
  if (!m) return null;
  const mult = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'g'];
  return Number(m[1]) * mult;
}

/** 524288000 → "500 MB" (for people, not config). */
export function humanSize(bytes: number): string {
  if (bytes === 0) return 'unlimited';
  const units = ['bytes', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1 && n % 1024 === 0) {
    n /= 1024;
    i++;
  }
  return `${n} ${units[i]}`;
}

/** "1m30s" → 90 seconds. Returns null if not a time. Bare numbers are seconds. */
export function parseTime(v: string): number | null {
  const s = v.trim();
  if (!TIME.test(s)) return null;
  const unit: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800, M: 2592000, y: 31536000 };
  let total = 0;
  for (const m of s.matchAll(/(\d+)(ms|s|m|h|d|w|M|y)?/g)) total += Number(m[1]) * unit[m[2] ?? 's']!;
  return total;
}

export function humanTime(seconds: number): string {
  if (seconds % 3600 === 0 && seconds >= 3600) return `${seconds / 3600} h`;
  if (seconds % 60 === 0 && seconds >= 60) return `${seconds / 60} min`;
  return `${seconds} s`;
}

/** Human rendering of a directive value by its type, e.g. client_max_body_size 500m → "500 MB". */
export function humanValue(name: string, value: string): string {
  const info = DIRECTIVES.get(name);
  if (info?.type === 'size') {
    const b = parseSize(value);
    return b === null ? value : humanSize(b);
  }
  if (info?.type === 'time') {
    const t = parseTime(value);
    return t === null ? value : humanTime(t);
  }
  return value;
}
