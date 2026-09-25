import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { api, type ServerInfo } from '../api';
import { ErrorText, Field, Notice, Panel } from './app';

type Creds = 'keep' | 'key' | 'password';

/** Edit how VNM connects: name, address, user and (optionally) replace the credentials. */
export function EditConnection({ server, onSaved }: { server: ServerInfo; onSaved?: () => void }) {
  const qc = useQueryClient();
  const initial = { name: server.name, host: server.host, port: String(server.port), username: server.username, privateKey: '', passphrase: '', password: '' };
  const [form, setForm] = useState(initial);
  const [creds, setCreds] = useState<Creds>('keep');
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(null);
    setForm({ ...form, [k]: e.target.value });
  };

  const addressChanged = form.host.trim() !== server.host || Number(form.port) !== server.port;
  const dirty = form.name.trim() !== server.name || addressChanged || form.username.trim() !== server.username || creds !== 'keep';

  async function loadKeyFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 20_000) return setError(new Error('That file is too large to be an SSH private key.'));
    setForm({ ...form, privateKey: await file.text() });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Send only what changed: omitted fields are kept as they are.
      const body: Record<string, unknown> = {};
      if (form.name.trim() !== server.name) body.name = form.name.trim();
      if (form.host.trim() !== server.host) body.host = form.host.trim();
      if (Number(form.port) !== server.port) body.port = Number(form.port);
      if (form.username.trim() !== server.username) body.username = form.username.trim();
      if (creds === 'key') Object.assign(body, { authType: 'key', privateKey: form.privateKey, ...(form.passphrase ? { passphrase: form.passphrase } : {}) });
      if (creds === 'password') Object.assign(body, { authType: 'password', password: form.password });
      await api.patch<ServerInfo>(`/servers/${server.id}`, body);
      await Promise.all([qc.invalidateQueries({ queryKey: ['server', server.id] }), qc.invalidateQueries({ queryKey: ['servers'] })]);
      setCreds('keep');
      setForm((f) => ({ ...f, privateKey: '', passphrase: '', password: '' }));
      setSaved(addressChanged ? 'Saved. The address changed, so run Test connection and confirm the new host key.' : 'Saved.');
      onSaved?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Edit connection">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Display name">
            <Input value={form.name} onChange={set('name')} required maxLength={100} />
          </Field>
          <Field label="Host or IP">
            <Input value={form.host} onChange={set('host')} required autoComplete="off" />
          </Field>
          <Field label="SSH port">
            <Input value={form.port} onChange={set('port')} type="number" min={1} max={65535} required />
          </Field>
          <Field label="Username">
            <Input value={form.username} onChange={set('username')} required autoComplete="off" />
          </Field>
        </div>

        {addressChanged && (
          <Notice tone="warning" title="This points VNM at a different address">
            The trusted host key is cleared, and you'll confirm the server's identity again with Test connection before VNM does anything there.
          </Notice>
        )}

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Credentials</legend>
          <RadioGroup value={creds} onValueChange={(v) => setCreds(v as Creds)} className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <RadioGroupItem value="keep" /> Keep current ({server.authType === 'key' ? 'SSH key' : 'password'})
            </label>
            <label className="flex items-center gap-2">
              <RadioGroupItem value="key" /> Replace with SSH key
            </label>
            <label className="flex items-center gap-2">
              <RadioGroupItem value="password" /> Replace with password
            </label>
          </RadioGroup>
          <p className="text-xs text-muted-foreground">Current credentials are never shown; they stay encrypted on this machine.</p>
        </fieldset>

        {creds === 'key' && (
          <>
            <Field label="Private key" hint="Paste the key or choose the file (not the .pub file).">
              <Textarea className="font-mono text-xs" value={form.privateKey} onChange={set('privateKey')} rows={5} required placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" spellCheck={false} />
              <input type="file" className="mt-2 text-sm" aria-label="Choose key file" onChange={(e) => loadKeyFile(e.target.files?.[0])} />
            </Field>
            <Field label="Key passphrase (if the key has one)">
              <PasswordInput value={form.passphrase} onChange={set('passphrase')} autoComplete="off" />
            </Field>
          </>
        )}
        {creds === 'password' && (
          <Field label="Password">
            <PasswordInput value={form.password} onChange={set('password')} required autoComplete="off" />
          </Field>
        )}

        <ErrorText error={error} />
        {saved && <Notice tone="success">{saved}</Notice>}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!dirty || busy}
            onClick={() => {
              setForm(initial);
              setCreds('keep');
              setError(null);
            }}
          >
            Reset
          </Button>
          <Button type="submit" busy={busy} disabled={!dirty}>
            Save changes
          </Button>
        </div>
      </form>
    </Panel>
  );
}
