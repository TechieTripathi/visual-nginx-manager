/**
 * Authorization: what a user may do (role → permissions) and where (server assignments).
 * The API is the security boundary: every server-scoped route resolves its server through
 * `serverForUser`, and every action checks a permission. The web UI only mirrors this.
 */
import type { Types } from 'mongoose';
import type { RiskLevel } from '@vnm/nginx';
import { Server, UserServer, type ServerDoc, type UserDoc } from './models.js';

export const PERMISSIONS = {
  'servers.view': 'See assigned servers, their websites, certificates, logs and history',
  'changes.low': 'Apply low-risk changes (e.g. enable a website, add a challenge location)',
  'changes.medium': 'Apply medium-risk changes (e.g. routes, certificates, disable a website)',
  'changes.high': 'Apply high-risk changes (shared or global configuration, stopping Nginx)',
  'servers.all': 'See and manage every server, without being assigned',
  'servers.manage': 'Add, edit, disable and remove servers; change their connection',
  'users.manage': 'Manage users, roles and server access',
  'audit.view': 'Read the audit log and system settings',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export interface RoleDef {
  label: string;
  description: string;
  permissions: Permission[];
}

/** Add a role here to add it everywhere (API checks, admin UI, role list). */
export const ROLES: Record<string, RoleDef> = {
  admin: {
    label: 'Admin',
    description: 'Everything, including high-risk changes, servers, users and the audit log.',
    permissions: Object.keys(PERMISSIONS) as Permission[],
  },
  user: {
    label: 'User',
    description: 'Works on the servers assigned to them: views everything and applies low- and medium-risk changes.',
    permissions: ['servers.view', 'changes.low', 'changes.medium'],
  },
};
export const DEFAULT_ROLE = 'user';

export class Forbidden extends Error {
  status = 403;
}
export class NotFound extends Error {
  status = 404;
}

export const permissionsOf = (u: Pick<UserDoc, 'role'>): Permission[] => ROLES[u.role]?.permissions ?? [];
export const can = (u: Pick<UserDoc, 'role'>, p: Permission) => permissionsOf(u).includes(p);

export function requirePermission(u: Pick<UserDoc, 'role'>, p: Permission, what = 'do this'): void {
  if (!can(u, p)) throw new Forbidden(`Your role (${ROLES[u.role]?.label ?? u.role}) is not allowed to ${what}.`);
}

/** The permission needed to apply a change of this risk. */
export const permissionForRisk = (level: RiskLevel | undefined): Permission => (level === 'high' ? 'changes.high' : level === 'low' ? 'changes.low' : 'changes.medium');

/** Ids of the servers a user may open (null = all of them). */
export async function serverIdsFor(u: UserDoc): Promise<Types.ObjectId[] | null> {
  if (can(u, 'servers.all')) return null;
  return (await UserServer.find({ userId: u._id }, { serverId: 1 })).map((a) => a.serverId as Types.ObjectId);
}

/**
 * The server `id` if this user may open it. A server that exists but isn't assigned answers exactly
 * like one that doesn't exist (404), so ids can't be probed.
 */
export async function serverForUser(u: UserDoc, id: string, opts: { allowDisabled?: boolean } = {}): Promise<ServerDoc> {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new NotFound('Server not found');
  if (!can(u, 'servers.all') && !(await UserServer.exists({ userId: u._id, serverId: id }))) throw new NotFound('Server not found');
  const s = (await Server.findById(id)) as ServerDoc | null;
  if (!s) throw new NotFound('Server not found');
  if (s.disabled && !opts.allowDisabled) throw new Forbidden(`${s.name} is disabled by an administrator.`);
  return s;
}
