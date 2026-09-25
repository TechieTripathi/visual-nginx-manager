import type { Impact, LogSource, ModelIssue, NginxModel, ParsedLine, Risk } from '@vnm/nginx';

export type { Impact, Risk };

export type { NginxModel, Website, ServerBlock, Route, ManagementLevel } from '@vnm/nginx';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'x-vnm-request': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  // A session that ended (logout elsewhere, expiry, deactivation): tell the app to show the login page.
  if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('vnm:unauthenticated'));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data);
  return data as T;
}

export type Permission = 'servers.view' | 'changes.low' | 'changes.medium' | 'changes.high' | 'servers.all' | 'servers.manage' | 'users.manage' | 'audit.view';

export interface UserInfo {
  id: string;
  email: string;
  name: string;
  role: string;
  status: 'active' | 'disabled';
  lastLoginAt?: string;
  createdAt?: string;
}

/** GET /auth/me */
export interface MeInfo {
  user: UserInfo;
  roleLabel: string;
  permissions: Permission[];
  allServers: boolean;
  serverCount: number;
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  summary: string;
  actor: { name: string; email: string } | null;
  server: { id: string; name: string } | null;
  ip?: string;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => request<T>('POST', p, b),
  patch: <T>(p: string, b: unknown) => request<T>('PATCH', p, b),
  put: <T>(p: string, b: unknown) => request<T>('PUT', p, b),
  del: (p: string) => request<void>('DELETE', p),
};

export type Privilege = 'unknown' | 'root' | 'sudo' | 'sudo-password' | 'none';

export interface ServerInfo {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: 'key' | 'password';
  hasPassphrase: boolean;
  hostKey: { algorithm: string; fingerprint: string; trustedAt: string } | null;
  privilege: Privilege;
  lastConnectedAt?: string;
  sudoPasswordSet?: boolean;
  disabled?: boolean;
}

export interface TestResult {
  reachable: { ok: boolean; message: string };
  hostKey?: { status: 'trusted' | 'unknown' | 'changed'; algorithm: string; fingerprint: string; expected?: string };
  auth?: { ok: boolean; message: string };
  privilege?: { level: Privilege; canWrite: boolean; message: string };
}

export interface SnapshotInfo {
  id: string;
  finishedAt: string;
  system: Record<string, string>;
  nginx: {
    installed: boolean;
    running: boolean;
    version?: string;
    binary?: string;
    confPath?: string;
    serviceManager?: string;
    testOutput?: string;
  };
  listeners: { address: string; port: number; process?: string }[];
  model: NginxModel | null;
  problems: string[];
  files: { path: string; realPath: string; loaded: boolean; utf8: boolean; error?: string; lines: number }[];
  canWrite: boolean;
  privilege: Privilege;
  /** Who manages Nginx here; VNM is read-only unless it is "native" (FR-404). */
  environment: EnvironmentInfo | null;
  certificates: CertificateView[];
  /** Certificates and logs were read in this discovery (false for older discoveries). */
  observed: boolean;
  /** Expiry alert thresholds (days): expiring, soon, critical. */
  alertDays?: [number, number, number];
  logs: LogSource[];
}

export type { ModelIssue, LogSource, ParsedLine };

export interface EnvironmentInfo {
  manager: 'native' | 'docker' | 'panel' | 'unknown';
  name?: string;
  evidence: string[];
  canModify: boolean;
  reason: string;
}

export type ExpiryLevel = 'valid' | 'expiring' | 'soon' | 'critical' | 'expired';

export interface CertificateView {
  path: string;
  state: 'ok' | 'missing' | 'unreadable' | 'invalid';
  subject?: string;
  names: string[];
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  fingerprint?: string;
  selfSigned?: boolean;
  chainLength?: number;
  letsEncryptName?: string;
  renewal?: string;
  /** When certbot's timer next runs. */
  nextRenewalCheck?: string;
  websites: { id: string; name: string; uncovered: string[] }[];
  error?: string;
  expiry: { daysLeft: number; level: ExpiryLevel } | null;
  /** Where it came from, and so how VNM treats it. */
  source?: CertificateSource;
}

export interface CertificateSource {
  kind: 'letsencrypt' | 'vnm' | 'server' | 'external';
  label: string;
  external: boolean;
  autoRenew: boolean | null;
  renewalNote: string;
}

export type HttpsOption = { ok: true } | { ok: false; reason: string };

/** GET /servers/:id/websites/:wid/https — what a website's HTTPS looks like and what can be done. */
export interface HttpsAnalysisInfo {
  websiteId: string;
  name: string;
  domains: string[];
  mode: 'enable' | 'replace';
  https: boolean;
  httpToHttps: boolean;
  blocks: { serverId: string; file: string; line: number; domains: string[]; listen: string[]; tls: boolean; redirectOnly: boolean; redirectsToHttps: boolean; certificate?: string; certificateFrom?: 'block' | 'http' | 'shared-file'; sharedFile?: string; certbot: boolean }[];
  detected: string[];
  current: (Partial<CertificateView> & { path: string })[];
  sharedWith: string[];
  affected: { serverBlocks: number; certificates: number };
  options: { letsencrypt: HttpsOption; upload: HttpsOption; existing: HttpsOption; renew: HttpsOption & { path?: string } };
  external: { label: string; note: string } | null;
}

export interface LogSourceInfo extends LogSource {
  size: number | null;
  modified: string | null;
}

export type ChangeStatus = 'previewed' | 'running' | 'applied' | 'applied-with-warnings' | 'partially-applied' | 'failed' | 'rolled-back' | 'rollback-failed' | 'cancelled';

export interface Step {
  step: string;
  status: 'running' | 'ok' | 'warning' | 'failed' | 'skipped';
  detail?: string;
  at?: string;
}

export interface ChangeInfo {
  id: string;
  serverId: string;
  summary: string;
  diff: string;
  warnings: string[];
  files: { path: string; action: 'create' | 'modify' | 'delete'; symlink?: { link: string; target: string } }[];
  status: ChangeStatus;
  steps: Step[];
  error?: string;
  backupDir?: string;
  restoreOf?: string;
  /** Text to type before Apply (server name for stop/restart, domain for delete). */
  confirmText?: string;
  kind?: string;
  /** What else the change affects, and how risky it is (computed by the planner). */
  impact?: Impact;
  risk?: Risk;
  /** Certificate changes: current → new certificate (metadata only). */
  certificate?: CertificateChangeInfo;
  createdBy?: { name: string; email: string };
  appliedBy?: { name: string; email: string };
  /** Whether your role may apply it (the API checks again). */
  canApply?: boolean;
  applyBlockedReason?: string;
  createdAt: string;
}

export interface CertificateChangeInfo {
  current: { path: string; subject?: string; issuer?: string; names: string[]; validTo?: string; source?: string; sharedWith: string[] }[];
  next: { path: string; subject?: string; issuer?: string; names: string[]; validFrom?: string; validTo?: string; source: string };
  serverBlocks: number;
}

export interface DnsCheck {
  domain: string;
  status: 'points-here' | 'elsewhere' | 'not-found' | 'error' | 'invalid';
  addresses: string[];
  serverAddresses: string[];
  message: string;
  nameservers: {
    zone: string;
    hosts: { name: string; addresses: string[] }[];
    provider: string | null;
    onThisServer: boolean;
    thisServerAnswers?: boolean;
    status: 'ok' | 'warning' | 'unknown';
    message: string;
  } | null;
}

export interface TargetInput {
  scheme: 'http' | 'https';
  host: string;
  port: number;
}

export type ChangeRequest =
  | { kind: 'set-proxy-target'; routeId: string; target: TargetInput }
  | { kind: 'create-reverse-proxy'; domain: string; target: TargetInput; directory?: string }
  | { kind: 'remove-route'; routeId: string }
  | { kind: 'disable-website' | 'enable-website' | 'delete-website'; websiteId: string };

export type ServiceAction = 'reload' | 'restart' | 'start' | 'stop';
