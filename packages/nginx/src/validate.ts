/**
 * Strict validators for values VNM writes into Nginx config. Anything accepted here is safe to
 * place unquoted in a directive: no whitespace, `;`, `{`, `}`, `#`, quotes, `$` or backslashes.
 */

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DOMAIN_RE = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+${LABEL}$`);
const HOSTNAME_RE = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)*${LABEL}$`);
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_RE = /^\[[0-9a-f:.]{2,45}\]$/i;
const PATH_RE = /^\/[A-Za-z0-9._~/-]*$/;

export function isValidDomain(d: string): boolean {
  return DOMAIN_RE.test(d);
}

export function isValidHost(h: string): boolean {
  return IPV4_RE.test(h) || IPV6_RE.test(h) || HOSTNAME_RE.test(h.toLowerCase());
}

export function isValidPort(p: number): boolean {
  return Number.isInteger(p) && p >= 1 && p <= 65535;
}

export function isValidUrlPath(p: string): boolean {
  return PATH_RE.test(p) && !p.includes('..');
}

export interface TargetInput {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  /** Optional URI part of proxy_pass (e.g. "/"). Omit to keep the existing one. */
  path?: string;
}

export function validateTarget(t: TargetInput): string[] {
  const errors: string[] = [];
  if (t.scheme !== 'http' && t.scheme !== 'https') errors.push('scheme must be http or https');
  if (!isValidHost(t.host)) errors.push(`invalid host "${t.host}"`);
  if (!isValidPort(t.port)) errors.push(`invalid port "${t.port}"`);
  if (t.path !== undefined && t.path !== '' && !isValidUrlPath(t.path)) errors.push(`invalid path "${t.path}"`);
  return errors;
}

export function formatTarget(t: TargetInput, keepPath = ''): string {
  return `${t.scheme}://${t.host}:${t.port}${t.path ?? keepPath}`;
}
