/**
 * The context tree of an Nginx configuration: main → events/http/stream → server → location.
 * Every block becomes a Scope with a parent link, so settings can be resolved the way Nginx does
 * (inherited downwards unless redefined) and changes can be traced to what they affect.
 */
import type { ENode, ParsedConfig } from './config.js';
import { hash } from './hash.js';

export type ContextKind = 'main' | 'events' | 'http' | 'stream' | 'server' | 'location' | 'upstream' | 'if' | 'limit_except' | 'map' | 'types' | 'geo' | 'split_clients' | 'other';

const KINDS = new Set<ContextKind>(['events', 'http', 'stream', 'server', 'location', 'upstream', 'if', 'limit_except', 'map', 'types', 'geo', 'split_clients']);

export interface Scope {
  id: string;
  kind: ContextKind;
  /** The block directive; null for the main context. */
  node: ENode | null;
  parent: Scope | null;
  children: Scope[];
  /** Directives directly in this block (includes expanded), in order. Block directives are listed too. */
  directives: ENode[];
  /** Readable position, e.g. "http › server api.example.com › location /api/". */
  label: string;
  /** Server scopes under `stream {}` are TCP/UDP proxies, not websites. */
  inStream: boolean;
}

export interface ScopeIndex {
  root: Scope;
  all: Scope[];
  byNode: Map<ENode, Scope>;
}

const isBlock = (n: ENode) => n.d.block !== undefined;

function describe(n: ENode): string {
  const d = n.d;
  if (d.name === 'server') {
    const names = n.children.find((c) => c.d.name === 'server_name')?.d.args.join(' ');
    const listen = n.children.find((c) => c.d.name === 'listen')?.d.args[0];
    return `server ${names || listen || ''}`.trim();
  }
  return [d.name, ...d.args].join(' ');
}

/** Builds the scope tree from the include-expanded config (loaded files only). */
export function buildScopes(config: ParsedConfig): ScopeIndex {
  const root: Scope = { id: 'main', kind: 'main', node: null, parent: null, children: [], directives: config.tree, label: 'main', inStream: false };
  const all: Scope[] = [root];
  const byNode = new Map<ENode, Scope>();

  const walk = (parent: Scope, nodes: ENode[]) => {
    for (const n of nodes) {
      if (!isBlock(n)) continue;
      const kind: ContextKind = KINDS.has(n.d.name as ContextKind) ? (n.d.name as ContextKind) : 'other';
      const s: Scope = {
        id: `${kind}_${hash(`${n.file}:${n.d.line}:${n.d.start}`)}`,
        kind,
        node: n,
        parent,
        children: [],
        directives: n.children,
        label: parent.kind === 'main' ? describe(n) : `${parent.label} › ${describe(n)}`,
        inStream: parent.inStream || kind === 'stream',
      };
      parent.children.push(s);
      all.push(s);
      byNode.set(n, s);
      walk(s, n.children);
    }
  };
  walk(root, config.tree);
  return { root, all, byNode };
}

/** Ancestors from the scope itself up to main. */
export function lineage(scope: Scope): Scope[] {
  const out: Scope[] = [];
  for (let s: Scope | null = scope; s; s = s.parent) out.push(s);
  return out;
}

/** The nearest enclosing scope of a given kind (the scope itself counts). */
export function enclosing(scope: Scope, kind: ContextKind): Scope | null {
  for (let s: Scope | null = scope; s; s = s.parent) if (s.kind === kind) return s;
  return null;
}

/** Direct (non-block) directives of a scope with this name, in order. Directives inside `if` do not count. */
export function own(scope: Scope, name: string): ENode[] {
  return scope.directives.filter((d) => d.d.name === name && !isBlock(d));
}

export function httpScope(index: ScopeIndex): Scope | null {
  return index.root.children.find((s) => s.kind === 'http') ?? null;
}

export function streamScope(index: ScopeIndex): Scope | null {
  return index.root.children.find((s) => s.kind === 'stream') ?? null;
}
