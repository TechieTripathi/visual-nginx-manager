/**
 * Generic semantic view of a whole configuration: every directive of every loaded context, keyed by
 * its context path. Comparing two of these catches *any* change (headers, upstreams, zones, stream…),
 * which is what the safety checks and the post-write verification rely on.
 */
import type { ParsedConfig } from './config.js';
import { buildScopes, type Scope, type ScopeIndex } from './scope.js';

export interface FactChange {
  /** "http › server[api.example.com|80] › location[/api/] › proxy_pass", or a scope key for added/removed blocks. */
  key: string;
  /** Key of the context the fact belongs to. */
  scope: string;
  /** Directive name, or undefined when a whole block was added/removed. */
  name?: string;
  before?: string;
  after?: string;
  /** Files the fact is written in (before and after). */
  files: string[];
}

interface Fact {
  scope: string;
  name?: string;
  value: string;
  files: Set<string>;
}

function ownKey(s: Scope): string {
  const n = s.node!;
  const args = n.d.args.join(' ');
  switch (s.kind) {
    case 'events':
    case 'http':
    case 'stream':
      return s.kind;
    case 'server': {
      const names = n.children.filter((c) => c.d.name === 'server_name').flatMap((c) => c.d.args).map((x) => x.toLowerCase()).sort().join(',');
      const ports = [...new Set(n.children.filter((c) => c.d.name === 'listen').map((c) => c.d.args[0] ?? ''))].sort().join(',');
      return s.inStream ? `server[${ports}]` : `server[${names || '_'}|${ports || '80'}]`;
    }
    case 'location':
      return `location[${args}]`;
    case 'upstream':
      return `upstream[${args}]`;
    default:
      return `${n.d.name}[${args}]`;
  }
}

/** Stable, human-readable keys for every scope; duplicates get "#2", "#3"… in config order. */
export function scopeKeys(index: ScopeIndex): Map<Scope, string> {
  const keys = new Map<Scope, string>([[index.root, 'main']]);
  const walk = (s: Scope) => {
    const seen = new Map<string, number>();
    for (const c of s.children) {
      const base = (s.kind === 'main' ? '' : keys.get(s)! + ' › ') + ownKey(c);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      keys.set(c, n === 1 ? base : `${base}#${n}`);
      walk(c);
    }
  };
  walk(index.root);
  return keys;
}

function collect(config: ParsedConfig): Map<string, Fact> {
  const index = buildScopes(config);
  const keys = scopeKeys(index);
  const facts = new Map<string, Fact>();
  for (const s of index.all) {
    const sk = keys.get(s)!;
    if (s.node) facts.set(sk, { scope: sk, value: '{}', files: new Set([s.node.file]) });
    const byName = new Map<string, { values: string[]; files: Set<string> }>();
    for (const d of s.directives) {
      if (d.d.block !== undefined) continue;
      const e = byName.get(d.d.name) ?? { values: [], files: new Set<string>() };
      e.values.push(d.d.raw !== undefined ? `{${d.d.raw}}` : d.d.args.join(' '));
      e.files.add(d.file);
      byName.set(d.d.name, e);
    }
    for (const [name, e] of byName) facts.set(`${sk} › ${name}`, { scope: sk, name, value: e.values.join(' | '), files: e.files });
  }
  return facts;
}

/** Everything that differs between two configurations, sorted by key. */
export function factsDiff(before: ParsedConfig, after: ParsedConfig): FactChange[] {
  const a = collect(before);
  const b = collect(after);
  const out: FactChange[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key);
    const y = b.get(key);
    if (x?.value === y?.value) continue;
    const f = x ?? y!;
    out.push({
      key,
      scope: f.scope,
      ...(f.name ? { name: f.name } : {}),
      ...(x ? { before: x.value } : {}),
      ...(y ? { after: y.value } : {}),
      files: [...new Set([...(x?.files ?? []), ...(y?.files ?? [])])].sort(),
    });
  }
  return out.sort((p, q) => p.key.localeCompare(q.key));
}

/** Does `key` lie inside the scope `scopeKey` (the scope itself or anything nested in it)? */
export function within(key: string, scopeKey: string): boolean {
  return key === scopeKey || key.startsWith(scopeKey + ' › ');
}
