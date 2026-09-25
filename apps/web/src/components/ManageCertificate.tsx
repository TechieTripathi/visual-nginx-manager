import { useQuery } from '@tanstack/react-query';
import { CheckIcon, ShieldCheckIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { api, type CertificateView, type ChangeInfo, type HttpsAnalysisInfo, type HttpsOption } from '../api';
import { CertificateBadge } from './CertificateBadge';
import { ChangeFlow } from './ChangeFlow';
import { HttpsForm, type Method } from './HttpsForm';
import { TargetSummary } from './WorkTarget';
import { ErrorText, Notice } from './app';

type Choice = Method | 'keep' | 'renew';

const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');

const sourceTone = { letsencrypt: 'success', vnm: 'info', server: 'muted', external: 'warning' } as const;

/** The certificate a site uses now: names, issuer, expiry, source and renewal — never the key. */
export function CurrentCertificate({ cert }: { cert: HttpsAnalysisInfo['current'][number] }) {
  return (
    <div className="space-y-1.5 rounded-md border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheckIcon className="size-4 text-muted-foreground" aria-hidden />
        <strong>{cert.subject ?? cert.path.split('/').at(-2) ?? cert.path}</strong>
        {cert.state && cert.state !== ('unknown' as string) ? <CertificateBadge cert={cert as CertificateView} /> : <Badge variant="muted">Not read yet — refresh discovery</Badge>}
        {cert.source && <Badge variant={sourceTone[cert.source.kind]}>{cert.source.label}</Badge>}
      </div>
      {cert.names && cert.names.length > 0 && <p className="text-muted-foreground">Names: {cert.names.join(', ')}</p>}
      {cert.validTo && (
        <p className="text-muted-foreground">
          {cert.issuer ?? 'Unknown issuer'} · valid {date(cert.validFrom)} → <strong className="text-foreground">{date(cert.validTo)}</strong>
        </p>
      )}
      {cert.source && <p className="text-muted-foreground">Renewal: {cert.source.renewalNote}</p>}
      <p className="font-mono text-xs break-all text-muted-foreground">{cert.path}</p>
    </div>
  );
}

function Option({ value, option, children }: { value: Choice; option?: HttpsOption; children: ReactNode }) {
  const off = option && !option.ok;
  return (
    <label className="flex items-start gap-2.5 rounded-md border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-sidebar-accent has-[:disabled]:opacity-60">
      <RadioGroupItem value={value} className="mt-0.5" disabled={off} />
      <span>
        {children}
        {off && <span className="mt-1 block text-xs text-muted-foreground">Not available: {option.reason}</span>}
      </span>
    </label>
  );
}

/**
 * Manage certificate (certificate spec §12/§16): shows what VNM found (blocks, redirect, current
 * certificate, its source and who shares it), offers only the options that would work, then hands
 * over to the certificate form and the usual preview → apply flow.
 */
export function ManageCertificate({ serverId, websiteId, snapshotId, canWrite, certificates, onClose }: { serverId: string; websiteId: string; snapshotId: string; canWrite: boolean; certificates: CertificateView[]; onClose: () => void }) {
  const q = useQuery({ queryKey: ['https', serverId, websiteId, snapshotId], queryFn: () => api.get<HttpsAnalysisInfo>(`/servers/${serverId}/websites/${websiteId}/https`) });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [step, setStep] = useState<'choose' | 'form'>('choose');
  const [ack, setAck] = useState(false);
  const [renewal, setRenewal] = useState<ChangeInfo | null>(null);
  const [renewError, setRenewError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  if (q.isLoading) return <p className="text-sm text-muted-foreground">Analysing the website's HTTPS configuration…</p>;
  if (q.error || !q.data) return <ErrorText error={q.error ?? new Error('No analysis available.')} />;
  const h = q.data;
  const replacing = h.mode === 'replace';
  const selected = choice ?? (replacing ? 'keep' : h.options.letsencrypt.ok ? 'letsencrypt' : 'custom');
  const needsAck = replacing && !!h.external;

  if (renewal) return <ChangeFlow change={renewal} canWrite={canWrite} onClose={onClose} />;

  async function renewNow(path: string) {
    setBusy(true);
    setRenewError(null);
    try {
      setRenewal(await api.post<ChangeInfo>(`/servers/${serverId}/certificates/renew`, { path }));
    } catch (e) {
      setRenewError(e);
    } finally {
      setBusy(false);
    }
  }

  if (step === 'form' && selected !== 'keep' && selected !== 'renew') {
    return (
      <div className="space-y-4">
        <HttpsForm
          serverId={serverId}
          websiteId={websiteId}
          domains={h.domains}
          canWrite={canWrite}
          onClose={onClose}
          onBack={() => setStep('choose')}
          replacing={replacing}
          certificates={certificates}
          current={h.current[0]?.path}
          fixedMethod={selected}
          acknowledgeExternal={needsAck && ack}
        />
      </div>
    );
  }

  const blocked = !h.options.upload.ok && !h.options.letsencrypt.ok;
  return (
    <div className="space-y-4">
      <TargetSummary />
      <section aria-label="HTTPS analysis" className="space-y-2">
        <h3 className="text-sm font-semibold">HTTPS analysis</h3>
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          {h.detected.map((d) => (
            <li key={d} className="flex items-center gap-1.5">
              <CheckIcon className="size-4 text-emerald-700" aria-hidden />
              {d}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">
          Names: {h.domains.join(', ')}.{' '}
          {replacing
            ? `Affected: ${h.affected.serverBlocks} server block${h.affected.serverBlocks === 1 ? '' : 's'}, ${h.affected.certificates} certificate${h.affected.certificates === 1 ? '' : 's'}.`
            : `HTTPS will be added to ${h.affected.serverBlocks} server block${h.affected.serverBlocks === 1 ? '' : 's'}.`}
        </p>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">Show server blocks</summary>
          <ul className="mt-1.5 space-y-1">
            {h.blocks.map((b) => (
              <li key={b.serverId} className="font-mono break-all">
                {b.file}:{b.line} · listen {b.listen.join(', ') || '(default)'}
                {b.redirectOnly ? ' · redirect only' : ''}
                {b.certificate ? ` · ${b.certificate}` : ''}
                {b.certificateFrom === 'http' ? ' (inherited from http {})' : b.certificateFrom === 'shared-file' ? ` (set in ${b.sharedFile})` : ''}
              </li>
            ))}
          </ul>
        </details>
      </section>

      {h.current.length > 0 && (
        <section aria-label="Current certificate" className="space-y-2">
          <h3 className="text-sm font-semibold">Current certificate{h.current.length > 1 ? 's' : ''}</h3>
          {h.current.map((c) => (
            <CurrentCertificate key={c.path} cert={c} />
          ))}
          {h.sharedWith.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Also used by {h.sharedWith.join(', ')}. Replacing it here changes only {h.name}; the other site{h.sharedWith.length === 1 ? ' keeps' : 's keep'} the current certificate.
            </p>
          )}
        </section>
      )}

      {h.external && (
        <Notice tone="warning" title="External management detected">
          <p>
            This certificate appears to be managed by <strong>{h.external.label}</strong>. {h.external.note} VNM will not renew it or change its files.
          </p>
          <label className="mt-2 flex items-start gap-2">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" />
            <span>I understand: if I replace it, {h.name} stops using it, and {h.external.label} keeps renewing the old certificate.</span>
          </label>
        </Notice>
      )}

      {blocked ? (
        <Notice tone="info" title={replacing ? 'The certificate cannot be replaced here' : 'HTTPS cannot be enabled here'}>
          {!h.options.upload.ok && h.options.upload.reason}
        </Notice>
      ) : (
        <section aria-label={replacing ? 'Manage certificate' : 'Enable HTTPS'} className="space-y-2">
          <h3 className="text-sm font-semibold">{replacing ? 'What do you want to do?' : 'Certificate'}</h3>
          <RadioGroup value={selected} onValueChange={(v) => setChoice(v as Choice)} className="gap-2 text-sm" aria-label="Certificate choice">
            {replacing && (
              <Option value="keep">
                <strong>Keep the current certificate</strong>
              </Option>
            )}
            {replacing && h.options.renew.ok && (
              <Option value="renew" option={h.options.renew}>
                <strong>Renew now</strong> — get a fresh Let's Encrypt certificate for the same names. certbot already renews it automatically when 30 days are left.
              </Option>
            )}
            {(!replacing || !h.options.renew.ok) && (
              <Option value="letsencrypt" option={h.options.letsencrypt}>
                <strong>{replacing ? 'Replace with Let\'s Encrypt' : "Let's Encrypt"}</strong> — free, automatic, renews itself. Every name must point to this server.
              </Option>
            )}
            <Option value="custom" option={h.options.upload}>
              <strong>Upload a certificate</strong> — PEM files from your SSL provider or company CA.
            </Option>
            <Option value="pfx" option={h.options.upload}>
              <strong>Upload a .pfx / .p12 file</strong> — certificate and key in one password-protected file.
            </Option>
            <Option value="existing" option={h.options.existing}>
              <strong>Use a certificate already on this server</strong> — for example a wildcard another site uses; the list shows which names each one covers.
            </Option>
          </RadioGroup>
        </section>
      )}

      <ErrorText error={renewError} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" type="button" onClick={onClose}>
          {selected === 'keep' ? 'Close' : 'Cancel'}
        </Button>
        {!blocked && selected !== 'keep' && (
          <Button
            type="button"
            busy={busy}
            disabled={!canWrite || (needsAck && !ack)}
            onClick={() => (selected === 'renew' && h.options.renew.ok && h.options.renew.path ? renewNow(h.options.renew.path) : setStep('form'))}
          >
            {selected === 'renew' ? 'Check and preview' : 'Continue'}
          </Button>
        )}
      </div>
    </div>
  );
}
