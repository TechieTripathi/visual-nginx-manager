import { randomBytes } from 'node:crypto';
import { ACME_WEBROOT, applyPlanInMemory, ChangeRefused, factsDiff, httpsAnalysis, impactOf, isValidDomain, planChange, semanticDiff, type Analysis, type ChangePlan, type ChangeRequest, type DiffEntry, type FactChange } from '@vnm/nginx';
import { CertificateRejected, checkCustomCertificate, covers, expiryOf, storageRoot, type CertificateInfo } from './certs.js';
import { config } from './config.js';
import { encrypt } from './crypto.js';
import { createTwoFilesPatch } from 'diff';
import type { Types } from 'mongoose';
import { analysisFromSnapshot, discover, sha256, type NginxInfo, type SnapshotFile } from './discovery.js';
import { checkDomain } from './dns.js';
import { certificatesView } from './observe.js';
import { pfxToPem } from './pfx.js';
import { reachPort80 } from './reach.js';
import type { EnvironmentInfo } from './environment.js';
import { Change, Snapshot, type ServerDoc } from './models.js';
import { simulate, type Phase, type PlannedFile } from './pipeline.js';
import { getSession } from './ssh/sessions.js';

export async function runDiscovery(server: ServerDoc) {
  const startedAt = new Date();
  const session = await getSession(server);
  const result = await discover(session.remote);
  return Snapshot.create({
    serverId: server._id,
    startedAt,
    finishedAt: new Date(),
    system: result.system,
    nginx: result.nginx,
    ports: result.listeners,
    files: result.files,
    model: result.analysis?.model ?? null,
    problems: result.problems,
    environment: result.environment,
    certificates: result.certificates,
    logs: result.logs,
    logFormats: result.logFormats,
  });
}

/**
 * FR-404: VNM never changes configuration that another system owns (hosting panel, Docker, a
 * "do not edit" generator). Enforced here, for every kind of change, not just in the UI.
 */
export function assertModifiable(snap: { environment?: unknown } | null | undefined): void {
  const env = snap?.environment as EnvironmentInfo | undefined;
  if (env && !env.canModify) throw new ChangeRefused(`VNM is read-only on this server: ${env.reason}`);
}

export const latestSnapshot = (serverId: Types.ObjectId) => Snapshot.findOne({ serverId }).sort({ finishedAt: -1 });

function unifiedDiff(files: PlannedFile[]): string {
  return files
    .map((f) => {
      if (f.nonConfig) return `# new file ${f.path} (${f.mode === '0600' ? 'private key, mode 0600 — content hidden' : 'certificate'})\n`;
      if (f.linkOnly) return `# ${f.delete ? 'Remove' : 'Create'} symlink ${f.symlink?.link} -> ${f.symlink?.target}\n# (the file itself is not changed)\n`;
      return createTwoFilesPatch(f.before === null ? '/dev/null' : f.path, f.delete ? '/dev/null' : f.path, f.before ?? '', f.delete ? '' : f.after, '', '', { context: 3 });
    })
    .join('\n');
}

/** Drift baseline: what each touched path must look like when the change is applied (null = must not exist). */
function baseHashes(files: PlannedFile[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of files) {
    const hash = f.before === null ? null : sha256(f.before);
    out[f.path] = hash;
    // Symlinks are read through to their target, so an existing link hashes like the file.
    if (f.symlink) out[f.symlink.link] = hash;
  }
  return out;
}

export class NotReady extends Error {}

export async function createChange(server: ServerDoc, request: ChangeRequest) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');
  assertModifiable(snap);
  const analysis = analysisFromSnapshot(snap as never);
  const plan = planChange(analysis, request);
  const files: PlannedFile[] = plan.changes;

  const session = await getSession(server);
  const warnings = [...plan.warnings];
  if (!session.remote.canWrite) warnings.push('This connection is read-only: you can preview, but not apply.');
  if ('target' in request) {
    const target = request.target;
    const listening = (snap.ports as { port: number }[] | null)?.some((l) => l.port === target.port);
    if (['127.0.0.1', 'localhost', '[::1]'].includes(target.host) && !listening) warnings.push(`Nothing is currently listening on ${target.host}:${target.port}.`);
  }
  // Deleting a website needs its name typed, high-risk changes the server name (checked again by the API).
  const confirmText = plan.confirmText === 'confirm' ? server.name : plan.confirmText;
  if (request.kind === 'create-reverse-proxy') {
    const dns = await domainCheck(server, request.domain);
    if (dns.status !== 'points-here') warnings.push(`DNS: ${dns.message}`);
    else if (dns.addresses.length > dns.addresses.filter((a) => dns.serverAddresses.includes(a)).length) warnings.push(`DNS: ${dns.message}`);
    if (dns.nameservers?.status === 'warning') warnings.push(`Nameservers: ${dns.nameservers.message}`);
  }

  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request,
    summary: plan.summary,
    diff: unifiedDiff(files),
    warnings,
    files,
    expected: plan.expected,
    expectedFacts: plan.facts,
    impact: plan.impact,
    risk: plan.risk,
    baseHashes: baseHashes(files),
    ...(confirmText ? { confirmText } : {}),
  });
}

export type ServiceAction = 'reload' | 'restart' | 'start' | 'stop';

const SERVICE_TEXT: Record<ServiceAction, { summary: string; warning: string }> = {
  reload: { summary: 'Reload Nginx', warning: 'Applies the configuration on disk without dropping connections. nginx -t runs first.' },
  restart: { summary: 'Restart Nginx', warning: 'Restart stops and starts Nginx: every website on this server is briefly unavailable. nginx -t runs first.' },
  start: { summary: 'Start Nginx', warning: 'Starts Nginx with the configuration on disk. nginx -t runs first.' },
  stop: { summary: 'Stop Nginx', warning: 'Stop takes EVERY website on this server offline until Nginx is started again.' },
};

/** FR-1301/1302: a service action is recorded and run like a change, without file edits. */
export async function createServiceChange(server: ServerDoc, action: ServiceAction) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.nginx) throw new NotReady('Run discovery first.');
  assertModifiable(snap);
  if (!(snap.nginx as NginxInfo).installed) throw new ChangeRefused('Nginx is not installed on this server.');
  const t = SERVICE_TEXT[action];
  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request: { kind: 'service', action },
    summary: `${t.summary} on ${server.name}`,
    diff: '',
    warnings: [t.warning],
    files: [],
    expected: [],
    baseHashes: {},
    ...(action === 'stop' || action === 'restart' ? { confirmText: server.name } : {}),
  });
}

/** Checks where `domain` points, compared with this server's addresses from the latest discovery. */
export async function domainCheck(server: ServerDoc, domain: string) {
  const snap = await latestSnapshot(server._id);
  const ips = String((snap?.system as { addresses?: string } | undefined)?.addresses ?? '')
    .split(/\s+/)
    .filter(Boolean);
  return checkDomain(domain, { host: server.host, interfaceIps: ips });
}

export interface HttpsInput {
  websiteId: string;
  /** Let's Encrypt, pasted PEM, an uploaded .pfx/.p12, or a certificate already on the server. */
  method: 'letsencrypt' | 'custom' | 'pfx' | 'existing';
  email?: string;
  certificate?: string;
  privateKey?: string;
  /** Optional CA / intermediate certificates, if not included with `certificate`. */
  chain?: string;
  /** Base64 of the .pfx/.p12 file, and its password (never stored). */
  pfx?: string;
  pfxPassword?: string;
  /** For `existing`: a certificate path from the latest discovery. */
  certificatePath?: string;
  /** Enabling only; replacing a certificate keeps the site's ports and redirects as they are. */
  redirect: boolean;
  /** The user confirmed replacing a certificate another tool manages (spec §14). */
  acknowledgeExternal?: boolean;
}

type Option = { ok: true } | { ok: false; reason: string };
const attempt = (fn: () => unknown): Option => {
  try {
    fn();
    return { ok: true };
  } catch (e) {
    if (e instanceof ChangeRefused) return { ok: false, reason: e.message.replace(/^Safety check failed: /, '') };
    throw e;
  }
};

/**
 * HTTPS analysis of a website (certificate spec §12): its blocks, current certificates with source
 * and expiry, who else shares them, and which ways of adding/replacing a certificate would work.
 * Nothing is planned or stored; the planners are only dry-run with placeholder paths.
 */
export async function websiteHttps(server: ServerDoc, websiteId: string) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');
  const analysis = analysisFromSnapshot(snap as never);
  const h = httpsAnalysis(analysis, websiteId);
  const w = analysis.model.websites.find((x) => x.id === websiteId)!;
  const certs = certificatesView(snap);
  const current = h.certificates.map((p) => certs.find((c) => c.path === p) ?? { path: p, state: 'unknown' as const, names: [], websites: [], expiry: null, source: null });
  const sharedWith = [...new Set(current.flatMap((c) => c.websites.filter((x) => x.id !== websiteId).map((x) => x.name)))];
  const mode = w.https ? ('replace' as const) : ('enable' as const);
  const env = snap.environment as { canModify?: boolean; reason?: string } | undefined;
  const placeholder = { certificate: `${config.sslDir}/check/fullchain.pem`, key: `${config.sslDir}/check/privkey.pem` };
  const own: Option =
    env && env.canModify === false
      ? { ok: false, reason: env.reason ?? 'VNM is read-only on this server.' }
      : mode === 'replace'
        ? attempt(() => planChange(analysis, { kind: 'replace-certificate', websiteId, ...placeholder }))
        : attempt(() => planChange(analysis, { kind: 'enable-https-config', websiteId, ...placeholder, redirect: true, acme: false }));
  const currentLe = current.find((c) => c.source?.kind === 'letsencrypt');
  const letsencrypt: Option = !own.ok
    ? own
    : currentLe
      ? { ok: false, reason: 'The site already uses a Let\'s Encrypt certificate; use Renew now instead.' }
      : w.domains.some((d) => d.includes('*'))
        ? { ok: false, reason: 'Wildcard names need a DNS challenge, which VNM does not support.' }
        : attempt(() => planChange(analysis, { kind: 'add-acme-location', websiteId }));
  const renew: Option & { path?: string } =
    env && env.canModify === false
      ? { ok: false, reason: env.reason ?? 'VNM is read-only on this server.' }
      : currentLe
        ? { ok: true, path: currentLe.path }
        : { ok: false, reason: 'Only Let\'s Encrypt certificates can be renewed by VNM.' };
  const tlsBlocks = h.blocks.filter((b) => b.tls).length;
  const httpBlocks = h.blocks.filter((b) => !b.tls && !b.redirectOnly).length;
  const external = current.find((c) => c.source?.external);
  return {
    ...h,
    domains: w.domains.filter((d) => d !== '_'),
    mode,
    https: w.https,
    httpToHttps: w.httpToHttps,
    current,
    sharedWith,
    affected: { serverBlocks: mode === 'replace' ? tlsBlocks : httpBlocks, certificates: current.length },
    options: { letsencrypt, upload: own, existing: own, renew },
    external: external?.source ? { label: external.source.label, note: external.source.renewalNote } : null,
  };
}

/**
 * The private key that goes with a certificate already on the server. Taken only from the
 * configuration (another block pairing them) or certbot's layout; never chosen by the user.
 */
export function keyForCertificate(a: Analysis, certPath: string): string | undefined {
  const pairs = a.model.servers.filter((s) => s.ssl.certificate === certPath && s.ssl.key).sort((x, y) => Number(y.enabled) - Number(x.enabled));
  if (pairs[0]) return pairs[0].ssl.key;
  const live = config.letsencryptLive.replace(/\/+$/, '') + '/';
  const name = certPath.startsWith(live) ? /^([A-Za-z0-9._-]+)\/(?:fullchain|cert)\.pem$/.exec(certPath.slice(live.length))?.[1] : undefined;
  return name ? `${live}${name}/privkey.pem` : undefined;
}

const EMAIL = /^[^\s@]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/i;

/**
 * Everything Let's Encrypt needs before VNM asks it for a certificate (certificate spec §4): certbot
 * installed, Nginx listening on port 80, no other server block answering the names on port 80, DNS
 * pointing here, and port 80 reachable from outside. Refuses with what to fix; returns warnings.
 */
async function letsEncryptPrechecks(server: ServerDoc, snap: { ports?: unknown }, analysis: Analysis, websiteIds: string[], domains: string[]): Promise<string[]> {
  const warnings: string[] = [];
  const wild = domains.filter((d) => d.includes('*'));
  if (wild.length) throw new ChangeRefused(`${wild.join(', ')} is a wildcard name. Let's Encrypt issues wildcards only with a DNS challenge, which VNM does not support. Use your own certificate instead.`);
  const session = await getSession(server);
  const version = await session.remote.run(['certbot', '--version']);
  if (version.code !== 0) {
    throw new ChangeRefused('certbot is not installed on this server. Install it with "sudo apt install certbot" (Ubuntu/Debian), then try again. VNM does not install software for you.');
  }
  const listeners = (snap.ports as { port: number; process?: string }[] | undefined) ?? [];
  if (listeners.length && !listeners.some((l) => l.port === 80)) {
    throw new ChangeRefused("Nothing on this server listens on port 80, where Let's Encrypt checks the domain. Nginx needs a server block with \"listen 80\" for these names.");
  }
  for (const d of domains) {
    // Two blocks claiming a name on port 80: Nginx uses only one ("conflicting server name"), which may not serve the challenge.
    const on80 = analysis.model.servers.filter((s) => s.enabled && s.domains.includes(d) && s.listen.some((l) => !l.ssl && !l.unix && (l.port ?? 80) === 80));
    if (on80.length > 1) {
      throw new ChangeRefused(`${on80.length} server blocks answer ${d} on port 80 (${on80.map((s) => `${s.source.file}:${s.source.line}`).join(', ')}), so Let's Encrypt's check could reach the wrong one. Remove or merge the extra block first.`);
    }
  }
  // Let's Encrypt must reach this server for every name, or issuance fails (and counts against rate limits).
  const checks = await Promise.all(domains.map((d) => domainCheck(server, d)));
  const bad = checks.filter((c) => c.status !== 'points-here');
  if (bad.length) throw new ChangeRefused(`Let's Encrypt could not validate ${bad.map((b) => b.domain).join(', ')} yet: ${bad.map((b) => b.message).join(' ')}`);
  for (const c of checks) if (c.addresses.some((a) => !c.serverAddresses.includes(a))) warnings.push(`DNS: ${c.message}`);
  const reach = await Promise.all(domains.map(async (d) => ({ d, r: await reachPort80(d) })));
  for (const { d, r } of reach.filter((x) => !x.r.ok)) {
    warnings.push(`Could not reach http://${d} from this computer: ${r.reason}. If port 80 is closed to the internet, Let's Encrypt will fail too (only the harmless challenge location would stay).`);
  }
  return warnings;
}

const certbotArgs = (certName: string, domains: string[], email: string | undefined, force: boolean) => [
  'certonly', '--webroot', '-w', ACME_WEBROOT, '--cert-name', certName,
  ...domains.flatMap((d) => ['-d', d]),
  '--non-interactive', '--agree-tos', force ? '--force-renewal' : '--keep-until-expiring',
  // Renewals must reload Nginx, or renewed certificates are never served.
  '--deploy-hook', 'systemctl reload nginx',
  ...(email ? ['-m', email] : ['--register-unsafely-without-email']),
  ...(process.env.VNM_LE_STAGING ? ['--test-cert'] : []),
];

/** FR-902/903/906: enable HTTPS with Let's Encrypt (3 steps) or with the operator's own certificate. */
export async function createHttpsChange(server: ServerDoc, input: HttpsInput) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');
  assertModifiable(snap);
  const analysis = analysisFromSnapshot(snap as never);
  const w = analysis.model.websites.find((x) => x.id === input.websiteId);
  if (!w) throw new ChangeRefused('Website not found. Refresh and try again.');
  const domains = w.domains.filter((d) => isValidDomain(d));
  if (domains.length === 0) throw new ChangeRefused(`${w.name} has no domain name that can go on a certificate.`);
  const session = await getSession(server);
  if (!session.remote.canWrite) throw new ChangeRefused('This connection is read-only, so HTTPS cannot be set up.');
  const warnings: string[] = [];
  const certName = domains.includes(w.name) ? w.name : domains[0]!;
  let phases: Phase[];
  let summary: string;
  /** The certificate the site will use, for the Current → New review (never key material). */
  let next: { subject?: string; issuer?: string; names: string[]; validFrom?: string; validTo?: string; path: string; source: string };

  // A site that already has HTTPS gets its certificate replaced; ports and redirects stay as they are.
  const replacing = w.https;
  if (replacing && !input.acknowledgeExternal) {
    const inUse = new Set(httpsAnalysis(analysis, w.id).certificates);
    const ext = certificatesView(snap).find((c) => inUse.has(c.path) && c.source.external);
    if (ext) {
      throw new ChangeRefused(`The current certificate is managed by ${ext.source.label}. ${ext.source.renewalNote} Confirm that this site should stop using it, then try again.`);
    }
  }
  const title = replacing ? 'Replace certificate' : 'Enable HTTPS';
  const redirectNote = !replacing && input.redirect ? ', redirect HTTP → HTTPS' : '';
  const planFor = (certificate: string, key: string): ChangePlan =>
    replacing
      ? planChange(analysis, { kind: 'replace-certificate', websiteId: w.id, certificate, key })
      : planChange(analysis, { kind: 'enable-https-config', websiteId: w.id, certificate, key, redirect: input.redirect, acme: false });
  let configPlan: ChangePlan | undefined;
  const configPhase = (plan: ChangePlan, extra: PlannedFile[] = [], mkdirs?: Phase['mkdirs']): Phase => {
    configPlan = plan;
    const files = [...extra, ...plan.changes];
    warnings.push(...plan.warnings);
    return { title, files, expected: plan.expected, expectedFacts: plan.facts, baseHashes: baseHashes(files), ...(mkdirs ? { mkdirs } : {}) };
  };

  if (input.method === 'letsencrypt') {
    if (input.email && !EMAIL.test(input.email)) throw new ChangeRefused(`"${input.email}" is not a valid email address.`);
    if (replacing) {
      const inUse = new Set(httpsAnalysis(analysis, w.id).certificates);
      const le = certificatesView(snap).find((c) => inUse.has(c.path) && c.source.kind === 'letsencrypt');
      if (le) throw new ChangeRefused(`${w.name} already uses a Let's Encrypt certificate. Use Renew now on the Certificates page instead.`);
    }
    warnings.push(...(await letsEncryptPrechecks(server, snap, analysis, [w.id], domains)));
    const planA = planChange(analysis, { kind: 'add-acme-location', websiteId: w.id });

    const a1 = planA.changes.length ? applyPlanInMemory(analysis, planA) : analysis;
    const w1 = a1.model.websites.find((x) => x.enabled && x.name === w.name)!;
    const live = `${config.letsencryptLive}/${certName}`;
    const planB = replacing
      ? planChange(a1, { kind: 'replace-certificate', websiteId: w1.id, certificate: `${live}/fullchain.pem`, key: `${live}/privkey.pem` })
      : planChange(a1, { kind: 'enable-https-config', websiteId: w1.id, certificate: `${live}/fullchain.pem`, key: `${live}/privkey.pem`, redirect: input.redirect, acme: true });
    warnings.push(...planB.warnings.filter((x) => !/Let's Encrypt one/.test(x)));
    configPlan = planB;
    phases = [
      ...(planA.changes.length ? [{ title: 'Challenge location', files: planA.changes, expected: planA.expected, expectedFacts: planA.facts, baseHashes: baseHashes(planA.changes) }] : []),
      { title: 'Certificate', certbot: certbotArgs(certName, domains, input.email, false), mkdirs: [{ path: ACME_WEBROOT, mode: '0755' as const }] },
      { title, files: planB.changes, expected: planB.expected, expectedFacts: planB.facts, baseHashes: baseHashes(planB.changes), servedCertificate: { fingerprint: 'issued', domains } },
    ];
    next = { names: domains, path: `${live}/fullchain.pem`, source: "Let's Encrypt (issued during the change, valid 90 days, renewed automatically)" };
    summary = `${replacing ? 'Replace the certificate of' : 'Enable HTTPS for'} ${w.name} with Let's Encrypt (${domains.join(', ')})${redirectNote}`;
    if (!input.email) warnings.push('No email given: Let\'s Encrypt cannot warn you if renewal ever fails.');
  } else if (input.method === 'existing') {
    const path = input.certificatePath ?? '';
    const known = ((snap.certificates as CertificateInfo[] | undefined) ?? []).find((c) => c.path === path);
    if (!known) throw new ChangeRefused('That certificate is not among the ones found on this server. Refresh discovery and pick it again.');
    if (known.state !== 'ok') throw new ChangeRefused(`That certificate can't be used: ${known.error ?? 'it could not be read'}.`);
    const expiry = expiryOf(known.validTo, new Date(), config.alertDays);
    if (!expiry || expiry.level === 'expired') throw new ChangeRefused('That certificate has expired.');
    const key = keyForCertificate(analysis, path);
    if (!key) throw new ChangeRefused('VNM cannot tell which private key belongs to that certificate (no other site uses it). Upload the certificate and key instead.');
    // Coverage comes from the certificate's own names (SAN/CN), never from its file name.
    const missing = domains.filter((d) => !known.names.some((n) => covers(n, d)));
    if (missing.length) {
      throw new ChangeRefused(`That certificate does not cover ${missing.join(', ')} (it is for ${known.names.join(', ') || 'no names'}), so browsers would show a security error. Pick a certificate that covers every name of ${w.name}, or upload one.`);
    }
    if (expiry.level !== 'valid') warnings.push(`The certificate expires in ${expiry.daysLeft} days.`);
    if (path.startsWith(config.letsencryptLive.replace(/\/+$/, '') + '/')) warnings.push('This is a Let\'s Encrypt certificate: certbot renews it only for the names it was issued for.');
    phases = [{ ...configPhase(planFor(path, key)), ...(known.fingerprint ? { servedCertificate: { fingerprint: known.fingerprint, domains } } : {}) }];
    next = { subject: known.subject, issuer: known.issuer, names: known.names, validFrom: known.validFrom, validTo: known.validTo, path, source: 'Already on the server' };
    summary = `${title} for ${w.name}: use ${known.subject ?? path} (${known.issuer ?? 'unknown issuer'}, valid until ${known.validTo!.slice(0, 10)})${redirectNote}`;
  } else {
    let chain = input.certificate;
    let privateKey = input.privateKey;
    if (input.method === 'pfx') {
      if (!input.pfx) throw new ChangeRefused('Choose the .pfx/.p12 file.');
      ({ chain, key: privateKey } = pfxToPem(input.pfx, input.pfxPassword ?? ''));
    }
    if (!chain || !privateKey) throw new ChangeRefused('Choose both the certificate and the private key.');
    if (input.method === 'custom' && input.chain?.trim()) chain = `${chain.trim()}\n${input.chain.trim()}\n`;
    const cert = checkCustomCertificate(chain, privateKey, domains);
    if (cert.errors.length) throw new CertificateRejected(cert.errors.join(' '), cert.details);
    warnings.push(...cert.warnings);
    const views = certificatesView(snap);
    // The same certificate already on the server (same fingerprint, key known from the config): use it, don't copy it.
    const same = views.find((c) => c.state === 'ok' && !c.source.external && c.fingerprint === cert.fingerprint && keyForCertificate(analysis, c.path));
    let certPath: string;
    let keyPath: string;
    let files: PlannedFile[] = [];
    let mkdirs: Phase['mkdirs'];
    if (same) {
      certPath = same.path;
      keyPath = keyForCertificate(analysis, same.path)!;
      warnings.push(`This certificate is already on the server at ${same.path}. VNM uses that file instead of storing a second copy; the key you uploaded is not stored.`);
    } else {
      // A new directory every time, so a replacement never overwrites files a site is using. The folder
      // follows the server's own convention (e.g. /etc/nginx/ssl) unless VNM_SSL_DIR forces one.
      const root = config.sslDirForced ? config.sslDir : storageRoot(views.filter((c) => c.source.kind === 'server' || c.source.kind === 'vnm'), config.sslDir);
      const stamp = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;
      const dir = `${root}/${certName}/${stamp}`;
      certPath = `${dir}/fullchain.pem`;
      keyPath = `${dir}/privkey.pem`;
      mkdirs = [{ path: dir, mode: '0700' }];
      files = [
        { path: certPath, before: null, after: cert.chain, nonConfig: true, mode: '0644' },
        // The key is kept encrypted in VNM's database until it is written, then removed (purgeSecrets).
        { path: keyPath, before: null, after: encrypt(cert.key), encrypted: true, nonConfig: true, mode: '0600' },
      ];
    }
    phases = [{ ...configPhase(planFor(certPath, keyPath), files, mkdirs), servedCertificate: { fingerprint: cert.fingerprint, domains } }];
    next = { subject: cert.subject, issuer: cert.issuer, names: cert.names, validFrom: cert.validFrom, validTo: cert.validTo, path: certPath, source: same ? 'Already on the server (same certificate)' : input.method === 'pfx' ? 'Uploaded (.pfx)' : 'Uploaded' };
    summary = `${title} for ${w.name} with your certificate (${cert.issuer}, valid until ${cert.validTo.slice(0, 10)})${redirectNote}`;
  }

  const allFiles = phases.flatMap((p) => p.files ?? []);
  // Current → New for the review (certificate spec §5): what the site uses now, what it will use, and what else is affected.
  const inUse = httpsAnalysis(analysis, w.id);
  const views = certificatesView(snap);
  const current = inUse.certificates.map((path) => {
    const v = views.find((c) => c.path === path);
    return { path, subject: v?.subject, issuer: v?.issuer, names: v?.names ?? [], validTo: v?.validTo, source: v?.source?.label, sharedWith: (v?.websites ?? []).filter((x) => x.id !== w.id).map((x) => x.name) };
  });
  const certificate = {
    current,
    next,
    serverBlocks: replacing ? inUse.blocks.filter((b) => b.tls).length : inUse.blocks.filter((b) => !b.tls && !b.redirectOnly).length,
    ...(configPlan?.impact ? { impact: configPlan.impact } : {}),
  };
  return Change.create({
    certificate,
    ...(configPlan?.impact ? { impact: configPlan.impact } : {}),
    ...(configPlan?.risk ? { risk: configPlan.risk } : {}),
    serverId: server._id,
    snapshotId: snap._id,
    request: { kind: replacing ? 'replace-certificate' : 'enable-https', websiteId: w.id, method: input.method, ...(replacing ? {} : { redirect: input.redirect }) },
    summary,
    diff: unifiedDiff(allFiles),
    warnings,
    files: allFiles,
    expected: phases.at(-1)?.expected ?? [],
    baseHashes: {},
    phases,
  });
}

/**
 * Certificate spec §10: renew a Let's Encrypt certificate now. Same phases as issuing: challenge
 * location where missing → `certbot certonly --webroot --force-renewal` (same certificate name, so the
 * config keeps pointing at it) → reload → check that Nginx serves the renewed certificate.
 */
export async function createRenewChange(server: ServerDoc, certificatePath: string) {
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');
  assertModifiable(snap);
  const cert = certificatesView(snap).find((c) => c.path === certificatePath);
  if (!cert) throw new ChangeRefused('That certificate is not among the ones found on this server. Refresh discovery and try again.');
  if (cert.source.kind !== 'letsencrypt' || !cert.letsEncryptName) {
    throw new ChangeRefused(cert.source.external ? `${cert.source.label} manages this certificate; renew it there.` : 'Only Let\'s Encrypt certificates can be renewed by VNM. For other certificates, get a new one from your provider and use Replace certificate.');
  }
  const session = await getSession(server);
  if (!session.remote.canWrite) throw new ChangeRefused('This connection is read-only, so the certificate cannot be renewed.');
  const names = cert.names.length ? cert.names : [cert.letsEncryptName];
  let analysis = analysisFromSnapshot(snap as never);
  // Every name on the certificate must be served here, or Let's Encrypt can't validate it.
  const siteIds = cert.websites.map((w) => w.id);
  const served = new Set(analysis.model.websites.filter((w) => siteIds.includes(w.id)).flatMap((w) => w.domains));
  const orphan = names.filter((n) => !served.has(n));
  if (orphan.length) throw new ChangeRefused(`The certificate also covers ${orphan.join(', ')}, which no website on this server using it serves, so Let's Encrypt could not validate ${orphan.length === 1 ? 'it' : 'them'} here.`);
  const warnings = await letsEncryptPrechecks(server, snap, analysis, siteIds, names);

  const acmeFiles: PlannedFile[] = [];
  let acmeFacts: FactChange[] = [];
  let acmeExpected: DiffEntry[] = [];
  for (const id of siteIds) {
    const w = analysis.model.websites.find((x) => x.id === id);
    if (!w) continue;
    const p = planChange(analysis, { kind: 'add-acme-location', websiteId: w.id });
    if (!p.changes.length) continue;
    acmeFiles.push(...p.changes);
    acmeFacts = [...acmeFacts, ...(p.facts ?? [])];
    acmeExpected = [...acmeExpected, ...p.expected];
    analysis = applyPlanInMemory(analysis, p);
  }
  // Several sites in one file: keep one change per file (the last "after", the first "before").
  const byPath = new Map<string, PlannedFile>();
  for (const f of acmeFiles) byPath.set(f.path, byPath.has(f.path) ? { ...f, before: byPath.get(f.path)!.before } : f);
  const files = [...byPath.values()];
  warnings.push("certbot's automatic renewals of this certificate will use the same method from now on (challenge files from the challenge location, which stays in place), instead of editing the Nginx configuration.");
  const days = cert.expiry?.daysLeft ?? 0;
  if (days > 30) warnings.push(`The certificate is still valid for ${days} days and certbot would renew it automatically at 30 days. Renewing now counts against Let's Encrypt's limit of 5 renewals per week for the same names.`);
  const phases: Phase[] = [
    ...(files.length ? [{ title: 'Challenge location', files, expected: acmeExpected, expectedFacts: acmeFacts, baseHashes: baseHashes(files) }] : []),
    { title: 'Certificate', certbot: certbotArgs(cert.letsEncryptName, names, undefined, true), mkdirs: [{ path: ACME_WEBROOT, mode: '0755' as const }] },
    { title: 'Activate', reloadOnly: true, servedCertificate: { fingerprint: 'issued', domains: names } },
  ];
  // certbot keeps the registration email from the first issuance; --register-unsafely-without-email only applies to new accounts.
  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request: { kind: 'renew-certificate', certificatePath },
    summary: `Renew the Let's Encrypt certificate ${cert.letsEncryptName} (${names.join(', ')})`,
    diff: unifiedDiff(files),
    warnings,
    files,
    expected: [],
    baseHashes: {},
    phases,
    certificate: {
      current: [{ path: cert.path, subject: cert.subject, issuer: cert.issuer, names: cert.names, validTo: cert.validTo, source: cert.source.label, sharedWith: [] }],
      next: { path: cert.path, names, source: "Let's Encrypt (renewed now, valid 90 days)" },
      serverBlocks: 0,
    },
  });
}

/** FR-1402: restore = a new change that puts back the files a previous change modified, through the full pipeline. */
export async function createRestore(server: ServerDoc, originalId: string) {
  const original = await Change.findById(originalId);
  if (!original || String(original.serverId) !== String(server._id)) throw new ChangeRefused('Change not found.');
  if (!['applied', 'applied-with-warnings', 'partially-applied'].includes(original.status)) throw new ChangeRefused('Only applied changes can be restored.');
  const snap = await latestSnapshot(server._id);
  if (!snap?.model) throw new NotReady('Run discovery first.');
  assertModifiable(snap);

  if ((original.request as { kind?: string })?.kind === 'service') throw new ChangeRefused('Nginx start/stop actions are not restored; use the Nginx controls instead.');
  const extra = (f: PlannedFile) => ({ ...(f.symlink ? { symlink: f.symlink } : {}), ...(f.linkOnly ? { linkOnly: true } : {}) });
  // Multi-step changes: undo only the config files of the steps that were applied, oldest "before" to newest "after".
  const phases = (original.phases as Phase[] | undefined) ?? [];
  const applied = phases.length ? phases.filter((p) => p.files).slice(0, original.appliedPhases ?? Infinity) : [];
  const merged = new Map<string, PlannedFile>();
  for (const f of (applied.length ? applied.flatMap((p) => p.files!) : (original.files as PlannedFile[])).filter((f) => !f.nonConfig)) {
    const prev = merged.get(f.path);
    merged.set(f.path, prev ? { ...f, before: prev.before } : f);
  }
  const files: PlannedFile[] = [...merged.values()].map((f) => {
    if (f.before === null) return { path: f.path, before: f.after, after: '', delete: true, ...extra(f) };
    if (f.delete) return { path: f.path, before: null, after: f.before, ...extra(f) };
    return { path: f.path, before: f.after, after: f.before };
  });

  const snapFiles = snap.files as unknown as SnapshotFile[];
  for (const f of files.filter((f) => f.before !== null)) {
    const current = snapFiles.find((s) => s.realPath === f.path) ?? snapFiles.find((s) => s.path === f.path);
    if (!current || current.text !== f.before) throw new ChangeRefused(`${f.path} has changed since that change was applied, so it can't be restored automatically.`);
  }

  const before = analysisFromSnapshot(snap as never);
  const after = simulate(snap.nginx as NginxInfo, snapFiles, files);
  return Change.create({
    serverId: server._id,
    snapshotId: snap._id,
    request: { kind: 'restore', changeId: originalId },
    summary: `Restore: undo "${original.summary}"`,
    diff: unifiedDiff(files),
    warnings: [],
    files,
    expected: semanticDiff(before.model, after.model),
    expectedFacts: factsDiff(before.config, after.config),
    impact: impactOf(before.model, after.model, factsDiff(before.config, after.config)),
    baseHashes: baseHashes(files),
    restoreOf: original._id,
  });
}
