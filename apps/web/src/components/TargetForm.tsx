import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type ChangeInfo, type ChangeRequest, type DnsCheck, type TargetInput } from '../api';
import { ChangeFlow } from './ChangeFlow';
import { ErrorText, Field } from './app';

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** Live FR-902 check: does the typed domain point to this server? */
function DomainDns({ serverId, domain }: { serverId: string; domain: string }) {
  const [debounced, setDebounced] = useState(domain);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(domain.trim().toLowerCase()), 600);
    return () => clearTimeout(t);
  }, [domain]);
  const valid = DOMAIN_RE.test(debounced);
  const q = useQuery({
    queryKey: ['dns', serverId, debounced],
    queryFn: () => api.get<DnsCheck>(`/servers/${serverId}/dns?domain=${encodeURIComponent(debounced)}`),
    enabled: valid,
    staleTime: 30_000,
  });
  if (!debounced) return null;
  if (!valid) return <p className="mt-1 text-xs text-muted-foreground">Enter a full domain name, e.g. shop.example.com</p>;
  if (q.isFetching || debounced !== domain.trim().toLowerCase()) return <p className="mt-1 text-xs text-muted-foreground">Checking DNS…</p>;
  if (q.error) return <p className="mt-1 text-xs text-red-700">DNS check failed: {(q.error as Error).message}</p>;
  if (!q.data) return null;
  const ok = q.data.status === 'points-here' && !q.data.message.includes('but also');
  const ns = q.data.nameservers;
  const nsOk = ns?.status === 'ok';
  return (
    <div role="status" className="mt-1 space-y-0.5 text-xs">
      <p className={ok ? 'text-emerald-700' : 'text-amber-800'}>
        <span className="font-semibold">{ok ? '✓' : '⚠'} Points to: </span>
        {q.data.message}
      </p>
      {ns && (
        <p className={nsOk ? 'text-muted-foreground' : 'text-amber-800'}>
          <span className="font-semibold">{nsOk ? (ns.onThisServer ? '✓' : 'ℹ') : '⚠'} Nameservers: </span>
          {ns.message}
        </p>
      )}
    </div>
  );
}

/** Collects a target (and optionally a domain), builds a preview, then hands over to ChangeFlow. */
export function TargetChange({
  serverId,
  canWrite,
  initial,
  withDomain,
  toRequest,
  onClose,
}: {
  serverId: string;
  canWrite: boolean;
  initial?: Partial<TargetInput>;
  withDomain?: boolean;
  toRequest: (target: TargetInput, domain: string) => ChangeRequest;
  onClose: () => void;
}) {
  const [domain, setDomain] = useState('');
  const [host, setHost] = useState(initial?.host ?? '127.0.0.1');
  const [port, setPort] = useState(String(initial?.port ?? ''));
  const [scheme, setScheme] = useState<'http' | 'https'>(initial?.scheme ?? 'http');
  const [change, setChange] = useState<ChangeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function preview(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setChange(await api.post<ChangeInfo>(`/servers/${serverId}/changes`, toRequest({ scheme, host: host.trim(), port: Number(port) }, domain.trim())));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (change) return <ChangeFlow change={change} canWrite={canWrite} onClose={onClose} />;

  return (
    <form onSubmit={preview} className="space-y-4">
      {withDomain && (
        <Field label="Domain" hint="The DNS name visitors use. It should point to this server.">
          <Input value={domain} onChange={(e) => setDomain(e.target.value)} required placeholder="api.example.com" autoFocus />
          <DomainDns serverId={serverId} domain={domain} />
        </Field>
      )}
      <div className="grid grid-cols-[6.5rem_1fr_6.5rem] gap-2">
        <Field label="Backend protocol">
          <Select value={scheme} onValueChange={(v) => setScheme(v as 'http' | 'https')}>
            <SelectTrigger className="w-full" aria-label="Backend protocol">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="http">http</SelectItem>
              <SelectItem value="https">https</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Backend host">
          <Input value={host} onChange={(e) => setHost(e.target.value)} required />
        </Field>
        <Field label="Port">
          <Input value={port} onChange={(e) => setPort(e.target.value)} type="number" min={1} max={65535} required autoFocus={!withDomain} />
        </Field>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        How Nginx talks to your app, usually <span className="font-mono">http</span> for apps on this server. This is not the website's HTTPS — use{' '}
        <strong>Enable HTTPS</strong> on the website page for that.
      </p>
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="default" busy={busy}>
          Preview change
        </Button>
      </div>
    </form>
  );
}
