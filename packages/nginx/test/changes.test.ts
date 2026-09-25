import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { analyze, applyEdits, applyPlanInMemory, ChangeRefused, httpsAnalysis, planChange } from '../src/index.js';
import { labAnalysis, labFiles } from './helpers.js';

const API = '/etc/nginx/sites-available/api.lab.test.conf';

describe('applyEdits (G1: bytes outside edits are unchanged)', () => {
  it('property: text outside the edited span is identical', () => {
    fc.assert(
      fc.property(fc.string(), fc.nat(), fc.nat(), fc.string(), (text, a, b, insert) => {
        const start = Math.min(a, b) % (text.length + 1);
        const end = Math.min(Math.max(a, b) % (text.length + 1), text.length);
        const s = Math.min(start, end);
        const out = applyEdits(text, [{ start: s, end, text: insert }]);
        expect(out.slice(0, s)).toBe(text.slice(0, s));
        expect(out.slice(s + insert.length)).toBe(text.slice(end));
      }),
    );
  });

  it('rejects overlapping edits', () => {
    expect(() => applyEdits('abcdef', [{ start: 0, end: 3, text: 'x' }, { start: 2, end: 4, text: 'y' }])).toThrow(/overlapping/);
  });
});

describe('set-proxy-target', () => {
  const a = labAnalysis();
  const api = a.model.servers.find((s) => s.domains.includes('api.lab.test'))!;

  it('changes exactly one line of the real file and nothing else', () => {
    const plan = planChange(a, { kind: 'set-proxy-target', routeId: api.routes[0]!.id, target: { scheme: 'http', host: '127.0.0.1', port: 4000 } });
    expect(plan.changes).toHaveLength(1);
    const c = plan.changes[0]!;
    expect(c.path).toBe(API);
    const before = c.before!.split('\n');
    const after = c.after.split('\n');
    const changed = before.filter((l, i) => l !== after[i]);
    expect(changed).toEqual(['        proxy_pass http://127.0.0.1:3000;']);
    expect(after).toContain('        proxy_pass http://127.0.0.1:4000;');
    expect(plan.summary).toBe('api.lab.test /: proxy target http://127.0.0.1:3000 → http://127.0.0.1:4000');
    expect(plan.expected).toHaveLength(1);
  });

  it('keeps the existing proxy_pass URI part', () => {
    const app = a.model.servers.find((s) => s.domains.includes('app.lab.test'))!;
    const route = app.routes.find((r) => r.path === '/api/')!;
    const plan = planChange(a, { kind: 'set-proxy-target', routeId: route.id, target: { scheme: 'http', host: '10.0.0.5', port: 8000 } });
    expect(plan.changes[0]!.after).toContain('proxy_pass http://10.0.0.5:8000/;');
    // Tabs and the trailing comment on the other route are untouched.
    expect(plan.changes[0]!.after).toContain('\t\tproxy_pass http://127.0.0.1:4000;   # frontend');
  });

  it.each([
    [{ scheme: 'http', host: '127.0.0.1; include /etc/shadow', port: 1 }],
    [{ scheme: 'http', host: '127.0.0.1', port: 70000 }],
    [{ scheme: 'http', host: '127.0.0.1', port: 80, path: '/x;y' }],
  ])('refuses unsafe input %j', (target) => {
    expect(() => planChange(a, { kind: 'set-proxy-target', routeId: api.routes[0]!.id, target: target as never })).toThrow(ChangeRefused);
  });

  it('refuses to write back an existing proxy_pass path that could inject directives', () => {
    const evil = labAnalysis({
      '/etc/nginx/sites-available/api.lab.test.conf': 'server {\n    listen 80;\n    server_name api.lab.test;\n    location / {\n        proxy_pass "http://127.0.0.1:3000/x;return 301 http://evil";\n    }\n}\n',
    });
    const s = evil.model.servers.find((x) => x.domains.includes('api.lab.test'))!;
    expect(() => planChange(evil, { kind: 'set-proxy-target', routeId: s.routes[0]!.id, target: { scheme: 'http', host: '127.0.0.1', port: 4000 } })).toThrow(/won't rewrite/);
  });

  it('refuses routes it does not fully understand', () => {
    const old = a.model.servers.find((s) => s.domains.includes('old.lab.test'))!;
    expect(() => planChange(a, { kind: 'set-proxy-target', routeId: old.routes[0]!.id, target: { scheme: 'http', host: 'a', port: 1 } })).toThrow(/can't be edited/);
  });
});

describe('create-reverse-proxy', () => {
  const a = labAnalysis();

  it('writes to sites-available and links into sites-enabled', () => {
    const plan = planChange(a, { kind: 'create-reverse-proxy', domain: 'New.Example.com', target: { scheme: 'http', host: '127.0.0.1', port: 5000 } });
    const c = plan.changes[0]!;
    expect(c.path).toBe('/etc/nginx/sites-available/new.example.com.conf');
    expect(c.symlink).toEqual({ link: '/etc/nginx/sites-enabled/new.example.com.conf', target: c.path });
    expect(c.before).toBeNull();
    const after = applyPlanInMemory(a, plan).model;
    expect(after.websites.find((w) => w.name === 'new.example.com')).toMatchObject({ enabled: true, type: 'reverse_proxy', target: '127.0.0.1:5000' });
  });

  it('refuses a domain that already exists on port 80', () => {
    expect(() => planChange(a, { kind: 'create-reverse-proxy', domain: 'api.lab.test', target: { scheme: 'http', host: '127.0.0.1', port: 5000 } })).toThrow(/already configured/);
  });

  it('refuses domains that could inject configuration', () => {
    for (const domain of ['a.com; include /etc/passwd', 'a.com}', '../../x.com', 'nodot']) {
      expect(() => planChange(a, { kind: 'create-reverse-proxy', domain, target: { scheme: 'http', host: '127.0.0.1', port: 5000 } })).toThrow(ChangeRefused);
    }
  });
});

describe('website and route removal', () => {
  const a = labAnalysis();
  const site = (name: string) => a.model.websites.find((w) => w.name === name)!;
  const after = (req: Parameters<typeof planChange>[1]) => {
    const plan = planChange(a, req);
    return { plan, model: applyPlanInMemory(a, plan).model };
  };

  it('disables a website by removing only its sites-enabled link', () => {
    const { plan, model } = after({ kind: 'disable-website', websiteId: site('api.lab.test').id });
    expect(plan.changes).toEqual([
      expect.objectContaining({ path: '/etc/nginx/sites-enabled/api.lab.test.conf', delete: true, linkOnly: true, symlink: { link: '/etc/nginx/sites-enabled/api.lab.test.conf', target: API } }),
    ]);
    expect(model.websites.find((w) => w.name === 'api.lab.test')).toMatchObject({ enabled: false });
    expect(model.websites.filter((w) => w.enabled).map((w) => w.name).sort()).toEqual(['app.lab.test', 'redirect.lab.test', 'static.lab.test']);
  });

  it('disables a site even when discovery only saw it through its link (older discovery data)', () => {
    const files = labFiles().filter((f) => f.path !== API); // target not listed on its own
    const old = analyze({ mainPath: '/etc/nginx/nginx.conf', files });
    const w = old.model.websites.find((x) => x.name === 'api.lab.test')!;
    const plan = planChange(old, { kind: 'disable-website', websiteId: w.id });
    expect(applyPlanInMemory(old, plan).model.websites.find((x) => x.name === 'api.lab.test')).toMatchObject({ enabled: false });
  });

  it('enables a disabled website by linking it into sites-enabled', () => {
    const { plan, model } = after({ kind: 'enable-website', websiteId: site('old.lab.test').id });
    expect(plan.changes[0]).toMatchObject({ path: '/etc/nginx/sites-enabled/old.lab.test.conf', before: null, linkOnly: true });
    expect(model.websites.find((w) => w.name === 'old.lab.test')!.enabled).toBe(true);
  });

  it('refuses to enable a site whose domain is already live', () => {
    const clash = labAnalysis({ '/etc/nginx/sites-available/old.lab.test.conf': 'server {\n    listen 80;\n    server_name api.lab.test;\n}\n' });
    const w = clash.model.websites.find((x) => !x.enabled && x.name === 'api.lab.test')!;
    expect(() => planChange(clash, { kind: 'enable-website', websiteId: w.id })).toThrow(/already live/);
  });

  it('deletes an enabled website: file and link', () => {
    const { plan, model } = after({ kind: 'delete-website', websiteId: site('static.lab.test').id });
    expect(plan.changes[0]).toMatchObject({ path: '/etc/nginx/sites-available/static.lab.test.conf', delete: true, symlink: { link: '/etc/nginx/sites-enabled/static.lab.test.conf' } });
    expect(model.websites.some((w) => w.name === 'static.lab.test')).toBe(false);
  });

  it('deletes a disabled website file (e.g. a .bak copy) without touching anything else', () => {
    const { plan, model } = after({ kind: 'delete-website', websiteId: site('old.lab.test').id });
    expect(plan.changes).toEqual([expect.objectContaining({ path: '/etc/nginx/sites-available/old.lab.test.conf', delete: true })]);
    expect(plan.changes[0]!.symlink).toBeUndefined();
    expect(model.websites.length).toBe(a.model.websites.length - 1);
  });

  it('refuses whole-file actions when the file holds another website', () => {
    const shared = labAnalysis({ [API]: 'server {\n    listen 80;\n    server_name api.lab.test;\n}\nserver {\n    listen 80;\n    server_name other.lab.test;\n}\n' });
    const w = shared.model.websites.find((x) => x.name === 'api.lab.test' && x.enabled)!;
    expect(() => planChange(shared, { kind: 'delete-website', websiteId: w.id })).toThrow(/also contains other.lab.test/);
    expect(() => planChange(shared, { kind: 'disable-website', websiteId: w.id })).toThrow(/also contains/);
  });

  it('removes one location block and nothing else', () => {
    const app = a.model.servers.find((s) => s.domains.includes('app.lab.test'))!;
    const route = app.routes.find((r) => r.path === '/api/')!;
    const { plan, model } = after({ kind: 'remove-route', routeId: route.id });
    const c = plan.changes[0]!;
    expect(c.after).toBe(c.before!.replace('\tlocation /api/ {\n\t\tproxy_pass http://127.0.0.1:3000/;\n\t}\n', ''));
    expect(model.servers.find((s) => s.domains.includes('app.lab.test'))!.routes.map((r) => r.path)).not.toContain('/api/');
  });

  it('refuses to remove the only route of a website', () => {
    const api = a.model.servers.find((s) => s.domains.includes('api.lab.test'))!;
    expect(() => planChange(a, { kind: 'remove-route', routeId: api.routes[0]!.id })).toThrow(/only route/);
  });
});

describe('enable HTTPS', () => {
  const a = labAnalysis();
  const id = (an: typeof a, name: string) => an.model.websites.find((w) => w.name === name && w.enabled)!.id;
  const LE = { certificate: '/etc/letsencrypt/live/api.lab.test/fullchain.pem', key: '/etc/letsencrypt/live/api.lab.test/privkey.pem' };

  it('adds the ACME challenge location at the end of the server block, and only that', () => {
    const p = planChange(a, { kind: 'add-acme-location', websiteId: id(a, 'api.lab.test') });
    const c = p.changes[0]!;
    expect(c.after).toBe(c.before!.replace('    }\n}\n', '    }\n    location ^~ /.well-known/acme-challenge/ {\n        root /var/www/vnm-acme;\n    }\n}\n'));
  });

  it('moves the site to 443 with the certificate and adds a port-80 redirect block', () => {
    const a1 = applyPlanInMemory(a, planChange(a, { kind: 'add-acme-location', websiteId: id(a, 'api.lab.test') }));
    const p = planChange(a1, { kind: 'enable-https-config', websiteId: id(a1, 'api.lab.test'), ...LE, redirect: true, acme: true });
    const after = p.changes[0]!.after;
    expect(after).toContain('    listen 443 ssl;\n    listen [::]:443 ssl;\n    ssl_certificate /etc/letsencrypt/live/api.lab.test/fullchain.pem;\n');
    expect(after).toContain('server {\n    listen 80;\n    listen [::]:80;\n    server_name api.lab.test;\n    location ^~ /.well-known/acme-challenge/');
    expect(after).toContain('        return 301 https://$host$request_uri;');
    // Everything else in the block is byte-identical.
    expect(after).toContain('    location / {\n        proxy_pass http://127.0.0.1:3000;\n        include snippets/proxy-headers.conf;\n    }');
    const w = applyPlanInMemory(a1, p).model.websites.find((x) => x.name === 'api.lab.test')!;
    expect(w).toMatchObject({ https: true, httpToHttps: true, type: 'reverse_proxy' });
  });

  it('can keep HTTP available instead of redirecting', () => {
    const p = planChange(a, { kind: 'enable-https-config', websiteId: id(a, 'api.lab.test'), certificate: '/etc/ssl/vnm/x/fullchain.pem', key: '/etc/ssl/vnm/x/privkey.pem', redirect: false, acme: false });
    const after = p.changes[0]!.after;
    expect(after).toContain('    listen 80;\n    listen [::]:80;\n    listen 443 ssl;\n    listen [::]:443 ssl;\n');
    expect(applyPlanInMemory(a, p).model.websites.find((x) => x.name === 'api.lab.test')).toMatchObject({ https: true, httpToHttps: false });
  });

  it('refuses unsafe certificate paths, redirect-only sites, and sites that already have HTTPS', () => {
    expect(() => planChange(a, { kind: 'enable-https-config', websiteId: id(a, 'api.lab.test'), certificate: '/etc/x; include /etc/shadow', key: '/k', redirect: true, acme: false })).toThrow(/Unsafe certificate path/);
    expect(() => planChange(a, { kind: 'add-acme-location', websiteId: id(a, 'redirect.lab.test') })).toThrow(/only redirects/);
    const done = applyPlanInMemory(a, planChange(a, { kind: 'enable-https-config', websiteId: id(a, 'api.lab.test'), ...LE, redirect: true, acme: false }));
    // On an HTTPS site the challenge location goes into the port-80 redirect block (for Let's Encrypt replacement/renewal).
    const acme = planChange(done, { kind: 'add-acme-location', websiteId: id(done, 'api.lab.test') });
    const w = applyPlanInMemory(done, acme).model.websites.find((x) => x.name === 'api.lab.test')!;
    expect(w).toMatchObject({ https: true, httpToHttps: true });
    expect(acme.facts!.every((f) => f.key.includes('/.well-known/acme-challenge/'))).toBe(true);
  });
});

describe('HTTPS for sites with several blocks or other ports', () => {
  const conf = (site: string, http = '') =>
    analyze({
      mainPath: '/etc/nginx/nginx.conf',
      files: [
        { path: '/etc/nginx/nginx.conf', text: `events {}\nhttp {\n${http}    include /etc/nginx/conf.d/*.conf;\n}\n` },
        { path: '/etc/nginx/conf.d/site.conf', text: site },
        { path: '/etc/nginx/snippets/ssl.conf', text: 'ssl_certificate /etc/ssl/shared.crt;\nssl_certificate_key /etc/ssl/shared.key;\n' },
      ],
    });
  const site = (a: ReturnType<typeof conf>, name = 'shop.example.com') => a.model.websites.find((w) => w.name === name && w.enabled)!.id;
  const CERT = { certificate: '/etc/ssl/vnm/new/fullchain.pem', key: '/etc/ssl/vnm/new/privkey.pem' };

  it('enables HTTPS on every HTTP block of the website, each with its own redirect block', () => {
    const a = conf(
      'server {\n    listen 80;\n    server_name shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n' +
        'server {\n    listen 80;\n    server_name www.shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n',
    );
    const ws = a.model.websites.filter((w) => w.enabled);
    // Grouped as one website when the names belong together; otherwise planned per website.
    for (const w of ws) {
      const p = planChange(a, { kind: 'enable-https-config', websiteId: w.id, ...CERT, redirect: true, acme: false });
      const after = applyPlanInMemory(a, p);
      const now = after.model.websites.find((x) => x.name === w.name)!;
      expect(now).toMatchObject({ https: true, httpToHttps: true });
      expect(after.model.servers.filter((s) => now.serverIds.includes(s.id) && s.listen.some((l) => l.ssl)).length).toBe(w.serverIds.length);
    }
  });

  it('moves a non-80 port to 443 and redirects the old port', () => {
    const a = conf('server {\n    listen 10.0.0.5:8080;\n    server_name shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n');
    const p = planChange(a, { kind: 'enable-https-config', websiteId: site(a), ...CERT, redirect: true, acme: true });
    const text = p.changes[0]!.after;
    expect(text).toContain('    listen 10.0.0.5:443 ssl;\n    ssl_certificate /etc/ssl/vnm/new/fullchain.pem;');
    expect(text).toContain('server {\n    listen 10.0.0.5:8080;\n    server_name shop.example.com;\n    location / {\n        return 301');
    expect(text).not.toContain('acme-challenge'); // Let's Encrypt never checks port 8080
    expect(p.warnings.join(' ')).toContain('port 8080 will redirect');
    expect(() => planChange(a, { kind: 'add-acme-location', websiteId: site(a) })).toThrow(/Let's Encrypt checks domains on port 80/);
  });

  it('refuses two blocks that would answer the same name on 443, and half-HTTPS sites', () => {
    const dup = conf(
      'server {\n    listen 80;\n    server_name shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n' +
        'server {\n    listen 8080;\n    server_name shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3001; }\n}\n',
    );
    expect(() => planChange(dup, { kind: 'enable-https-config', websiteId: site(dup), ...CERT, redirect: true, acme: false })).toThrow(/both answer shop.example.com on port 443/);
    const half = conf(
      'server {\n    listen 80;\n    server_name shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n' +
        'server {\n    listen 8443 ssl;\n    server_name shop.example.com;\n    ssl_certificate /etc/ssl/a.crt;\n    ssl_certificate_key /etc/ssl/a.key;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n',
    );
    expect(() => planChange(half, { kind: 'enable-https-config', websiteId: site(half), ...CERT, redirect: true, acme: false })).toThrow(/already partly HTTPS/);
  });

  it("Let's Encrypt on an HTTPS site: a server-level redirect moves into location / next to the challenge location", () => {
    const a = conf(
      'server {\n    listen 80;\n    server_name shop.example.com;\n    return 301 https://$host$request_uri;\n}\n' +
        'server {\n    listen 443 ssl;\n    server_name shop.example.com;\n    ssl_certificate /etc/ssl/a.crt;\n    ssl_certificate_key /etc/ssl/a.key;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n',
    );
    const p = planChange(a, { kind: 'add-acme-location', websiteId: site(a) });
    expect(p.changes[0]!.after).toContain(
      'server {\n    listen 80;\n    server_name shop.example.com;\n    location / {\n        return 301 https://$host$request_uri;\n    }\n    location ^~ /.well-known/acme-challenge/ {\n        root /var/www/vnm-acme;\n    }\n}\n',
    );
    expect(applyPlanInMemory(a, p).model.websites.find((w) => w.name === 'shop.example.com')).toMatchObject({ https: true, httpToHttps: true });
    const certbot = conf(
      'server {\n    if ($host = shop.example.com) {\n        return 301 https://$host$request_uri;\n    } # managed by Certbot\n    listen 80;\n    server_name shop.example.com;\n    return 404; # managed by Certbot\n}\n' +
        'server {\n    listen 443 ssl;\n    server_name shop.example.com;\n    ssl_certificate /etc/ssl/a.crt;\n    ssl_certificate_key /etc/ssl/a.key;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n',
    );
    // Certbot's own redirect block is left byte-for-byte; the HTTPS block serves the challenge (Let's Encrypt follows the redirect).
    const cp = planChange(certbot, { kind: 'add-acme-location', websiteId: site(certbot) });
    const text = cp.changes[0]!.after;
    expect(text.startsWith('server {\n    if ($host = shop.example.com) {\n        return 301 https://$host$request_uri;\n    } # managed by Certbot\n    listen 80;\n    server_name shop.example.com;\n    return 404; # managed by Certbot\n}\n')).toBe(true);
    expect(text).toContain('    location / { proxy_pass http://127.0.0.1:3000; }\n    location ^~ /.well-known/acme-challenge/ {\n        root /var/www/vnm-acme;\n    }\n}\n');
    expect(cp.facts!.every((f) => f.key.includes('|443]') && f.key.includes('acme-challenge'))).toBe(true);
    // Unknown "if" rules are still refused.
    const odd = conf(
      'server {\n    listen 80;\n    server_name shop.example.com;\n    if ($http_user_agent ~ bot) {\n        return 403;\n    }\n    location / { return 301 https://$host$request_uri; }\n}\n' +
        'server {\n    listen 443 ssl;\n    server_name shop.example.com;\n    ssl_certificate /etc/ssl/a.crt;\n    ssl_certificate_key /etc/ssl/a.key;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n',
    );
    expect(() => planChange(odd, { kind: 'add-acme-location', websiteId: site(odd) })).toThrow(/"if" rules VNM does not understand|read-only/);
    const noPort80 = conf('server {\n    listen 443 ssl;\n    server_name shop.example.com;\n    ssl_certificate /etc/ssl/a.crt;\n    ssl_certificate_key /etc/ssl/a.key;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n');
    expect(() => planChange(noPort80, { kind: 'add-acme-location', websiteId: site(noPort80) })).toThrow(/checks domains on port 80/);
  });

  describe('replace certificate', () => {
    const https = (certLines: string) =>
      'server {\n    listen 80;\n    server_name shop.example.com;\n    return 301 https://$host$request_uri;\n}\n' +
      `server {\n    listen 443 ssl;\n    server_name shop.example.com;\n${certLines}    location / { proxy_pass http://127.0.0.1:3000; }\n}\n`;

    it('changes only the certificate arguments and keeps comments', () => {
      const a = conf(https('    ssl_certificate /etc/letsencrypt/live/shop.example.com/fullchain.pem; # managed by Certbot\n    ssl_certificate_key /etc/letsencrypt/live/shop.example.com/privkey.pem; # managed by Certbot\n'));
      const p = planChange(a, { kind: 'replace-certificate', websiteId: site(a), ...CERT });
      const c = p.changes[0]!;
      expect(c.after).toBe(
        c.before!.replace('/etc/letsencrypt/live/shop.example.com/fullchain.pem', CERT.certificate).replace('/etc/letsencrypt/live/shop.example.com/privkey.pem', CERT.key),
      );
      expect(p.facts!.every((f) => f.name === 'ssl_certificate' || f.name === 'ssl_certificate_key')).toBe(true);
      expect(p.warnings.join(' ')).toContain('certbot will keep renewing it');
      expect(p.risk!.level).toBe('medium');
      expect(() => planChange(applyPlanInMemory(a, p), { kind: 'replace-certificate', websiteId: site(applyPlanInMemory(a, p)), ...CERT })).toThrow(/already uses this certificate/);
    });

    it('overrides an inherited certificate on this site only', () => {
      const other = 'server {\n    listen 443 ssl;\n    server_name other.example.com;\n    location / { proxy_pass http://127.0.0.1:4000; }\n}\n';
      const a = conf(https('') + other, '    ssl_certificate /etc/ssl/wild.crt;\n    ssl_certificate_key /etc/ssl/wild.key;\n');
      const p = planChange(a, { kind: 'replace-certificate', websiteId: site(a), ...CERT });
      const after = applyPlanInMemory(a, p);
      const shop = after.model.servers.find((s) => s.domains.includes('shop.example.com') && s.listen.some((l) => l.ssl))!;
      const oth = after.model.servers.find((s) => s.domains.includes('other.example.com'))!;
      expect(shop.ssl).toMatchObject({ certificate: CERT.certificate, key: CERT.key, inherited: false });
      expect(oth.ssl).toMatchObject({ certificate: '/etc/ssl/wild.crt', inherited: true });
    });

    it('refuses a certificate set in a shared snippet, unsafe paths, and HTTP-only sites', () => {
      const a = conf(https('    include /etc/nginx/snippets/ssl.conf;\n'));
      expect(() => planChange(a, { kind: 'replace-certificate', websiteId: site(a), ...CERT })).toThrow(/shared file \/etc\/nginx\/snippets\/ssl.conf/);
      expect(() => planChange(a, { kind: 'replace-certificate', websiteId: site(a), certificate: '/x;y', key: CERT.key })).toThrow(/Unsafe certificate path/);
      const plain = conf('server {\n    listen 80;\n    server_name shop.example.com;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n');
      expect(() => planChange(plain, { kind: 'replace-certificate', websiteId: site(plain), ...CERT })).toThrow(/does not use HTTPS yet/);
    });
  });
});

describe('HTTPS analysis', () => {
  it('reports blocks, redirect, certbot markers and where the certificate is set', () => {
    const a = analyze({
      mainPath: '/etc/nginx/nginx.conf',
      files: [
        { path: '/etc/nginx/nginx.conf', text: 'events {}\nhttp {\n    include /etc/nginx/conf.d/*.conf;\n}\n' },
        {
          path: '/etc/nginx/conf.d/site.conf',
          text:
            'server {\n    listen 443 ssl;\n    server_name shop.example.com;\n    ssl_certificate /etc/letsencrypt/live/shop.example.com/fullchain.pem; # managed by Certbot\n    ssl_certificate_key /etc/letsencrypt/live/shop.example.com/privkey.pem; # managed by Certbot\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n' +
            'server {\n    listen 80;\n    server_name shop.example.com;\n    return 301 https://$host$request_uri;\n}\n',
        },
      ],
    });
    const w = a.model.websites.find((x) => x.name === 'shop.example.com')!;
    const h = httpsAnalysis(a, w.id);
    expect(h.detected).toEqual(['1 HTTPS server block', 'HTTP → HTTPS redirect', 'Existing certificate', "Let's Encrypt configuration (certbot)"]);
    expect(h.certificates).toEqual(['/etc/letsencrypt/live/shop.example.com/fullchain.pem']);
    expect(h.blocks.find((b) => b.tls)).toMatchObject({ certificateFrom: 'block', certbot: true, listen: ['443 ssl'] });
    expect(h.blocks.find((b) => !b.tls)).toMatchObject({ redirectOnly: true, redirectsToHttps: true });
  });
});
