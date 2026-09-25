import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyEdits, applyPlanInMemory, ChangeRefused, planChange } from '../src/index.js';
import { labAnalysis } from './helpers.js';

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
