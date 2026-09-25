/**
 * Nginx location matching, simulated: which `location` handles a URL. Used to warn when a new route
 * would be shadowed by (or would take over from) an existing one, so users don't have to know the
 * precedence rules.
 *
 * Nginx's algorithm: an exact (`=`) match wins; otherwise the longest matching prefix is remembered;
 * if that prefix is `^~`, it wins; otherwise regexes are tried in config order and the first match
 * wins; if no regex matches, the remembered prefix wins.
 */
import type { MatchType } from './model.js';

export interface LocationLike {
  match: MatchType;
  path: string;
  /** How to name it to the user, e.g. "/api/ → 127.0.0.1:3000". */
  label?: string;
}

function regexOf(l: LocationLike): RegExp | null {
  try {
    return new RegExp(l.path, l.match === 'regex_nocase' ? 'i' : '');
  } catch {
    return null;
  }
}

export function matchLocation(locations: LocationLike[], uri: string): LocationLike | null {
  const exact = locations.find((l) => l.match === 'exact' && l.path === uri);
  if (exact) return exact;
  let best: LocationLike | null = null;
  for (const l of locations) {
    if ((l.match === 'prefix' || l.match === 'prefix_priority') && uri.startsWith(l.path) && (!best || l.path.length > best.path.length)) best = l;
  }
  if (best?.match === 'prefix_priority') return best;
  for (const l of locations) {
    if (l.match === 'regex' || l.match === 'regex_nocase') {
      if (regexOf(l)?.test(uri)) return l;
    }
  }
  return best;
}

const name = (l: LocationLike) => l.label ?? `${l.match === 'prefix' ? '' : { exact: '= ', regex: '~ ', regex_nocase: '~* ', prefix_priority: '^~ ', named: '', prefix: '' }[l.match]}${l.path}`;

function samplesFor(c: LocationLike): string[] {
  if (c.match === 'exact') return [c.path];
  if (c.match === 'regex' || c.match === 'regex_nocase' || c.match === 'named') return [];
  const base = c.path;
  const dir = base.endsWith('/') ? base : base + '/';
  return [...new Set([base, dir, `${dir}x`, `${dir}index.html`, `${dir}x.php`, `${dir}image.png`, `${dir}a/b.js`, `${dir}data.json`])];
}

export interface RouteAnalysis {
  /** An identical location already exists (refuse). */
  duplicate?: LocationLike;
  /** URLs the new route should handle but another location would still win. */
  shadowed: { uri: string; winner: string; why: string }[];
  /** URLs the new route takes over from an existing location. */
  takesOver: { uri: string; from: string }[];
  /** Plain-language warnings. */
  warnings: string[];
}

/** What happens if `candidate` is added next to `existing` (all top-level locations of one server). */
export function analyzeRoute(existing: LocationLike[], candidate: LocationLike): RouteAnalysis {
  const out: RouteAnalysis = { shadowed: [], takesOver: [], warnings: [] };
  const dup = existing.find((l) => l.match === candidate.match && l.path === candidate.path);
  if (dup) {
    out.duplicate = dup;
    return out;
  }
  if (candidate.match === 'regex' || candidate.match === 'regex_nocase') {
    if (!regexOf(candidate)) out.warnings.push(`"${candidate.path}" is not a valid regular expression.`);
    out.warnings.push('Regex routes are checked in the order they appear, before normal prefixes: VNM cannot list every URL it will catch.');
    return out;
  }
  const after = [...existing, candidate];
  for (const uri of samplesFor(candidate)) {
    const w = matchLocation(after, uri);
    const was = matchLocation(existing, uri);
    if (w !== candidate) {
      if (!w) continue;
      const why =
        w.match === 'exact' ? 'an exact-match route wins first' : w.match === 'regex' || w.match === 'regex_nocase' ? 'regex routes are checked before normal prefixes' : 'a longer prefix wins';
      out.shadowed.push({ uri, winner: name(w), why });
    } else if (was && was.path !== '/') out.takesOver.push({ uri, from: name(was) });
  }
  const byWinner = new Map<string, { uris: string[]; why: string }>();
  for (const s of out.shadowed) {
    const e = byWinner.get(s.winner) ?? { uris: [], why: s.why };
    e.uris.push(s.uri);
    byWinner.set(s.winner, e);
  }
  for (const [winner, e] of byWinner) out.warnings.push(`Requests like ${e.uris.slice(0, 3).join(', ')} would still go to ${winner} (${e.why}).`);
  const froms = [...new Set(out.takesOver.map((t) => t.from))];
  for (const f of froms) out.warnings.push(`This route takes over ${out.takesOver.filter((t) => t.from === f).map((t) => t.uri).slice(0, 3).join(', ')} from ${f}.`);
  if (candidate.match === 'prefix') {
    const regexes = existing.filter((l) => l.match === 'regex' || l.match === 'regex_nocase');
    if (regexes.length && !out.shadowed.length) out.warnings.push(`Regex routes (${regexes.map(name).join(', ')}) are checked before this route; use "^~" priority if they must never catch ${candidate.path} requests.`);
  }
  return out;
}
