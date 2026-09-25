/**
 * Configuration templates for things VNM creates from scratch: new websites, backend pools and
 * TCP/UDP proxies. Every value is validated before it is written.
 */
import { ChangeRefused } from './changes.js';
import { formatTarget, isSafePath, isValidDomain, isValidFastcgi, isValidHostPort, isValidName, isValidRedirectUrl, validateTarget, type TargetInput } from './validate.js';

const HEADER = '# Created by Visual Nginx Manager';

function domains(list: string[]): string {
  const clean = list.map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (!clean.length) throw new ChangeRefused('Enter at least one domain.');
  for (const d of clean) if (!isValidDomain(d)) throw new ChangeRefused(`"${d}" is not a valid domain name.`);
  return clean.join(' ');
}

const listen80 = ['    listen 80;', '    listen [::]:80;'];

export const PROXY_HEADERS = [
  'proxy_set_header Host $host;',
  'proxy_set_header X-Real-IP $remote_addr;',
  'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
  'proxy_set_header X-Forwarded-Proto $scheme;',
];

export const WEBSOCKET_LINES = ['proxy_http_version 1.1;', 'proxy_set_header Upgrade $http_upgrade;', 'proxy_set_header Connection "upgrade";'];

export function reverseProxySite(opts: { domains: string[]; target: TargetInput; websocket?: boolean }): string {
  const errors = validateTarget(opts.target);
  if (errors.length) throw new ChangeRefused(errors.join('; '));
  const extra = opts.websocket ? WEBSOCKET_LINES.slice(1) : [];
  return [
    HEADER,
    'server {',
    ...listen80,
    `    server_name ${domains(opts.domains)};`,
    '',
    '    location / {',
    `        proxy_pass ${formatTarget(opts.target, '')};`,
    '        proxy_http_version 1.1;',
    ...PROXY_HEADERS.map((l) => `        ${l}`),
    ...extra.map((l) => `        ${l}`),
    '    }',
    '}',
    '',
  ].join('\n');
}

export function staticSite(opts: { domains: string[]; root: string; spa?: boolean }): string {
  if (!isSafePath(opts.root)) throw new ChangeRefused(`"${opts.root}" is not a safe absolute directory path.`);
  return [
    HEADER,
    'server {',
    ...listen80,
    `    server_name ${domains(opts.domains)};`,
    `    root ${opts.root};`,
    '    index index.html index.htm;',
    '',
    '    location / {',
    `        try_files $uri $uri/ ${opts.spa ? '/index.html' : '=404'};`,
    '    }',
    '}',
    '',
  ].join('\n');
}

export function redirectSite(opts: { domains: string[]; to: string; code: 301 | 302 | 307 | 308; keepPath: boolean }): string {
  const to = opts.to.replace(/\/+$/, '');
  if (!isValidRedirectUrl(to)) throw new ChangeRefused(`"${opts.to}" is not a valid http(s) URL.`);
  if (![301, 302, 307, 308].includes(opts.code)) throw new ChangeRefused('Redirect status must be 301, 302, 307 or 308.');
  return [HEADER, 'server {', ...listen80, `    server_name ${domains(opts.domains)};`, `    return ${opts.code} ${to}${opts.keepPath && !to.endsWith('$request_uri') ? '$request_uri' : ''};`, '}', ''].join('\n');
}

export function phpSite(opts: { domains: string[]; root: string; fastcgi: string }): string {
  if (!isSafePath(opts.root)) throw new ChangeRefused(`"${opts.root}" is not a safe absolute directory path.`);
  if (!isValidFastcgi(opts.fastcgi)) throw new ChangeRefused(`"${opts.fastcgi}" is not a valid PHP-FPM socket or address.`);
  return [
    HEADER,
    'server {',
    ...listen80,
    `    server_name ${domains(opts.domains)};`,
    `    root ${opts.root};`,
    '    index index.php index.html;',
    '',
    '    location / {',
    '        try_files $uri $uri/ /index.php?$query_string;',
    '    }',
    '',
    '    location ~ \\.php$ {',
    '        try_files $uri =404;',
    '        fastcgi_split_path_info ^(.+\\.php)(/.+)$;',
    `        fastcgi_pass ${opts.fastcgi};`,
    '        fastcgi_index index.php;',
    '        include fastcgi_params;',
    '        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;',
    '        fastcgi_param PATH_INFO $fastcgi_path_info;',
    '    }',
    '',
    '    location ~ /\\.(?!well-known) {',
    '        deny all;',
    '    }',
    '}',
    '',
  ].join('\n');
}

export interface UpstreamSpec {
  name: string;
  method: 'round_robin' | 'least_conn' | 'ip_hash';
  members: { address: string; weight?: number; backup?: boolean; maxFails?: number; failTimeout?: string }[];
  keepalive?: number;
}

/** Lines of an upstream block (4-space nesting, re-indented by EditSet). */
export function upstreamLines(u: UpstreamSpec): string[] {
  if (!isValidName(u.name)) throw new ChangeRefused(`"${u.name}" is not a valid pool name (letters, digits, underscore).`);
  if (!u.members.length) throw new ChangeRefused('A backend pool needs at least one server.');
  const lines = [`upstream ${u.name} {`];
  if (u.method !== 'round_robin') lines.push(`    ${u.method};`);
  for (const m of u.members) {
    if (!isValidHostPort(m.address)) throw new ChangeRefused(`"${m.address}" is not a valid host:port.`);
    if (m.weight !== undefined && !(Number.isInteger(m.weight) && m.weight >= 1 && m.weight <= 100)) throw new ChangeRefused('Weight must be 1–100.');
    if (m.maxFails !== undefined && !(Number.isInteger(m.maxFails) && m.maxFails >= 0 && m.maxFails <= 100)) throw new ChangeRefused('Max fails must be 0–100.');
    if (m.failTimeout !== undefined && !/^\d{1,4}[smh]?$/.test(m.failTimeout)) throw new ChangeRefused('Fail timeout must look like 10s.');
    const p = [m.address, m.weight && m.weight !== 1 ? `weight=${m.weight}` : '', m.maxFails !== undefined ? `max_fails=${m.maxFails}` : '', m.failTimeout ? `fail_timeout=${m.failTimeout}` : '', m.backup ? 'backup' : ''].filter(Boolean);
    lines.push(`    server ${p.join(' ')};`);
  }
  if (u.keepalive) {
    if (!(Number.isInteger(u.keepalive) && u.keepalive >= 1 && u.keepalive <= 1024)) throw new ChangeRefused('Keep-alive connections must be 1–1024.');
    lines.push(`    keepalive ${u.keepalive};`);
  }
  lines.push('}');
  return lines;
}

/** Lines of a stream server (TCP or UDP proxy). */
export function streamServerLines(opts: { port: number; udp: boolean; target: string; timeout?: string }): string[] {
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) throw new ChangeRefused('Listen port must be 1–65535.');
  if (!isValidHostPort(opts.target) && !isValidName(opts.target)) throw new ChangeRefused(`"${opts.target}" is not a valid host:port or pool name.`);
  if (opts.timeout && !/^\d{1,5}[smh]?$/.test(opts.timeout)) throw new ChangeRefused('Timeout must look like 10m.');
  return ['server {', `    listen ${opts.port}${opts.udp ? ' udp' : ''};`, `    proxy_pass ${opts.target};`, ...(opts.timeout ? [`    proxy_timeout ${opts.timeout};`] : []), '}'];
}
