import { decrypt } from '../crypto.js';
import { registerSecret } from '../log.js';
import { Server, type ServerDoc } from '../models.js';
import { connect, type SshConnection, type SshTarget } from './connection.js';
import { checkSudoPassword, detectPrivilege, Remote, type Privilege } from './remote.js';

export interface Session {
  conn: SshConnection;
  remote: Remote;
  privilege: Privilege;
  privilegeDetail: string;
}

const pool = new Map<string, Promise<Session>>();

/** Sudo passwords live only in this process's memory, never in MongoDB (FR/11.2 interactive sudo). */
const sudoPasswords = new Map<string, string>();

export function targetFor(s: ServerDoc): SshTarget {
  const secret = decrypt(s.secret);
  registerSecret(secret);
  const passphrase = s.passphrase ? decrypt(s.passphrase) : undefined;
  registerSecret(passphrase);
  return {
    host: s.host,
    port: s.port ?? 22,
    username: s.username,
    auth: s.authType === 'key' ? { type: 'key', privateKey: secret, ...(passphrase ? { passphrase } : {}) } : { type: 'password', password: secret },
    ...(s.hostKey?.fingerprint ? { trustedFingerprint: s.hostKey.fingerprint } : {}),
  };
}

let sessionFactory: (server: ServerDoc) => Promise<Session> = openSession;

/** Tests and demo mode replace SSH with a local fake host. `f` gets the real SSH factory to fall back to. */
export function setSessionFactoryForTests(f: (server: ServerDoc, realSsh: (server: ServerDoc) => Promise<Session>) => Promise<Session>): void {
  sessionFactory = (server) => f(server, openSession);
  pool.clear();
}

export function getSession(server: ServerDoc): Promise<Session> {
  const id = String(server._id);
  let p = pool.get(id);
  if (!p) {
    p = sessionFactory(server);
    pool.set(id, p);
    p.catch(() => pool.delete(id));
  }
  return p;
}

async function openSession(server: ServerDoc): Promise<Session> {
  const id = String(server._id);
  const target = targetFor(server);
  const conn = await connect(target);
  conn.onClose(() => pool.delete(id));

  const detected = await detectPrivilege(conn.exec);
  const privilege = detected.privilege;
  let detail = detected.detail;
  let sudoPassword = sudoPasswords.get(id);

  if (privilege === 'sudo-password') {
    // Many servers use the login password for sudo; try it once so the user isn't asked twice.
    if (!sudoPassword && target.auth.type === 'password' && (await checkSudoPassword(conn.exec, target.auth.password))) {
      sudoPassword = target.auth.password;
      sudoPasswords.set(id, sudoPassword);
    }
    detail = sudoPassword ? 'sudo with password (entered for this session)' : 'sudo requires a password — enter it to enable editing';
  }

  await Server.updateOne({ _id: server._id }, { privilege, lastConnectedAt: new Date() });
  return { conn, remote: new Remote(conn.exec, privilege, sudoPassword), privilege, privilegeDetail: detail };
}

/** Verifies and stores a sudo password for this API process's lifetime. */
export async function setSudoPassword(server: ServerDoc, password: string): Promise<boolean> {
  const session = await getSession(server);
  if (!(await checkSudoPassword(session.conn.exec, password))) return false;
  registerSecret(password);
  sudoPasswords.set(String(server._id), password);
  closeSession(String(server._id));
  return true;
}

export function hasSudoPassword(serverId: string): boolean {
  return sudoPasswords.has(serverId);
}

export function closeSession(serverId: string): void {
  const p = pool.get(serverId);
  pool.delete(serverId);
  p?.then((s) => s.conn.close()).catch(() => {});
}

export function forgetServer(serverId: string): void {
  closeSession(serverId);
  sudoPasswords.delete(serverId);
}
