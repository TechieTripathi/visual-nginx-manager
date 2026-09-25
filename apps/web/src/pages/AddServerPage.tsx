import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { api, type ServerInfo } from '../api';
import { ErrorText, Field, Notice, PageHeader, Panel } from '../components/app';

export function AddServerPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [authType, setAuthType] = useState<'key' | 'password'>('key');
  const [form, setForm] = useState({ name: '', host: '', port: '22', username: '', privateKey: '', passphrase: '', password: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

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
      const body = {
        name: form.name || form.host,
        host: form.host,
        port: Number(form.port),
        username: form.username,
        authType,
        ...(authType === 'key' ? { privateKey: form.privateKey, ...(form.passphrase ? { passphrase: form.passphrase } : {}) } : { password: form.password }),
      };
      const s = await api.post<ServerInfo>('/servers', body);
      await qc.invalidateQueries({ queryKey: ['servers'] });
      nav(`/servers/${s.id}?connect=1`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title="Connect a server" description="VNM connects over SSH. Connecting only reads; nothing changes until you preview and apply a change." />
      <Notice tone="info">
        Connecting is read-only. VNM inspects the server and changes nothing until you preview and apply a change. Credentials are
        encrypted on this machine and never sent back to the browser.
      </Notice>
      <Panel>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Host or IP">
              <Input value={form.host} onChange={set('host')} required placeholder="203.0.113.10" autoComplete="off" autoFocus />
            </Field>
            <Field label="Display name" hint="Optional. Defaults to the host.">
              <Input value={form.name} onChange={set('name')} placeholder="my-production-server" />
            </Field>
            <Field label="SSH port">
              <Input value={form.port} onChange={set('port')} type="number" min={1} max={65535} required />
            </Field>
            <Field label="Username" hint="root, or a user with sudo, for editing. Any user works for read-only.">
              <Input value={form.username} onChange={set('username')} required placeholder="ubuntu" autoComplete="off" />
            </Field>
          </div>

          <fieldset>
            <legend className="text-sm font-medium">Authentication</legend>
            <RadioGroup value={authType} onValueChange={(v) => setAuthType(v as 'key' | 'password')} className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="key" /> SSH private key (recommended)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="password" /> Password
              </label>
            </RadioGroup>
          </fieldset>

          {authType === 'key' ? (
            <>
              <Field label="Private key" hint="Paste the key or choose the file (e.g. ~/.ssh/id_ed25519 — not the .pub file).">
                <Textarea className="font-mono text-xs" value={form.privateKey} onChange={set('privateKey')} rows={6} required placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" spellCheck={false} />
                <Input type="file" className="mt-2" onChange={(e) => loadKeyFile(e.target.files?.[0])} aria-label="Choose key file" />
              </Field>
              <Field label="Key passphrase (if the key has one)">
                <PasswordInput value={form.passphrase} onChange={set('passphrase')} autoComplete="off" />
              </Field>
            </>
          ) : (
            <>
              <Field label="Password">
                <PasswordInput value={form.password} onChange={set('password')} required autoComplete="off" />
              </Field>
              <Notice tone="warning">Password login is less secure than an SSH key. Consider switching to a key.</Notice>
            </>
          )}

          <ErrorText error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => nav('/')}>
              Cancel
            </Button>
            <Button type="submit" variant="default" busy={busy}>
              Save and connect
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}
