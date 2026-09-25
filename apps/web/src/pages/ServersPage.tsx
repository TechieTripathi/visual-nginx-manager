import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type ServerInfo } from '../api';
import { Icon } from '../components/Icon';
import { Badge, ButtonLink, EmptyState, ErrorText, PageHeader, privilegeLabel } from '../components/ui';

export function ServersPage() {
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<ServerInfo[]>('/servers') });
  const connect = (
    <ButtonLink to="/servers/new" variant="primary">
      <Icon name="plus" className="size-3.5" />
      Connect server
    </ButtonLink>
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Servers" description="Linux servers VNM connects to over SSH." actions={servers.data?.length ? connect : undefined} />
      <ErrorText error={servers.error} />
      {servers.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {servers.data?.length === 0 && (
        <EmptyState title="Connect your first server" action={connect}>
          VNM connects over SSH and only reads until you choose to change something. Every change is previewed first.
        </EmptyState>
      )}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {servers.data?.map((s) => (
          <li key={s.id}>
            <Link
              to={`/servers/${s.id}`}
              className="flex h-full flex-col gap-3 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200 hover:ring-emerald-500 focus-visible:outline-2 focus-visible:outline-emerald-600"
            >
              <div className="flex items-start gap-3">
                <span className="rounded-md bg-slate-100 p-2 text-slate-600">
                  <Icon name="servers" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-slate-900">{s.name}</div>
                  <div className="truncate font-mono text-xs text-slate-500">
                    {s.username}@{s.host}:{s.port}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {s.hostKey ? (
                  <Badge tone={s.privilege === 'none' || s.privilege === 'unknown' ? 'slate' : 'blue'}>{privilegeLabel[s.privilege]}</Badge>
                ) : (
                  <Badge tone="amber">Setup not finished</Badge>
                )}
                <Badge>{s.authType === 'key' ? 'SSH key' : 'Password'}</Badge>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
