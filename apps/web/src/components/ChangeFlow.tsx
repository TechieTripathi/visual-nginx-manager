import { useQueryClient } from '@tanstack/react-query';
import { ChevronRightIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type ChangeInfo, type ChangeStatus, type Impact, type Risk, type Step } from '../api';
import { CertificateChange } from './CertificateChange';
import { TargetSummary, useWorkTarget } from './WorkTarget';
import { ErrorText, Notice } from './app';

export const statusView: Record<ChangeStatus, { label: string; tone: 'success' | 'warning' | 'danger' | 'muted' | 'info' }> = {
  previewed: { label: 'Preview', tone: 'info' },
  running: { label: 'Running', tone: 'info' },
  applied: { label: '✓ Applied', tone: 'success' },
  'applied-with-warnings': { label: '⚠ Applied with warnings', tone: 'warning' },
  failed: { label: '✕ Not applied', tone: 'danger' },
  'rolled-back': { label: '↺ Rolled back', tone: 'warning' },
  'partially-applied': { label: '◐ Partially applied', tone: 'warning' },
  'rollback-failed': { label: '✕ Rollback failed — check server', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};

const stepIcon: Record<Step['status'], string> = { running: '…', ok: '✓', warning: '⚠', failed: '✕', skipped: '–' };
const stepColor: Record<Step['status'], string> = {
  running: 'text-sky-700',
  ok: 'text-emerald-700',
  warning: 'text-amber-700',
  failed: 'text-red-700',
  skipped: 'text-muted-foreground',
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
            {s.detail && <div className="break-words text-xs text-muted-foreground">{s.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

const riskView = {
  low: { label: 'Low risk', variant: 'success' },
  medium: { label: 'Medium risk', variant: 'warning' },
  high: { label: 'High risk', variant: 'danger' },
} as const;

const scopeText: Record<Impact['scope'], string> = {
  none: 'No configuration changes.',
  site: 'Only this website is affected.',
  shared: 'Shared configuration: more than one site or a shared pool/zone is affected.',
  global: 'Server-wide: every website on this Nginx is affected.',
};

/** Risk and impact of a change, in plain language, with the full detail one click away. */
export function ImpactPanel({ impact, risk }: { impact?: Impact; risk?: Risk }) {
  const [open, setOpen] = useState(false);
  if (!impact || !risk) return null;
  const r = riskView[risk.level];
  const extra = impact.upstreams.length + impact.cacheZones.length + impact.rateZones.length + impact.streams.length + impact.files.length;
  return (
    <section aria-label="Impact and risk" className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={r.variant}>{r.label}</Badge>
        <span className="text-sm">{scopeText[impact.scope]}</span>
      </div>
      <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
        {risk.reasons.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      {impact.websites.length > 0 && (
        <div className="text-sm">
          <span className="text-muted-foreground">Affected website{impact.websites.length === 1 ? '' : 's'}: </span>
          {impact.websites.map((w) => w.name).join(', ')}
        </div>
      )}
      {extra > 0 && (
        <div>
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronRightIcon className={open ? 'rotate-90' : ''} aria-hidden />
            {open ? 'Hide full impact' : 'View full impact'}
          </Button>
          {open && (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {impact.upstreams.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Backend pools</dt>
                  <dd>{impact.upstreams.join(', ')}</dd>
                </>
              )}
              {impact.cacheZones.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Cache zones</dt>
                  <dd>{impact.cacheZones.join(', ')}</dd>
                </>
              )}
              {impact.rateZones.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Rate-limit zones</dt>
                  <dd>{impact.rateZones.join(', ')}</dd>
                </>
              )}
              {impact.streams.length > 0 && (
                <>
                  <dt className="text-muted-foreground">TCP/UDP proxies</dt>
                  <dd>{impact.streams.map((s) => s.label).join(', ')}</dd>
                </>
              )}
              {impact.files.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Configuration files</dt>
                  <dd className="font-mono text-xs break-all">{impact.files.join(', ')}</dd>
                </>
              )}
              {impact.explanation.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Why</dt>
                  <dd>{impact.explanation.join(' ')}</dd>
                </>
              )}
            </dl>
          )}
        </div>
      )}
    </section>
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

  const target = useWorkTarget();
  const v = statusView[change.status];
  return (
    <div className="space-y-4">
      <TargetSummary />
      <div>
        <div className="text-xs text-muted-foreground">Change</div>
        <div className="mt-0.5 font-medium">{change.summary}</div>
      </div>

      {change.files.length > 0 && (
      <div>
        <div className="text-xs text-muted-foreground">Files</div>
        <ul className="mt-1 space-y-0.5 font-mono text-xs">
          {change.files.map((f) => (
            <li key={f.path}>
              <Badge variant={f.action === 'create' ? 'success' : f.action === 'delete' ? 'danger' : 'info'}>{f.action}</Badge> {f.path}
              {f.symlink && <span className="text-muted-foreground"> (link {f.symlink.link})</span>}
            </li>
          ))}
        </ul>
      </div>
      )}

      {change.certificate && <CertificateChange info={change.certificate} />}

      <ImpactPanel {...(change.impact ? { impact: change.impact } : {})} {...(change.risk ? { risk: change.risk } : {})} />

      {change.warnings.map((w) => (
        <Notice key={w} tone="warning">
          {w}
        </Notice>
      ))}

      {change.diff && (
        <div>
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setShowDiff(!showDiff)} aria-expanded={showDiff}>
            <ChevronRightIcon className={showDiff ? 'rotate-90' : ''} aria-hidden />
            {showDiff ? 'Hide diff' : 'Show diff'}
          </Button>
          {showDiff && <Diff text={change.diff} />}
        </div>
      )}

      {steps.length > 0 && (
        <div className="rounded-md border bg-muted/50 p-3">
          <Steps steps={steps} />
        </div>
      )}

      {finished && (
        <Notice tone={v.tone === 'success' || v.tone === 'danger' ? v.tone : 'warning'} title={v.label}>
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
        </Notice>
      )}

      <ErrorText error={error} />

      {change.status === 'previewed' && change.confirmText && (
        <label className="block text-sm">
          Type <span className="font-mono font-semibold">{change.confirmText}</span> to confirm
          <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} className="mt-1 max-w-sm" autoComplete="off" />
        </label>
      )}

      {change.status === 'previewed' && change.canApply === false && (
        <Notice tone="info" title="An administrator has to apply this">
          {change.applyBlockedReason} You can share this preview with an admin, or cancel it.
        </Notice>
      )}
      {change.status === 'previewed' && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => api.post(`/changes/${change.id}/cancel`).then(() => onClose?.())}>Cancel</Button>
          <Button
            variant={change.confirmText ? 'destructive' : 'default'}
            onClick={apply}
            busy={busy}
            disabled={!canWrite || change.canApply === false || (!!change.confirmText && confirm !== change.confirmText)}
            title={!canWrite ? 'Read-only connection' : change.canApply === false ? (change.applyBlockedReason ?? '') : ''}
          >
            {change.kind === 'service' ? change.summary : `Apply to ${target?.website?.name ?? target?.server.name ?? 'server'}`}
          </Button>
        </div>
      )}
      {running && <p className="text-sm text-sky-800">Applying… you can close this window; the change keeps running.</p>}
    </div>
  );
}
