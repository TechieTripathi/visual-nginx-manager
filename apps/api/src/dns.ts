import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isValidDomain } from '@vnm/nginx';

export type DnsStatus = 'points-here' | 'elsewhere' | 'not-found' | 'error' | 'invalid';

export interface DnsCheck {
  domain: string;
  status: DnsStatus;
  /** Addresses the domain resolves to (A and AAAA). */
  addresses: string[];
  /** Addresses we consider "this server". */
  serverAddresses: string[];
  message: string;
}

export interface DnsLookup {
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
}

/** Queries DNS servers directly (not /etc/hosts), so a local override can't fake a match. */
function defaultResolver(): DnsLookup {
  return new Resolver({ timeout: 3000, tries: 2 });
}

const NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ESERVFAIL']);

async function lookup(fn: () => Promise<string[]>): Promise<{ addrs: string[]; error?: string }> {
  try {
    return { addrs: await fn() };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    return NOT_FOUND.has(code) ? { addrs: [] } : { addrs: [], error: code || (e as Error).message };
  }
}

const normalize = (ip: string) => ip.toLowerCase().replace(/^\[|\]$/g, '');

/** The addresses that count as "this server": the connection host (resolved if it is a name) and its own interface IPs. */
export async function serverAddresses(host: string, interfaceIps: string[], resolver: DnsLookup = defaultResolver()): Promise<string[]> {
  // The address you connect to comes first: it is the one to suggest for a new DNS record.
  const out = new Set<string>();
  if (isIP(normalize(host))) out.add(normalize(host));
  else {
    for (const a of (await lookup(() => resolver.resolve4(host))).addrs) out.add(a);
    for (const a of (await lookup(() => resolver.resolve6(host))).addrs) out.add(normalize(a));
  }
  for (const ip of interfaceIps.map(normalize)) if (isIP(ip)) out.add(ip);
  // Loopback never proves anything about public DNS.
  return [...out].filter((ip) => !ip.startsWith('127.') && ip !== '::1');
}

/** FR-902 (DNS part): does `domain` resolve to this server? */
export async function checkDomain(domain: string, server: { host: string; interfaceIps: string[] }, resolver: DnsLookup = defaultResolver()): Promise<DnsCheck> {
  const d = domain.trim().toLowerCase();
  const mine = await serverAddresses(server.host, server.interfaceIps, resolver);
  if (!isValidDomain(d)) return { domain: d, status: 'invalid', addresses: [], serverAddresses: mine, message: 'Not a valid domain name.' };

  const [v4, v6] = await Promise.all([lookup(() => resolver.resolve4(d)), lookup(() => resolver.resolve6(d))]);
  const addresses = [...v4.addrs, ...v6.addrs.map(normalize)];

  if (addresses.length === 0) {
    const err = v4.error ?? v6.error;
    return err
      ? { domain: d, status: 'error', addresses, serverAddresses: mine, message: `Could not check DNS (${err}). Try again, or check the record at your DNS provider.` }
      : { domain: d, status: 'not-found', addresses, serverAddresses: mine, message: `${d} has no DNS record yet. Add an A record pointing to ${mine[0] ?? 'this server'} at your DNS provider.` };
  }

  const matching = addresses.filter((a) => mine.includes(a));
  if (matching.length > 0) {
    const others = addresses.filter((a) => !mine.includes(a));
    return {
      domain: d,
      status: 'points-here',
      addresses,
      serverAddresses: mine,
      message: others.length
        ? `${d} → ${matching.join(', ')} (this server), but also ${others.join(', ')}. Some visitors may reach another server.`
        : `${d} → ${matching.join(', ')} (this server).`,
    };
  }
  return {
    domain: d,
    status: 'elsewhere',
    addresses,
    serverAddresses: mine,
    message: `${d} points to ${addresses.join(', ')}, not this server (${mine.join(', ') || 'unknown address'}). Visitors won't reach this website until the DNS record is changed.`,
  };
}
