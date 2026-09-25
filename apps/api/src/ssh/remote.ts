import { KNOWN_SCRIPTS, SCRIPTS, type ScriptName } from './scripts.js';

export type Privilege = 'root' | 'sudo' | 'sudo-password' | 'none';

export interface ExecResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Runs one raw command string on the server. Implemented by SSH, and by a fake in tests. */
export type RawExec = (command: string, stdin: Buffer | undefined, timeoutMs: number) => Promise<ExecResult>;

export interface StreamHandle {
  /** Stops the remote command: closes its stdin (the script sees EOF), then the channel. */
  close(): void;
}

/**
 * Starts a long-running command (live log tail). `stdinPrefix` (a sudo password) is written first and
 * stdin is then kept open until `close()`.
 */
export type RawStream = (command: string, stdinPrefix: Buffer | undefined, onData: (chunk: Buffer) => void, onExit: (code: number | null) => void) => StreamHandle;

export interface RunOptions {
  /** Run as root (via sudo unless we are root). */
  sudo?: boolean;
  /** Data for the command's stdin. Not allowed together with `sudo` (see below). */
  stdin?: Buffer | string;
  timeoutMs?: number;
}

/** Programs VNM may start. Anything else is refused before it reaches the server. */
// certbot is only ever run as `certbot --version` or `certbot certonly --webroot …` (built in services.ts); never `--nginx`.
const ALLOWED = new Set(['sh', 'id', 'sudo', 'true', 'ps', 'ss', 'date', 'systemctl', 'ln', 'rm', 'mkdir', 'test', 'cat', 'certbot']);
const isNginxBinary = (p: string) => /^\/[\w./-]*\/nginx$/.test(p) || p === 'nginx';

/** POSIX single-quote: the only way user or server data reaches a command line. */
export function shq(s: string): string {
  if (s.includes('\0')) throw new Error('NUL byte in argument');
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export class CommandRefused extends Error {}

export class Remote {
  constructor(
    private readonly raw: RawExec,
    public readonly privilege: Privilege,
    private readonly sudoPassword?: string,
    private readonly defaultTimeoutMs = 20_000,
    private readonly rawStream?: RawStream,
  ) {}

  get canWrite(): boolean {
    return this.privilege === 'root' || this.privilege === 'sudo' || (this.privilege === 'sudo-password' && !!this.sudoPassword);
  }

  /** Builds the exact command line and stdin for argv. Exposed for tests. */
  build(argv: string[], opts: RunOptions = {}): { command: string; stdin?: Buffer } {
    const [prog, ...rest] = argv;
    if (!prog) throw new CommandRefused('empty command');
    if (!ALLOWED.has(prog) && !isNginxBinary(prog)) throw new CommandRefused(`command not allowed: ${prog}`);
    if (prog === 'certbot') {
      // D7/FR-903: only `certbot --version` or `certbot certonly --webroot …`; never the nginx plugin or custom hooks.
      const ok =
        (rest.length === 1 && rest[0] === '--version') ||
        (rest[0] === 'certonly' && rest.includes('--webroot') && !rest.some((a) => /^--(nginx|apache|manual|standalone|pre-hook|post-hook|manual-auth-hook|manual-cleanup-hook|config|work-dir|logs-dir)/.test(a)));
      if (!ok) throw new CommandRefused('certbot is only allowed as "certbot certonly --webroot"');
    }
    if (prog === 'sh') {
      if (rest[0] !== '-c' || !KNOWN_SCRIPTS.has(rest[1] ?? '')) throw new CommandRefused('sh -c is only allowed with VNM scripts');
    }
    // Commands run through sudo never get data on stdin. With a sudo password on stdin, a command
    // that sudo lets through without asking would otherwise read the password as file content.
    if (opts.sudo && opts.stdin !== undefined) throw new CommandRefused('stdin is not allowed for privileged commands; upload first');

    const cmd = argv.map(shq).join(' ');
    if (!opts.sudo || this.privilege === 'root') {
      return { command: cmd, ...(opts.stdin !== undefined ? { stdin: Buffer.from(opts.stdin) } : {}) };
    }
    if (this.privilege === 'sudo') return { command: `sudo -n -- ${cmd}` };
    if (this.privilege === 'sudo-password' && this.sudoPassword) {
      // -k: always ask, so the password line is always consumed by sudo itself.
      return { command: `sudo -k -S -p '' -- ${cmd}`, stdin: Buffer.from(this.sudoPassword + '\n') };
    }
    throw new CommandRefused('this server connection has no root access (read-only mode)');
  }

  /** Long-running command (only VNM scripts, e.g. `tailLog`); the same allowlist and quoting rules apply. */
  stream(argv: string[], opts: { sudo?: boolean }, onData: (chunk: Buffer) => void, onExit: (code: number | null) => void): StreamHandle {
    if (!this.rawStream) throw new CommandRefused('streaming is not available on this connection');
    const { command, stdin } = this.build(argv, { ...(opts.sudo ? { sudo: true } : {}) });
    return this.rawStream(command, stdin, onData, onExit);
  }

  async run(argv: string[], opts: RunOptions = {}): Promise<ExecResult> {
    const { command, stdin } = this.build(argv, opts);
    return this.raw(command, stdin, opts.timeoutMs ?? this.defaultTimeoutMs);
  }

  script(name: ScriptName, args: string[] = [], opts: RunOptions = {}): Promise<ExecResult> {
    return this.run(['sh', '-c', SCRIPTS[name], 'sh', ...args], opts);
  }
}

/** Detects root / passwordless sudo / sudo that needs a password / none. */
export async function detectPrivilege(raw: RawExec): Promise<{ privilege: Privilege; detail: string }> {
  const plain = new Remote(raw, 'none');
  const id = await plain.run(['id', '-u']);
  if (id.stdout.toString().trim() === '0') return { privilege: 'root', detail: 'logged in as root' };
  const sudo = await plain.run(['sudo', '-n', 'true']);
  if (sudo.code === 0) return { privilege: 'sudo', detail: 'sudo without password' };
  if (/password is required/i.test(sudo.stderr)) return { privilege: 'sudo-password', detail: 'sudo requires a password' };
  return { privilege: 'none', detail: sudo.stderr.trim() || 'no sudo access' };
}

/** Checks a sudo password without leaving cached credentials. */
export async function checkSudoPassword(raw: RawExec, password: string): Promise<boolean> {
  const r = await new Remote(raw, 'sudo-password', password).run(['true'], { sudo: true });
  return r.code === 0;
}
