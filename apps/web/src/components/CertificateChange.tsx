import { ArrowDownIcon } from 'lucide-react';
import type { CertificateChangeInfo } from '../api';

const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : undefined);
const daysLeft = (iso?: string) => (iso ? Math.floor((new Date(iso).getTime() - Date.now()) / 86_400_000) : undefined);

function Card({ label, cert }: { label: string; cert: { subject?: string; issuer?: string; names: string[]; validTo?: string; source?: string; path: string } }) {
  const d = daysLeft(cert.validTo);
  return (
    <div className="rounded-md border bg-card p-3 text-sm">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{cert.subject ?? cert.names[0] ?? cert.path}</div>
      <div className="text-muted-foreground">{[cert.source, cert.issuer].filter(Boolean).join(' · ')}</div>
      {cert.validTo && (
        <div>
          Expires {date(cert.validTo)}
          {d !== undefined && <span className="text-muted-foreground"> ({d < 0 ? `expired ${-d} days ago` : `${d} days left`})</span>}
        </div>
      )}
      {cert.names.length > 0 && <div className="text-muted-foreground">Names: {cert.names.join(', ')}</div>}
      <div className="font-mono text-xs break-all text-muted-foreground">{cert.path}</div>
    </div>
  );
}

/** Certificate spec §5: the certificate the site uses now, the one it will use, and how much config changes. */
export function CertificateChange({ info }: { info: CertificateChangeInfo }) {
  const shared = [...new Set(info.current.flatMap((c) => c.sharedWith))];
  return (
    <section aria-label="Certificate change" className="space-y-2">
      <div className="text-xs text-muted-foreground">Certificate change</div>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
        {info.current.length ? info.current.map((c) => <Card key={c.path} label="Current" cert={c} />) : <div className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">Current: no certificate (HTTP only)</div>}
        <ArrowDownIcon className="mx-auto size-4 text-muted-foreground sm:-rotate-90" aria-hidden />
        <Card label="New" cert={info.next} />
      </div>
      <p className="text-sm text-muted-foreground">
        {info.serverBlocks > 0
          ? `Affected configuration: ${info.serverBlocks} server block${info.serverBlocks === 1 ? '' : 's'}.`
          : 'Renewed in place: the configuration keeps pointing at the same certificate files.'}
        {shared.length > 0 && ` ${shared.join(', ')} also use${shared.length === 1 ? 's' : ''} the current certificate and keep${shared.length === 1 ? 's' : ''} it.`}
      </p>
    </section>
  );
}
