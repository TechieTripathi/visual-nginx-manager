import { describe, expect, it } from 'vitest';
import {
  analyze,
  analyzeRoute,
  applyPlanInMemory,
  arg,
  assessRisk,
  buildScopes,
  ChangeRefused,
  EditSet,
  explain,
  factsDiff,
  impactOf,
  matchLocation,
  parseSize,
  parseTime,
  resolveEffective,
  type Analysis,
  type ConfigFileInput,
  type Scope,
} from '../src/index.js';

const MAIN = '/etc/nginx/nginx.conf';
const cfg = (files: Record<string, string>): Analysis => analyze({ mainPath: MAIN, files: Object.entries(files).map(([path, text]) => ({ path, text }) as ConfigFileInput) });

const find = (a: Analysis, pred: (s: Scope) => boolean) => buildScopes(a.config).all.find(pred)!;
const server = (a: Analysis, name: string) => find(a, (s) => s.kind === 'server' && s.label.includes(name));
const location = (a: Analysis, name: string, path: string) => find(a, (s) => s.kind === 'location' && s.label.includes(name) && s.node!.d.args.join(' ') === path);

const base = {
  [MAIN]: `worker_processes auto;
events { worker_connections 1024; }
http {
    client_max_body_size 100m;
    proxy_set_header X-From http;
    proxy_read_timeout 30s;
    include /etc/nginx/snippets/*.conf;
    upstream api_pool { server 127.0.0.1:3000; server 127.0.0.1:3001 backup; }
    proxy_cache_path /var/cache/nginx keys_zone=main:10m max_size=1g;
    limit_req_zone $binary_remote_addr zone=perip:10m rate=10r/s;
    include /etc/nginx/sites/*;
}
`,
  '/etc/nginx/snippets/tuning.conf': 'gzip on;\n',
  '/etc/nginx/sites/a': `server {
    listen 80;
    server_name a.example.com;
    client_max_body_size 500m;
    location / {
        proxy_pass http://api_pool;
        proxy_set_header Host $host;
    }
    location /files/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_cache main;
        limit_req zone=perip burst=20;
    }
}
`,
  '/etc/nginx/sites/b': `server {
\tlisten 80;
\tserver_name b.example.com;
\tlocation / {
\t\tproxy_pass http://api_pool;
\t}
}
`,
  '/etc/nginx/sites/c': 'server {\n    listen 80;\n    server_name c.example.com;\n    root /var/www/c;\n}\n',
};

describe('effective configuration', () => {
  const a = cfg(base);

  it('resolves inherited values with their source and what they override', () => {
    const v = resolveEffective(location(a, 'b.example.com', '/'), 'client_max_body_size');
    expect(v).toMatchObject({ display: '100 MB', inherited: true, isDefault: false });
    expect(v.source).toMatchObject({ file: MAIN, context: 'http' });
    expect(v.overrides?.display).toContain('1 MB (Nginx default)');
  });

  it('reports a server-level override', () => {
    const v = resolveEffective(location(a, 'a.example.com', '/'), 'client_max_body_size');
    expect(v).toMatchObject({ display: '500 MB', inherited: true });
    expect(v.source!.context).toBe('server');
    expect(v.overrides!.display).toBe('100 MB');
    expect(explain(v)).toContain('overrides 100 MB');
  });

  it('applies array semantics: one proxy_set_header in a location replaces all inherited ones', () => {
    const v = resolveEffective(location(a, 'a.example.com', '/'), 'proxy_set_header');
    expect(v.values).toEqual([['Host', '$host']]);
    const inherited = resolveEffective(location(a, 'b.example.com', '/'), 'proxy_set_header');
    expect(inherited.values).toEqual([['X-From', 'http']]);
  });

  it('knows snippet-provided values and Nginx defaults', () => {
    const g = resolveEffective(server(a, 'c.example.com'), 'gzip');
    expect(g.source?.viaInclude).toBe('/etc/nginx/snippets/tuning.conf');
    expect(resolveEffective(server(a, 'c.example.com'), 'keepalive_timeout')).toMatchObject({ isDefault: true, display: '75 s (Nginx default)' });
  });

  it('exposes settings, upstreams and zones in the model', () => {
    const ups = a.model.upstreams.find((u) => u.name === 'api_pool')!;
    expect(ups.members.map((m) => [m.address, m.backup])).toEqual([['127.0.0.1:3000', false], ['127.0.0.1:3001', true]]);
    expect(ups.usedByWebsites.length).toBe(2);
    expect(a.model.cacheZones[0]).toMatchObject({ name: 'main', keysSize: '10m', maxSize: '1g' });
    expect(a.model.cacheZones[0]!.usedByWebsites.length).toBe(1);
    expect(a.model.rateZones[0]).toMatchObject({ name: 'perip', rate: '10r/s' });
    expect(a.model.global.worker_connections?.raw).toBe('1024');
    const srv = a.model.servers.find((s) => s.domains.includes('a.example.com'))!;
    expect(srv.settings?.client_max_body_size?.display).toBe('500 MB');
  });

  it('parses sizes and times', () => {
    expect(parseSize('500m')).toBe(500 * 1024 * 1024);
    expect(parseTime('1m30s')).toBe(90);
    expect(parseSize('abc')).toBeNull();
  });
});

describe('generic facts diff and impact', () => {
  const a = cfg(base);
  const withFile = (path: string, text: string) => cfg({ ...base, [path]: text });

  it('sees a header change that the website-level diff ignores', () => {
    const b = withFile('/etc/nginx/sites/c', base['/etc/nginx/sites/c'].replace('root /var/www/c;', 'root /var/www/c;\n    add_header X-Test 1;'));
    const f = factsDiff(a.config, b.config);
    expect(f).toEqual([expect.objectContaining({ key: 'http › server[c.example.com|80] › add_header', after: 'X-Test 1' })]);
    const imp = impactOf(a.model, b.model, f);
    expect(imp).toMatchObject({ scope: 'site', global: false });
    expect(imp.websites.map((w) => w.name)).toEqual(['c.example.com']);
  });

  it('follows a shared upstream to every site that uses it', () => {
    const b = cfg({ ...base, [MAIN]: base[MAIN].replace('server 127.0.0.1:3001 backup;', 'server 127.0.0.1:3002;') });
    const imp = impactOf(a.model, b.model, factsDiff(a.config, b.config));
    expect(imp.upstreams).toEqual(['api_pool']);
    expect(imp.websites.map((w) => w.name)).toEqual(['a.example.com', 'b.example.com']);
    expect(assessRisk('medium', imp, 'x').level).toBe('high');
  });

  it('treats http-level settings as global, and zone definitions as shared by their users', () => {
    const g = cfg({ ...base, [MAIN]: base[MAIN].replace('proxy_read_timeout 30s;', 'proxy_read_timeout 90s;') });
    const gi = impactOf(a.model, g.model, factsDiff(a.config, g.config));
    expect(gi.global).toBe(true);
    expect(gi.websites.length).toBe(3);
    const z = cfg({ ...base, [MAIN]: base[MAIN].replace('rate=10r/s', 'rate=5r/s') });
    const zi = impactOf(a.model, z.model, factsDiff(a.config, z.config));
    expect(zi).toMatchObject({ global: false, rateZones: ['perip'] });
    expect(zi.websites.map((w) => w.name)).toEqual(['a.example.com']);
  });

  it('attributes a snippet change to every context that includes it', () => {
    const b = withFile('/etc/nginx/snippets/tuning.conf', 'gzip off;\n');
    const f = factsDiff(a.config, b.config);
    expect(f[0]).toMatchObject({ key: 'http › gzip', files: ['/etc/nginx/snippets/tuning.conf'] });
    expect(impactOf(a.model, b.model, f).global).toBe(true);
  });
});

describe('location precedence', () => {
  const locs = [
    { match: 'prefix' as const, path: '/' },
    { match: 'regex_nocase' as const, path: '\\.(png|jpg)$' },
    { match: 'exact' as const, path: '/health' },
  ];

  it('matches like Nginx: exact, then ^~, then regex, then longest prefix', () => {
    expect(matchLocation(locs, '/health')!.path).toBe('/health');
    expect(matchLocation(locs, '/img/a.png')!.match).toBe('regex_nocase');
    expect(matchLocation([...locs, { match: 'prefix_priority', path: '/img/' }], '/img/a.png')!.path).toBe('/img/');
    expect(matchLocation(locs, '/anything')!.path).toBe('/');
  });

  it('warns when a new route would be shadowed by a regex, and refuses duplicates', () => {
    const r = analyzeRoute(locs, { match: 'prefix', path: '/api/' });
    expect(r.warnings.join(' ')).toContain('/api/image.png');
    expect(r.warnings.join(' ')).toContain('regex routes are checked before normal prefixes');
    expect(analyzeRoute(locs, { match: 'prefix', path: '/' }).duplicate).toBeTruthy();
    expect(analyzeRoute(locs, { match: 'prefix_priority', path: '/api/' }).shadowed).toEqual([]);
  });
});

describe('edit primitives', () => {
  const a = cfg(base);

  it('replaces an own directive in place, keeping every other byte', () => {
    const e = new EditSet(a).setDirective(server(a, 'a.example.com'), 'client_max_body_size', ['1g']);
    const [c] = e.toChanges();
    expect(c!.after).toBe(c!.before!.replace('client_max_body_size 500m;', 'client_max_body_size 1g;'));
  });

  it('inserts an override with the file’s own indentation (tabs), before nested blocks', () => {
    const [c] = new EditSet(a).setDirective(server(a, 'b.example.com'), 'client_max_body_size', ['50m']).toChanges();
    expect(c!.after).toContain('\tserver_name b.example.com;\n\tclient_max_body_size 50m;\n\tlocation / {');
    expect(applyPlanInMemory(a, { summary: '', changes: [c!], expected: [], warnings: [] }).model.servers.find((s) => s.domains.includes('b.example.com'))!.settings!.client_max_body_size!.display).toBe('50 MB');
  });

  it('refuses to edit a value that lives in a shared snippet', () => {
    const snip = cfg({ ...base, '/etc/nginx/sites/c': 'server {\n    listen 80;\n    server_name c.example.com;\n    include /etc/nginx/snippets/tuning.conf;\n}\n' });
    expect(() => new EditSet(snip).setDirective(server(snip, 'c.example.com'), 'gzip', ['off'])).toThrow(/shared file/);
  });

  it('quotes or refuses unsafe argument values', () => {
    expect(arg('100m')).toBe('100m');
    expect(arg('upgrade me')).toBe('"upgrade me"');
    expect(arg('a;b')).toBe('"a;b"');
    expect(arg('#x')).toBe('"#x"');
    expect(() => arg('a\nb')).toThrow(ChangeRefused);
  });
});
