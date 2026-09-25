import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type ServerInfo } from '../api';
import { Badge, Card, ErrorText, privilegeLabel } from '../components/ui';

export function ServersPage() {
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<ServerInfo[]>('/servers') });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Servers</h1>
        <Link to="/servers/new" className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800">
          + Connect server
        </Link>
      </div>
      <ErrorText error={servers.error} />
      {servers.data?.length === 0 && (
        <Card>
          <p className="text-sm text-slate-600">
            No servers yet. Connect an existing Linux server over SSH. VNM only reads until you choose to change something.
          </p>
        </Card>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {servers.data?.map((s) => (
          <Link key={s.id} to={`/servers/${s.id}`} className="block rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200 hover:ring-emerald-500">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">{s.name}</div>
                <div className="font-mono text-xs text-slate-500">
                  {s.username}@{s.host}:{s.port}
                </div>
              </div>
              <Badge tone={s.hostKey ? 'green' : 'amber'}>{s.hostKey ? 'Host key trusted' : 'Host key not confirmed'}</Badge>
            </div>
            <div className="mt-3 flex gap-2 text-xs">
              <Badge>{s.authType === 'key' ? 'SSH key' : 'Password'}</Badge>
              <Badge tone={s.privilege === 'none' ? 'slate' : 'blue'}>Access: {privilegeLabel[s.privilege]}</Badge>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
