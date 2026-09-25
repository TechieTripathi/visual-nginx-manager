import { useQuery } from '@tanstack/react-query';
import { PlusIcon, ServerIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, type ServerInfo } from '../api';
import { useAuth } from '../auth';
import { EmptyState, ErrorText, PageHeader, privilegeLabel } from '../components/app';

export function ServersPage() {
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<ServerInfo[]>('/servers') });
  const { can, me } = useAuth();
  const canAdd = can('servers.manage');
  const connect = (
    <Button asChild>
      <Link to="/servers/new">
        <PlusIcon aria-hidden />
        Connect server
      </Link>
    </Button>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Servers"
        description={me?.allServers ? 'Linux servers VNM connects to over SSH.' : 'The servers an administrator has given you access to.'}
        actions={servers.data?.length && canAdd ? connect : undefined}
      />
      <ErrorText error={servers.error} />
      {servers.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {servers.data?.length === 0 &&
        (canAdd ? (
          <EmptyState title="Connect your first server" action={connect}>
            VNM connects over SSH and only reads until you choose to change something. Every change is previewed first.
          </EmptyState>
        ) : (
          <EmptyState title="No servers yet">You don't have access to any server yet. An administrator can give you access under Administration → Users.</EmptyState>
        ))}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {servers.data?.map((s) => (
          <li key={s.id}>
            <Link
              to={`/servers/${s.id}`}
              className="flex h-full flex-col gap-3 rounded-lg border bg-card p-4 shadow-xs transition-colors hover:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <div className="flex items-start gap-3">
                <span className="rounded-md bg-muted p-2 text-muted-foreground">
                  <ServerIcon aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{s.name}</div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {s.username}@{s.host}:{s.port}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {s.hostKey ? (
                  <Badge variant={s.privilege === 'none' || s.privilege === 'unknown' ? 'muted' : 'info'}>{privilegeLabel[s.privilege]}</Badge>
                ) : (
                  <Badge variant="warning">Setup not finished</Badge>
                )}
                <Badge>{s.authType === 'key' ? 'SSH key' : 'Password'}</Badge>
                {s.disabled && <Badge variant="danger">Disabled</Badge>}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
