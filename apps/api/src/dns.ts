import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isValidDomain } from '@vnm/nginx';

export type DnsStatus = 'points-here' | 'elsewhere' | 'not-found' | 'error' | 'invalid';

export interface NameserverInfo {
  /** Zone the nameservers are authoritative for, e.g. "example.com" for "api.example.com". */
  zone: string;
  hosts: { name: string; addresses: string[] }[];
  /** DNS provider guessed from the nameserver names (e.g. "GoDaddy"), or null if unknown. */
  provider: string | null;
  /** At least one nameserver resolves to this server (self-hosted DNS). */
  onThisServer: boolean;
  /** When onThisServer: did this server answer a DNS query for the domain on port 53? */
  thisServerAnswers?: boolean;
  status: 'ok' | 'warning' | 'unknown';
  message: string;
}

export interface DnsCheck {
  domain: string;
  status: DnsStatus;
  /** Addresses the domain resolves to (A and AAAA). */
  addresses: string[];
  /** Addresses we consider "this server". */
  serverAddresses: string[];
  message: string;
  nameservers: NameserverInfo | null;
}

export interface DnsLookup {
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
  resolveNs(domain: string): Promise<string[]>;
  /** Asks one specific DNS server (by IP) for the domain's A records. */
  resolve4At(server: string, domain: string): Promise<string[]>;
}

/** Queries DNS servers directly (not /etc/hosts), so a local override can't fake a match. */
function defaultResolver(): DnsLookup {
  const r = new Resolver({ timeout: 3000, tries: 2 });
  return {
    resolve4: (d) => r.resolve4(d),
    resolve6: (d) => r.resolve6(d),
    resolveNs: (d) => r.resolveNs(d),
    resolve4At: (server, d) => {
      const one = new Resolver({ timeout: 3000, tries: 1 });
      one.setServers([server]);
      return one.resolve4(d);
    },
  };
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

/** Well-known DNS hosts, matched on the nameserver host name. */
const PROVIDERS: [RegExp, string][] = [
  [/\.domaincontrol\.com$/, 'GoDaddy'],
  [/\.cloudflare\.com$/, 'Cloudflare'],
  [/\.awsdns-[\w-]+\.(com|net|org|co\.uk)$/, 'AWS Route 53'],
  [/\.googledomains\.com$|\.google\.com$/, 'Google Cloud DNS'],
  [/\.azure-dns\.(com|net|org|info)$/, 'Azure DNS'],
  [/\.digitalocean\.com$/, 'DigitalOcean'],
  [/\.registrar-servers\.com$/, 'Namecheap'],
  [/\.dns-parking\.com$|\.hostinger\.com$/, 'Hostinger'],
  [/\.hetzner\.(com|de)$/, 'Hetzner'],
  [/\.linode\.com$/, 'Linode (Akamai)'],
  [/\.vultr\.com$/, 'Vultr'],
  [/\.ovh\.net$/, 'OVH'],
  [/\.nsone\.net$/, 'NS1'],
  [/\.vercel-dns\.com$/, 'Vercel'],
  [/\.netlify\.com$/, 'Netlify'],
  [/\.bluehost\.com$/, 'Bluehost'],
  [/\.hostgator\.com$/, 'HostGator'],
  [/\.name-services\.com$|\.enom\.com$/, 'Enom'],
  [/\.worldnic\.com$/, 'Network Solutions'],
  [/\.zoho\.com$/, 'Zoho'],
  [/\.ultradns\.(com|net|org|biz)$/, 'UltraDNS'],
];

export function providerOf(nameservers: string[]): string | null {
  for (const ns of nameservers) {
    const host = ns.toLowerCase().replace(/\.$/, '');
    for (const [re, name] of PROVIDERS) if (re.test(host)) return name;
  }
  return null;
}

/** Finds the nameservers responsible for `domain`, walking up to parent zones (a subdomain usually has none of its own). */
async function findNameservers(domain: string, mine: string[], resolver: DnsLookup): Promise<NameserverInfo | null> {
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const zone = labels.slice(i).join('.');
    const ns = await lookup(() => resolver.resolveNs(zone));
    if (ns.error) return { zone, hosts: [], provider: null, onThisServer: false, status: 'unknown', message: `Could not look up nameservers (${ns.error}).` };
    if (ns.addrs.length === 0) continue;

    const names = [...new Set(ns.addrs.map((n) => n.toLowerCase().replace(/\.$/, '')))].sort();
    const hosts = await Promise.all(
      names.map(async (name) => ({ name, addresses: [...(await lookup(() => resolver.resolve4(name))).addrs, ...(await lookup(() => resolver.resolve6(name))).addrs.map(normalize)] })),
    );
    const provider = providerOf(names);
    const onThisServer = hosts.some((h) => h.addresses.some((a) => mine.includes(a)));
    const list = names.join(', ');

    if (!onThisServer) {
      return {
        zone,
        hosts,
        provider,
        onThisServer,
        status: 'ok',
        message: `DNS for ${zone} is managed ${provider ? `at ${provider}` : 'by another provider'} (${list}). Add or change records there — VNM does not edit DNS.`,
      };
    }

    // Self-hosted DNS: the nameserver is this VPS, so it must actually answer on port 53.
    const ip = hosts.flatMap((h) => h.addresses).find((a) => mine.includes(a))!;
    const probe = await lookup(() => resolver.resolve4At(ip, domain));
    const thisServerAnswers = !probe.error;
    return {
      zone,
      hosts,
      provider,
      onThisServer,
      thisServerAnswers,
      status: thisServerAnswers ? 'ok' : 'warning',
      message: thisServerAnswers
        ? `Nameservers for ${zone} are on this server (${list} → ${ip}), and it answers DNS queries. Records are managed on this VPS.`
        : `Nameservers for ${zone} point to this server (${list} → ${ip}), but it is not answering DNS queries on port 53 (${probe.error}). Lookups for ${zone} may fail.`,
    };
  }
  return { zone: domain, hosts: [], provider: null, onThisServer: false, status: 'unknown', message: 'No nameservers found for this domain. Is it registered?' };
}

/** FR-804: does `domain` resolve to this server, and where is its DNS managed? */
export async function checkDomain(domain: string, server: { host: string; interfaceIps: string[] }, resolver: DnsLookup = defaultResolver()): Promise<DnsCheck> {
  const d = domain.trim().toLowerCase();
  const mine = await serverAddresses(server.host, server.interfaceIps, resolver);
  if (!isValidDomain(d)) return { domain: d, status: 'invalid', addresses: [], serverAddresses: mine, message: 'Not a valid domain name.', nameservers: null };

  const [v4, v6, nameservers] = await Promise.all([lookup(() => resolver.resolve4(d)), lookup(() => resolver.resolve6(d)), findNameservers(d, mine, resolver)]);
  const addresses = [...v4.addrs, ...v6.addrs.map(normalize)];
  const base = { domain: d, addresses, serverAddresses: mine, nameservers };
  const where = nameservers?.provider ? ` at ${nameservers.provider}` : nameservers?.onThisServer ? ' on this server' : '';

  if (addresses.length === 0) {
    const err = v4.error ?? v6.error;
    return err
      ? { ...base, status: 'error', message: `Could not check DNS (${err}). Try again, or check the record at your DNS provider.` }
      : { ...base, status: 'not-found', message: `${d} has no DNS record yet. Add an A record pointing to ${mine[0] ?? 'this server'}${where}.` };
  }

  const matching = addresses.filter((a) => mine.includes(a));
  if (matching.length > 0) {
    const others = addresses.filter((a) => !mine.includes(a));
    return {
      ...base,
      status: 'points-here',
      message: others.length
        ? `${d} → ${matching.join(', ')} (this server), but also ${others.join(', ')}. Some visitors may reach another server.`
        : `${d} → ${matching.join(', ')} (this server).`,
    };
  }
  return {
    ...base,
    status: 'elsewhere',
    message: `${d} points to ${addresses.join(', ')}, not this server (${mine.join(', ') || 'unknown address'}). Change its A record${where} to ${mine[0] ?? 'this server'} so visitors reach this website.`,
  };
}
