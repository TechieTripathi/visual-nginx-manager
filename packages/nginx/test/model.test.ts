import { describe, expect, it } from 'vitest';
import { analyze, parseListen, parseProxyTarget } from '../src/index.js';
import { labAnalysis } from './helpers.js';

describe('model on the lab config', () => {
  const { model } = labAnalysis();
  const site = (name: string) => model.websites.find((w) => w.name === name)!;
  const server = (name: string) => model.servers.find((s) => s.domains.includes(name))!;

  it('finds every website, including the disabled one', () => {
    expect(model.websites.map((w) => w.name).sort()).toEqual(['api.lab.test', 'app.lab.test', 'old.lab.test', 'redirect.lab.test', 'static.lab.test']);
    expect(site('old.lab.test').enabled).toBe(false);
    expect(site('old.lab.test').managementLevel).toBe('readonly');
    expect(model.files.find((f) => f.path.endsWith('sites-available/old.lab.test.conf'))!.disabled).toBe(true);
  });

  it('classifies types and targets', () => {
    expect(site('api.lab.test')).toMatchObject({ type: 'reverse_proxy', target: '127.0.0.1:3000' });
    expect(site('static.lab.test')).toMatchObject({ type: 'static', target: '/var/www/static' });
    expect(site('redirect.lab.test')).toMatchObject({ type: 'redirect', target: 'http://static.lab.test$request_uri' });
    expect(site('app.lab.test').domains).toEqual(['app.lab.test', 'www.app.lab.test']);
  });

  it('points sources at the real file and resolves the symlinked path', () => {
    const s = server('api.lab.test');
    expect(s.source.file).toBe('/etc/nginx/sites-enabled/api.lab.test.conf');
    expect(s.realFile).toBe('/etc/nginx/sites-available/api.lab.test.conf');
    expect(s.source.line).toBe(2);
    expect(s.accessLog).toBe('/var/log/nginx/api.access.log');
  });

  it('marks shared snippets and regex locations, and keeps plain routes editable', () => {
    const api = server('api.lab.test');
    expect(api.managementLevel).toBe('partial');
    expect(api.reasons.join()).toContain('shared snippet /etc/nginx/snippets/proxy-headers.conf');
    expect(api.routes[0]).toMatchObject({ path: '/', editable: true });

    const app = server('app.lab.test');
    const regex = app.routes.find((r) => r.match === 'regex_nocase')!;
    expect(regex.path).toBe('\\.(png|jpg)$');
    expect(regex.editable).toBe(false); // regex locations are shown, not edited (PRD 0.3)
    expect(app.managementLevel).toBe('partial');
    expect(app.reasons.join()).toContain('regex location');
    expect(app.routes.find((r) => r.path === '/api/')!.target).toMatchObject({ host: '127.0.0.1', port: 3000, path: '/' });
  });

  it('detects the sites-available/sites-enabled layout', () => {
    expect(model.layout).toMatchObject({ sitesEnabledDir: '/etc/nginx/sites-enabled', sitesAvailableDir: '/etc/nginx/sites-available', confDDir: '/etc/nginx/conf.d' });
  });
});

describe('grouping and issues', () => {
  const conf = (body: string) =>
    analyze({ mainPath: '/etc/nginx/nginx.conf', files: [{ path: '/etc/nginx/nginx.conf', text: `events {}\nhttp {\n${body}\n}\n` }] }).model;

  it('groups overlapping server_names into one Website and detects HTTP→HTTPS', () => {
    const m = conf(`
      server { listen 80; server_name example.com; return 301 https://$host$request_uri; }
      server { listen 443 ssl; server_name example.com www.example.com; ssl_certificate /c.pem;
               location / { proxy_pass http://127.0.0.1:3000; } }
      server { listen 80; server_name *.example.com; return 404; }`);
    expect(m.websites).toHaveLength(2);
    const w = m.websites.find((x) => x.name === 'example.com')!;
    expect(w).toMatchObject({ https: true, httpToHttps: true, type: 'reverse_proxy', domains: ['example.com', 'www.example.com'] });
  });

  it('reports duplicate server_name on the same port', () => {
    const m = conf(`server { listen 80; server_name a.com; } server { listen 80; server_name a.com; }`);
    expect(m.issues.some((i) => i.message.includes('Duplicate server_name "a.com" on port 80'))).toBe(true);
  });

  it('inherits ssl_certificate from http and flags if/unknown directives', () => {
    const m = conf(`ssl_certificate /etc/ssl/c.pem;
      server { listen 443 ssl; server_name a.com; if ($x) { return 403; } lua_code_cache off; }`);
    const s = m.servers[0]!;
    expect(s.ssl).toMatchObject({ certificate: '/etc/ssl/c.pem', inherited: true });
    expect(s.managementLevel).toBe('partial');
    expect(s.reasons.join()).toMatch(/"if".*unrecognized directive "lua_code_cache"/);
  });

  it('resolves upstreams and marks variable targets as not editable', () => {
    const m = conf(`upstream backend { server 10.0.0.1:80; server 10.0.0.2:80; }
      server { server_name a.com; location / { proxy_pass http://backend; } location /v { proxy_pass http://$h:1; } }`);
    const [up, vars] = m.servers[0]!.routes;
    expect(up!.target!.upstream).toEqual({ name: 'backend', servers: ['10.0.0.1:80', '10.0.0.2:80'] });
    expect(up!.editable).toBe(false);
    expect(vars!.editable).toBe(false);
  });
});

describe('a real-world layout: catch-all site, Certbot HTTPS site, backup copy', () => {
  const docha = `server {
    listen 80;
    listen [::]:80;
    server_name _;
    root /opt/docha/app/dashboard/dist;
    gzip on;
    gzip_types text/css application/javascript;
    gzip_min_length 1024;
    location / { try_files $uri $uri/ /index.html; }
    location /api/ { proxy_pass http://127.0.0.1:8000; proxy_set_header Host $host; }
}
`;
  const email = `server {
    server_name email.example.com;
    root /var/www/email;
    location / { try_files $uri /index.html; }
    location /api/ { proxy_pass http://127.0.0.1:8000; }
    listen 443 ssl; # managed by Certbot
    ssl_certificate /etc/letsencrypt/live/email.example.com/fullchain.pem; # managed by Certbot
    ssl_certificate_key /etc/letsencrypt/live/email.example.com/privkey.pem; # managed by Certbot
}
server {
    if ($host = email.example.com) {
        return 301 https://$host$request_uri;
    } # managed by Certbot
    listen 80;
    server_name email.example.com;
    return 404; # managed by Certbot
}
`;
  const main = `events {}\nhttp {\n    include /etc/nginx/sites-enabled/*;\n}\n`;
  const { model } = analyze({
    mainPath: '/etc/nginx/nginx.conf',
    files: [
      { path: '/etc/nginx/nginx.conf', text: main },
      { path: '/etc/nginx/sites-available/docha', text: docha },
      { path: '/etc/nginx/sites-enabled/docha', realPath: '/etc/nginx/sites-available/docha', text: docha },
      { path: '/etc/nginx/sites-available/email', text: email },
      { path: '/etc/nginx/sites-enabled/email', realPath: '/etc/nginx/sites-available/email', text: email },
      { path: '/etc/nginx/sites-available/email.bak-20260814', text: email },
      { path: '/etc/nginx/sites-available/default', text: 'server {\n    listen 80 default_server;\n    server_name _;\n    root /var/www/html;\n}\n' },
    ],
  });
  const live = model.websites.filter((w) => w.enabled);

  it('names the catch-all site "Default site" and shows its API proxy', () => {
    const d = live.find((w) => w.isDefault)!;
    expect(d).toMatchObject({ name: 'Default site', type: 'static', target: '/opt/docha/app/dashboard/dist', proxyRoutes: ['/api/ → 127.0.0.1:8000'] });
  });

  it('treats gzip_* and proxy_* tuning directives as understood', () => {
    const d = live.find((w) => w.isDefault)!;
    expect(d.managementLevel).toBe('managed');
  });

  it('recognises the Certbot HTTP → HTTPS redirect', () => {
    const e = live.find((w) => w.name === 'email.example.com')!;
    expect(e).toMatchObject({ https: true, httpToHttps: true, type: 'static', proxyRoutes: ['/api/ → 127.0.0.1:8000'] });
    const port80 = model.servers.find((s) => s.enabled && s.listen.some((l) => l.port === 80) && s.domains.includes('email.example.com'))!;
    expect(port80).toMatchObject({ type: 'redirect', httpsRedirect: true });
    expect(port80.reasons.join()).toContain('Certbot HTTP → HTTPS redirect');
    expect(port80.reasons.join()).not.toContain('uses "if"');
  });

  it('keeps the disabled backup and stock default apart, with their files', () => {
    const disabled = model.websites.filter((w) => !w.enabled);
    expect(disabled.map((w) => w.sourceFiles[0]).sort()).toEqual(['/etc/nginx/sites-available/default', '/etc/nginx/sites-available/email.bak-20260814']);
    expect(disabled.find((w) => w.isDefault)!.name).toBe('Default site');
  });

  it('still flags real routing constructs it does not model, and recognises PHP', () => {
    const m = analyze({
      mainPath: '/n.conf',
      files: [{ path: '/n.conf', text: 'http { server { server_name a.com; location /g { grpc_pass grpc://127.0.0.1:9000; } location ~ \\.php$ { fastcgi_pass unix:/run/php/php8.3-fpm.sock; } } }' }],
    }).model;
    expect(m.servers[0]!.reasons.join()).toContain('unrecognized directive "grpc_pass"');
    expect(m.servers[0]!.routes.find((r) => r.fastcgi)).toMatchObject({ type: 'php', fastcgi: 'unix:/run/php/php8.3-fpm.sock' });
  });
});

describe('parsers for listen and proxy_pass', () => {
  it.each([
    [['80'], { port: 80, address: null, ipv6: false }],
    [['[::]:443', 'ssl', 'http2', 'default_server'], { port: 443, address: '::', ipv6: true, ssl: true, http2: true, defaultServer: true }],
    [['127.0.0.1:8080', 'proxy_protocol'], { port: 8080, address: '127.0.0.1', proxyProtocol: true }],
    [['unix:/run/nginx.sock'], { unix: true, port: null }],
  ])('listen %j', (args, expected) => expect(parseListen(args)).toMatchObject(expected));

  it('parses proxy targets', () => {
    expect(parseProxyTarget('http://127.0.0.1:3000')).toMatchObject({ scheme: 'http', host: '127.0.0.1', port: 3000, path: '' });
    expect(parseProxyTarget('https://api.internal/v1/')).toMatchObject({ port: 443, path: '/v1/' });
    expect(parseProxyTarget('http://[::1]:9000')).toMatchObject({ host: '[::1]', port: 9000 });
  });
});
