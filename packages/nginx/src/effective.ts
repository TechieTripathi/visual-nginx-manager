/**
 * Effective configuration: the value Nginx really uses for a directive in a given context, where it
 * comes from, and what it overrides — so the user never has to work out inheritance by hand.
 */
import type { ENode } from './config.js';
import { directiveInfo, humanValue } from './directives.js';
import { lineage, own, type ContextKind, type Scope } from './scope.js';

export interface ValueSource {
  file: string;
  line: number;
  /** Context the directive is written in. */
  context: ContextKind;
  /** Readable scope position, e.g. "http › server example.com". */
  scope: string;
  /** Set when the directive came in through an `include` (shared snippet). */
  viaInclude?: string;
}

export interface EffectiveValue {
  name: string;
  /** Every occurrence that applies (array directives can have several), as argument lists. */
  values: string[][];
  /** Display value: occurrences joined; human units for sizes and times ("500 MB"). */
  display: string;
  /** Raw value of the first occurrence, as written in config. */
  raw: string;
  /** Nginx's built-in default is in effect (nothing sets it). */
  isDefault: boolean;
  /** Defined in an outer context rather than the one asked about. */
  inherited: boolean;
  source?: ValueSource;
  /** The outer value this one replaces, if any. */
  overrides?: { display: string; source: ValueSource };
}

function sourceOf(n: ENode, s: Scope): ValueSource {
  return { file: n.file, line: n.d.line, context: s.kind, scope: s.label, ...(n.viaInclude ? { viaInclude: n.file } : {}) };
}

/** First scope (from `scope` upward) that defines `name`, with its occurrences. */
function definer(scope: Scope, name: string): { scope: Scope; nodes: ENode[] } | null {
  for (const s of lineage(scope)) {
    const nodes = own(s, name);
    if (nodes.length) return { scope: s, nodes };
  }
  return null;
}

const display = (name: string, values: string[][]) => values.map((v) => (v.length === 1 ? humanValue(name, v[0]!) : v.join(' '))).join('; ');

/**
 * Resolves `name` as Nginx would for requests handled in `scope`.
 * - normal/array directives: the nearest context that sets the directive wins, all its occurrences
 *   together (for array directives that level *replaces* everything inherited);
 * - `none` directives only count if set in this very scope.
 */
export function resolveEffective(scope: Scope, name: string): EffectiveValue {
  const info = directiveInfo(name);
  const found = info?.inherit === 'none' ? (own(scope, name).length ? { scope, nodes: own(scope, name) } : null) : definer(scope, name);

  if (!found) {
    const def = info?.default;
    return {
      name,
      values: def !== undefined ? [def.split(' ')] : [],
      display: def !== undefined ? `${humanValue(name, def)} (Nginx default)` : 'not set',
      raw: def ?? '',
      isDefault: true,
      inherited: false,
    };
  }

  const values = found.nodes.map((n) => n.d.args);
  const out: EffectiveValue = {
    name,
    values,
    display: display(name, values),
    raw: values[0]?.join(' ') ?? '',
    isDefault: false,
    inherited: found.scope !== scope,
    source: sourceOf(found.nodes[0]!, found.scope),
  };
  if (info?.inherit !== 'none' && found.scope.parent) {
    const outer = definer(found.scope.parent, name);
    if (outer) out.overrides = { display: display(name, outer.nodes.map((n) => n.d.args)), source: sourceOf(outer.nodes[0]!, outer.scope) };
    else if (info?.default !== undefined) out.overrides = { display: `${humanValue(name, info.default)} (Nginx default)`, source: { file: '', line: 0, context: 'main', scope: 'Nginx default' } };
  }
  return out;
}

/** Plain-language explanation of where a value comes from. */
export function explain(v: EffectiveValue): string {
  if (v.isDefault) return `${v.display}: nothing on this server sets it.`;
  const where = `${v.source!.file}:${v.source!.line}`;
  const from = v.inherited ? `inherited from ${v.source!.context} {} (${where})` : `set here (${where})`;
  return `${v.display}, ${from}${v.overrides ? `; overrides ${v.overrides.display}` : ''}${v.source!.viaInclude ? ` — defined in the shared snippet ${v.source!.viaInclude}` : ''}`;
}

/** Proxy headers that make WebSocket upgrades work. */
export function websocketStatus(scope: Scope): { enabled: boolean; missing: string[] } {
  const headers = resolveEffective(scope, 'proxy_set_header').values.map((v) => `${v[0]?.toLowerCase()} ${v.slice(1).join(' ').toLowerCase()}`);
  const version = resolveEffective(scope, 'proxy_http_version').raw;
  const missing: string[] = [];
  if (version !== '1.1') missing.push('proxy_http_version 1.1');
  if (!headers.some((h) => h.startsWith('upgrade ') && h.includes('$http_upgrade'))) missing.push('proxy_set_header Upgrade $http_upgrade');
  if (!headers.some((h) => h.startsWith('connection ') && (h.includes('upgrade') || h.includes('$connection_upgrade')))) missing.push('proxy_set_header Connection "upgrade"');
  return { enabled: missing.length === 0, missing };
}
