import { describe, expect, it } from 'vitest';
import { checkDomain, type DnsLookup } from '../src/dns.js';

const err = (code: string) => Object.assign(new Error(code), { code });

type Rec = { a?: string[]; aaaa?: string[]; ns?: string[] } | 'timeout';

function resolver(records: Record<string, Rec>, answering: string[] = []): DnsLookup {
  const get = (d: string, k: 'a' | 'aaaa' | 'ns') => {
    const r = records[d];
    if (r === 'timeout') return Promise.reject(err('ETIMEOUT'));
    const list = r?.[k];
    return list ? Promise.resolve(list) : Promise.reject(err(r ? 'ENODATA' : 'ENOTFOUND'));
  };
  return {
    resolve4: (d) => get(d, 'a'),
    resolve6: (d) => get(d, 'aaaa'),
    resolveNs: (d) => get(d, 'ns'),
    resolve4At: (server, d) => (answering.includes(server) ? get(d, 'a') : Promise.reject(err('ECONNREFUSED'))),
  };
}

const server = { host: '203.0.113.10', interfaceIps: ['10.0.0.5', '2001:db8::5', '127.0.0.1'] };

describe('domain DNS check', () => {
  it('confirms a domain that points to the server IP', async () => {
    const r = await checkDomain('Shop.Example.com', server, resolver({ 'shop.example.com': { a: ['203.0.113.10'] } }));
    expect(r).toMatchObject({ status: 'points-here', domain: 'shop.example.com', addresses: ['203.0.113.10'] });
  });

  it('matches the server interface addresses, including IPv6', async () => {
    const r = await checkDomain('v6.example.com', server, resolver({ 'v6.example.com': { aaaa: ['2001:DB8::5'] } }));
    expect(r.status).toBe('points-here');
  });

  it('warns when the domain points somewhere else', async () => {
    const r = await checkDomain('old.example.com', server, resolver({ 'old.example.com': { a: ['1.2.3.4'] } }));
    expect(r.status).toBe('elsewhere');
    expect(r.message).toContain('points to 1.2.3.4, not this server');
    expect(r.serverAddresses).not.toContain('127.0.0.1');
  });

  it('warns when only some records point here', async () => {
    const r = await checkDomain('mixed.example.com', server, resolver({ 'mixed.example.com': { a: ['203.0.113.10', '9.9.9.9'] } }));
    expect(r.status).toBe('points-here');
    expect(r.message).toContain('but also 9.9.9.9');
  });

  it('reports a missing record with what to add', async () => {
    const r = await checkDomain('new.example.com', server, resolver({}));
    expect(r.status).toBe('not-found');
    expect(r.message).toContain('Add an A record pointing to 203.0.113.10');
  });

  it('separates DNS failures from missing records', async () => {
    const r = await checkDomain('slow.example.com', server, resolver({ 'slow.example.com': 'timeout' }));
    expect(r.status).toBe('error');
  });

  it('resolves the server host when it is a name', async () => {
    const r = await checkDomain('a.example.com', { host: 'vps.example.net', interfaceIps: [] }, resolver({ 'vps.example.net': { a: ['7.7.7.7'] }, 'a.example.com': { a: ['7.7.7.7'] } }));
    expect(r.status).toBe('points-here');
  });

  it('finds the parent zone nameservers and names the provider', async () => {
    const r = await checkDomain(
      'email.example.net',
      server,
      resolver({
        'email.example.net': { a: ['203.0.113.10'] },
        'example.net': { a: ['198.51.100.20'], ns: ['ns40.domaincontrol.com', 'ns39.domaincontrol.com'] },
        'ns39.domaincontrol.com': { a: ['97.74.109.20'] },
        'ns40.domaincontrol.com': { a: ['173.201.77.20'] },
      }),
    );
    expect(r.status).toBe('points-here');
    expect(r.nameservers).toMatchObject({ zone: 'example.net', provider: 'GoDaddy', onThisServer: false, status: 'ok' });
    expect(r.nameservers!.message).toContain('managed at GoDaddy (ns39.domaincontrol.com, ns40.domaincontrol.com)');
  });

  it('says where to change a record that points elsewhere', async () => {
    const r = await checkDomain(
      'shop.example.com',
      server,
      resolver({ 'shop.example.com': { a: ['1.2.3.4'] }, 'example.com': { ns: ['ada.ns.cloudflare.com'] }, 'ada.ns.cloudflare.com': { a: ['173.245.58.1'] } }),
    );
    expect(r.message).toContain('Change its A record at Cloudflare to 203.0.113.10');
  });

  it('detects self-hosted nameservers on this VPS that answer DNS', async () => {
    const recs = { 'site.example.org': { a: ['203.0.113.10'] }, 'example.org': { ns: ['ns1.example.org'] }, 'ns1.example.org': { a: ['203.0.113.10'] } };
    const r = await checkDomain('site.example.org', server, resolver(recs, ['203.0.113.10']));
    expect(r.nameservers).toMatchObject({ onThisServer: true, thisServerAnswers: true, status: 'ok' });
  });

  it('warns when nameservers point to this VPS but nothing answers on port 53', async () => {
    const recs = { 'site.example.org': { a: ['203.0.113.10'] }, 'example.org': { ns: ['ns1.example.org'] }, 'ns1.example.org': { a: ['203.0.113.10'] } };
    const r = await checkDomain('site.example.org', server, resolver(recs));
    expect(r.nameservers).toMatchObject({ onThisServer: true, thisServerAnswers: false, status: 'warning' });
    expect(r.nameservers!.message).toContain('not answering DNS queries on port 53');
  });

  it('rejects invalid domains without querying', async () => {
    const r = await checkDomain('bad domain;', server, resolver({}));
    expect(r.status).toBe('invalid');
  });
});
