import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { useAuth } from '../auth';
import { api, type ServerInfo, type TestResult } from '../api';
import { ErrorText, Notice, Panel, privilegeLabel } from './app';

function Line({ ok, label, children }: { ok: boolean | null; label: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-2">
      <span className={ok === null ? 'text-muted-foreground/70' : ok ? 'text-emerald-700' : 'text-red-700'} aria-label={ok === null ? 'not checked' : ok ? 'ok' : 'problem'}>
        {ok === null ? '○' : ok ? '✓' : '✕'}
      </span>
      <span className="w-28 shrink-0 font-medium">{label}</span>
      <span className="min-w-0 break-words text-foreground">{children}</span>
    </li>
  );
}

/** FR-103/104: test connection, confirm the host key, detect access level, enter a sudo password. */
export function ConnectionPanel({ server, autoTest, onReady }: { server: ServerInfo; autoTest: boolean; onReady: (r: TestResult) => void }) {
  const canManage = useAuth().can('servers.manage');
  const qc = useQueryClient();
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirmName, setConfirmName] = useState('');
  const [sudoPassword, setSudoPassword] = useState('');
  const started = useRef(false);

  async function test() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<TestResult>(`/servers/${server.id}/test`);
      setResult(r);
      if (r.privilege) onReady(r);
      qc.invalidateQueries({ queryKey: ['server', server.id] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (autoTest && !started.current) {
      started.current = true;
      void test();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoTest]);

  async function trust(replace: boolean) {
    if (!result?.hostKey) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/servers/${server.id}/trust`, { fingerprint: result.hostKey.fingerprint, replace });
      await test();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  async function submitSudo(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/servers/${server.id}/sudo-password`, { password: sudoPassword });
      setSudoPassword('');
      await test();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const hk = result?.hostKey;
  const needsSudo = result?.privilege?.level === 'sudo-password' && !result.privilege.canWrite;

  return (
    <Panel title="Connection" actions={<Button variant="outline" onClick={test} busy={busy}>Test connection</Button>}>
      {!result && !busy && <p className="text-sm text-muted-foreground">Run a connection test to verify the server and see what VNM is allowed to do.</p>}
      {result && (
        <ul className="space-y-1.5 text-sm">
          <Line ok={result.reachable.ok} label="Reachable">{result.reachable.message}</Line>
          <Line ok={hk ? hk.status === 'trusted' : null} label="Host key">
            {hk ? (
              <>
                {hk.status === 'trusted' ? 'Trusted' : hk.status === 'unknown' ? 'Not confirmed yet' : 'CHANGED'} · <span className="font-mono text-xs">{hk.algorithm} {hk.fingerprint}</span>
              </>
            ) : (
              'not checked'
            )}
          </Line>
          <Line ok={result.auth ? result.auth.ok : null} label="Login">{result.auth?.message ?? 'not attempted'}</Line>
          <Line ok={result.privilege ? result.privilege.canWrite : null} label="Access">
            {result.privilege ? (
              <>
                {privilegeLabel[result.privilege.level]} — {result.privilege.message}
                {!result.privilege.canWrite && result.privilege.level !== 'sudo-password' && ' (you can view, not edit)'}
              </>
            ) : (
              'unknown'
            )}
          </Line>
        </ul>
      )}

      {hk?.status === 'unknown' && (
        <div className="mt-4 space-y-3">
          <Notice tone="warning" title="Confirm this is your server">
            First connection to {server.host}. Check that this fingerprint matches the server, for example by running
            <code className="mx-1 rounded bg-white/70 px-1 font-mono text-xs">ssh-keygen -lf /etc/ssh/ssh_host_{hk.algorithm.replace('ssh-', '').replace(/-.*/, '')}_key.pub</code>
            on it (or from your cloud console). Nothing else runs until you confirm.
            <div className="mt-2 font-mono text-xs break-all">{hk.fingerprint}</div>
          </Notice>
          {canManage ? (
            <Button variant="default" onClick={() => trust(false)} busy={busy}>
              The fingerprint matches — trust it
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">An administrator has to confirm the host key.</p>
          )}
        </div>
      )}

      {hk?.status === 'changed' && (
        <div className="mt-4 space-y-3">
          <Notice tone="danger" title="The server's host key has changed — connection blocked">
            This can mean the server was reinstalled, or that someone is intercepting the connection.
            <div className="mt-2 font-mono text-xs break-all">
              Trusted: {hk.expected}
              <br />
              Now: {hk.fingerprint}
            </div>
          </Notice>
          {!canManage && <p className="text-sm text-muted-foreground">Tell an administrator: only they can trust a new key.</p>}
          {canManage && <p className="text-sm text-foreground">Only if you know why it changed: type the server name to trust the new key.</p>}
          {canManage && <div className="flex gap-2">
            <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={server.name} className="max-w-xs" />
            <Button variant="destructive" disabled={confirmName !== server.name} onClick={() => trust(true)} busy={busy}>
              Trust new key
            </Button>
          </div>}
        </div>
      )}

      {needsSudo && (
        <form onSubmit={submitSudo} className="mt-4 space-y-2">
          <Notice tone="info">
            {server.username} can use sudo with a password. Enter it to enable full discovery and editing. It is kept in memory only and forgotten when VNM
            restarts.
          </Notice>
          <div className="flex gap-2">
            <PasswordInput value={sudoPassword} onChange={(e) => setSudoPassword(e.target.value)} placeholder="sudo password" className="max-w-xs" autoComplete="off" />
            <Button type="submit" variant="default" busy={busy} disabled={!sudoPassword}>
              Use password
            </Button>
          </div>
        </form>
      )}

      <div className="mt-3">
        <ErrorText error={error} />
      </div>
    </Panel>
  );
}
