import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { api, type CertificateView, type ChangeInfo } from '../api';
import { CertificateBadge } from './CertificateBadge';
import { ChangeFlow } from './ChangeFlow';
import { TargetSummary } from './WorkTarget';
import { ErrorText, Field, Notice } from './app';

export type Method = 'letsencrypt' | 'existing' | 'custom' | 'pfx';

/** Does certificate name `pattern` (e.g. "*.example.com") cover `domain`? Wildcards cover one label. */
function covers(pattern: string, domain: string): boolean {
  const p = pattern.toLowerCase();
  const d = domain.toLowerCase();
  return p === d || (p.startsWith('*.') && d.includes('.') && d.slice(d.indexOf('.') + 1) === p.slice(2));
}

function base64(buf: ArrayBuffer): string {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function Choice({ value, children }: { value: Method; children: ReactNode }) {
  return (
    <label className="flex items-start gap-2.5 rounded-md border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-sidebar-accent">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span>{children}</span>
    </label>
  );
}

/**
 * FR-902/903/907: enable HTTPS (Let's Encrypt or your own certificate), or — when the site already
 * has HTTPS — replace its certificate. Own certificates can be pasted/uploaded as PEM, uploaded as a
 * .pfx/.p12 bundle, or picked from the certificates already on the server.
 */
export function HttpsForm({
  serverId,
  websiteId,
  domains,
  canWrite,
  onClose,
  replacing = false,
  certificates = [],
  current,
  fixedMethod,
  acknowledgeExternal,
  onBack,
}: {
  serverId: string;
  websiteId: string;
  domains: string[];
  canWrite: boolean;
  onClose: () => void;
  /** The site already has HTTPS: only the certificate changes. */
  replacing?: boolean;
  /** Certificates found on the server (from discovery), offered for reuse. */
  certificates?: CertificateView[];
  /** The certificate the site uses now. */
  current?: string;
  /** The source was already chosen (Manage certificate): don't offer the others. */
  fixedMethod?: Method;
  /** The user confirmed replacing a certificate another tool manages. */
  acknowledgeExternal?: boolean;
  /** Shows "Back" instead of "Cancel" (a step inside Manage certificate). */
  onBack?: () => void;
}) {
  const [method, setMethod] = useState<Method>(fixedMethod ?? (replacing ? 'custom' : 'letsencrypt'));
  const [email, setEmail] = useState('');
  const [certificate, setCertificate] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [chain, setChain] = useState('');
  const [pfx, setPfx] = useState<{ name: string; data: string } | null>(null);
  const [pfxPassword, setPfxPassword] = useState('');
  const [certificatePath, setCertificatePath] = useState('');
  const [redirect, setRedirect] = useState(true);
  const [change, setChange] = useState<ChangeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const usable = certificates.filter((c) => c.state === 'ok' && c.expiry && c.expiry.level !== 'expired' && c.path !== current);

  const load = (set: (v: string) => void) => async (file: File | undefined) => {
    if (file && file.size < 100_000) set(await file.text());
  };
  const loadPfx = async (file: File | undefined) => {
    setPfx(file && file.size < 100_000 ? { name: file.name, data: base64(await file.arrayBuffer()) } : null);
  };

  async function preview(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const common = { websiteId, method, redirect, ...(acknowledgeExternal ? { acknowledgeExternal } : {}) };
      const body =
        method === 'letsencrypt'
          ? { ...common, ...(email ? { email } : {}) }
          : method === 'existing'
            ? { ...common, certificatePath }
            : method === 'pfx'
              ? { ...common, pfx: pfx?.data ?? '', pfxPassword }
              : { ...common, certificate, privateKey, ...(chain.trim() ? { chain } : {}) };
      setChange(await api.post<ChangeInfo>(`/servers/${serverId}/https`, body));
      // Don't keep secrets in the page once VNM has them.
      setPrivateKey('');
      setPfx(null);
      setPfxPassword('');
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
      {!fixedMethod && <p className="text-sm text-muted-foreground">Names on the certificate: {domains.join(', ')}</p>}
      {replacing && current && !fixedMethod && (
        <p className="text-sm text-muted-foreground">
          Now using <span className="font-mono text-xs break-all">{current}</span>. Only the certificate changes; ports and redirects stay as they are, and the old files are kept.
        </p>
      )}
      {!fixedMethod && (
      <RadioGroup value={method} onValueChange={(v) => setMethod(v as Method)} className="gap-2 text-sm" aria-label="Certificate source">
        {!replacing && (
          <Choice value="letsencrypt">
            <strong>Let's Encrypt</strong> — free, automatic, renews itself. Every name must point to this server, and <span className="font-mono">certbot</span> must be installed.
          </Choice>
        )}
        <Choice value="custom">
          <strong>Upload my certificate (PEM)</strong> — e.g. from your SSL provider or company CA. You renew it yourself.
        </Choice>
        <Choice value="pfx">
          <strong>Upload a .pfx / .p12 file</strong> — the certificate and key in one password-protected file (common from Windows/IIS and some providers).
        </Choice>
        <Choice value="existing">
          <strong>A certificate already on this server</strong> — reuse one another site uses (e.g. a wildcard). Nothing is uploaded.
        </Choice>
      </RadioGroup>
      )}

      {method === 'letsencrypt' && (
        <Field label="Email for expiry notices (recommended)">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
      )}
      {method === 'custom' && (
        <>
          <Field label="Certificate" hint="Your certificate (.crt / .pem). It may already include the intermediate certificates.">
            <Input type="file" accept=".crt,.pem,.cer" aria-label="Choose certificate file" onChange={(e) => load(setCertificate)(e.target.files?.[0])} />
            <Textarea rows={4} className="mt-1.5" value={certificate} onChange={(e) => setCertificate(e.target.value)} placeholder="…or paste -----BEGIN CERTIFICATE-----" required spellCheck={false} aria-label="Certificate (PEM)" />
          </Field>
          <Field label="Private key" hint="The key (.key / .pem). Stored on the server with mode 0600. VNM never shows it again or writes it to logs.">
            <Input type="file" accept=".key,.pem" aria-label="Choose key file" onChange={(e) => load(setPrivateKey)(e.target.files?.[0])} />
            <Textarea rows={4} className="mt-1.5" value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder="…or paste -----BEGIN PRIVATE KEY-----" required spellCheck={false} autoComplete="off" aria-label="Private key (PEM)" />
          </Field>
          <Field label="CA / chain (optional)" hint="The intermediate certificates (&quot;CA bundle&quot;) from your provider, if they are not in the certificate file.">
            <Input type="file" accept=".crt,.pem,.cer,.ca-bundle" aria-label="Choose chain file" onChange={(e) => load(setChain)(e.target.files?.[0])} />
            <Textarea rows={3} className="mt-1.5" value={chain} onChange={(e) => setChain(e.target.value)} placeholder="…or paste the intermediate certificates" spellCheck={false} aria-label="CA / chain (PEM)" />
          </Field>
        </>
      )}
      {method === 'pfx' && (
        <>
          <Field label=".pfx / .p12 file" hint="Converted to PEM by VNM; the key is stored on the server with mode 0600.">
            <Input type="file" accept=".pfx,.p12,application/x-pkcs12" aria-label="Choose .pfx file" required onChange={(e) => loadPfx(e.target.files?.[0])} />
          </Field>
          <Field label="Password of the .pfx file" hint="Used once to open the file; never stored.">
            <PasswordInput value={pfxPassword} onChange={(e) => setPfxPassword(e.target.value)} autoComplete="off" />
          </Field>
        </>
      )}
      {method === 'existing' &&
        (usable.length === 0 ? (
          <Notice tone="info">No other valid certificates were found on this server. Refresh discovery if you just added one.</Notice>
        ) : (
          <RadioGroup value={certificatePath} onValueChange={setCertificatePath} className="gap-2 text-sm" aria-label="Certificate on the server">
            {usable.map((c) => {
              const missing = domains.filter((d) => !c.names.some((n) => covers(n, d)));
              const wildcards = c.names.filter((n) => n.startsWith('*.'));
              return (
                <label key={c.path} className="flex items-start gap-2.5 rounded-md border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-sidebar-accent has-[:disabled]:opacity-70">
                  <RadioGroupItem value={c.path} className="mt-0.5" disabled={missing.length > 0} aria-label={c.subject ?? c.path} />
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <strong>{c.subject ?? c.path}</strong>
                      <CertificateBadge cert={c} />
                      {missing.length === 0 ? <Badge variant="success">Covers this site</Badge> : <Badge variant="danger">Does not cover this site</Badge>}
                    </span>
                    <span className="block text-muted-foreground">
                      {c.names.join(', ')} · {c.issuer ?? 'unknown issuer'}
                      {c.websites.length > 0 && ` · used by ${c.websites.map((w) => w.name).join(', ')}`}
                    </span>
                    <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs" aria-label="Coverage">
                      {domains.map((d) =>
                        missing.includes(d) ? (
                          <span key={d} className="text-red-800">✕ {d} not covered</span>
                        ) : (
                          <span key={d} className="text-emerald-800">✓ {d}</span>
                        ),
                      )}
                    </span>
                    {wildcards.length > 0 && (
                      <span className="block text-xs text-muted-foreground">
                        {wildcards
                          .map((w) => {
                            const base = w.slice(2);
                            return `${w} covers names one level below ${base} (e.g. api.${base}), not deeper ones like a.b.${base}${c.names.includes(base) ? '' : `, and not ${base} itself`}`;
                          })
                          .join('; ')}
                        .
                      </span>
                    )}
                    <span className="block font-mono text-xs break-all text-muted-foreground">{c.path}</span>
                  </span>
                </label>
              );
            })}
          </RadioGroup>
        ))}

      {!replacing && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={redirect} onCheckedChange={(v) => setRedirect(v === true)} /> Redirect HTTP → HTTPS (recommended)
        </label>
      )}
      {method === 'letsencrypt' && (
        <Notice tone="info">
          Three steps, each checked: add a challenge location → issue the certificate with certbot → {replacing ? 'point the site at it' : 'switch the site to HTTPS'}. Before anything changes, VNM checks certbot, port 80, DNS and conflicting server blocks. If certbot fails, only the harmless challenge location stays.
        </Notice>
      )}
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" type="button" onClick={onBack ?? onClose}>
          {onBack ? 'Back' : 'Cancel'}
        </Button>
        <Button type="submit" variant="default" busy={busy} disabled={!canWrite || (method === 'existing' && !certificatePath) || (method === 'pfx' && !pfx)}>
          {method === 'letsencrypt' ? 'Check and preview' : 'Validate certificate and preview'}
        </Button>
      </div>
    </form>
  );
}
