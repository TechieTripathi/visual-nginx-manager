import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, type ServerInfo } from '../api';
import { Alert, Button, Card, ErrorText, Field, Input, PageHeader, Textarea } from '../components/ui';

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
      <PageHeader breadcrumbs={[{ label: 'Servers', to: '/' }, { label: 'Connect server' }]} title="Connect a server" />
      <Alert tone="blue">
        Connecting is read-only. VNM inspects the server and changes nothing until you preview and apply a change. Credentials are
        encrypted on this machine and never sent back to the browser.
      </Alert>
      <Card>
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
            <legend className="text-sm font-medium text-slate-700">Authentication</legend>
            <div className="mt-2 flex gap-4 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={authType === 'key'} onChange={() => setAuthType('key')} /> SSH private key (recommended)
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={authType === 'password'} onChange={() => setAuthType('password')} /> Password
              </label>
            </div>
          </fieldset>

          {authType === 'key' ? (
            <>
              <Field label="Private key" hint="Paste the key or choose the file (e.g. ~/.ssh/id_ed25519 — not the .pub file).">
                <Textarea value={form.privateKey} onChange={set('privateKey')} rows={6} required placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" spellCheck={false} />
                <input type="file" className="mt-2 text-sm" onChange={(e) => loadKeyFile(e.target.files?.[0])} aria-label="Choose key file" />
              </Field>
              <Field label="Key passphrase (if the key has one)">
                <Input type="password" value={form.passphrase} onChange={set('passphrase')} autoComplete="off" />
              </Field>
            </>
          ) : (
            <>
              <Field label="Password">
                <Input type="password" value={form.password} onChange={set('password')} required autoComplete="off" />
              </Field>
              <Alert tone="amber">Password login is less secure than an SSH key. Consider switching to a key.</Alert>
            </>
          )}

          <ErrorText error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => nav('/')}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy}>
              Save and connect
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
