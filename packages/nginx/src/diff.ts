import type { NginxModel, ServerBlock } from './model.js';

export interface DiffEntry {
  kind: 'added' | 'removed' | 'changed';
  /** Identifies the server block: "<file> <domains> :<ports>". */
  server: string;
  field?: string;
  before?: string;
  after?: string;
}

export function serverKey(s: ServerBlock): string {
  const ports = [...new Set(s.listen.map((l) => l.port ?? l.address))].sort().join(',');
  return `${s.realFile} ${[...s.domains].sort().join(',') || '_'} :${ports}${s.enabled ? '' : ' (disabled)'}`;
}

/** Facts about a server block that a change could affect. */
function facts(s: ServerBlock): Map<string, string> {
  const f = new Map<string, string>();
  f.set('listen', s.listen.map((l) => l.raw).sort().join(' | '));
  f.set('server_name', s.domains.join(' '));
  if (s.root) f.set('root', s.root);
  if (s.redirect) f.set('return', `${s.redirect.code} ${s.redirect.url}`);
  if (s.ssl.certificate) f.set('ssl_certificate', s.ssl.certificate);
  if (s.ssl.key) f.set('ssl_certificate_key', s.ssl.key);
  for (const r of s.routes) {
    const what = r.target ? `proxy ${r.target.raw}` : r.redirect ? `return ${r.redirect.code} ${r.redirect.url}` : (r.root ?? r.alias ?? r.type);
    const key = `location ${r.match === 'prefix' ? '' : r.match + ' '}${r.path}`;
    f.set(f.has(key) ? `${key} #${r.id}` : key, what);
  }
  return f;
}

/** Semantic difference between two models (G4): what a change actually did to the configuration. */
export function semanticDiff(before: NginxModel, after: NginxModel): DiffEntry[] {
  const index = (m: NginxModel) => {
    const out = new Map<string, ServerBlock>();
    for (const s of m.servers) {
      let k = serverKey(s);
      while (out.has(k)) k += '+';
      out.set(k, s);
    }
    return out;
  };
  const a = index(before);
  const b = index(after);
  const out: DiffEntry[] = [];

  for (const [k, s] of a) {
    const t = b.get(k);
    if (!t) {
      out.push({ kind: 'removed', server: k });
      continue;
    }
    const fa = facts(s);
    const fb = facts(t);
    for (const field of new Set([...fa.keys(), ...fb.keys()])) {
      const x = fa.get(field);
      const y = fb.get(field);
      if (x !== y) out.push({ kind: 'changed', server: k, field, ...(x !== undefined ? { before: x } : {}), ...(y !== undefined ? { after: y } : {}) });
    }
  }
  for (const k of b.keys()) if (!a.has(k)) out.push({ kind: 'added', server: k });

  return out.sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
}

export function sameDiff(x: DiffEntry[], y: DiffEntry[]): boolean {
  return JSON.stringify(x) === JSON.stringify(y);
}

export function describeDiff(entries: DiffEntry[]): string[] {
  return entries.map((e) =>
    e.kind === 'changed'
      ? `${e.server}: ${e.field} ${e.before ?? '(none)'} → ${e.after ?? '(none)'}`
      : `${e.kind === 'added' ? 'Added' : 'Removed'} server block ${e.server}`,
  );
}
