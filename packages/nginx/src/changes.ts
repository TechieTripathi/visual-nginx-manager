import { parseConfig, type ConfigFileInput, type ParsedConfig } from './config.js';
import { semanticDiff, type DiffEntry } from './diff.js';
import { buildModel, type ModelRefs, type NginxModel } from './model.js';
import { basename, dirname, globToRegExp, join } from './paths.js';
import { formatTarget, isValidDomain, isValidUrlPath, validateTarget, type TargetInput } from './validate.js';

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
  /** Symlink to create after writing (sites-enabled layouts). */
  symlink?: { link: string; target: string };
}

export type ChangeRequest =
  | { kind: 'set-proxy-target'; routeId: string; target: TargetInput }
  | { kind: 'create-reverse-proxy'; domain: string; target: TargetInput; directory?: string };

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
  const plan = req.kind === 'set-proxy-target' ? planSetProxyTarget(a, req) : planCreateReverseProxy(a, req);
  // Verify intent before anything touches a server: apply in memory, re-parse, and compare.
  const after = applyPlanInMemory(a, plan);
  if (after.config.errors.length > a.config.errors.length) {
    throw new ChangeRefused(`The generated configuration does not parse: ${after.config.errors.at(-1)!.message}`);
  }
  const actual = semanticDiff(a.model, after.model);
  checkIntent(req, actual);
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

/** Rebuilds the analysis as if the plan's files had been written. */
export function applyPlanInMemory(a: Analysis, plan: ChangePlan): Analysis {
  const byReal = new Map(plan.changes.map((c) => [c.path, c]));
  const files: ConfigFileInput[] = [...a.config.files.values()].map((f) => {
    const c = byReal.get(f.realPath);
    return { path: f.path, realPath: f.realPath, utf8: f.utf8, text: c ? c.after : f.text };
  });
  for (const c of plan.changes.filter((c) => c.before === null)) {
    files.push({ path: c.path, text: c.after });
    if (c.symlink) files.push({ path: c.symlink.link, realPath: c.path, text: c.after });
  }
  return analyze({ mainPath: a.config.mainPath, files });
}

/** G4 at planning time: the change must do exactly what was asked and nothing else. */
function checkIntent(req: ChangeRequest, diff: DiffEntry[]): void {
  const fail = (why: string) => {
    throw new ChangeRefused(`Safety check failed: ${why}. Nothing was changed.`);
  };
  if (req.kind === 'set-proxy-target') {
    if (diff.length !== 1 || diff[0]!.kind !== 'changed' || !diff[0]!.field?.startsWith('location')) fail('the edit would affect more than the selected route');
    if (!diff[0]!.after?.includes(`${req.target.host}:${req.target.port}`)) fail('the new target did not appear in the result');
  } else {
    if (diff.length !== 1 || diff[0]!.kind !== 'added' || !diff[0]!.server.includes(req.domain.trim().toLowerCase())) {
      fail('creating the website would change other configuration');
    }
  }
}
