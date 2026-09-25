import { Badge } from '@/components/ui/badge';
import type { CertificateView, ExpiryLevel } from '../api';

const expiryView: Record<ExpiryLevel, { label: (d: number) => string; variant: 'success' | 'warning' | 'danger' }> = {
  valid: { label: (d) => `Valid · ${d} days left`, variant: 'success' },
  expiring: { label: (d) => `Expires in ${d} days`, variant: 'warning' },
  soon: { label: (d) => `Expires in ${d} days`, variant: 'danger' },
  critical: { label: (d) => `Expires in ${d} day${d === 1 ? '' : 's'}!`, variant: 'danger' },
  expired: { label: (d) => `Expired ${-d} day${d === -1 ? '' : 's'} ago`, variant: 'danger' },
};

/** Status badge for a certificate (text, never colour alone). */
export function CertificateBadge({ cert }: { cert: Pick<CertificateView, 'state' | 'expiry'> }) {
  if (cert.state === 'missing') return <Badge variant="danger">Certificate file missing</Badge>;
  if (cert.state !== 'ok' || !cert.expiry) return <Badge variant="danger">Certificate unreadable</Badge>;
  const v = expiryView[cert.expiry.level];
  return <Badge variant={v.variant}>{v.label(cert.expiry.daysLeft)}</Badge>;
}
