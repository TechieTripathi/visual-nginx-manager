/** Test helper: a user with a live session, and a fetch that sends its cookie. */
import { createHash, randomBytes } from 'node:crypto';
import { Session, User } from '../src/models.js';

export async function loginAs(role = 'admin', email = `${role}-${randomBytes(3).toString('hex')}@test.local`) {
  const user = await User.create({ email, name: `${role} user`, passwordHash: 'scrypt$1$1$1$x$x', role });
  const token = randomBytes(32).toString('base64url');
  await Session.create({ tokenHash: createHash('sha256').update(token).digest('hex'), userId: user._id, expiresAt: new Date(Date.now() + 3600_000), maxUntil: new Date(Date.now() + 86_400_000) });
  const cookie = `vnm_session=${token}`;
  const call = (url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), cookie } });
  return { user, cookie, fetch: call };
}
