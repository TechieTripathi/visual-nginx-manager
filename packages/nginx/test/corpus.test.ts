/**
 * The configuration corpus: realistic Nginx trees (test/corpus/<case>/root/...) covering the layouts
 * and constructs found on real servers. Every case must parse without crashing, keep token spans
 * exact, satisfy its expectations, and every planner must either produce a safe plan or refuse
 * cleanly with a reason — never throw anything else.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze, applyPlanInMemory, buildScopes, ChangeRefused, factsDiff, planChange, resolveEffective, SITE_SETTINGS, tokenize, type Analysis, type ChangeRequest, type ConfigFileInput } from '../src/index.js';

const DIR = fileURLToPath(new URL('./corpus/', import.meta.url));

interface Case {
  name: string;
  main: string;
  files: ConfigFileInput[];
  expect: Record<string, unknown>;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function load(name: string): Case {
  const meta = JSON.parse(readFileSync(join(DIR, name, 'case.json'), 'utf8')) as { main: string; links: Record<string, string>; expect: Record<string, unknown> };
  const root = join(DIR, name, 'root');
  const files: ConfigFileInput[] = walk(root).map((p) => ({ path: '/' + relative(root, p), text: readFileSync(p, 'utf8') }));
  for (const [link, target] of Object.entries(meta.links)) {
    const t = files.find((f) => f.path === target)!;
    files.push({ path: link, realPath: target, text: t.text });
  }
  return { name, main: meta.main, files, expect: meta.expect };
}

const cases = readdirSync(DIR).filter((n) => statSync(join(DIR, n)).isDirectory()).sort().map(load);

/** Every request a planner could get for this config. */
function requests(a: Analysis): ChangeRequest[] {
  const out: ChangeRequest[] = [];
  for (const w of a.model.websites) {
    for (const kind of ['disable-website', 'enable-website', 'delete-website', 'add-acme-location'] as const) out.push({ kind, websiteId: w.id });
    out.push({ kind: 'enable-https-config', websiteId: w.id, certificate: '/etc/ssl/vnm/x/fullchain.pem', key: '/etc/ssl/vnm/x/privkey.pem', redirect: true, acme: true });
    out.push({ kind: 'replace-certificate', websiteId: w.id, certificate: '/etc/ssl/vnm/y/fullchain.pem', key: '/etc/ssl/vnm/y/privkey.pem' });
  }
  for (const s of a.model.servers) {
    for (const r of s.routes) {
      out.push({ kind: 'remove-route', routeId: r.id });
      out.push({ kind: 'set-proxy-target', routeId: r.id, target: { scheme: 'http', host: '127.0.0.1', port: 18080 } });
    }
  }
  out.push({ kind: 'create-reverse-proxy', domain: 'corpus-new.example.com', target: { scheme: 'http', host: '127.0.0.1', port: 18081 } });
  return out;
}

describe('configuration corpus', () => {
  it('has at least 30 cases', () => expect(cases.length).toBeGreaterThanOrEqual(30));

  describe.each(cases)('$name', (c) => {
    const a = analyze({ mainPath: c.main, files: c.files });
    const e = c.expect;
    const enabled = a.model.websites.filter((w) => w.enabled);

    it('tokenizes with exact spans (only whitespace between tokens)', () => {
      for (const f of c.files) {
        let toks;
        try {
          toks = tokenize(f.text, f.path);
        } catch {
          continue; // a broken file: reported as a parse error, checked below
        }
        let pos = 0;
        for (const t of toks) {
          expect(/^[\s\uFEFF]*$/.test(f.text.slice(pos, t.start))).toBe(true);
          pos = t.end;
        }
        expect(/^[\s\uFEFF]*$/.test(f.text.slice(pos))).toBe(true);
      }
    });

    it('matches its expectations', () => {
      if (e.websites !== undefined) expect(a.model.websites.length).toBe(e.websites);
      if (e.enabled !== undefined) expect(enabled.length).toBe(e.enabled);
      if (e.https !== undefined) expect(enabled.filter((w) => w.https).length).toBe(e.https);
      if (e.httpToHttps !== undefined) expect(enabled.filter((w) => w.httpToHttps).length).toBe(e.httpToHttps);
      if (e.php !== undefined) expect(a.model.servers.flatMap((s) => s.routes).filter((r) => r.type === 'php').length).toBe(e.php);
      if (e.streams !== undefined) expect(a.model.streams.length).toBe(e.streams);
      if (e.udp !== undefined) expect(a.model.streams.filter((s) => s.listen.some((l) => l.udp)).length).toBe(e.udp);
      if (e.streamUpstreams !== undefined) expect(a.model.upstreams.filter((u) => u.context === 'stream' && u.usedByStreams.length).length).toBe(e.streamUpstreams);
      if (e.partial !== undefined) expect(a.model.servers.filter((s) => s.enabled && s.managementLevel === 'partial').length).toBeGreaterThanOrEqual(e.partial as number);
      if (e.parseErrors !== undefined) expect(a.config.errors.length).toBe(e.parseErrors);
      if (e.routes !== undefined) expect(a.model.servers.flatMap((s) => s.routes).length).toBe(e.routes);
      if (e.websocketRoutes !== undefined) expect(a.model.servers.flatMap((s) => s.routes).filter((r) => r.settings?.websocket.enabled).length).toBe(e.websocketRoutes);
      if (e.minLines !== undefined) expect(c.files.reduce((n, f) => n + f.text.split('\n').length, 0)).toBeGreaterThanOrEqual(e.minLines as number);
      for (const [name, users] of Object.entries((e.upstreamUsers ?? {}) as Record<string, number>)) expect(a.model.upstreams.find((u) => u.name === name)!.usedByWebsites.length).toBe(users);
      for (const [name, users] of Object.entries((e.cacheUsers ?? {}) as Record<string, number>)) expect(a.model.cacheZones.find((z) => z.name === name)!.usedByWebsites.length).toBe(users);
      for (const [name, users] of Object.entries((e.rateUsers ?? {}) as Record<string, number>)) expect(a.model.rateZones.find((z) => z.name === name)!.usedByWebsites.length).toBe(users);
      for (const [name, raw] of Object.entries((e.global ?? {}) as Record<string, string>)) expect(a.model.global[name as 'worker_connections']?.raw).toBe(raw);
    });

    it('keeps engine invariants', () => {
      expect(factsDiff(a.config, a.config)).toEqual([]);
      for (const s of a.model.servers.filter((x) => x.enabled)) {
        expect(s.scopeKey).toBeTruthy();
        expect(Object.keys(s.settings ?? {}).length).toBe(SITE_SETTINGS.length);
      }
      for (const sc of buildScopes(a.config).all) for (const n of SITE_SETTINGS) expect(() => resolveEffective(sc, n)).not.toThrow();
    });

    // Plans every change for every site: seconds on the large case, so slow CI machines need more than the default 5 s.
    it('every planner either produces a safe plan or refuses with a reason', { timeout: 30_000 }, () => {
      for (const req of requests(a)) {
        let plan;
        try {
          plan = planChange(a, req);
        } catch (err) {
          if (!(err instanceof ChangeRefused)) throw new Error(`${req.kind} threw ${(err as Error).stack}`);
          expect((err as Error).message.length).toBeGreaterThan(10);
          continue;
        }
        const after = applyPlanInMemory(a, plan);
        expect(after.config.errors.length).toBeLessThanOrEqual(a.config.errors.length);
        expect(plan.impact).toBeDefined();
        expect(plan.risk?.reasons.length).toBeGreaterThan(0);
        // Existing sites are only ever changed in their own files (or their sites-enabled link).
        if (req.kind !== 'create-reverse-proxy' && plan.changes.length) {
          const w = a.model.websites.find((x) => ('websiteId' in req ? x.id === req.websiteId : x.serverIds.some((id) => a.model.servers.find((s) => s.id === id)?.routes.some((r) => 'routeId' in req && r.id === req.routeId))));
          const own = new Set(a.model.servers.filter((s) => w?.serverIds.includes(s.id)).flatMap((s) => [s.realFile, s.source.file]));
          for (const ch of plan.changes) expect(own.has(ch.path) || own.has(ch.symlink?.link ?? '') || own.has(ch.symlink?.target ?? '')).toBe(true);
        }
      }
    });
  });

  it('classifies at least 80% of enabled server blocks as Managed or Partially managed (PRD metric)', () => {
    const blocks = cases.flatMap((c) => analyze({ mainPath: c.main, files: c.files }).model.servers.filter((s) => s.enabled));
    const ok = blocks.filter((s) => s.managementLevel !== 'readonly').length;
    expect(ok / blocks.length).toBeGreaterThanOrEqual(0.8);
  });
});
