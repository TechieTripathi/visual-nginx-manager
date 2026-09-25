import { useState, type FormEvent } from 'react';
import { api, type ChangeInfo, type ChangeRequest, type TargetInput } from '../api';
import { ChangeFlow } from './ChangeFlow';
import { Button, ErrorText, Field, Input } from './ui';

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
        </Field>
      )}
      <div className="grid grid-cols-[6rem_1fr_7rem] gap-2">
        <Field label="Scheme">
          <select value={scheme} onChange={(e) => setScheme(e.target.value as 'http' | 'https')} className="block w-full rounded-md px-2 py-1.5 text-sm ring-1 ring-slate-300">
            <option>http</option>
            <option>https</option>
          </select>
        </Field>
        <Field label="Backend host">
          <Input value={host} onChange={(e) => setHost(e.target.value)} required />
        </Field>
        <Field label="Port">
          <Input value={port} onChange={(e) => setPort(e.target.value)} type="number" min={1} max={65535} required autoFocus={!withDomain} />
        </Field>
      </div>
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          Preview change
        </Button>
      </div>
    </form>
  );
}
