import { parseConfig, type ConfigFileInput, type ParsedConfig } from './config.js';
import { semanticDiff, serverKey, type DiffEntry } from './diff.js';
import { buildModel, type ModelRefs, type NginxModel } from './model.js';
import { basename, dirname, globToRegExp, join } from './paths.js';
import { formatTarget, isValidDomain, isValidUrlPath, validateTarget, type TargetInput } from './validate.js';
import { ACME_PATH, planAcmeLocation, planHttpsConfig, type HttpsConfigInput } from './https.js';

/** Replace [start, end) of the original text with `text`. */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Applies non-overlapping edits to the original text. Every byte outside the edited spans is
 * copied unchanged (G1), which is why VNM never needs to re-serialize a parse tree.
 */
export function applyEdits(text: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos || e.end < e.start || e.end > text.length) throw new Error(`invalid or overlapping edit at ${e.start}-${e.end}`);
    out += text.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + text.slice(pos);
}

export interface FileChange {
  /** Real file on disk to write (symlink targets resolved). */
  path: string;
  /** Previous content, or null for a new file. */
  before: string | null;
  after: string;
  /** Symlink to create after writing (sites-enabled layouts), or to remove together with the file. */
  symlink?: { link: string; target: string };
  /** Remove the file (and its symlink, if any). */
  delete?: boolean;
  /** Only the sites-enabled symlink is created or removed; the file itself stays untouched (enable/disable). */
  linkOnly?: boolean;
  /** Not Nginx configuration (a certificate or key file): written, but never parsed or simulated. */
  nonConfig?: boolean;
  /** `after` is encrypted with the VNM master key (private keys); decrypted only when writing. */
  encrypted?: boolean;
  /** File mode for a new file (private keys use 0600). */
  mode?: '0600' | '0644';
}

/**
 * The config files as they would be after `changes` (creates, edits, deletes, link-only changes).
 * Used for previews (G4 at planning time) and again after writing, so both use the same rules.
 */
export function applyFileChanges(files: ConfigFileInput[], changes: FileChange[]): ConfigFileInput[] {
  const removed = new Set<string>();
  for (const c of changes.filter((c) => c.delete)) {
    if (c.linkOnly) removed.add(c.symlink?.link ?? c.path);
    else {
      removed.add(c.path);
      if (c.symlink) removed.add(c.symlink.link);
    }
  }
  const edits = new Map(changes.filter((c) => c.before !== null && !c.delete).map((c) => [c.path, c]));
  const out: ConfigFileInput[] = files
    // A deleted file also disappears through any link to it; a removed link leaves its target alone.
    .filter((f) => !removed.has(f.path) && !removed.has(f.realPath ?? f.path))
    .map((f) => {
      const c = edits.get(f.realPath ?? f.path);
      return c ? { ...f, text: c.after } : f;
    });
  // Removing only a link leaves its target file in place. If discovery never listed the target on its
  // own (it was read through the link), it still exists with the same bytes.
  for (const c of changes.filter((c) => c.delete && c.linkOnly && c.symlink && c.before !== null)) {
    if (!out.some((f) => f.path === c.symlink!.target)) out.push({ path: c.symlink!.target, text: c.before! });
  }
  for (const c of changes.filter((c) => c.before === null)) {
    if (c.linkOnly && c.symlink) out.push({ path: c.symlink.link, realPath: c.symlink.target, text: c.after });
    else {
      out.push({ path: c.path, text: c.after });
      if (c.symlink) out.push({ path: c.symlink.link, realPath: c.path, text: c.after });
    }
  }
  return out;
}

export type ChangeRequest =
  | { kind: 'set-proxy-target'; routeId: string; target: TargetInput }
  | { kind: 'create-reverse-proxy'; domain: string; target: TargetInput; directory?: string }
  | { kind: 'remove-route'; routeId: string }
  | { kind: 'disable-website'; websiteId: string }
  | { kind: 'enable-website'; websiteId: string }
  | { kind: 'delete-website'; websiteId: string }
  | { kind: 'add-acme-location'; websiteId: string }
  | ({ kind: 'enable-https-config' } & HttpsConfigInput);

export interface ChangePlan {
  summary: string;
  changes: FileChange[];
  /** Semantic diff this change must produce (checked again after writing, G4). */
  expected: DiffEntry[];
  warnings: string[];
}

/** The change cannot be made safely. The message is shown to the user as-is. */
export class ChangeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChangeRefused';
  }
}

export interface Analysis {
  config: ParsedConfig;
  model: NginxModel;
  refs: ModelRefs;
}

export function analyze(input: { mainPath: string; files: ConfigFileInput[] }): Analysis {
  const config = parseConfig(input);
  const { model, refs } = buildModel(config);
  return { config, model, refs };
}

export function planChange(a: Analysis, req: ChangeRequest): ChangePlan {
  const plan =
    req.kind === 'set-proxy-target'
      ? planSetProxyTarget(a, req)
      : req.kind === 'create-reverse-proxy'
        ? planCreateReverseProxy(a, req)
        : req.kind === 'remove-route'
          ? planRemoveRoute(a, req)
          : req.kind === 'add-acme-location'
            ? (planAcmeLocation(a, req.websiteId) ?? noChange())
            : req.kind === 'enable-https-config'
              ? planHttpsConfig(a, req)
              : planWebsiteFile(a, req);
  // Verify intent before anything touches a server: apply in memory, re-parse, and compare.
  const after = applyPlanInMemory(a, plan);
  if (after.config.errors.length > a.config.errors.length) {
    throw new ChangeRefused(`The generated configuration does not parse: ${after.config.errors.at(-1)!.message}`);
  }
  const actual = semanticDiff(a.model, after.model);
  checkIntent(req, actual, a.model, after.model);
  plan.expected = actual;
  return plan;
}

function planSetProxyTarget(a: Analysis, req: Extract<ChangeRequest, { kind: 'set-proxy-target' }>): ChangePlan {
  const errors = validateTarget(req.target);
  if (errors.length) throw new ChangeRefused(errors.join('; '));

  const route = a.model.servers.flatMap((s) => s.routes).find((r) => r.id === req.routeId);
  const handle = a.refs.routes.get(req.routeId);
  if (!route || !handle) throw new ChangeRefused('Route not found. The configuration may have changed; refresh and try again.');
  if (!route.editable || !handle.proxyPass) {
    throw new ChangeRefused(`This route can't be edited in Visual Mode: ${route.reasons.join(', ') || 'no plain proxy_pass target'}.`);
  }

  const file = a.config.files.get(handle.proxyPass.file)!;
  const argToken = handle.proxyPass.d.argTokens[0]!;
  // The existing URI part is written back unquoted, so it must be as safe as user input.
  const keptPath = req.target.path ?? route.target?.path ?? '';
  if (keptPath !== '' && !isValidUrlPath(keptPath)) {
    throw new ChangeRefused(`The current proxy_pass path "${keptPath}" contains characters VNM won't rewrite. Edit it by hand, or set a new path.`);
  }
  const newRaw = formatTarget({ ...req.target, path: keptPath });
  const after = applyEdits(file.text, [{ start: argToken.start, end: argToken.end, text: newRaw }]);
  const server = a.model.servers.find((s) => s.routes.includes(route))!;

  return {
    summary: `${server.domains[0] ?? '(default)'} ${route.path}: proxy target ${route.target!.raw} → ${newRaw}`,
    changes: [{ path: file.realPath, before: file.text, after }],
    expected: [],
    warnings: [],
  };
}

function planCreateReverseProxy(a: Analysis, req: Extract<ChangeRequest, { kind: 'create-reverse-proxy' }>): ChangePlan {
  const domain = req.domain.trim().toLowerCase();
  if (!isValidDomain(domain)) throw new ChangeRefused(`"${req.domain}" is not a valid domain name.`);
  const errors = validateTarget(req.target);
  if (errors.length) throw new ChangeRefused(errors.join('; '));

  const clash = a.model.servers.find((s) => s.enabled && s.domains.includes(domain) && s.listen.some((l) => l.port === 80));
  if (clash) throw new ChangeRefused(`${domain} is already configured on port 80 in ${clash.source.file}:${clash.source.line}.`);

  const { layout } = a.model;
  const fileName = `${domain}.conf`;
  let path: string;
  let symlink: FileChange['symlink'];
  if (req.directory) {
    const dir = req.directory.replace(/\/+$/, '');
    const pattern = a.config.includes.find((i) => i.context === 'http' && dirname(i.resolvedPattern) === dir);
    if (!pattern || !globToRegExp(pattern.resolvedPattern).test(join(dir, fileName))) {
      throw new ChangeRefused(`${dir} is not a directory Nginx includes *.conf files from.`);
    }
    path = join(dir, fileName);
  } else if (layout.sitesEnabledDir && layout.sitesAvailableDir) {
    path = join(layout.sitesAvailableDir, fileName);
    symlink = { link: join(layout.sitesEnabledDir, fileName), target: path };
  } else if (layout.confDDir) {
    path = join(layout.confDDir, fileName);
  } else {
    throw new ChangeRefused(`Couldn't find sites-enabled/ or conf.d/. Choose one of: ${layout.includeDirs.join(', ') || '(no include directories found)'}.`);
  }

  const taken = [...a.config.files.values()].some((f) => f.path === path || f.realPath === path || (symlink && f.path === symlink.link));
  if (taken) throw new ChangeRefused(`${basename(path)} already exists.`);

  return {
    summary: `Create ${domain} → ${formatTarget(req.target, '')} (${path}${symlink ? `, enabled via ${symlink.link}` : ''})`,
    changes: [{ path, before: null, after: generateReverseProxySite(domain, req.target), ...(symlink ? { symlink } : {}) }],
    expected: [],
    warnings: [],
  };
}

export function generateReverseProxySite(domain: string, target: TargetInput): string {
  return [
    `# Created by Visual Nginx Manager`,
    `server {`,
    `    listen 80;`,
    `    listen [::]:80;`,
    `    server_name ${domain};`,
    ``,
    `    location / {`,
    `        proxy_pass ${formatTarget(target, '')};`,
    `        proxy_http_version 1.1;`,
    `        proxy_set_header Host $host;`,
    `        proxy_set_header X-Real-IP $remote_addr;`,
    `        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`,
    `        proxy_set_header X-Forwarded-Proto $scheme;`,
    `    }`,
    `}`,
    ``,
  ].join('\n');
}

/** Removes one location block: exactly its bytes, plus its own line when it stands alone on it. */
function planRemoveRoute(a: Analysis, req: Extract<ChangeRequest, { kind: 'remove-route' }>): ChangePlan {
  const route = a.model.servers.flatMap((s) => s.routes).find((r) => r.id === req.routeId);
  const handle = a.refs.routes.get(req.routeId);
  if (!route || !handle?.location) throw new ChangeRefused('Route not found. The configuration may have changed; refresh and try again.');
  const server = a.model.servers.find((s) => s.routes.includes(route))!;
  const loc = handle.location;
  if (server.managementLevel === 'readonly') throw new ChangeRefused(`This website is read-only: ${server.reasons.join(', ')}.`);
  if (route.nested) throw new ChangeRefused('Nested locations are shown, not removed.');
  if (loc.file !== handle.server.file) throw new ChangeRefused(`This location comes from ${loc.file}, which other sites may share. Remove it there by hand.`);
  if (loc.children.some((c) => c.d.name === 'location')) throw new ChangeRefused('This location contains nested locations. Remove it by hand.');
  if (server.routes.filter((r) => !r.nested).length === 1) throw new ChangeRefused('This is the only route of the website. Delete or disable the website instead.');

  const file = a.config.files.get(loc.file)!;
  const text = file.text;
  let start = loc.d.start;
  let end = loc.d.end;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', end);
  const lineEnd = nl === -1 ? text.length : nl + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, start)) && /^[ \t]*\r?\n?$/.test(text.slice(end, lineEnd))) {
    start = lineStart;
    end = lineEnd;
  }
  const label = `${route.match === 'prefix' ? '' : route.match + ' '}${route.path}`;
  return {
    summary: `${server.domains[0] ?? '(default)'}: remove route ${label}${route.target ? ` (→ ${route.target.raw})` : ''}`,
    changes: [{ path: file.realPath, before: text, after: applyEdits(text, [{ start, end, text: '' }]) }],
    expected: [],
    warnings: route.path === '/' ? ['This removes the "/" route: requests not matched by other routes will use the server defaults.'] : [],
  };
}

type WebsiteFileRequest = Extract<ChangeRequest, { kind: 'disable-website' | 'enable-website' | 'delete-website' }>;

/** Enable, disable and delete work on whole files or links only: no line of the file is edited. */
function planWebsiteFile(a: Analysis, req: WebsiteFileRequest): ChangePlan {
  const w = a.model.websites.find((x) => x.id === req.websiteId);
  if (!w) throw new ChangeRefused('Website not found. The configuration may have changed; refresh and try again.');
  const servers = a.model.servers.filter((s) => w.serverIds.includes(s.id));
  const realFiles = [...new Set(servers.map((s) => s.realFile))];
  if (realFiles.length !== 1) throw new ChangeRefused(`${w.name} is defined in several files (${realFiles.join(', ')}). Change it by hand.`);
  const real = realFiles[0]!;
  const others = a.model.servers.filter((s) => s.realFile === real && s.enabled === w.enabled && !w.serverIds.includes(s.id));
  if (others.length) {
    throw new ChangeRefused(`${basename(real)} also contains ${others.map((o) => o.domains[0] ?? '(default)').join(', ')}. VNM only ${req.kind.split('-')[0]}s whole files, so it won't touch this one.`);
  }
  const all = [...a.config.files.values()];
  const file = all.find((f) => f.path === real) ?? all.find((f) => f.realPath === real);
  if (!file) throw new ChangeRefused(`Could not find ${real} in the discovered files. Refresh discovery and try again.`);
  const links = all.filter((f) => f.realPath === real && f.path !== real);
  const { layout } = a.model;

  if (req.kind === 'disable-website') {
    if (!w.enabled) throw new ChangeRefused(`${w.name} is already disabled.`);
    const link = links[0];
    if (links.length !== 1 || !link || !layout.sitesEnabledDir || dirname(link.path) !== layout.sitesEnabledDir) {
      throw new ChangeRefused(`${w.name} is not enabled through a sites-enabled/ link (it is loaded from ${real}), so it can't be disabled without editing files. You can delete it instead.`);
    }
    return {
      summary: `Disable ${w.name}: remove ${link.path} (the file ${real} is kept)`,
      changes: [{ path: link.path, before: file.text, after: '', delete: true, linkOnly: true, symlink: { link: link.path, target: real } }],
      expected: [],
      warnings: [`${w.name} will stop being served by Nginx until it is enabled again.`],
    };
  }

  if (req.kind === 'enable-website') {
    if (w.enabled) throw new ChangeRefused(`${w.name} is already enabled.`);
    if (!layout.sitesEnabledDir || !layout.sitesAvailableDir || dirname(real) !== layout.sitesAvailableDir) {
      throw new ChangeRefused('Only files in sites-available/ can be enabled.');
    }
    const link = join(layout.sitesEnabledDir, basename(real));
    if (all.some((f) => f.path === link)) throw new ChangeRefused(`${link} already exists.`);
    const ports = new Set(servers.flatMap((s) => s.listen.map((l) => l.port)));
    const clash = a.model.servers.find((s) => s.enabled && s.domains.some((d) => d !== '_' && w.domains.includes(d)) && s.listen.some((l) => ports.has(l.port)));
    if (clash) throw new ChangeRefused(`${clash.domains[0]} is already live in ${clash.source.file}:${clash.source.line}. Enabling ${basename(real)} would create a duplicate; disable the other one first.`);
    return {
      summary: `Enable ${w.name}: link ${link} → ${real}`,
      changes: [{ path: link, before: null, after: file.text, linkOnly: true, symlink: { link, target: real } }],
      expected: [],
      warnings: [],
    };
  }

  // delete-website
  if (links.length > 1) throw new ChangeRefused(`${real} is linked from several places (${links.map((l) => l.path).join(', ')}). Remove it by hand.`);
  const link = links[0];
  return {
    summary: `Delete ${w.name}: remove ${real}${link ? ` and ${link.path}` : ''}`,
    changes: [{ path: real, before: file.text, after: '', delete: true, ...(link ? { symlink: { link: link.path, target: real } } : {}) }],
    expected: [],
    warnings: w.enabled ? [`${w.name} will stop being served. A backup is kept and you can restore it from History.`] : [],
  };
}

function noChange(): ChangePlan {
  return { summary: 'No change needed', changes: [], expected: [], warnings: [] };
}

/** Rebuilds the analysis as if the plan's files had been written. */
export function applyPlanInMemory(a: Analysis, plan: ChangePlan): Analysis {
  const files: ConfigFileInput[] = [...a.config.files.values()].map((f) => ({ path: f.path, realPath: f.realPath, utf8: f.utf8, text: f.text }));
  return analyze({ mainPath: a.config.mainPath, files: applyFileChanges(files, plan.changes) });
}

/** G4 at planning time: the change must do exactly what was asked and nothing else. */
function checkIntent(req: ChangeRequest, diff: DiffEntry[], model: NginxModel, after: NginxModel): void {
  const fail = (why: string) => {
    throw new ChangeRefused(`Safety check failed: ${why}. Nothing was changed.`);
  };
  if (req.kind === 'set-proxy-target') {
    if (diff.length !== 1 || diff[0]!.kind !== 'changed' || !diff[0]!.field?.startsWith('location')) fail('the edit would affect more than the selected route');
    if (!diff[0]!.after?.includes(`${req.target.host}:${req.target.port}`)) fail('the new target did not appear in the result');
  } else if (req.kind === 'create-reverse-proxy') {
    if (diff.length !== 1 || diff[0]!.kind !== 'added' || !diff[0]!.server.includes(req.domain.trim().toLowerCase())) {
      fail('creating the website would change other configuration');
    }
  } else if (req.kind === 'add-acme-location') {
    if (diff.length !== 1 || diff[0]!.kind !== 'changed' || !diff[0]!.field?.includes(ACME_PATH) || diff[0]!.before !== undefined) {
      fail('adding the challenge location would change more than that');
    }
  } else if (req.kind === 'enable-https-config') {
    const w = model.websites.find((x) => x.id === req.websiteId)!;
    const s = model.servers.find((x) => w.serverIds.includes(x.id))!;
    const prefix = `${s.realFile} ${[...s.domains].sort().join(',') || '_'} :`;
    if (diff.length === 0 || diff.some((d) => !d.server.startsWith(prefix))) fail('enabling HTTPS would change other websites');
    const now = after.websites.find((x) => x.enabled && x.name === w.name);
    if (!now?.https) fail('the website would not end up with HTTPS');
    if (req.redirect && !now?.httpToHttps) fail('HTTP would not redirect to HTTPS');
    // Every route of the site must still exist, unchanged, on the HTTPS block.
    const httpsBlock = after.servers.find((x) => now!.serverIds.includes(x.id) && x.listen.some((l) => l.ssl))!;
    const routes = (b: typeof s) => b.routes.map((r) => `${r.match} ${r.path} ${r.target?.raw ?? r.root ?? r.redirect?.url ?? r.type}`).sort().join('|');
    if (routes(httpsBlock) !== routes(s)) fail('the HTTPS site would not serve the same routes');
  } else if (req.kind === 'remove-route') {
    if (diff.length !== 1 || diff[0]!.kind !== 'changed' || !diff[0]!.field?.startsWith('location') || diff[0]!.after !== undefined) {
      fail('removing the route would change more than that route');
    }
  } else {
    const w = model.websites.find((x) => x.id === req.websiteId)!;
    const keys = new Set(model.servers.filter((s) => w.serverIds.includes(s.id)).map(serverKey));
    const removed = diff.filter((d) => d.kind === 'removed');
    const added = diff.filter((d) => d.kind === 'added');
    if (diff.some((d) => d.kind === 'changed') || removed.length !== keys.size || removed.some((d) => !keys.has(d.server.replace(/\+*$/, '')))) {
      fail('the change would affect other websites');
    }
    if (req.kind === 'delete-website' && added.length > 0) fail('deleting would leave part of the website behind');
    if (req.kind === 'disable-website' && (added.length !== keys.size || added.some((d) => !d.server.endsWith('(disabled)')))) fail('the website would not end up disabled');
    if (req.kind === 'enable-website' && (added.length !== keys.size || added.some((d) => d.server.endsWith('(disabled)')))) {
      fail('the website would not be loaded by Nginx after linking (check the sites-enabled include pattern)');
    }
  }
}
