import { ShieldCheckIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, type ChangeInfo, type CertificateView } from '../api';
import { ActionButton } from '../components/ActionButton';
import { CertificateBadge } from '../components/CertificateBadge';
import { ManageCertificate } from '../components/ManageCertificate';
import { WorkTargetProvider } from '../components/WorkTarget';
import { EmptyState, Modal, Notice, PageHeader, Panel } from '../components/app';
import { NotDiscovered } from './NotDiscovered';
import { useServer } from './ServerLayout';

const rank = (c: CertificateView) => (c.state !== 'ok' ? -1000 : (c.expiry?.daysLeft ?? 0));
const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');

/** FR-408/409, US-704: every certificate the configuration uses, most urgent first. Metadata only, never keys. */
export function CertificatesPage() {
  const { id, server, snap, discover, discovering } = useServer();
  const [replace, setReplace] = useState<{ websiteId: string } | null>(null);
  if (!snap) return <NotDiscovered title="Certificates" />;
  const replacing = replace && snap.model?.websites.find((w) => w.id === replace.websiteId);
  const certs = [...snap.certificates].sort((a, b) => rank(a) - rank(b));
  const urgent = certs.filter((c) => c.state !== 'ok' || (c.expiry && c.expiry.level !== 'valid'));

  return (
    <div className="space-y-4">
      <PageHeader level={2} title="Certificates" description="HTTPS certificates used by this server's websites, with expiry and renewal. Private keys are never read." />
      {urgent.length > 0 && (
        <Notice tone={urgent.some((c) => c.state !== 'ok' || c.expiry?.level === 'expired' || c.expiry?.level === 'critical') ? 'danger' : 'warning'} title={`${urgent.length} certificate${urgent.length === 1 ? ' needs' : 's need'} attention`}>
          Renew them before they expire, or visitors will see a security error.
        </Notice>
      )}
      {!snap.observed && (
        <EmptyState
          title="Certificates haven't been read yet"
          action={
            <Button onClick={discover} busy={discovering}>
              Refresh discovery
            </Button>
          }
        >
          The last discovery ran before VNM read certificate files. Refresh to read them (read-only; nothing changes on the server).
        </EmptyState>
      )}
      {snap.observed && certs.length === 0 && (
        <EmptyState title="No HTTPS certificates">None of the enabled websites use HTTPS yet. Open a website and choose Enable HTTPS.</EmptyState>
      )}
      {certs.map((c) => (
        <Panel
          key={c.path}
          title={
            <span className="flex items-center gap-2">
              <ShieldCheckIcon className="size-4 text-muted-foreground" aria-hidden />
              {c.subject ?? c.letsEncryptName ?? c.path.split('/').at(-2) ?? c.path}
            </span>
          }
          actions={
            <span className="flex items-center gap-2">
              <CertificateBadge cert={c} />
              {c.source?.kind === 'letsencrypt' && c.state === 'ok' && (
                <ActionButton
                  label="Renew now"
                  title={`Renew ${c.letsEncryptName ?? c.subject ?? c.path}`}
                  size="sm"
                  canWrite={snap.canWrite}
                  create={() => api.post<ChangeInfo>(`/servers/${id}/certificates/renew`, { path: c.path })}
                />
              )}
            </span>
          }
        >
          {c.error && <p className="mb-3 text-sm text-red-800">{c.error}</p>}
          {c.source?.external && (
            <Notice tone="warning" title="External management detected" className="mb-3">
              This certificate appears to be managed by {c.source.label}. VNM can inspect it and show its expiry, names and issuer, but will not renew it or change its files.
            </Notice>
          )}
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted-foreground">Names</dt>
            <dd>{c.names.length ? c.names.join(', ') : '—'}</dd>
            <dt className="text-muted-foreground">Issuer</dt>
            <dd>
              {c.issuer ?? '—'}
              {c.selfSigned && <Badge variant="warning" className="ml-2">Self-signed</Badge>}
            </dd>
            <dt className="text-muted-foreground">Valid</dt>
            <dd>
              {date(c.validFrom)} → <strong>{date(c.validTo)}</strong>
            </dd>
            <dt className="text-muted-foreground">Source</dt>
            <dd>{c.source?.label ?? '—'}</dd>
            <dt className="text-muted-foreground">Renewal</dt>
            <dd>
              {c.source?.autoRenew ? <Badge variant="success">Automatic</Badge> : null} {c.source?.renewalNote ?? c.renewal ?? '—'}
              {c.renewal && c.source?.kind === 'letsencrypt' && <span className="block text-xs text-muted-foreground">{c.renewal}</span>}
              {c.nextRenewalCheck && <span className="block text-xs text-muted-foreground">Next renewal check: {new Date(c.nextRenewalCheck).toLocaleString()}</span>}
            </dd>
            <dt className="text-muted-foreground">Used by</dt>
            <dd className="space-y-0.5">
              {c.websites.map((w) => (
                <div key={w.id} className="flex flex-wrap items-center gap-x-2">
                  <Link to={`/servers/${id}/websites/${w.id}`} className="text-primary hover:underline">
                    {w.name}
                  </Link>
                  {w.uncovered.length > 0 && <span className="text-xs text-red-800">not covered: {w.uncovered.join(', ')}</span>}
                  {snap.model?.websites.some((x) => x.id === w.id && x.enabled && x.https) && (
                    <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={!snap.canWrite} onClick={() => setReplace({ websiteId: w.id })}>
                      Manage…
                    </Button>
                  )}
                </div>
              ))}
            </dd>
            <dt className="text-muted-foreground">File</dt>
            <dd className="font-mono text-xs break-all">{c.path}</dd>
            {c.fingerprint && (
              <>
                <dt className="text-muted-foreground">SHA-256</dt>
                <dd className="font-mono text-xs break-all">{c.fingerprint}</dd>
              </>
            )}
          </dl>
        </Panel>
      ))}
      <p className="text-xs text-muted-foreground">
        Days left are counted from now; certificate files are re-read on each Refresh.
        {snap.alertDays && ` Alerts: expiring within ${snap.alertDays[0]} days, soon within ${snap.alertDays[1]}, critical within ${snap.alertDays[2]} (set VNM_CERT_ALERT_DAYS to change).`}
      </p>
      {replacing && replace && (
        <WorkTargetProvider value={{ server: { id, name: server.name, host: server.host }, website: { name: replacing.name } }}>
          <Modal title={`Manage certificate — ${replacing.name}`} onClose={() => setReplace(null)} wide>
            <ManageCertificate serverId={id} websiteId={replacing.id} snapshotId={snap.id} canWrite={snap.canWrite} certificates={snap.certificates} onClose={() => setReplace(null)} />
          </Modal>
        </WorkTargetProvider>
      )}
    </div>
  );
}
