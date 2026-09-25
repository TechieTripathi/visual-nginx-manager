/**
 * Log files: where the configuration writes them (with inheritance), and how to read their lines.
 * Access lines are parsed with the log_format that wrote them; unknown formats fall back to raw text.
 */
import type { Analysis } from './changes.js';
import { resolveEffective } from './effective.js';
import { join } from './paths.js';
import { buildScopes, type Scope } from './scope.js';

export interface LogSource {
  path: string;
  kind: 'access' | 'error';
  /** log_format name for access logs ("combined" when none is given). */
  format?: string;
  /** Websites (ids) whose requests are written here. */
  websites: string[];
  /** Written for the whole server (http/main level) rather than one site. */
  global: boolean;
}

export const COMBINED = '$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent"';

/** log_format definitions from http {} (name → format string). */
export function logFormats(a: Analysis): Record<string, string> {
  const out: Record<string, string> = { combined: COMBINED };
  const http = buildScopes(a.config).root.children.find((s) => s.kind === 'http');
  for (const d of http?.directives ?? []) {
    if (d.d.name !== 'log_format' || !d.d.args[0]) continue;
    const parts = d.d.args.slice(1).filter((x) => !x.startsWith('escape='));
    out[d.d.args[0]] = parts.join('');
  }
  return out;
}

const skip = (p: string) => p === 'off' || p.startsWith('syslog:') || p.startsWith('memory:') || p === '/dev/null' || p === 'stderr';

/** Every log file the configuration writes to, with the websites that use it. */
export function logSources(a: Analysis, prefix: string): LogSource[] {
  const index = buildScopes(a.config);
  const byPath = new Map<string, LogSource>();
  const abs = (p: string) => (p.startsWith('/') ? p : join(prefix, p));
  const add = (path: string, kind: 'access' | 'error', websiteId: string | null, format?: string) => {
    if (skip(path)) return;
    const p = abs(path);
    const cur = byPath.get(`${kind}:${p}`) ?? { path: p, kind, websites: [], global: false, ...(format ? { format } : {}) };
    if (websiteId && !cur.websites.includes(websiteId)) cur.websites.push(websiteId);
    if (!websiteId) cur.global = true;
    byPath.set(`${kind}:${p}`, cur);
  };

  const scopeOf = new Map<string, Scope>();
  for (const s of index.all) if (s.node) scopeOf.set(`${s.node.file}:${s.node.d.line}:${s.node.d.start}`, s);

  for (const srv of a.model.servers.filter((s) => s.enabled)) {
    const w = a.model.websites.find((x) => x.serverIds.includes(srv.id));
    const node = a.refs.servers.get(srv.id);
    const scope = node ? index.byNode.get(node) ?? scopeOf.get(`${node.file}:${node.d.line}:${node.d.start}`) : undefined;
    if (!scope || !w) continue;
    for (const v of resolveEffective(scope, 'access_log').values) if (v[0]) add(v[0], 'access', w.id, v[1] && !v[1].includes('=') ? v[1] : 'combined');
    for (const v of resolveEffective(scope, 'error_log').values) if (v[0]) add(v[0], 'error', w.id);
    // Routes can have their own logs.
    for (const r of srv.routes) {
      const loc = a.refs.routes.get(r.id)?.location;
      const ls = loc ? index.byNode.get(loc) : undefined;
      if (!ls) continue;
      for (const d of ls.directives.filter((x) => x.d.name === 'access_log' && x.d.args[0])) add(d.d.args[0]!, 'access', w.id, d.d.args[1] && !d.d.args[1].includes('=') ? d.d.args[1] : 'combined');
    }
  }
  // Server-wide logs (always listed, even if every site overrides them).
  const http = index.root.children.find((s) => s.kind === 'http');
  for (const d of http?.directives.filter((x) => x.d.name === 'access_log' && x.d.args[0]) ?? []) add(d.d.args[0]!, 'access', null, d.d.args[1] && !d.d.args[1].includes('=') ? d.d.args[1] : 'combined');
  for (const d of [...index.root.directives, ...(http?.directives ?? [])].filter((x) => x.d.name === 'error_log' && x.d.args[0])) add(d.d.args[0]!, 'error', null);
  if (![...byPath.values()].some((s) => s.kind === 'error')) add('logs/error.log', 'error', null);
  return [...byPath.values()].sort((x, y) => Number(y.global) - Number(x.global) || x.kind.localeCompare(y.kind) || x.path.localeCompare(y.path));
}

export interface ParsedLine {
  raw: string;
  time?: string;
  ip?: string;
  method?: string;
  path?: string;
  status?: number;
  bytes?: number;
  referer?: string;
  userAgent?: string;
  host?: string;
  level?: string;
  message?: string;
}

const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

/** "25/Sep/2026:12:31:02 +0530" → ISO string. */
export function parseTimeLocal(v: string): string | undefined {
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})$/.exec(v);
  if (!m || !MONTHS[m[2]!]) return undefined;
  const d = new Date(`${m[3]}-${MONTHS[m[2]!]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}${m[7]}:${m[8]}`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Compiles a log_format string into a line parser. Returns null if the format has no variables. */
export function compileFormat(format: string): ((line: string) => ParsedLine | null) | null {
  const vars: string[] = [];
  let re = '^';
  const tokenRe = /\$(\{?)([a-zA-Z_][a-zA-Z0-9_]*)\}?/g;
  let pos = 0;
  for (const m of format.matchAll(tokenRe)) {
    const lit = format.slice(pos, m.index);
    re += lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, ' +');
    const before = format[m.index! - 1];
    const after = format[m.index! + m[0].length];
    vars.push(m[2]!);
    re += before === '"' && after === '"' ? '((?:[^"\\\\]|\\\\.)*)' : before === '[' && after === ']' ? '([^\\]]*)' : '(\\S*)';
    pos = m.index! + m[0].length;
  }
  if (!vars.length) return null;
  re += format.slice(pos).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
  const regex = new RegExp(re);
  return (line) => {
    const m = regex.exec(line);
    if (!m) return null;
    const v: Record<string, string> = {};
    vars.forEach((name, i) => (v[name] = m[i + 1] ?? ''));
    const out: ParsedLine = { raw: line };
    const time = v.time_local ? parseTimeLocal(v.time_local) : v.time_iso8601 ? new Date(v.time_iso8601).toISOString() : undefined;
    if (time) out.time = time;
    if (v.remote_addr) out.ip = v.remote_addr;
    if (v.request) {
      const [method, path] = v.request.split(' ');
      if (method) out.method = method;
      if (path) out.path = path;
    } else {
      if (v.request_method) out.method = v.request_method;
      if (v.request_uri ?? v.uri) out.path = (v.request_uri ?? v.uri)!;
    }
    if (v.status && /^\d{3}$/.test(v.status)) out.status = Number(v.status);
    const bytes = v.body_bytes_sent ?? v.bytes_sent;
    if (bytes && /^\d+$/.test(bytes)) out.bytes = Number(bytes);
    if (v.http_referer && v.http_referer !== '-') out.referer = v.http_referer;
    if (v.http_user_agent && v.http_user_agent !== '-') out.userAgent = v.http_user_agent;
    if (v.host ?? v.server_name) out.host = (v.host ?? v.server_name)!;
    return out;
  };
}

const ERROR_LINE = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) \[(\w+)\] \d+#\d+: (?:\*\d+ )?(.*)$/;

/** Nginx error-log line: time, level, message, plus client/server/request when present. */
export function parseErrorLine(line: string): ParsedLine {
  const m = ERROR_LINE.exec(line);
  if (!m) return { raw: line };
  const msg = m[8]!;
  const out: ParsedLine = { raw: line, time: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`, level: m[7]!, message: msg };
  const client = /client: ([^,]+)/.exec(msg)?.[1];
  const server = /server: ([^,]+)/.exec(msg)?.[1];
  const request = /request: "(\S+) (\S+)/.exec(msg);
  if (client) out.ip = client;
  if (server) out.host = server;
  if (request) {
    out.method = request[1]!;
    out.path = request[2]!;
  }
  return out;
}

/** A parser for one log source; unknown or custom formats that don't match fall back to raw lines. */
export function lineParser(source: Pick<LogSource, 'kind' | 'format'>, formats: Record<string, string>): (line: string) => ParsedLine {
  if (source.kind === 'error') return parseErrorLine;
  const compiled = compileFormat(formats[source.format ?? 'combined'] ?? COMBINED);
  return (line) => compiled?.(line) ?? { raw: line };
}
