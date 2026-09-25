/**
 * The one entry point for planning a change. Every kind of change (every feature) is an intent in
 * this registry and goes through the same steps: plan edits → apply in memory → parse check →
 * semantic + generic diff → intent check → blast-radius guard → impact → risk.
 */
import { applyPlanInMemory, ChangeRefused, checkIntent, noChange, planCreateReverseProxy, planRemoveRoute, planSetProxyTarget, planWebsiteFile, type Analysis, type ChangePlan, type ChangeRequest } from './changes.js';
import { semanticDiff, type DiffEntry } from './diff.js';
import { factsDiff, within, type FactChange } from './facts.js';
import { checkAcmeLocation, checkHttpsConfig, checkReplaceCertificate, planAcmeLocation, planHttpsConfig, planReplaceCertificate, sameWebsite, websiteScopeKeys } from './https.js';
import { impactOf } from './impact.js';
import type { NginxModel } from './model.js';
import { assessRisk, needsConfirmation, type RiskLevel } from './risk.js';

export interface IntentContext<R> {
  req: R;
  before: Analysis;
  after: Analysis;
  diff: DiffEntry[];
  facts: FactChange[];
}

export interface IntentDef<R> {
  /** Starting risk before impact is considered, with the reason shown to the user. */
  risk: RiskLevel;
  riskReason: string;
  plan(a: Analysis, req: R): ChangePlan;
  /** Kind-specific check of the result (throw ChangeRefused to refuse). */
  check?(ctx: IntentContext<R>): void;
  /**
   * Contexts (scope keys, before or after) the change may touch; any fact outside them refuses the
   * plan. Omit to allow what `check` allows; return 'global' for deliberately global changes.
   */
  allowed?(ctx: IntentContext<R>): string[] | 'global';
  /** Always require a typed confirmation (e.g. deleting a live website). */
  confirm?(ctx: IntentContext<R>): string | undefined;
}

type Req<K extends ChangeRequest['kind']> = Extract<ChangeRequest, { kind: K }>;
type Registry = { [K in ChangeRequest['kind']]: IntentDef<Req<K>> };

const legacyCheck = <R extends ChangeRequest>(ctx: IntentContext<R>) => checkIntent(ctx.req, ctx.diff, ctx.before.model, ctx.after.model);

const serverKeysOf = (m: NginxModel, websiteId: string) => m.servers.filter((s) => m.websites.find((w) => w.id === websiteId)?.serverIds.includes(s.id)).map((s) => s.scopeKey).filter((k): k is string => !!k);
const routeServerKey = (m: NginxModel, routeId: string) => m.servers.find((s) => s.routes.some((r) => r.id === routeId))?.scopeKey;

const registry: Registry = {
  'set-proxy-target': {
    risk: 'medium',
    riskReason: 'Changes where requests for this route are sent.',
    plan: planSetProxyTarget,
    check: legacyCheck,
    allowed: ({ before, req }) => [routeServerKey(before.model, req.routeId)].filter((k): k is string => !!k),
  },
  'create-reverse-proxy': {
    risk: 'low',
    riskReason: 'Adds a new website in its own file; existing sites are not edited.',
    plan: planCreateReverseProxy,
    check: legacyCheck,
  },
  'remove-route': {
    risk: 'medium',
    riskReason: 'Removes a route; its requests will be handled by the remaining routes.',
    plan: planRemoveRoute,
    check: legacyCheck,
    allowed: ({ before, req }) => [routeServerKey(before.model, req.routeId)].filter((k): k is string => !!k),
  },
  'disable-website': { risk: 'medium', riskReason: 'The website stops being served until it is enabled again.', plan: planWebsiteFile, check: legacyCheck },
  'enable-website': { risk: 'low', riskReason: 'Starts serving an existing website file.', plan: planWebsiteFile, check: legacyCheck },
  'delete-website': {
    risk: 'medium',
    riskReason: 'Removes the website (a backup is kept and History can restore it).',
    plan: planWebsiteFile,
    check: legacyCheck,
    confirm: ({ before, req }) => before.model.websites.find((w) => w.id === req.websiteId)?.name,
  },
  'add-acme-location': {
    risk: 'low',
    riskReason: 'Adds a location that only serves certificate challenge files.',
    plan: (a, req) => planAcmeLocation(a, req.websiteId) ?? noChange(),
    check: ({ req, before, after }) => checkAcmeLocation(req.websiteId, before, after),
    allowed: ({ before, req }) => serverKeysOf(before.model, req.websiteId),
  },
  'enable-https-config': {
    risk: 'medium',
    riskReason: 'Changes how the website is served (ports 80/443 and the certificate).',
    plan: planHttpsConfig,
    check: ({ req, before, after }) => checkHttpsConfig(req, before, after),
    allowed: ({ before, after, req }) => [...serverKeysOf(before.model, req.websiteId), ...websiteScopeKeys(after.model, sameWebsite(before.model, after.model, req.websiteId))],
  },
  'replace-certificate': {
    risk: 'medium',
    riskReason: 'Visitors get the new certificate; if it does not match the domain, browsers show a security error.',
    plan: planReplaceCertificate,
    check: ({ req, before, after, facts }) => checkReplaceCertificate(req, before, after, facts),
    allowed: ({ before, req }) => serverKeysOf(before.model, req.websiteId),
  },
};

/** Registers a new kind of change (features add themselves here). */
export function registerIntent<K extends string, R extends { kind: K }>(kind: K, def: IntentDef<R>): void {
  (registry as unknown as Record<string, IntentDef<R>>)[kind] = def;
}

export function planChange(a: Analysis, req: ChangeRequest | { kind: string }): ChangePlan {
  const def = (registry as unknown as Record<string, IntentDef<typeof req>>)[req.kind];
  if (!def) throw new ChangeRefused(`Unknown kind of change: ${req.kind}`);
  const plan = def.plan(a, req);

  // Verify intent before anything touches a server: apply in memory, re-parse, and compare.
  const after = applyPlanInMemory(a, plan);
  const newErrors = [...after.config.errors].filter((e) => !a.config.errors.some((x) => x.file === e.file && x.message === e.message));
  if (newErrors.length) throw new ChangeRefused(`The resulting configuration would not parse: ${newErrors[0]!.message}`);

  const diff = semanticDiff(a.model, after.model);
  const facts = factsDiff(a.config, after.config);
  const ctx: IntentContext<typeof req> = { req, before: a, after, diff, facts };
  def.check?.(ctx);

  const allowed = def.allowed?.(ctx);
  if (allowed && allowed !== 'global') {
    const outside = facts.filter((f) => !allowed.some((k) => within(f.key, k)));
    if (outside.length) throw new ChangeRefused(`Safety check failed: the change would also modify ${outside[0]!.key}. Nothing was changed.`);
  }

  const impact = impactOf(a.model, after.model, facts);
  const risk = assessRisk(def.risk, impact, def.riskReason);
  plan.expected = diff;
  plan.facts = facts;
  plan.impact = impact;
  plan.risk = risk;
  const confirm = def.confirm?.(ctx) ?? (needsConfirmation(risk) ? 'confirm' : undefined);
  if (confirm) plan.confirmText = confirm;
  return plan;
}
