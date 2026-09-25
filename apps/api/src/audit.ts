/**
 * Audit log (who did what, where, when). Records are summaries plus structured details; secrets
 * never go in (they pass through `redact` like log lines). Writing an audit record never fails
 * the action it describes.
 */
import type { Request } from 'express';
import type { Types } from 'mongoose';
import { log, redact } from './log.js';
import { Audit, type UserDoc } from './models.js';

export interface Actor {
  id?: Types.ObjectId | string;
  name?: string;
  email?: string;
}

export const actorOf = (u: Pick<UserDoc, '_id' | 'name' | 'email'> | null | undefined): Actor | undefined => (u ? { id: u._id, name: u.name, email: u.email } : undefined);

export async function audit(
  action: string,
  summary: string,
  opts: { actor?: Actor; req?: Request; server?: { _id: Types.ObjectId | string; name?: string | null } | null; details?: Record<string, unknown> } = {},
): Promise<void> {
  try {
    const actor = opts.actor ?? actorOf(opts.req?.user);
    await Audit.create({
      action,
      summary,
      ...(actor ? { actor } : {}),
      ...(opts.server ? { serverId: opts.server._id, serverName: opts.server.name ?? undefined } : {}),
      ...(opts.details ? { details: redact(opts.details) } : {}),
      ...(opts.req?.ip ? { ip: opts.req.ip } : {}),
    });
  } catch (e) {
    log.error('could not write audit record', { action, error: e });
  }
}
