/**
 * Enabling HTTPS on an HTTP-only website (FR-903, FR-906): edits are inserted or replace listen
 * arguments only; every other byte of the file is kept.
 */
import type { ENode } from './config.js';
import { applyEdits, ChangeRefused, type Analysis, type ChangePlan, type Edit } from './changes.js';
import type { ServerBlock, Website } from './model.js';
import { lineIndent, newlineOf } from './parse.js';

/** Shared webroot for Let's Encrypt HTTP-01 challenges, for every website (static or proxied). */
export const ACME_WEBROOT = '/var/www/vnm-acme';
export const ACME_PATH = '/.well-known/acme-challenge/';

const SAFE_FILE_PATH = /^\/[A-Za-z0-9._@+/-]+$/;

interface Target {
  website: Website;
  server: ServerBlock;
  node: ENode;
  text: string;
  realPath: string;
  indent: string;
  childIndent: string;
  nl: string;
}

/** The one HTTP-only server block VNM can safely add HTTPS to. */
function httpOnlySite(a: Analysis, websiteId: string): Target {
  const website = a.model.websites.find((w) => w.id === websiteId);
  if (!website) throw new ChangeRefused('Website not found. The configuration may have changed; refresh and try again.');
  if (!website.enabled) throw new ChangeRefused(`${website.name} is disabled. Enable it before adding HTTPS.`);
  if (website.https) throw new ChangeRefused(`${website.name} already has HTTPS.`);
  if (website.isDefault) throw new ChangeRefused('The default (catch-all) site has no domain name to put on a certificate.');
  const servers = a.model.servers.filter((s) => website.serverIds.includes(s.id));
  if (servers.length !== 1) throw new ChangeRefused(`${website.name} is made of ${servers.length} server blocks. VNM adds HTTPS only to a single HTTP server block; change this one by hand.`);
  const server = servers[0]!;
  if (server.managementLevel === 'readonly') throw new ChangeRefused(`${website.name} is read-only: ${server.reasons.join(', ')}.`);
  if (server.type === 'redirect') throw new ChangeRefused(`${website.name} only redirects elsewhere; add HTTPS on the site it redirects to.`);
  const bad = server.listen.find((l) => l.unix || l.ssl || l.port !== 80 || l.proxyProtocol);
  if (bad) throw new ChangeRefused(`${website.name} listens on "${bad.raw}". VNM adds HTTPS only to sites that listen on port 80.`);

  const node = a.refs.servers.get(server.id)!;
  const file = a.config.files.get(node.file)!;
  const indent = lineIndent(file.text, node.d.start);
  const first = node.children.find((c) => c.file === node.file);
  const childIndent = first ? lineIndent(file.text, first.d.start) : indent + '    ';
  return { website, server, node, text: file.text, realPath: file.realPath, indent, childIndent, nl: newlineOf(file.text) };
}

/** Offset of the start of the line after `offset`. */
const nextLine = (text: string, offset: number) => {
  const i = text.indexOf('\n', offset);
  return i === -1 ? text.length : i + 1;
};

/** Where to insert a new directive at the end of a block: before a `}` that sits on its own line. */
function beforeClose(t: Target, close: number): { at: number; prefix: string } {
  const lineStart = t.text.lastIndexOf('\n', close - 1) + 1;
  return /^[ \t]*$/.test(t.text.slice(lineStart, close)) ? { at: lineStart, prefix: '' } : { at: close, prefix: t.nl };
}

function unitOf(t: Target): string {
  return t.childIndent.startsWith(t.indent) && t.childIndent.length > t.indent.length ? t.childIndent.slice(t.indent.length) : '    ';
}

function acmeBlock(ind: string, unit: string, nl: string): string {
  return `${ind}location ^~ ${ACME_PATH} {${nl}${ind}${unit}root ${ACME_WEBROOT};${nl}${ind}}${nl}`;
}

const hasAcme = (s: ServerBlock) => s.routes.some((r) => r.path === ACME_PATH);

/** Step 1 of Let's Encrypt: serve challenge files from the shared webroot. Returns null if already there. */
export function planAcmeLocation(a: Analysis, websiteId: string): ChangePlan | null {
  const t = httpOnlySite(a, websiteId);
  if (hasAcme(t.server)) return null;
  const { at, prefix } = beforeClose(t, t.node.d.blockClose!);
  const insert = `${prefix}${acmeBlock(t.childIndent, unitOf(t), t.nl)}`;
  return {
    summary: `${t.website.name}: serve Let's Encrypt challenges from ${ACME_WEBROOT}`,
    changes: [{ path: t.realPath, before: t.text, after: applyEdits(t.text, [{ start: at, end: at, text: insert }]) }],
    expected: [],
    warnings: [],
  };
}

export interface HttpsConfigInput {
  websiteId: string;
  certificate: string;
  key: string;
  /** Redirect HTTP to HTTPS (a new port-80 block that only redirects). */
  redirect: boolean;
  /** Keep the ACME challenge location in the redirect block (needed for Let's Encrypt renewals). */
  acme: boolean;
}

/** Step 3: listen on 443 with the certificate; optionally move port 80 into a redirect-only block. */
export function planHttpsConfig(a: Analysis, input: HttpsConfigInput): ChangePlan {
  for (const p of [input.certificate, input.key]) {
    if (!SAFE_FILE_PATH.test(p) || p.includes('..')) throw new ChangeRefused(`Unsafe certificate path "${p}".`);
  }
  const t = httpOnlySite(a, input.websiteId);
  const listens = t.node.children.filter((c) => c.d.name === 'listen' && c.file === t.node.file);
  if (listens.length === 0) throw new ChangeRefused(`${t.website.name} has no explicit "listen" directive. Add "listen 80;" by hand first.`);
  const edits: Edit[] = [];
  const { childIndent: ind, nl } = t;

  if (input.redirect) {
    // The existing block moves to 443: rewrite only the address:port argument of each listen.
    for (const l of listens) {
      const addr = l.d.argTokens[0]!;
      const next = /^\d+$/.test(addr.value) ? '443' : addr.value.endsWith(':80') ? addr.value.slice(0, -3) + ':443' : `${addr.value}:443`;
      edits.push({ start: addr.start, end: addr.end, text: l.d.args.includes('ssl') ? next : `${next} ssl` });
    }
  }
  const last = listens[listens.length - 1]!;
  const at = nextLine(t.text, last.d.end);
  const extraListens = input.redirect
    ? ''
    : listens.map((l) => `${ind}listen ${l.d.args[0]!.startsWith('[') ? '[::]:443' : '443'} ssl;${nl}`).filter((v, i, all) => all.indexOf(v) === i).join('');
  edits.push({ start: at, end: at, text: `${extraListens}${ind}ssl_certificate ${input.certificate};${nl}${ind}ssl_certificate_key ${input.key};${nl}` });

  if (input.redirect) {
    const unit = unitOf(t);
    const names = t.server.domains.filter((d) => d !== '_' && d !== '').join(' ');
    const block =
      `${nl}${t.indent}server {${nl}` +
      listens.map((l) => `${t.indent}${unit}listen ${l.d.args.filter((x) => x !== 'ssl').join(' ')};${nl}`).join('') +
      `${t.indent}${unit}server_name ${names};${nl}` +
      (input.acme ? acmeBlock(t.indent + unit, unit, nl) : '') +
      `${t.indent}${unit}location / {${nl}${t.indent}${unit}${unit}return 301 https://$host$request_uri;${nl}${t.indent}${unit}}${nl}` +
      `${t.indent}}${nl}`;
    const end = nextLine(t.text, t.node.d.end);
    edits.push({ start: end, end, text: block });
  }

  return {
    summary: `${t.website.name}: enable HTTPS${input.redirect ? ' and redirect HTTP → HTTPS' : ' (HTTP stays available)'}`,
    changes: [{ path: t.realPath, before: t.text, after: applyEdits(t.text, edits) }],
    expected: [],
    warnings: [],
  };
}
