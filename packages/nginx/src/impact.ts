/**
 * Impact analysis: "if I change this, what else is affected?" Derived from the generic facts diff,
 * so it works the same for every feature — including raw edits — and follows shared snippets,
 * upstreams and zones to every site that uses them.
 */
import { within, type FactChange } from './facts.js';
import type { NginxModel } from './model.js';

export type ImpactScope = 'none' | 'site' | 'shared' | 'global';

export interface Impact {
  scope: ImpactScope;
  /** Enabled websites whose behaviour may change. */
  websites: { id: string; name: string }[];
  /** TCP/UDP proxies affected. */
  streams: { id: string; label: string }[];
  upstreams: string[];
  cacheZones: string[];
  rateZones: string[];
  files: string[];
  /** The whole http / stream / main configuration is touched. */
  global: boolean;
  /** Plain-language explanation, one line per reason. */
  explanation: string[];
}

const ZONE_DECL: Record<string, 'cache' | 'rate'> = { proxy_cache_path: 'cache', limit_req_zone: 'rate' };

function zoneNames(value: string | undefined, kind: 'cache' | 'rate'): string[] {
  if (!value) return [];
  const re = kind === 'cache' ? /keys_zone=([^:\s|]+)/g : /zone=([^:\s|]+)/g;
  return [...value.matchAll(re)].map((m) => m[1]!);
}

export function impactOf(before: NginxModel, after: NginxModel, changes: FactChange[]): Impact {
  const websites = new Map<string, string>();
  const streams = new Map<string, string>();
  const upstreams = new Set<string>();
  const cacheZones = new Set<string>();
  const rateZones = new Set<string>();
  const files = new Set<string>();
  const explanation = new Set<string>();
  let global = false;

  const addSite = (m: NginxModel, serverId: string) => {
    const w = m.websites.find((x) => x.serverIds.includes(serverId) && x.enabled);
    if (w) websites.set(w.id, w.name);
  };
  const allSites = (m: NginxModel) => m.websites.filter((w) => w.enabled).forEach((w) => websites.set(w.id, w.name));
  const streamLabel = (m: NginxModel, id: string) => {
    const s = m.streams.find((x) => x.id === id);
    return s ? `${s.listen.map((l) => `${l.udp ? 'udp' : 'tcp'}/${l.port}`).join(', ')} → ${s.proxyPass ?? '?'}` : id;
  };

  for (const c of changes) {
    c.files.forEach((f) => files.add(f));
    let placed = false;
    for (const m of [before, after]) {
      for (const s of m.servers) {
        if (s.scopeKey && within(c.key, s.scopeKey)) {
          addSite(m, s.id);
          placed = true;
        }
      }
      for (const st of m.streams) {
        if (st.scopeKey && within(c.key, st.scopeKey)) {
          streams.set(st.id, streamLabel(m, st.id));
          placed = true;
        }
      }
      for (const u of m.upstreams) {
        if (u.scopeKey && within(c.key, u.scopeKey)) {
          upstreams.add(u.name);
          u.usedByWebsites.forEach((id) => {
            const w = m.websites.find((x) => x.id === id);
            if (w) websites.set(w.id, w.name);
          });
          u.usedByStreams.forEach((id) => streams.set(id, streamLabel(m, id)));
          explanation.add(`Backend pool "${u.name}" is used by ${u.usedByWebsites.length + u.usedByStreams.length} site(s)/proxy(ies).`);
          placed = true;
        }
      }
    }
    if (placed) continue;

    // A zone declaration in http {} affects the sites that reference the zone, not every site.
    const zoneKind = c.name ? ZONE_DECL[c.name] : undefined;
    if (zoneKind && (c.scope === 'http')) {
      for (const name of new Set([...zoneNames(c.before, zoneKind), ...zoneNames(c.after, zoneKind)])) {
        (zoneKind === 'cache' ? cacheZones : rateZones).add(name);
        for (const m of [before, after]) {
          const z = (zoneKind === 'cache' ? m.cacheZones : m.rateZones).find((x) => x.name === name);
          z?.usedByWebsites.forEach((id) => {
            const w = m.websites.find((x) => x.id === id);
            if (w) websites.set(w.id, w.name);
          });
        }
      }
      explanation.add(`${zoneKind === 'cache' ? 'Cache' : 'Rate-limit'} zone definitions live in http {} and are shared by name.`);
      continue;
    }

    if (c.scope === 'main' || c.scope === 'events' || c.scope === 'http' || c.key.startsWith('http › ')) {
      // Top-level http settings (or blocks like map {} that any site may use) apply to every website.
      global = true;
      allSites(before);
      allSites(after);
      explanation.add(c.scope === 'http' || c.key.startsWith('http › ') ? 'Settings in http {} apply to every website on this server.' : 'Global settings apply to the whole Nginx instance.');
    } else if (c.scope === 'stream' || c.key.startsWith('stream › ') || c.key === 'stream') {
      global = true;
      for (const m of [before, after]) m.streams.forEach((s) => streams.set(s.id, streamLabel(m, s.id)));
      explanation.add('Settings in stream {} apply to every TCP/UDP proxy.');
    }
  }

  const sites = [...websites].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const scope: ImpactScope =
    changes.length === 0 ? 'none' : global ? 'global' : sites.length + streams.size > 1 || upstreams.size || cacheZones.size || rateZones.size ? 'shared' : 'site';
  if (sites.length > 1 && !global) explanation.add(`This change affects ${sites.length} websites.`);

  return {
    scope,
    websites: sites,
    streams: [...streams].map(([id, label]) => ({ id, label })),
    upstreams: [...upstreams],
    cacheZones: [...cacheZones],
    rateZones: [...rateZones],
    files: [...files].sort(),
    global,
    explanation: [...explanation],
  };
}
