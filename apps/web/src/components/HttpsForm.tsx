import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { api, type ChangeInfo } from '../api';
import { ChangeFlow } from './ChangeFlow';
import { TargetSummary } from './WorkTarget';
import { ErrorText, Field, Notice } from './app';

/** FR-902/903: choose Let's Encrypt or your own certificate, then preview the change. */
export function HttpsForm({ serverId, websiteId, domains, canWrite, onClose }: { serverId: string; websiteId: string; domains: string[]; canWrite: boolean; onClose: () => void }) {
  const [method, setMethod] = useState<'letsencrypt' | 'custom'>('letsencrypt');
  const [email, setEmail] = useState('');
  const [certificate, setCertificate] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [redirect, setRedirect] = useState(true);
  const [change, setChange] = useState<ChangeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = (set: (v: string) => void) => async (file: File | undefined) => {
    if (file && file.size < 100_000) set(await file.text());
  };

  async function preview(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = method === 'letsencrypt' ? { websiteId, method, redirect, ...(email ? { email } : {}) } : { websiteId, method, redirect, certificate, privateKey };
      setChange(await api.post<ChangeInfo>(`/servers/${serverId}/https`, body));
      setPrivateKey(''); // don't keep the key in the page once VNM has it
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (change) return <ChangeFlow change={change} canWrite={canWrite} onClose={onClose} />;

  return (
    <form onSubmit={preview} className="space-y-4">
      <TargetSummary />
      <p className="text-sm text-muted-foreground">Names on the certificate: {domains.join(', ')}</p>
      <RadioGroup value={method} onValueChange={(v) => setMethod(v as 'letsencrypt' | 'custom')} className="gap-2 text-sm" aria-label="Certificate source">
        <label className="flex items-start gap-2.5 rounded-md border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-sidebar-accent">
          <RadioGroupItem value="letsencrypt" className="mt-0.5" />
          <span>
            <strong>Let's Encrypt</strong> — free, automatic, renews itself. Every name must point to this server, and <span className="font-mono">certbot</span> must be installed.
          </span>
        </label>
        <label className="flex items-start gap-2.5 rounded-md border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-sidebar-accent">
          <RadioGroupItem value="custom" className="mt-0.5" />
          <span>
            <strong>Use my own certificate</strong> — e.g. from your SSL provider or company CA. You renew it yourself.
          </span>
        </label>
      </RadioGroup>

      {method === 'letsencrypt' ? (
        <Field label="Email for expiry notices (recommended)">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
      ) : (
        <>
          <Field label="Certificate (PEM)" hint="Your certificate first, then any intermediate / CA bundle certificates.">
            <Textarea rows={6} value={certificate} onChange={(e) => setCertificate(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" required spellCheck={false} />
            <Input type="file" className="mt-1.5" aria-label="Choose certificate file" onChange={(e) => load(setCertificate)(e.target.files?.[0])} />
          </Field>
          <Field label="Private key (PEM)" hint="Stored on the server with mode 0600. VNM never shows it again or writes it to logs.">
            <Textarea rows={5} value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder="-----BEGIN PRIVATE KEY-----" required spellCheck={false} autoComplete="off" />
            <Input type="file" className="mt-1.5" aria-label="Choose key file" onChange={(e) => load(setPrivateKey)(e.target.files?.[0])} />
          </Field>
        </>
      )}

      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={redirect} onCheckedChange={(v) => setRedirect(v === true)} /> Redirect HTTP → HTTPS (recommended)
      </label>
      {method === 'letsencrypt' && (
        <Notice tone="info">
          Three steps, each checked: add a challenge location → issue the certificate with certbot → switch the site to HTTPS. If certbot fails, only the harmless challenge location stays.
        </Notice>
      )}
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="default" busy={busy} disabled={!canWrite}>
          {method === 'letsencrypt' ? 'Check and preview' : 'Check certificate and preview'}
        </Button>
      </div>
    </form>
  );
}
