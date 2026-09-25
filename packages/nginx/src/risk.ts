/**
 * One risk model for every change: a base level per kind of change, raised by what the change
 * actually touches (more than one site, shared pools or zones, global or stream configuration).
 */
import type { Impact } from './impact.js';

export type RiskLevel = 'low' | 'medium' | 'high';

export interface Risk {
  level: RiskLevel;
  /** Why, in plain language (shown next to the badge). */
  reasons: string[];
}

const RANK: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };

export function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RANK[a] >= RANK[b] ? a : b;
}

export function assessRisk(base: RiskLevel, impact: Impact, baseReason: string): Risk {
  let level = base;
  const reasons = [baseReason];
  const raise = (to: RiskLevel, why: string) => {
    level = maxRisk(level, to);
    reasons.push(why);
  };
  if (impact.global) raise('high', `Affects the whole Nginx server (${impact.websites.length} website${impact.websites.length === 1 ? '' : 's'}${impact.streams.length ? `, ${impact.streams.length} TCP/UDP proxies` : ''}).`);
  else if (impact.websites.length > 1) raise('high', `Affects ${impact.websites.length} websites: ${impact.websites.map((w) => w.name).slice(0, 5).join(', ')}${impact.websites.length > 5 ? '…' : ''}.`);
  if (impact.upstreams.length) raise(impact.websites.length > 1 ? 'high' : 'medium', `Changes the backend pool${impact.upstreams.length > 1 ? 's' : ''} ${impact.upstreams.join(', ')}.`);
  if (impact.streams.length) raise('high', 'Changes TCP/UDP proxying: existing connections may be dropped.');
  if (impact.cacheZones.length || impact.rateZones.length) raise('medium', 'Changes a shared cache or rate-limit zone.');
  return { level, reasons };
}

/** High-risk changes need the operator to type a confirmation, and admin permission. */
export const needsConfirmation = (r: Risk) => r.level === 'high';
