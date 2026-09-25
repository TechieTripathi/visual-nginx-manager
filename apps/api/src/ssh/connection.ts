import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import ssh2, { type Client as SshClient, type ConnectConfig } from 'ssh2';

// ssh2 is CommonJS: take classes from the default export so it works under Node's native ESM.
const { Client, utils: sshUtils } = ssh2;
type Client = SshClient;
import type { ExecResult, RawExec, RawStream, StreamHandle } from './remote.js';

export interface SshTarget {
  host: string;
  port: number;
  username: string;
  auth: { type: 'key'; privateKey: string; passphrase?: string } | { type: 'password'; password: string };
  /** Trusted fingerprint ("SHA256:…"). Undefined means not trusted yet. */
  trustedFingerprint?: string;
}

export interface HostKeyInfo {
  algorithm: string;
  fingerprint: string;
}

export class HostKeyUnknown extends Error {
  constructor(public readonly key: HostKeyInfo) {
    super('Host key not trusted yet');
  }
}

export class HostKeyChanged extends Error {
  constructor(
    public readonly expected: string,
    public readonly key: HostKeyInfo,
  ) {
    super('Host key has changed since it was trusted. The connection was blocked.');
  }
}

export class SshError extends Error {
  constructor(
    public readonly stage: 'tcp' | 'auth' | 'ssh',
    message: string,
  ) {
    super(message);
  }
}

/** OpenSSH-style fingerprint of a raw host key blob. */
export function fingerprintOf(key: Buffer): HostKeyInfo {
  const len = key.readUInt32BE(0);
  return {
    algorithm: key.subarray(4, 4 + len).toString('ascii'),
    fingerprint: 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, ''),
  };
}

/** Validates a private key (and passphrase) locally, before any connection attempt. */
export function checkPrivateKey(privateKey: string, passphrase?: string): string | null {
  const parsed = sshUtils.parseKey(privateKey, passphrase);
  if (parsed instanceof Error) {
    return /passphrase|decrypt|encrypted/i.test(parsed.message)
      ? 'The key is encrypted: the passphrase is missing or wrong.'
      : `Not a valid SSH private key (${parsed.message}).`;
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key || !key.isPrivateKey()) return 'This is a public key. Paste the private key (the file without .pub).';
  return null;
}

/** Plain TCP check, so "unreachable" and "wrong port" are reported separately from SSH problems. */
export function checkTcp(host: string, port: number, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    const s = new Socket();
    const done = (err: string | null) => {
      s.destroy();
      resolve(err);
    };
    s.setTimeout(timeoutMs, () => done(`No answer from ${host}:${port} within ${timeoutMs / 1000}s (host down, firewall, or wrong port).`));
    s.once('error', (e: NodeJS.ErrnoException) =>
      done(
        e.code === 'ECONNREFUSED'
          ? `${host} refused the connection on port ${port}: nothing is listening there.`
          : e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN'
            ? `Host name ${host} could not be resolved.`
            : `Could not reach ${host}:${port} (${e.code ?? e.message}).`,
      ),
    );
    s.connect(port, host, () => done(null));
  });
}

export interface SshConnection {
  exec: RawExec;
  stream?: RawStream;
  hostKey: HostKeyInfo;
  close(): void;
  onClose(fn: () => void): void;
}

export function connect(target: SshTarget): Promise<SshConnection> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let hostKey: HostKeyInfo | null = null;
    let hostKeyError: Error | null = null;

    const cfg: ConnectConfig = {
      host: target.host,
      port: target.port,
      username: target.username,
      readyTimeout: 15_000,
      keepaliveInterval: 15_000,
      tryKeyboard: target.auth.type === 'password',
      hostVerifier: (key: Buffer) => {
        hostKey = fingerprintOf(key);
        if (!target.trustedFingerprint) hostKeyError = new HostKeyUnknown(hostKey);
        else if (target.trustedFingerprint !== hostKey.fingerprint) hostKeyError = new HostKeyChanged(target.trustedFingerprint, hostKey);
        // Refusing here aborts before any authentication happens (FR-103).
        return !hostKeyError;
      },
    };
    if (target.auth.type === 'key') {
      cfg.privateKey = target.auth.privateKey;
      if (target.auth.passphrase) cfg.passphrase = target.auth.passphrase;
    } else {
      cfg.password = target.auth.password;
    }

    if (target.auth.type === 'password') {
      const password = target.auth.password;
      client.on('keyboard-interactive', (_name, _instr, _lang, prompts, finish) => finish(prompts.map(() => password)));
    }

    client.once('ready', () => {
      const closeHandlers: (() => void)[] = [];
      client.on('close', () => closeHandlers.forEach((f) => f()));
      resolve({
        exec: (command, stdin, timeoutMs) => execOn(client, command, stdin, timeoutMs),
        stream: (command, stdinPrefix, onData, onExit) => streamOn(client, command, stdinPrefix, onData, onExit),
        hostKey: hostKey!,
        close: () => client.end(),
        onClose: (fn) => closeHandlers.push(fn),
      });
    });

    client.once('error', (err: Error & { level?: string }) => {
      if (hostKeyError) return reject(hostKeyError);
      if (err.level === 'client-authentication') {
        return reject(new SshError('auth', `Authentication failed for user "${target.username}" (${target.auth.type === 'key' ? 'key not accepted' : 'wrong password'}).`));
      }
      if (err.level === 'client-socket' || err.level === 'client-timeout') return reject(new SshError('tcp', `Connection problem: ${err.message}`));
      reject(new SshError('ssh', err.message));
    });

    client.connect(cfg);
  });
}

function execOn(client: Client, command: string, stdin: Buffer | undefined, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) return reject(err);
      const out: Buffer[] = [];
      const errOut: Buffer[] = [];
      const timer = setTimeout(() => {
        stream.close();
        reject(new Error(`Remote command timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
      stream.on('data', (d: Buffer) => out.push(d));
      stream.stderr.on('data', (d: Buffer) => errOut.push(d));
      stream.on('close', (code: number | null) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(errOut).toString('utf8') });
      });
      if (stdin) stream.write(stdin);
      stream.end();
    });
  });
}

function streamOn(client: Client, command: string, stdinPrefix: Buffer | undefined, onData: (c: Buffer) => void, onExit: (code: number | null) => void): StreamHandle {
  let channel: import('ssh2').ClientChannel | null = null;
  let closed = false;
  client.exec(command, (err, stream) => {
    if (err) return onExit(null);
    channel = stream;
    if (closed) return void stream.end();
    stream.on('data', onData);
    stream.stderr.on('data', () => {});
    stream.on('close', (code: number | null) => onExit(code));
    // Keep stdin open: the remote script stops following the log when it sees EOF.
    if (stdinPrefix) stream.write(stdinPrefix);
  });
  return {
    close() {
      if (closed) return;
      closed = true;
      if (channel) {
        const ch = channel;
        ch.end();
        setTimeout(() => ch.close(), 2000).unref();
      }
    },
  };
}
