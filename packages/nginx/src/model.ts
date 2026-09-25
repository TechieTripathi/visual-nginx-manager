import { standaloneNodes, type ENode, type ParsedConfig } from './config.js';
import { resolveEffective, websocketStatus, type EffectiveValue } from './effective.js';
import { scopeKeys } from './facts.js';
import { hash } from './hash.js';
import { buildScopes, type Scope } from './scope.js';
import { dirname, join } from './paths.js';

export interface SourceRef {
  file: string;
  line: number;
  endLine: number;
}

export type ManagementLevel = 'managed' | 'partial' | 'readonly';

export interface Listen {
  raw: string;
  address: string | null;
  port: number | null;
  unix: boolean;
  ipv6: boolean;
  ssl: boolean;
  http2: boolean;
  defaultServer: boolean;
  proxyProtocol: boolean;
}

export interface ProxyTarget {
  raw: string;
  scheme: string;
  host: string;
  port: number | null;
  path: string;
  hasVariables: boolean;
  upstream?: { name: string; servers: string[] };
}

export type RouteType = 'reverse_proxy' | 'static' | 'redirect' | 'php' | 'other';
export type MatchType = 'prefix' | 'exact' | 'regex' | 'regex_nocase' | 'prefix_priority' | 'named';

export interface Route {
  id: string;
  path: string;
  match: MatchType;
  type: RouteType;
  target?: ProxyTarget;
  root?: string;
  alias?: string;
  redirect?: { code: number; url: string };
  /** PHP-FPM backend (fastcgi_pass), e.g. "unix:/run/php/php8.3-fpm.sock". */
  fastcgi?: string;
  source: SourceRef;
  nested: boolean;
  /** True when VNM may change this route's proxy target. */
  editable: boolean;
  reasons: string[];
  /** Key of the location in the facts diff (loaded config only). */
  scopeKey?: string;
  /** Effective per-route settings (upload size, timeouts, WebSocket). */
  settings?: RouteSettings;
}

/** Settings VNM shows and edits per site/route, with where each value comes from. */
export const SITE_SETTINGS = ['client_max_body_size', 'client_body_timeout', 'keepalive_timeout', 'send_timeout', 'proxy_read_timeout', 'proxy_send_timeout', 'proxy_connect_timeout'] as const;
export type SiteSetting = (typeof SITE_SETTINGS)[number];

export interface RouteSettings {
  values: Partial<Record<SiteSetting, EffectiveValue>>;
  websocket: { enabled: boolean; missing: string[] };
}

export interface ServerBlock {
  id: string;
  source: SourceRef;
  /** Real file on disk that holds the block (symlink target for sites-enabled). */
  realFile: string;
  enabled: boolean;
  domains: string[];
  listen: Listen[];
  ssl: { certificate?: string; key?: string; inherited: boolean };
  root?: string;
  redirect?: { code: number; url: string };
  httpsRedirect: boolean;
  routes: Route[];
  accessLog?: string;
  errorLog?: string;
  snippets: string[];
  type: RouteType;
  managementLevel: ManagementLevel;
  reasons: string[];
  /** Key of the server block in the facts diff (loaded config only). */
  scopeKey?: string;
  /** Effective server-level settings (upload size, timeouts…). */
  settings?: Partial<Record<SiteSetting, EffectiveValue>>;
}

export interface Website {
  id: string;
  name: string;
  domains: string[];
  enabled: boolean;
  type: RouteType;
  https: boolean;
  httpToHttps: boolean;
  managementLevel: ManagementLevel;
  serverIds: string[];
  /** Short description of where `/` goes, e.g. "127.0.0.1:3000" or "/var/www/site". */
  target?: string;
  /** True for a catch-all site (server_name `_`, empty, or none): it answers any domain or IP. */
  isDefault: boolean;
  /** Other proxied paths besides the main target, e.g. "/api/ → 127.0.0.1:8000". */
  proxyRoutes: string[];
  /** Files the website's server blocks come from. */
  sourceFiles: string[];
}

export interface UpstreamMember {
  address: string;
  weight?: number;
  maxFails?: number;
  failTimeout?: string;
  backup: boolean;
  down: boolean;
  raw: string;
}

export type BalanceMethod = 'round_robin' | 'least_conn' | 'ip_hash' | 'hash' | 'random';

export interface Upstream {
  id: string;
  name: string;
  /** "http" upstreams serve websites; "stream" upstreams serve TCP/UDP proxies. */
  context: 'http' | 'stream';
  servers: string[];
  members: UpstreamMember[];
  method: BalanceMethod;
  hashKey?: string;
  keepalive?: number;
  source: SourceRef;
  /** Websites (ids) whose routes proxy to this upstream. */
  usedByWebsites: string[];
  /** Stream proxies (ids) that forward to it. */
  usedByStreams: string[];
  /** Directives VNM does not model inside the block (kept as-is). */
  unmodelled: string[];
  scopeKey?: string;
}

/** A `server` inside `stream {}`: a TCP or UDP proxy. */
export interface StreamServer {
  id: string;
  listen: { raw: string; port: number | null; address: string | null; udp: boolean }[];
  proxyPass?: string;
  upstream?: string;
  source: SourceRef;
  managementLevel: ManagementLevel;
  reasons: string[];
  scopeKey?: string;
}

export interface CacheZone {
  name: string;
  path: string;
  /** keys_zone size, e.g. "10m". */
  keysSize: string;
  maxSize?: string;
  inactive?: string;
  raw: string;
  source: SourceRef;
  usedByWebsites: string[];
}

export interface RateZone {
  name: string;
  key: string;
  /** e.g. "10r/s". */
  rate: string;
  size: string;
  raw: string;
  source: SourceRef;
  usedByWebsites: string[];
}

export const GLOBAL_SETTINGS = ['worker_processes', 'worker_connections', 'keepalive_timeout', 'client_max_body_size', 'client_body_timeout', 'client_header_timeout', 'send_timeout', 'server_tokens', 'gzip'] as const;
export type GlobalSetting = (typeof GLOBAL_SETTINGS)[number];

export interface Layout {
  sitesEnabledDir?: string;
  sitesAvailableDir?: string;
  confDDir?: string;
  /** Directories included (by glob) from the http context. */
  includeDirs: string[];
}

export interface ModelIssue {
  severity: 'warning' | 'error';
  message: string;
  source?: SourceRef;
}

export interface ModelFile {
  path: string;
  realPath: string;
  loaded: boolean;
  disabled: boolean;
  utf8: boolean;
  error?: { message: string; line: number };
}

export interface NginxModel {
  servers: ServerBlock[];
  websites: Website[];
  upstreams: Upstream[];
  streams: StreamServer[];
  cacheZones: CacheZone[];
  rateZones: RateZone[];
  /** Effective global values (main/events/http). */
  global: Partial<Record<GlobalSetting, EffectiveValue>>;
  layout: Layout;
  files: ModelFile[];
  issues: ModelIssue[];
}

/** Handles into the parse tree, kept out of the JSON model. */
export interface ModelRefs {
  servers: Map<string, ENode>;
  routes: Map<string, { location: ENode | null; proxyPass: ENode | null; server: ENode }>;
  /** Scope (context) of each ENode block, for the loaded config. */
  scopes: Map<ENode, Scope>;
  upstreams: Map<string, ENode>;
  streams: Map<string, ENode>;
}

/** Directives the model understands. Anything else in a server block makes it "partially managed". */
const KNOWN = new Set([
  'listen', 'server_name', 'root', 'index', 'location', 'proxy_pass', 'proxy_set_header', 'proxy_http_version',
  'proxy_redirect', 'proxy_read_timeout', 'proxy_connect_timeout', 'proxy_send_timeout', 'proxy_buffering',
  'return', 'access_log', 'error_log', 'ssl_certificate', 'ssl_certificate_key', 'ssl_protocols', 'ssl_ciphers',
  'ssl_prefer_server_ciphers', 'ssl_session_cache', 'ssl_session_timeout', 'ssl_session_tickets', 'ssl_dhparam',
  'include', 'try_files', 'client_max_body_size', 'expires', 'add_header', 'gzip', 'charset', 'alias', 'http2',
  'autoindex', 'error_page', 'server_tokens', 'keepalive_timeout', 'fastcgi_pass', 'fastcgi_index', 'fastcgi_param',
  'fastcgi_split_path_info', 'limit_req', 'limit_req_status', 'send_timeout',
]);

/** Distribution-provided includes: they are read-only for VNM, but using them is normal, not "partial". */
const STANDARD_INCLUDE = /(?:^|\/)(fastcgi_params|fastcgi\.conf|fastcgi-php\.conf|proxy_params|uwsgi_params|scgi_params|mime\.types|options-ssl-nginx\.conf)$/;

/**
 * Directive families that only tune behaviour (compression, timeouts, buffers, headers, access rules).
 * VNM never edits them, so they don't make a block "partially managed". Routing directives it does not
 * model (fastcgi_pass, uwsgi_pass, grpc_pass, rewrite, set, map, lua…) are deliberately not listed.
 */
const SAFE_FAMILIES =
  /^(gzip(_\w+)?|proxy_(?!pass$)\w+|fastcgi_\w+|ssl_\w+|client_\w+|keepalive_\w+|send_timeout|sendfile(_\w+)?|tcp_\w+|types_\w+|default_type|etag|if_modified_since|server_name_in_redirect|port_in_redirect|absolute_redirect|log_not_found|log_subrequest|open_file_cache(_\w+)?|limit_rate(_after)?|add_trailer|source_charset|override_charset|allow|deny|auth_basic(_user_file)?|satisfy|internal|resolver(_timeout)?|reset_timedout_connection|large_client_header_buffers|http2_\w+|recursive_error_pages|output_buffers|postpone_output|directio|aio)$/;

const isKnown = (name: string) => KNOWN.has(name) || SAFE_FAMILIES.test(name);

/** Certbot's HTTP → HTTPS redirect: `if ($host = example.com) { return 301 https://$host$request_uri; }` */
export function certbotRedirect(n: ENode): { code: number; url: string } | undefined {
  if (n.d.name !== 'if' || !/^\(\$host = [^\s()]+\)$/.test(n.d.args.join(' '))) return undefined;
  const only = n.children.length === 1 ? n.children[0] : undefined;
  const r = only?.d.name === 'return' ? parseReturn(only) : undefined;
  return r && r.url.startsWith('https://') ? r : undefined;
}

export function buildModel(config: ParsedConfig): { model: NginxModel; refs: ModelRefs } {
  const index = buildScopes(config);
  const keys = scopeKeys(index);
  const refs: ModelRefs = { servers: new Map(), routes: new Map(), scopes: index.byNode, upstreams: new Map(), streams: new Map() };
  const issues: ModelIssue[] = config.errors.map((e) => ({ severity: 'error' as const, message: e.message, source: { file: e.file, line: e.line, endLine: e.line } }));

  const http = config.tree.find((n) => n.d.name === 'http');
  const httpChildren = http?.children ?? [];
  const stream = config.tree.find((n) => n.d.name === 'stream');
  const streamChildren = stream?.children ?? [];
  const keyOf = (n: ENode) => {
    const sc = index.byNode.get(n);
    return sc ? keys.get(sc) : undefined;
  };

  const upstreams: Upstream[] = [
    ...httpChildren.filter((n) => n.d.name === 'upstream' && n.d.args[0]).map((n) => buildUpstream(n, 'http', keyOf(n), refs)),
    ...streamChildren.filter((n) => n.d.name === 'upstream' && n.d.args[0]).map((n) => buildUpstream(n, 'stream', keyOf(n), refs)),
  ];
  const httpUpstreams = upstreams.filter((u) => u.context === 'http');

  const layout = detectLayout(config);
  const realOf = (p: string) => config.files.get(p)?.realPath ?? p;
  const loadedReal = new Set([...config.loaded].map(realOf));

  const files: ModelFile[] = [...config.files.values()].map((f) => {
    const loaded = config.loaded.has(f.path);
    // Something in sites-enabled links to it (even if that link failed to parse): enabled, not disabled.
    const linked = [...config.files.values()].some((x) => x.path !== f.path && x.realPath === f.path);
    const disabled = !loaded && !linked && !loadedReal.has(f.realPath) && !!layout.sitesAvailableDir && dirname(f.path) === layout.sitesAvailableDir;
    return { path: f.path, realPath: f.realPath, loaded, disabled, utf8: f.utf8, ...(f.error ? { error: f.error } : {}) };
  });

  const inherited = {
    certificate: httpChildren.find((n) => n.d.name === 'ssl_certificate')?.d.args[0],
    key: httpChildren.find((n) => n.d.name === 'ssl_certificate_key')?.d.args[0],
    accessLog: httpChildren.find((n) => n.d.name === 'access_log')?.d.args[0],
    errorLog: config.tree.find((n) => n.d.name === 'error_log')?.d.args[0] ?? httpChildren.find((n) => n.d.name === 'error_log')?.d.args[0],
  };

  const ctx: Ctx = { config, refs, upstreams: httpUpstreams, inherited, keyOf };
  const servers: ServerBlock[] = httpChildren.filter((n) => n.d.name === 'server').map((n) => buildServer(n, true, ctx));

  for (const f of files.filter((f) => f.disabled)) {
    const cf = config.files.get(f.path)!;
    for (const n of standaloneNodes(cf).filter((n) => n.d.name === 'server')) servers.push(buildServer(n, false, ctx));
  }

  issues.push(...duplicateNameIssues(servers));
  const websites = groupWebsites(servers);
  const websiteOf = (serverId: string) => websites.find((w) => w.serverIds.includes(serverId))?.id;

  const streams = streamChildren.filter((n) => n.d.name === 'server').map((n) => buildStream(n, upstreams, keyOf(n), refs, config));
  for (const u of upstreams) {
    if (u.context === 'http') {
      u.usedByWebsites = [...new Set(servers.filter((s) => s.routes.some((r) => r.target?.upstream?.name === u.name)).map((s) => websiteOf(s.id)).filter((x): x is string => !!x))];
    } else u.usedByStreams = streams.filter((st) => st.upstream === u.name).map((st) => st.id);
  }

  // Zones are declared once in http {} and referenced by name from sites (possibly inherited).
  const httpScope = http ? index.byNode.get(http) : undefined;
  const usersOf = (directive: string, zone: string) => {
    const ids = new Set<string>();
    for (const s of servers.filter((x) => x.enabled)) {
      const node = refs.servers.get(s.id)!;
      const locs = s.routes.map((r) => refs.routes.get(r.id)?.location).filter((l): l is ENode => !!l);
      const scopes = [node, ...locs].map((x) => index.byNode.get(x)).filter((x): x is Scope => !!x);
      if (scopes.some((sc) => resolveEffective(sc, directive).values.some((v) => v.includes(`zone=${zone}`) || v[0] === zone))) {
        const w = websiteOf(s.id);
        if (w) ids.add(w);
      }
    }
    return [...ids];
  };
  const option = (n: ENode, k: string) => n.d.args.find((a) => a.startsWith(k + '='))?.slice(k.length + 1);
  const cacheZones: CacheZone[] = httpChildren.filter((n) => n.d.name === 'proxy_cache_path').map((n) => {
    const [name = '', size = ''] = (option(n, 'keys_zone') ?? '').split(':');
    const maxSize = option(n, 'max_size');
    const inactive = option(n, 'inactive');
    return {
      name,
      path: n.d.args[0] ?? '',
      keysSize: size,
      ...(maxSize ? { maxSize } : {}),
      ...(inactive ? { inactive } : {}),
      raw: n.d.args.join(' '),
      source: ref(n),
      usedByWebsites: usersOf('proxy_cache', name),
    };
  });
  const rateZones: RateZone[] = httpChildren.filter((n) => n.d.name === 'limit_req_zone').map((n) => {
    const [name = '', size = ''] = (option(n, 'zone') ?? '').split(':');
    return { name, key: n.d.args[0] ?? '', rate: option(n, 'rate') ?? '', size, raw: n.d.args.join(' '), source: ref(n), usedByWebsites: usersOf('limit_req', name) };
  });

  const global: NginxModel['global'] = {};
  const events = index.root.children.find((sc) => sc.kind === 'events');
  for (const name of GLOBAL_SETTINGS) {
    const sc = name === 'worker_processes' ? index.root : name === 'worker_connections' ? events : httpScope;
    if (sc) global[name] = resolveEffective(sc, name);
  }

  return { model: { servers, websites, upstreams, streams, cacheZones, rateZones, global, layout, files, issues }, refs };
}

function buildUpstream(n: ENode, context: 'http' | 'stream', scopeKey: string | undefined, refs: ModelRefs): Upstream {
  const members: UpstreamMember[] = n.children
    .filter((c) => c.d.name === 'server')
    .map((c) => {
      const [address = '', ...params] = c.d.args;
      const p = (k: string) => params.find((x) => x.startsWith(k + '='))?.slice(k.length + 1);
      const failTimeout = p('fail_timeout');
      return {
        address,
        ...(p('weight') ? { weight: Number(p('weight')) } : {}),
        ...(p('max_fails') ? { maxFails: Number(p('max_fails')) } : {}),
        ...(failTimeout ? { failTimeout } : {}),
        backup: params.includes('backup'),
        down: params.includes('down'),
        raw: c.d.args.join(' '),
      };
    });
  const find = (name: string) => n.children.find((c) => c.d.name === name);
  const method: BalanceMethod = find('least_conn') ? 'least_conn' : find('ip_hash') ? 'ip_hash' : find('hash') ? 'hash' : find('random') ? 'random' : 'round_robin';
  const modelled = new Set(['server', 'least_conn', 'ip_hash', 'hash', 'random', 'keepalive', 'keepalive_timeout', 'keepalive_requests', 'zone']);
  const id = 'ups_' + hash(`${context}:${n.d.args[0]}:${n.file}:${n.d.line}`);
  refs.upstreams.set(id, n);
  const hashKey = find('hash')?.d.args.join(' ');
  const keepalive = find('keepalive')?.d.args[0];
  return {
    id,
    name: n.d.args[0]!,
    context,
    servers: members.map((m) => m.address),
    members,
    method,
    ...(hashKey ? { hashKey } : {}),
    ...(keepalive ? { keepalive: Number(keepalive) } : {}),
    source: ref(n),
    usedByWebsites: [],
    usedByStreams: [],
    unmodelled: n.children.filter((c) => !modelled.has(c.d.name)).map((c) => `${c.d.name} (line ${c.d.line})`),
    ...(scopeKey ? { scopeKey } : {}),
  };
}

function buildStream(n: ENode, upstreams: Upstream[], scopeKey: string | undefined, refs: ModelRefs, config: ParsedConfig): StreamServer {
  const id = 'str_' + hash(`${n.file}:${n.d.line}:${n.d.start}`);
  refs.streams.set(id, n);
  const listen = n.children
    .filter((c) => c.d.name === 'listen')
    .map((c) => {
      const l = parseListen(c.d.args);
      return { raw: c.d.args.join(' '), port: l.port, address: l.address, udp: c.d.args.includes('udp') };
    });
  const proxyPass = n.children.find((c) => c.d.name === 'proxy_pass')?.d.args[0];
  const upstream = proxyPass && upstreams.some((u) => u.context === 'stream' && u.name === proxyPass) ? proxyPass : undefined;
  const reasons: string[] = [];
  const file = config.files.get(n.file);
  if (file && !file.utf8) reasons.push('file is not valid UTF-8');
  const known = new Set(['listen', 'proxy_pass', 'proxy_timeout', 'proxy_connect_timeout', 'proxy_responses', 'proxy_protocol', 'ssl_preread', 'access_log', 'error_log']);
  for (const c of n.children) if (!known.has(c.d.name)) reasons.push(`unrecognized directive "${c.d.name}" at line ${c.d.line}`);
  return {
    id,
    listen,
    ...(proxyPass ? { proxyPass } : {}),
    ...(upstream ? { upstream } : {}),
    source: ref(n),
    managementLevel: file && !file.utf8 ? 'readonly' : reasons.length ? 'partial' : 'managed',
    reasons,
    ...(scopeKey ? { scopeKey } : {}),
  };
}

interface Ctx {
  config: ParsedConfig;
  refs: ModelRefs;
  upstreams: Upstream[];
  inherited: { certificate?: string; key?: string; accessLog?: string; errorLog?: string };
  keyOf: (n: ENode) => string | undefined;
}

function settingsAt(scope: Scope): Partial<Record<SiteSetting, EffectiveValue>> {
  const out: Partial<Record<SiteSetting, EffectiveValue>> = {};
  for (const name of SITE_SETTINGS) out[name] = resolveEffective(scope, name);
  return out;
}

function ref(n: ENode): SourceRef {
  return { file: n.file, line: n.d.line, endLine: n.d.endLine };
}

function buildServer(n: ENode, enabled: boolean, ctx: Ctx): ServerBlock {
  const file = ctx.config.files.get(n.file);
  const id = 'srv_' + hash(`${n.file}:${n.d.line}:${n.d.start}`);
  const reasons: string[] = [];
  let level: ManagementLevel = 'managed';
  const partial = (why: string) => {
    reasons.push(why);
    if (level === 'managed') level = 'partial';
  };

  if (!enabled) {
    reasons.push('disabled site (not loaded by Nginx)');
    level = 'readonly';
  }
  if (file && !file.utf8) {
    reasons.push('file is not valid UTF-8');
    level = 'readonly';
  }

  const own = (c: ENode) => c.file === n.file;
  const snippets = new Set<string>();
  const visit = (nodes: ENode[]) => {
    for (const c of nodes) {
      if (!own(c)) snippets.add(c.file);
      if (certbotRedirect(c)) {
        partial(`Certbot HTTP → HTTPS redirect at line ${c.d.line} (kept as-is)`);
        continue;
      }
      if (c.d.name === 'if') partial(`uses "if" at ${c.file}:${c.d.line}`);
      else if (!isKnown(c.d.name) && own(c)) partial(`unrecognized directive "${c.d.name}" at line ${c.d.line}`);
      visit(c.children);
    }
  };
  visit(n.children);
  for (const s of snippets) if (!STANDARD_INCLUDE.test(s)) partial(`uses shared snippet ${s} (read-only)`);

  if (file && /#\s*managed by certbot/i.test(file.text.slice(n.d.start, n.d.end))) partial('contains "# managed by Certbot" lines (kept as-is)');

  const children = n.children;
  const find = (name: string) => children.find((c) => c.d.name === name);
  const listen = children.filter((c) => c.d.name === 'listen').map((c) => parseListen(c.d.args));
  if (listen.length === 0) listen.push(parseListen(['80']));
  const http2Directive = find('http2')?.d.args[0] === 'on';
  if (http2Directive) listen.forEach((l) => (l.http2 = true));

  const domains = children.filter((c) => c.d.name === 'server_name').flatMap((c) => c.d.args).map((d) => d.toLowerCase());

  const cert = find('ssl_certificate')?.d.args[0];
  const key = find('ssl_certificate_key')?.d.args[0];
  const usesSsl = listen.some((l) => l.ssl);
  const ssl = cert
    ? { certificate: cert, ...(key ? { key } : {}), inherited: false }
    : usesSsl && ctx.inherited.certificate
      ? { certificate: ctx.inherited.certificate, ...(ctx.inherited.key ? { key: ctx.inherited.key } : {}), inherited: true }
      : { inherited: false };

  const redirect = parseReturn(find('return')) ?? children.map(certbotRedirect).find(Boolean);
  const routes: Route[] = [];
  const walkLocations = (nodes: ENode[], nested: boolean) => {
    for (const c of nodes.filter((x) => x.d.name === 'location')) {
      routes.push(buildRoute(c, n, id, routes.length, nested, level, ctx));
      walkLocations(c.children, true);
    }
  };
  walkLocations(children, false);
  for (const r of routes) {
    if (r.match === 'regex' || r.match === 'regex_nocase') partial(`regex location "${r.path}" at line ${r.source.line} (shown, not edited)`);
    else if (r.nested) partial(`nested location "${r.path}" at line ${r.source.line} (shown, not edited)`);
  }

  const serverRoot = find('root')?.d.args[0];
  const rootRoute = routes.find((r) => r.path === '/' && (r.match === 'prefix' || r.match === 'prefix_priority'));
  const type: RouteType = redirect
    ? 'redirect'
    : rootRoute && rootRoute.type !== 'other'
      ? rootRoute.type
      : routes.some((r) => r.type === 'reverse_proxy')
        ? 'reverse_proxy'
        : serverRoot || routes.some((r) => r.type === 'static')
          ? 'static'
          : 'other';

  // A static route without its own root uses the server root.
  if (serverRoot) for (const r of routes) if (r.type === 'other' && !r.target && !r.redirect && !r.alias) r.type = 'static';

  ctx.refs.servers.set(id, n);
  const accessLog = find('access_log')?.d.args[0] ?? ctx.inherited.accessLog;
  const errorLog = find('error_log')?.d.args[0] ?? ctx.inherited.errorLog;
  const scope = ctx.refs.scopes.get(n);
  const scopeKey = ctx.keyOf(n);

  return {
    id,
    source: ref(n),
    realFile: file?.realPath ?? n.file,
    enabled,
    domains,
    listen,
    ssl,
    ...(serverRoot ? { root: serverRoot } : {}),
    ...(redirect ? { redirect } : {}),
    // Server-level `return 301 https://…`, Certbot's `if`, or `location / { return 301 https://… }`.
    httpsRedirect: (!!redirect && redirect.url.startsWith('https://')) || !!rootRoute?.redirect?.url.startsWith('https://'),
    routes,
    ...(accessLog ? { accessLog } : {}),
    ...(errorLog ? { errorLog } : {}),
    snippets: [...snippets],
    type,
    managementLevel: level,
    reasons,
    ...(scopeKey ? { scopeKey } : {}),
    ...(scope ? { settings: settingsAt(scope) } : {}),
  };
}

function buildRoute(loc: ENode, server: ENode, serverId: string, index: number, nested: boolean, serverLevel: ManagementLevel, ctx: Ctx): Route {
  const args = loc.d.args;
  const MODIFIERS: Record<string, MatchType> = { '=': 'exact', '~': 'regex', '~*': 'regex_nocase', '^~': 'prefix_priority' };
  let match: MatchType = 'prefix';
  let path = args[0] ?? '';
  if (args.length > 1 && MODIFIERS[args[0]!]) {
    match = MODIFIERS[args[0]!]!;
    path = args[1]!;
  } else if (path.startsWith('@')) match = 'named';
  else if (/^(=|~\*|~|\^~)(?=\S)/.test(path)) {
    // `location =/x` (modifier glued to the path)
    const m = /^(=|~\*|~|\^~)/.exec(path)!;
    match = MODIFIERS[m[1]!]!;
    path = path.slice(m[1]!.length);
  }

  const reasons: string[] = [];
  if (match === 'regex' || match === 'regex_nocase') reasons.push('regex location');
  if (nested) reasons.push('nested location');

  const find = (name: string) => loc.children.find((c) => c.d.name === name);
  const proxyPass = find('proxy_pass') ?? null;
  const fastcgi = find('fastcgi_pass')?.d.args[0];
  const redirect = parseReturn(find('return'));
  const root = find('root')?.d.args[0];
  const alias = find('alias')?.d.args[0];

  let target: ProxyTarget | undefined;
  if (proxyPass?.d.args[0]) {
    target = parseProxyTarget(proxyPass.d.args[0], ctx.upstreams);
    if (target.hasVariables) reasons.push('proxy_pass uses variables');
    if (target.upstream) reasons.push(`proxy_pass points to upstream "${target.upstream.name}"`);
    if (proxyPass.file !== server.file) reasons.push(`proxy_pass comes from ${proxyPass.file}`);
  }

  const type: RouteType = target ? 'reverse_proxy' : fastcgi ? 'php' : redirect ? 'redirect' : root || alias || find('try_files') ? 'static' : 'other';
  const editable =
    serverLevel !== 'readonly' && !!target && !target.hasVariables && !target.upstream && !!proxyPass && proxyPass.file === server.file && !nested &&
    match !== 'regex' && match !== 'regex_nocase';

  const id = `${serverId}.r${index}`;
  ctx.refs.routes.set(id, { location: loc, proxyPass, server });
  const scope = ctx.refs.scopes.get(loc);
  const scopeKey = ctx.keyOf(loc);

  return {
    id,
    path,
    match,
    type,
    ...(target ? { target } : {}),
    ...(root ? { root } : {}),
    ...(alias ? { alias } : {}),
    ...(redirect ? { redirect } : {}),
    ...(fastcgi ? { fastcgi } : {}),
    source: ref(loc),
    nested,
    editable,
    reasons,
    ...(scopeKey ? { scopeKey } : {}),
    ...(scope ? { settings: { values: settingsAt(scope), websocket: websocketStatus(scope) } } : {}),
  };
}

export function parseListen(args: string[]): Listen {
  const raw = args.join(' ');
  const [addr = '80', ...flags] = args;
  const l: Listen = {
    raw,
    address: null,
    port: null,
    unix: false,
    ipv6: false,
    ssl: flags.includes('ssl'),
    http2: flags.includes('http2'),
    defaultServer: flags.includes('default_server') || flags.includes('default'),
    proxyProtocol: flags.includes('proxy_protocol'),
  };
  if (addr.startsWith('unix:')) {
    l.unix = true;
    l.address = addr;
  } else if (addr.startsWith('[')) {
    const close = addr.indexOf(']');
    l.ipv6 = true;
    l.address = addr.slice(1, close);
    const rest = addr.slice(close + 1);
    l.port = rest.startsWith(':') ? Number(rest.slice(1)) : 80;
  } else if (/^\d+$/.test(addr)) {
    l.port = Number(addr);
  } else if (addr.includes(':')) {
    const i = addr.lastIndexOf(':');
    l.address = addr.slice(0, i);
    l.port = Number(addr.slice(i + 1));
  } else {
    l.address = addr;
    l.port = 80;
  }
  return l;
}

export function parseProxyTarget(raw: string, upstreams: Upstream[] = []): ProxyTarget {
  const hasVariables = raw.includes('$');
  const m = /^([a-z]+):\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?(\/.*)?$/i.exec(raw);
  if (!m) return { raw, scheme: '', host: raw, port: null, path: '', hasVariables };
  const scheme = m[1]!.toLowerCase();
  const host = m[2]!;
  const t: ProxyTarget = { raw, scheme, host, port: m[3] ? Number(m[3]) : null, path: m[4] ?? '', hasVariables };
  const up = !m[3] ? upstreams.find((u) => u.name === host) : undefined;
  if (up) t.upstream = { name: up.name, servers: up.servers };
  else if (t.port === null && !hasVariables && !host.startsWith('unix')) t.port = scheme === 'https' ? 443 : 80;
  return t;
}

function parseReturn(n: ENode | undefined): { code: number; url: string } | undefined {
  if (!n) return undefined;
  const [a, b] = n.d.args;
  if (a && /^\d{3}$/.test(a)) {
    const code = Number(a);
    return code >= 300 && code < 400 ? { code, url: b ?? '' } : undefined;
  }
  return a ? { code: 302, url: a } : undefined;
}

const isExactName = (name: string) => name !== '' && name !== '_' && !name.startsWith('~') && !name.includes('*') && !name.startsWith('.');

/** FR-801: blocks whose exact server_names overlap form one Website (transitively). */
export function groupWebsites(servers: ServerBlock[]): Website[] {
  const parent = servers.map((_, i) => i);
  const findRoot = (i: number): number => (parent[i] === i ? i : (parent[i] = findRoot(parent[i]!)));
  const owner = new Map<string, number>();
  servers.forEach((s, i) => {
    for (const d of s.domains.filter(isExactName)) {
      // Only group blocks with the same enabled state, so a disabled copy doesn't merge with the live site.
      const key = `${s.enabled}:${d}`;
      const o = owner.get(key);
      if (o === undefined) owner.set(key, i);
      else parent[findRoot(i)] = findRoot(o);
    }
  });

  const groups = new Map<number, ServerBlock[]>();
  servers.forEach((s, i) => {
    const r = findRoot(i);
    groups.set(r, [...(groups.get(r) ?? []), s]);
  });

  const rank: Record<ManagementLevel, number> = { managed: 0, partial: 1, readonly: 2 };
  return [...groups.values()].map((members) => {
    const domains = [...new Set(members.flatMap((m) => m.domains))];
    const exact = domains.filter(isExactName);
    const isDefault = exact.length === 0 && domains.every((d) => d === '_' || d === '');
    const name = exact.find((d) => !d.startsWith('www.')) ?? exact[0] ?? (isDefault ? 'Default site' : domains[0]!);
    const content = members.filter((m) => m.type !== 'redirect');
    const primary = content.find((m) => m.listen.some((l) => l.ssl)) ?? content[0] ?? members[0]!;
    const https = members.some((m) => m.listen.some((l) => l.ssl));
    const root = primary.routes.find((r) => r.path === '/' && r.match === 'prefix');
    const target =
      primary.type === 'reverse_proxy'
        ? (root?.target ?? primary.routes.find((r) => r.target)?.target)?.raw.replace(/^https?:\/\//, '')
        : primary.type === 'static'
          ? (root?.root ?? primary.root)
          : primary.redirect?.url;
    return {
      id: 'web_' + hash(`${members[0]!.enabled}:${name}:${members[0]!.id}`),
      name,
      domains,
      enabled: members.some((m) => m.enabled),
      type: primary.type,
      https,
      httpToHttps: https && members.some((m) => m.httpsRedirect),
      managementLevel: members.map((m) => m.managementLevel).sort((a, b) => rank[b] - rank[a])[0]!,
      serverIds: members.map((m) => m.id),
      ...(target ? { target } : {}),
      isDefault,
      proxyRoutes: [
        ...new Set(
          content
            .flatMap((m) => m.routes)
            .filter((r) => r.target && !(primary.type === 'reverse_proxy' && r === root))
            .map((r) => `${r.path} → ${r.target!.raw.replace(/^https?:\/\//, '')}`),
        ),
      ],
      sourceFiles: [...new Set(members.map((m) => m.source.file))],
    };
  });
}

function duplicateNameIssues(servers: ServerBlock[]): ModelIssue[] {
  const seen = new Map<string, ServerBlock>();
  const issues: ModelIssue[] = [];
  for (const s of servers.filter((s) => s.enabled)) {
    for (const port of new Set(s.listen.map((l) => l.port))) {
      for (const d of s.domains.filter(isExactName)) {
        const key = `${port}:${d}`;
        const prev = seen.get(key);
        if (prev && prev.id !== s.id) {
          issues.push({
            severity: 'warning',
            message: `Duplicate server_name "${d}" on port ${port} (also at ${prev.source.file}:${prev.source.line}); Nginx uses the first one`,
            source: s.source,
          });
        } else seen.set(key, s);
      }
    }
  }
  return issues;
}

function detectLayout(config: ParsedConfig): Layout {
  const httpIncludes = config.includes.filter((i) => i.context === 'http' && /[*?[]/.test(i.resolvedPattern));
  const includeDirs = [...new Set(httpIncludes.map((i) => dirname(i.resolvedPattern)))];
  const layout: Layout = { includeDirs };
  const enabled = includeDirs.find((d) => d.endsWith('/sites-enabled'));
  if (enabled) {
    layout.sitesEnabledDir = enabled;
    const available = join(dirname(enabled), 'sites-available');
    const known = [...config.files.values()].some((f) => dirname(f.realPath) === available || dirname(f.path) === available);
    if (known) layout.sitesAvailableDir = available;
  }
  const confD = httpIncludes.find((i) => /\/conf\.d\/\*\.conf$/.test(i.resolvedPattern));
  if (confD) layout.confDDir = dirname(confD.resolvedPattern);
  return layout;
}

export { hash } from './hash.js';
