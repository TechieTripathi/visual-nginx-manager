/**
 * HTTPS for a website (FR-903, FR-906, FR-907): enabling it on the site's HTTP server blocks, and
 * replacing the certificate of a site that already has it. Edits are inserted or replace arguments
 * only; every other byte of the files is kept.
 */
import type { ENode } from './config.js';
import { applyEdits, ChangeRefused, type Analysis, type ChangePlan, type Edit, type FileChange } from './changes.js';
import { EditSet } from './edits.js';
import { within, type FactChange } from './facts.js';
import { certbotRedirect, type Listen, type NginxModel, type ServerBlock, type Website } from './model.js';
import { lineIndent, newlineOf } from './parse.js';

/** Shared webroot for Let's Encrypt HTTP-01 challenges, for every website (static or proxied). */
export const ACME_WEBROOT = '/var/www/vnm-acme';
export const ACME_PATH = '/.well-known/acme-challenge/';
/** Certificates issued by certbot live here; certbot renews them on its own. */
export const LETSENCRYPT_LIVE = '/etc/letsencrypt/live/';

const SAFE_FILE_PATH = /^\/[A-Za-z0-9._@+/-]+$/;

interface Block {
  server: ServerBlock;
  node: ENode;
  /** Config path of the file holding the block (as loaded), and the real file on disk. */
  file: string;
  realPath: string;
  text: string;
  indent: string;
  childIndent: string;
  nl: string;
}

interface Site {
  website: Website;
  /** Blocks that serve the site without TLS (redirect-only blocks are left out). */
  http: Block[];
  /** Blocks with a TLS listen (redirect-only ones included: they present a certificate too). */
  https: Block[];
}

const hasSsl = (s: ServerBlock) => s.listen.some((l) => l.ssl);

function blockOf(a: Analysis, server: ServerBlock): Block {
  const node = a.refs.servers.get(server.id)!;
  const file = a.config.files.get(node.file)!;
  const indent = lineIndent(file.text, node.d.start);
  const first = node.children.find((c) => c.file === node.file);
  const childIndent = first ? lineIndent(file.text, first.d.start) : indent + '    ';
  return { server, node, file: node.file, realPath: file.realPath, text: file.text, indent, childIndent, nl: newlineOf(file.text) };
}

/** The website's enabled server blocks that VNM can safely change for HTTPS, split by TLS. */
function siteOf(a: Analysis, websiteId: string): Site {
  const website = a.model.websites.find((w) => w.id === websiteId);
  if (!website) throw new ChangeRefused('Website not found. The configuration may have changed; refresh and try again.');
  if (!website.enabled) throw new ChangeRefused(`${website.name} is disabled. Enable it before changing HTTPS.`);
  if (website.isDefault) throw new ChangeRefused('The default (catch-all) site has no domain name to put on a certificate.');
  const servers = a.model.servers.filter((s) => s.enabled && website.serverIds.includes(s.id));
  const http: Block[] = [];
  const https: Block[] = [];
  for (const s of servers) {
    const serving = s.type !== 'redirect';
    if (!serving && !hasSsl(s)) continue;
    if (s.managementLevel === 'readonly') throw new ChangeRefused(`${website.name} is read-only: ${s.reasons.join(', ')}.`);
    const bad = s.listen.find((l) => l.unix || l.proxyProtocol);
    if (bad) throw new ChangeRefused(`${website.name} listens on "${bad.raw}". VNM changes HTTPS only for sites that listen on TCP ports without proxy_protocol.`);
    (hasSsl(s) ? https : http).push(blockOf(a, s));
  }
  if (http.length === 0 && https.length === 0) throw new ChangeRefused(`${website.name} only redirects elsewhere; add HTTPS on the site it redirects to.`);
  return { website, http, https };
}

/** The site's HTTP blocks, for enabling HTTPS (refuses sites that already have some). */
function httpOnlySite(a: Analysis, websiteId: string): Site {
  const site = siteOf(a, websiteId);
  const name = site.website.name;
  if (site.https.length && !site.http.length) throw new ChangeRefused(`${name} already has HTTPS.`);
  if (site.https.length) {
    throw new ChangeRefused(`${name} is already partly HTTPS (${site.https.length} of its server blocks use a certificate). Use Replace certificate, or finish the rest by hand.`);
  }
  return site;
}

/** Collects splice edits per file. */
class FileEdits {
  private files = new Map<string, { block: Block; edits: Edit[] }>();
  add(b: Block, e: Edit) {
    const f = this.files.get(b.file) ?? { block: b, edits: [] };
    f.edits.push(e);
    this.files.set(b.file, f);
  }
  changes(): FileChange[] {
    return [...this.files.values()].map(({ block, edits }) => ({ path: block.realPath, before: block.text, after: applyEdits(block.text, edits) }));
  }
}

/** Offset of the start of the line after `offset`. */
const nextLine = (text: string, offset: number) => {
  const i = text.indexOf('\n', offset);
  return i === -1 ? text.length : i + 1;
};

/** Where to insert a new directive at the end of a block: before a `}` that sits on its own line. */
function beforeClose(b: Block, close: number): { at: number; prefix: string } {
  const lineStart = b.text.lastIndexOf('\n', close - 1) + 1;
  return /^[ \t]*$/.test(b.text.slice(lineStart, close)) ? { at: lineStart, prefix: '' } : { at: close, prefix: b.nl };
}

function unitOf(b: Block): string {
  return b.childIndent.startsWith(b.indent) && b.childIndent.length > b.indent.length ? b.childIndent.slice(b.indent.length) : '    ';
}

function acmeBlock(ind: string, unit: string, nl: string): string {
  return `${ind}location ^~ ${ACME_PATH} {${nl}${ind}${unit}root ${ACME_WEBROOT};${nl}${ind}}${nl}`;
}

const hasAcme = (s: ServerBlock) => s.routes.some((r) => r.path === ACME_PATH);
const onPort80 = (s: ServerBlock) => s.listen.some((l) => (l.port ?? 80) === 80);

/** `if ($host = x) { return 30x https://$host$request_uri; }`: a redirect to the same name over HTTPS. */
function sameHostHttps(n: ENode): boolean {
  const r = certbotRedirect(n);
  return !!r && /^https:\/\/\$host(:443)?\$request_uri$/.test(r.url);
}

/** Enabled blocks of the website with a plain-HTTP listen on port 80 (where Let's Encrypt checks). */
function port80Blocks(a: Analysis, website: Website): Block[] {
  return a.model.servers
    .filter((s) => s.enabled && website.serverIds.includes(s.id) && s.listen.some((l) => !l.ssl && !l.unix && (l.port ?? 80) === 80))
    .map((s) => blockOf(a, s));
}

/**
 * Step 1 of Let's Encrypt: serve challenge files from the shared webroot in every block of the
 * site that answers on port 80. A block that redirects with a server-level `return` gets it moved
 * into `location / { … }`, because a server-level return would answer the challenge too. Returns
 * null if every block already serves challenges.
 */
export function planAcmeLocation(a: Analysis, websiteId: string): ChangePlan | null {
  const site = siteOf(a, websiteId);
  const targets = port80Blocks(a, site.website);
  if (!targets.length) {
    const ports = [...new Set([...site.http, ...site.https].flatMap((b) => b.server.listen.map((l) => l.port)))].join(', ');
    throw new ChangeRefused(`${site.website.name} listens on port ${ports}, but Let's Encrypt checks domains on port 80. Use your own certificate instead.`);
  }
  const edits = new FileEdits();
  const tlsDone = new Set<string>();
  for (const b of targets) {
    const serverReturn = b.node.children.find((c) => c.d.name === 'return' && c.d.block === undefined);
    if (serverReturn && serverReturn.file !== b.file) throw new ChangeRefused(`The port-80 block of ${site.website.name} redirects from the shared file ${serverReturn.file}; VNM won't change it.`);
    const ifs = b.node.children.filter((c) => c.d.name === 'if' && c.d.block !== undefined);
    if (ifs.length) {
      // Certbot's redirect block (`if ($host = …) { return 301 https://$host$request_uri; }`) is left as
      // it is: Let's Encrypt follows the redirect to HTTPS, so the challenge is served by the HTTPS blocks.
      if (!ifs.every((c) => sameHostHttps(c))) {
        throw new ChangeRefused(`The port-80 block of ${site.website.name} has "if" rules VNM does not understand, so it can't tell whether Let's Encrypt's check would get through. Change it by hand first.`);
      }
      const tls = site.https.filter((t) => t.server.domains.some((d) => b.server.domains.includes(d)));
      if (!tls.length) throw new ChangeRefused(`The port-80 block of ${site.website.name} redirects to HTTPS, but no HTTPS block serves those names.`);
      for (const t of tls) {
        if (tlsDone.has(t.server.id)) continue;
        tlsDone.add(t.server.id);
        if (hasAcme(t.server)) continue;
        if (t.node.children.some((c) => (c.d.name === 'return' && c.d.block === undefined) || (c.d.name === 'if' && c.d.block !== undefined))) {
          throw new ChangeRefused(`The HTTPS block of ${site.website.name} redirects or uses "if" rules at server level, so it can't serve Let's Encrypt's check. Change it by hand first.`);
        }
        const { at, prefix } = beforeClose(t, t.node.d.blockClose!);
        edits.add(t, { start: at, end: at, text: `${prefix}${acmeBlock(t.childIndent, unitOf(t), t.nl)}` });
      }
      continue;
    }
    if (b.server.type === 'redirect' && !serverReturn && !b.server.routes.some((r) => r.path === '/' && r.redirect)) {
      throw new ChangeRefused(`The port-80 block of ${site.website.name} redirects in a way VNM does not recognise, so it can't add Let's Encrypt's challenge location there. Change it by hand first.`);
    }
    if (serverReturn && b.server.routes.some((r) => r.path !== ACME_PATH)) {
      throw new ChangeRefused(`The port-80 block of ${site.website.name} has a server-level "return" and other locations; VNM won't reorder it.`);
    }
    if (hasAcme(b.server) && !serverReturn) continue;
    const unit = unitOf(b);
    if (serverReturn) {
      // `return 301 …;` (server level) → `location / { return 301 …; }`, same line and indentation.
      const text = `location / {${b.nl}${b.childIndent}${unit}${b.text.slice(serverReturn.d.start, serverReturn.d.end)}${b.nl}${b.childIndent}}`;
      edits.add(b, { start: serverReturn.d.start, end: serverReturn.d.end, text });
    }
    if (!hasAcme(b.server)) {
      const { at, prefix } = beforeClose(b, b.node.d.blockClose!);
      edits.add(b, { start: at, end: at, text: `${prefix}${acmeBlock(b.childIndent, unit, b.nl)}` });
    }
  }
  const changes = edits.changes();
  if (!changes.length) return null;
  return { summary: `${site.website.name}: serve Let's Encrypt challenges from ${ACME_WEBROOT}`, changes, expected: [], warnings: [] };
}

/** G4 for the challenge location: every port-80 block serves challenges, and nothing else changes behaviour. */
export function checkAcmeLocation(websiteId: string, before: Analysis, after: Analysis): void {
  const w = before.model.websites.find((x) => x.id === websiteId)!;
  const now = sameWebsite(before.model, after.model, websiteId);
  if (!now) fail('the website would disappear');
  const route = (r: ServerBlock['routes'][number]) => `${r.match} ${r.path} ${r.target?.raw ?? r.root ?? r.redirect?.url ?? r.type}`;
  for (const b of port80Blocks(before, w)) {
    const s = after.model.servers.find((x) => x.enabled && x.scopeKey === b.server.scopeKey);
    if (!s) fail('a port-80 block would disappear');
    if (b.node.children.some((c) => c.d.name === 'if' && c.d.block !== undefined)) {
      // Certbot-style redirect: unchanged, and the HTTPS blocks for its names serve the challenge.
      if (s!.routes.map(route).join('|') !== b.server.routes.map(route).join('|') || s!.httpsRedirect !== b.server.httpsRedirect) fail('the port-80 redirect block would change');
      const tls = after.model.servers.filter((x) => x.enabled && now!.serverIds.includes(x.id) && x.listen.some((l) => l.ssl) && x.domains.some((d) => b.server.domains.includes(d)));
      if (!tls.length || tls.some((x) => !hasAcme(x))) fail('the HTTPS blocks would not serve the challenge files');
      continue;
    }
    if (!hasAcme(s!)) fail('a port-80 block would not serve the challenge files');
    const keep = b.server.routes.map(route);
    const nowRoutes = s!.routes.map(route);
    if (keep.some((r) => !nowRoutes.includes(r))) fail('adding the challenge location would change existing routes');
    if (b.server.redirect) {
      const moved = s!.routes.find((r) => r.path === '/' && r.match === 'prefix' && r.redirect?.url === b.server.redirect!.url && r.redirect.code === b.server.redirect!.code);
      if (!moved || s!.redirect) fail('the redirect would not be kept');
    }
    if (s!.httpsRedirect !== b.server.httpsRedirect) fail('the HTTP → HTTPS redirect would change');
    const extra = nowRoutes.filter((r) => !keep.includes(r) && !r.includes(ACME_PATH) && !(b.server.redirect && r.startsWith('prefix / ')));
    if (extra.length) fail('adding the challenge location would add other routes');
  }
}

export interface HttpsConfigInput {
  websiteId: string;
  certificate: string;
  key: string;
  /** Redirect HTTP to HTTPS (a new block on the old ports that only redirects). */
  redirect: boolean;
  /** Keep the ACME challenge location in the redirect block (needed for Let's Encrypt renewals). */
  acme: boolean;
}

function checkPaths(...paths: string[]) {
  for (const p of paths) {
    if (!SAFE_FILE_PATH.test(p) || p.includes('..')) throw new ChangeRefused(`Unsafe certificate path "${p}".`);
  }
}

/** `80` → `443`, `10.0.0.1:8080` → `10.0.0.1:443`, `[::]:80` → `[::]:443`, `10.0.0.1` → `10.0.0.1:443`. */
export function to443(address: string): string {
  if (/^\d+$/.test(address)) return '443';
  const m = /^(.*):(\d+)$/.exec(address);
  if (m && !m[1]!.endsWith(':')) return `${m[1]}:443`;
  return `${address}:443`;
}

/** Where a block ends up answering on 443, for spotting two blocks that would claim the same name. */
function tlsAddress(l: Listen): string {
  if (l.ipv6) return l.address && l.address !== '[::]' && l.address !== '::' ? `${l.address}:443` : '[::]:443';
  return l.address && l.address !== '*' && l.address !== '0.0.0.0' ? `${l.address}:443` : '*:443';
}

/** Sets `name value` in a block: replaces its own directive, or queues an insert (returned text). */
function setOwn(edits: FileEdits, b: Block, name: string, value: string): string {
  const mine = b.node.children.filter((c) => c.d.name === name && c.d.block === undefined);
  if (!mine.length) return `${b.childIndent}${name} ${value};${b.nl}`;
  const foreign = mine.find((c) => c.file !== b.file);
  if (foreign) throw new ChangeRefused(`"${name}" for ${b.server.domains[0] ?? 'this site'} is set in the shared file ${foreign.file}, which other sites may use. Change it there first.`);
  if (mine.length > 1) throw new ChangeRefused(`${b.server.domains[0] ?? 'This site'} already lists ${mine.length} "${name}" lines; change them by hand.`);
  const t = mine[0]!.d.argTokens;
  edits.add(b, { start: t[0]!.start, end: t.at(-1)!.end, text: value });
  return '';
}

/**
 * Step 3: every HTTP block of the site listens on 443 with the certificate. With `redirect`, the
 * block moves to 443 and a new block on its old ports only redirects; otherwise it keeps its ports
 * and gains 443.
 */
export function planHttpsConfig(a: Analysis, input: HttpsConfigInput): ChangePlan {
  checkPaths(input.certificate, input.key);
  const site = httpOnlySite(a, input.websiteId);
  const edits = new FileEdits();
  const warnings: string[] = [];
  const claimed = new Map<string, string>();

  for (const b of site.http) {
    const listens = b.node.children.filter((c) => c.d.name === 'listen' && c.file === b.file);
    const label = b.server.domains[0] ?? site.website.name;
    if (listens.length === 0 || listens.length !== b.server.listen.length) {
      throw new ChangeRefused(`The ${label} server block has no "listen" directive of its own. Add "listen 80;" to it by hand first.`);
    }
    for (const l of b.server.listen) {
      for (const d of b.server.domains) {
        const key = `${tlsAddress(l)} ${d}`;
        const other = claimed.get(key);
        if (other && other !== b.server.id) throw new ChangeRefused(`Two server blocks of ${site.website.name} would both answer ${d} on port 443. Merge them by hand first.`);
        claimed.set(key, b.server.id);
      }
    }
    const odd = [...new Set(b.server.listen.map((l) => l.port ?? 80).filter((p) => p !== 80))];
    if (odd.length) {
      warnings.push(
        input.redirect
          ? `${label}: HTTP on port ${odd.join(', ')} will redirect to HTTPS on the standard port 443.`
          : `${label}: HTTPS is added on port 443; port ${odd.join(', ')} keeps serving plain HTTP.`,
      );
    }

    if (input.redirect) {
      // The block moves to 443: rewrite only the address:port argument of each listen.
      for (const l of listens) {
        const addr = l.d.argTokens[0]!;
        edits.add(b, { start: addr.start, end: addr.end, text: `${to443(addr.value)} ssl` });
      }
    }
    const last = listens[listens.length - 1]!;
    const at = nextLine(b.text, last.d.end);
    const ind = b.childIndent;
    const extraListens = input.redirect
      ? ''
      : listens.map((l) => `${ind}listen ${l.d.args[0]!.startsWith('[') ? '[::]:443' : '443'} ssl;${b.nl}`).filter((v, i, all) => all.indexOf(v) === i).join('');
    const certLines = setOwn(edits, b, 'ssl_certificate', input.certificate) + setOwn(edits, b, 'ssl_certificate_key', input.key);
    edits.add(b, { start: at, end: at, text: extraListens + certLines });

    if (input.redirect) {
      const unit = unitOf(b);
      const names = b.server.domains.filter((d) => d !== '_' && d !== '').join(' ');
      const block =
        `${b.nl}${b.indent}server {${b.nl}` +
        listens.map((l) => `${b.indent}${unit}listen ${l.d.args.filter((x) => x !== 'ssl').join(' ')};${b.nl}`).join('') +
        `${b.indent}${unit}server_name ${names};${b.nl}` +
        (input.acme && onPort80(b.server) ? acmeBlock(b.indent + unit, unit, b.nl) : '') +
        `${b.indent}${unit}location / {${b.nl}${b.indent}${unit}${unit}return 301 https://$host$request_uri;${b.nl}${b.indent}${unit}}${b.nl}` +
        `${b.indent}}${b.nl}`;
      const end = nextLine(b.text, b.node.d.end);
      edits.add(b, { start: end, end, text: block });
    }
  }

  const n = site.http.length;
  return {
    summary: `${site.website.name}: enable HTTPS${n > 1 ? ` on its ${n} server blocks` : ''}${input.redirect ? ' and redirect HTTP → HTTPS' : ' (HTTP stays available)'}`,
    changes: edits.changes(),
    expected: [],
    warnings,
  };
}

const routesOf = (b: ServerBlock) =>
  b.routes
    .map((r) => `${r.match} ${r.path} ${r.target?.raw ?? r.root ?? r.redirect?.url ?? r.type}`)
    .sort()
    .join('|');
const namesOf = (b: ServerBlock) => [...b.domains].sort().join(' ');

/** The website with the same name after a change (ids can change when blocks move). */
export function sameWebsite(before: NginxModel, after: NginxModel, websiteId: string): Website | undefined {
  const w = before.websites.find((x) => x.id === websiteId);
  return w && after.websites.find((x) => x.enabled && x.name === w.name);
}

/** Scope keys of a website's server blocks. */
export function websiteScopeKeys(m: NginxModel, w: Website | undefined): string[] {
  return w ? m.servers.filter((s) => w.serverIds.includes(s.id)).map((s) => s.scopeKey).filter((k): k is string => !!k) : [];
}

const fail = (why: string): never => {
  throw new ChangeRefused(`Safety check failed: ${why}. Nothing was changed.`);
};

/** G4 for enabling HTTPS: HTTPS (and the redirect) in place, and every block still serves the same routes. */
export function checkHttpsConfig(req: HttpsConfigInput, before: Analysis, after: Analysis): void {
  const now = sameWebsite(before.model, after.model, req.websiteId);
  if (!now?.https) fail('the website would not end up with HTTPS');
  if (req.redirect && !now!.httpToHttps) fail('HTTP would not redirect to HTTPS');
  const site = siteOf(before, req.websiteId);
  const tls = after.model.servers.filter((s) => now!.serverIds.includes(s.id) && hasSsl(s));
  for (const b of site.http) {
    const match = tls.find((s) => namesOf(s) === namesOf(b.server) && routesOf(s) === routesOf(b.server));
    if (!match) fail(`the HTTPS site ${b.server.domains[0] ?? ''} would not serve the same routes`);
    if (match!.ssl.certificate !== req.certificate || match!.ssl.key !== req.key) fail('the new certificate would not be used');
  }
}

export interface ReplaceCertificateInput {
  websiteId: string;
  certificate: string;
  key: string;
}

/**
 * Points every TLS block of a website at another certificate and key. Only the arguments of
 * `ssl_certificate` / `ssl_certificate_key` change (comments such as "# managed by Certbot" stay).
 * A value inherited from `http {}` gets a server-level override, so other sites keep theirs; a value
 * from a shared snippet is refused.
 */
export function planReplaceCertificate(a: Analysis, input: ReplaceCertificateInput): ChangePlan {
  checkPaths(input.certificate, input.key);
  const site = siteOf(a, input.websiteId);
  const name = site.website.name;
  if (!site.https.length) throw new ChangeRefused(`${name} does not use HTTPS yet. Use Enable HTTPS instead.`);
  const edits = new EditSet(a);
  const warnings: string[] = [];
  const old = new Set<string>();
  for (const b of site.https) {
    const scope = a.refs.scopes.get(b.node);
    if (!scope) throw new ChangeRefused(`${name} is not part of the loaded configuration. Refresh discovery and try again.`);
    const current = b.server.ssl;
    if (current.certificate === input.certificate && current.key === input.key) continue;
    if (current.certificate) old.add(current.certificate);
    const count = scope.directives.filter((d) => d.d.name === 'ssl_certificate' && d.d.block === undefined).length;
    if (count > 1) warnings.push(`${b.server.domains[0] ?? name} had ${count} certificates (for example RSA and ECDSA); it will use only the new one.`);
    edits.setDirective(scope, 'ssl_certificate', [input.certificate]).setDirective(scope, 'ssl_certificate_key', [input.key]);
  }
  if (edits.empty) throw new ChangeRefused(`${name} already uses this certificate.`);
  if ([...old].some((p) => p.startsWith(LETSENCRYPT_LIVE))) {
    warnings.push("The current certificate is a Let's Encrypt one. certbot will keep renewing it, but this site will no longer use it.");
  }
  const n = site.https.length;
  return {
    summary: `${name}: use another certificate${n > 1 ? ` on its ${n} HTTPS server blocks` : ''}`,
    changes: edits.toChanges(),
    expected: [],
    warnings,
  };
}

/** G4 for replacing a certificate: only certificate directives change, and every TLS block uses the new one. */
export function checkReplaceCertificate(req: ReplaceCertificateInput, before: Analysis, after: Analysis, facts: FactChange[]): void {
  const other = facts.find((f) => f.name !== 'ssl_certificate' && f.name !== 'ssl_certificate_key');
  if (other) fail(`the change would also modify ${other.key}`);
  const now = sameWebsite(before.model, after.model, req.websiteId);
  if (!now?.https) fail('the website would lose HTTPS');
  const allowed = websiteScopeKeys(before.model, before.model.websites.find((w) => w.id === req.websiteId));
  if (facts.some((f) => !allowed.some((k) => within(f.key, k)))) fail('other websites would change');
  for (const s of after.model.servers.filter((x) => now!.serverIds.includes(x.id) && hasSsl(x))) {
    if (s.ssl.certificate !== req.certificate || s.ssl.key !== req.key) fail(`${s.domains[0] ?? now!.name} would not use the new certificate`);
  }
}

/** One server block of a website, as the HTTPS analysis reports it. */
export interface HttpsBlock {
  serverId: string;
  file: string;
  line: number;
  domains: string[];
  listen: string[];
  tls: boolean;
  /** Only redirects (e.g. the port-80 → HTTPS block). */
  redirectOnly: boolean;
  redirectsToHttps: boolean;
  certificate?: string;
  key?: string;
  /** Where the certificate setting is written: in the block, inherited from http {}, or in a shared file. */
  certificateFrom?: 'block' | 'http' | 'shared-file';
  sharedFile?: string;
  /** Lines carry certbot's "# managed by Certbot" comment. */
  certbot: boolean;
}

export interface HttpsAnalysis {
  websiteId: string;
  name: string;
  blocks: HttpsBlock[];
  /** Certificate files the site's TLS blocks use. */
  certificates: string[];
  /** Plain-language findings, e.g. "HTTP → HTTPS redirect". */
  detected: string[];
}

/** What a website's HTTPS looks like today, without planning anything (§12 of the certificate spec). */
export function httpsAnalysis(a: Analysis, websiteId: string): HttpsAnalysis {
  const w = a.model.websites.find((x) => x.id === websiteId);
  if (!w) throw new ChangeRefused('Website not found. The configuration may have changed; refresh and try again.');
  const blocks: HttpsBlock[] = [];
  for (const s of a.model.servers.filter((x) => x.enabled && w.serverIds.includes(x.id))) {
    const node = a.refs.servers.get(s.id);
    const tls = hasSsl(s);
    const own = node?.children.find((c) => c.d.name === 'ssl_certificate' && c.d.block === undefined);
    const text = node ? a.config.files.get(node.file)?.text ?? '' : '';
    const lineOf = (n: ENode | undefined) => (n && n.file === node?.file ? text.slice(n.d.end, nextLine(text, n.d.end)) : '');
    const certbot = !!node?.children.some((c) => /managed by Certbot/i.test(lineOf(c)));
    blocks.push({
      serverId: s.id,
      file: s.source.file,
      line: s.source.line,
      domains: s.domains,
      listen: s.listen.map((l) => l.raw),
      tls,
      redirectOnly: s.type === 'redirect',
      redirectsToHttps: s.httpsRedirect,
      ...(s.ssl.certificate && tls ? { certificate: s.ssl.certificate } : {}),
      ...(s.ssl.key && tls ? { key: s.ssl.key } : {}),
      ...(tls && s.ssl.certificate
        ? own && node && own.file !== node.file
          ? { certificateFrom: 'shared-file' as const, sharedFile: own.file }
          : { certificateFrom: s.ssl.inherited ? ('http' as const) : ('block' as const) }
        : {}),
      certbot,
    });
  }
  const tlsBlocks = blocks.filter((b) => b.tls);
  const httpServing = blocks.filter((b) => !b.tls && !b.redirectOnly);
  const certificates = [...new Set(tlsBlocks.map((b) => b.certificate).filter((c): c is string => !!c))];
  const ports = [...new Set(blocks.flatMap((b) => a.model.servers.find((s) => s.id === b.serverId)!.listen.map((l) => l.port ?? 80)))].sort((x, y) => x - y);
  const detected: string[] = [];
  if (httpServing.length) detected.push(`${httpServing.length} HTTP server block${httpServing.length > 1 ? 's' : ''}`);
  if (tlsBlocks.length) detected.push(`${tlsBlocks.length} HTTPS server block${tlsBlocks.length > 1 ? 's' : ''}`);
  if (blocks.some((b) => b.redirectsToHttps && !b.tls)) detected.push('HTTP → HTTPS redirect');
  if (certificates.length) detected.push(certificates.length === 1 ? 'Existing certificate' : `${certificates.length} different certificates`);
  if (blocks.some((b) => b.certbot)) detected.push("Let's Encrypt configuration (certbot)");
  if (tlsBlocks.some((b) => b.certificateFrom === 'http')) detected.push('Certificate inherited from the http {} block');
  if (tlsBlocks.some((b) => b.certificateFrom === 'shared-file')) detected.push('Certificate set in a shared file');
  if (httpServing.length && tlsBlocks.length && !blocks.some((b) => b.redirectsToHttps)) detected.push('Partly HTTPS (some blocks serve plain HTTP)');
  if (ports.some((p) => p !== 80 && p !== 443)) detected.push(`Listens on port ${ports.join(', ')}`);
  return { websiteId: w.id, name: w.name, blocks, certificates, detected };
}
