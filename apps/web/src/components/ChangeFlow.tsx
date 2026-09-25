import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, type ChangeInfo, type ChangeStatus, type Step } from '../api';
import { Alert, Badge, Button, ErrorText, Input } from './ui';

export const statusView: Record<ChangeStatus, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'blue' }> = {
  previewed: { label: 'Preview', tone: 'blue' },
  running: { label: 'Running', tone: 'blue' },
  applied: { label: '✓ Applied', tone: 'green' },
  'applied-with-warnings': { label: '⚠ Applied with warnings', tone: 'amber' },
  failed: { label: '✕ Not applied', tone: 'red' },
  'rolled-back': { label: '↺ Rolled back', tone: 'amber' },
  'partially-applied': { label: '◐ Partially applied', tone: 'amber' },
  'rollback-failed': { label: '✕ Rollback failed — check server', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
};

const stepIcon: Record<Step['status'], string> = { running: '…', ok: '✓', warning: '⚠', failed: '✕', skipped: '–' };
const stepColor: Record<Step['status'], string> = {
  running: 'text-sky-700',
  ok: 'text-emerald-700',
  warning: 'text-amber-700',
  failed: 'text-red-700',
  skipped: 'text-slate-500',
};

export function Diff({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded-md bg-slate-950 p-3 text-xs leading-5 text-slate-200">
      {text.split('\n').map((l, i) => (
        <div
          key={i}
          className={
            l.startsWith('+') && !l.startsWith('+++')
              ? 'bg-emerald-900/50 text-emerald-200'
              : l.startsWith('-') && !l.startsWith('---')
                ? 'bg-red-900/50 text-red-200'
                : l.startsWith('@@')
                  ? 'text-sky-300'
                  : ''
          }
        >
          {l || ' '}
        </div>
      ))}
    </pre>
  );
}

export function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol className="space-y-1.5 text-sm">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-2">
          <span className={`w-4 shrink-0 text-center font-bold ${stepColor[s.status]}`} aria-label={s.status}>
            {stepIcon[s.status]}
          </span>
          <div className="min-w-0">
            <span className="font-medium">{s.step}</span>
            {s.detail && <div className="break-words text-xs text-slate-600">{s.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Preview → Apply → live progress → result, for one change (FR-1104, 10.11). */
export function ChangeFlow({ change: initial, canWrite, onClose }: { change: ChangeInfo; canWrite: boolean; onClose?: () => void }) {
  const qc = useQueryClient();
  const [change, setChange] = useState(initial);
  const [steps, setSteps] = useState<Step[]>(initial.steps);
  const [showDiff, setShowDiff] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');

  const running = change.status === 'running';
  const finished = !['previewed', 'running'].includes(change.status);

  useEffect(() => {
    if (!running) return;
    // Replays past steps first, so a reconnect (or page reload) is safe.
    setSteps([]);
    const es = new EventSource(`/api/changes/${change.id}/events`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'step') {
        setSteps((prev) => {
          const i = prev.findIndex((p) => p.step === e.step && p.status === 'running');
          return i >= 0 ? prev.map((p, j) => (j === i ? e : p)) : [...prev, e];
        });
      } else if (e.type === 'done') {
        es.close();
        api.get<ChangeInfo>(`/changes/${change.id}`).then((c) => {
          setChange(c);
          setSteps(c.steps);
        });
        // Discovery re-runs on the server after a change; refresh views once it has.
        setTimeout(() => qc.invalidateQueries(), 1500);
      }
    };
    es.onerror = () => {
      // The pipeline keeps running on the server; fall back to polling.
      es.close();
      const t = setInterval(async () => {
        const c = await api.get<ChangeInfo>(`/changes/${change.id}`);
        setSteps(c.steps);
        if (c.status !== 'running') {
          clearInterval(t);
          setChange(c);
          qc.invalidateQueries();
        }
      }, 1000);
    };
    return () => es.close();
  }, [running, change.id, qc]);

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/changes/${change.id}/apply`, change.confirmText ? { confirm } : {});
      setChange({ ...change, status: 'running' });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const v = statusView[change.status];
  return (
    <div className="space-y-4">
      <div>
        <div className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Change</div>
        <div className="mt-0.5 font-medium">{change.summary}</div>
      </div>

      {change.files.length > 0 && (
      <div>
        <div className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Files</div>
        <ul className="mt-1 space-y-0.5 font-mono text-xs">
          {change.files.map((f) => (
            <li key={f.path}>
              <Badge tone={f.action === 'create' ? 'green' : f.action === 'delete' ? 'red' : 'blue'}>{f.action}</Badge> {f.path}
              {f.symlink && <span className="text-slate-500"> (link {f.symlink.link})</span>}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-slate-500">Other configuration: no changes.</p>
      </div>
      )}

      {change.warnings.map((w) => (
        <Alert key={w} tone="amber">
          {w}
        </Alert>
      ))}

      {change.diff && (
        <div>
          <Button variant="ghost" onClick={() => setShowDiff(!showDiff)} aria-expanded={showDiff}>
            {showDiff ? '▾ Hide diff' : '▸ Show diff'}
          </Button>
          {showDiff && <Diff text={change.diff} />}
        </div>
      )}

      {steps.length > 0 && (
        <div className="rounded-md bg-slate-50 p-3 ring-1 ring-slate-200">
          <Steps steps={steps} />
        </div>
      )}

      {finished && (
        <Alert tone={v.tone === 'green' ? 'green' : v.tone === 'red' ? 'red' : 'amber'} title={v.label}>
          {change.status === 'applied' && (change.kind === 'service' ? 'Done. Every check passed.' : 'The change is live and every check passed.')}
          {change.status === 'applied-with-warnings' && 'The change is live. Review the warnings above; you can restore it from History.'}
          {change.status === 'rolled-back' && <>A check failed, so VNM restored your previous configuration. {change.error}</>}
          {change.status === 'failed' && <>Nothing was applied. {change.error}</>}
          {change.status === 'partially-applied' && <>The first steps are live and verified; a later step failed, so it was not applied. {change.error}</>}
          {change.status === 'rollback-failed' && (
            <>
              The change failed and VNM could not fully restore the previous configuration. Check the server now; the backup is in {change.backupDir}. {change.error}
            </>
          )}
        </Alert>
      )}

      <ErrorText error={error} />

      {change.status === 'previewed' && change.confirmText && (
        <label className="block text-sm">
          Type <span className="font-mono font-semibold">{change.confirmText}</span> to confirm
          <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} className="mt-1 max-w-sm" autoComplete="off" />
        </label>
      )}

      {change.status === 'previewed' && (
        <div className="flex justify-end gap-2">
          <Button onClick={() => api.post(`/changes/${change.id}/cancel`).then(() => onClose?.())}>Cancel</Button>
          <Button
            variant={change.confirmText ? 'danger' : 'primary'}
            onClick={apply}
            busy={busy}
            disabled={!canWrite || (!!change.confirmText && confirm !== change.confirmText)}
            title={canWrite ? '' : 'Read-only connection'}
          >
            {change.kind === 'service' ? change.summary.split(' on ')[0] : 'Apply change'}
          </Button>
        </div>
      )}
      {running && <p className="text-sm text-sky-800">Applying… you can close this window; the change keeps running.</p>}
    </div>
  );
}
