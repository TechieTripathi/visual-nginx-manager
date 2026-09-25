import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { api, type MeInfo } from '../api';
import { useAuth } from '../auth';
import { ErrorText, Field, Notice, PageHeader, Panel } from '../components/app';

export function ProfilePage() {
  const { me, setMe } = useAuth();
  const [name, setName] = useState(me?.user.name ?? '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const rename = useMutation({ mutationFn: () => api.patch<MeInfo>('/auth/me', { name }), onSuccess: (m) => setMe(m) });
  const password = useMutation({
    mutationFn: () => api.post('/auth/password', { current, next }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
    },
  });
  if (!me) return null;

  return (
    <div className="space-y-6">
      <PageHeader title="Profile" description="Your account. Your role and server access are managed by administrators." />
      <Panel title="Account">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted-foreground">Email</dt>
          <dd>{me.user.email}</dd>
          <dt className="text-muted-foreground">Role</dt>
          <dd>
            <Badge variant={me.user.role === 'admin' ? 'info' : 'muted'}>{me.roleLabel}</Badge>
          </dd>
          <dt className="text-muted-foreground">Servers</dt>
          <dd>
            {me.allServers ? 'All servers (admin)' : me.serverCount === 0 ? 'None assigned yet: ask an administrator for access.' : <Link to="/" className="text-primary hover:underline">{me.serverCount} assigned</Link>}
          </dd>
        </dl>
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            rename.mutate();
          }}
        >
          <div className="min-w-60 flex-1">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
            </Field>
          </div>
          <Button type="submit" variant="outline" busy={rename.isPending} disabled={name.trim() === me.user.name}>
            Save name
          </Button>
        </form>
        <ErrorText error={rename.error} />
      </Panel>
      <Panel title="Change password">
        <form
          className="max-w-md space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            password.mutate();
          }}
        >
          <Field label="Current password">
            <PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </Field>
          <Field label="New password" hint="At least 10 characters. Other devices are logged out.">
            <PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} maxLength={200} />
          </Field>
          <ErrorText error={password.error} />
          {password.isSuccess && <Notice tone="success">Password changed. Other devices were logged out.</Notice>}
          <Button type="submit" busy={password.isPending}>
            Change password
          </Button>
        </form>
      </Panel>
    </div>
  );
}
