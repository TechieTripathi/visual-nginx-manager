import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Outlet, useOutletContext, useParams } from 'react-router';
import { api, type ServerInfo, type SnapshotInfo, type TestResult } from '../api';
import { Icon } from '../components/Icon';
import { Badge, Button, ErrorText, privilegeLabel } from '../components/ui';

export interface ServerContext {
  id: string;
  server: ServerInfo;
  /** undefined while loading, null when discovery has never run. */
  snap: SnapshotInfo | null | undefined;
  canWrite: boolean;
  discover: () => void;
  discovering: boolean;
  /** Pass to ConnectionPanel: discovers once the connection works, or again once it gains write access. */
  onConnectionReady: (r: TestResult) => void;
}

export const useServer = () => useOutletContext<ServerContext>();

export const fileLink = (id: string, file: string, from?: number, to?: number) =>
  `/servers/${id}/files/view?path=${encodeURIComponent(file)}${from ? `&from=${from}&to=${to ?? from}` : ''}`;

function ago(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** Every page of one server: the server's identity and freshness on top, the page below. */
export function ServerLayout() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const server = useQuery({ queryKey: ['server', id], queryFn: () => api.get<ServerInfo>(`/servers/${id}`) });
  const snapshot = useQuery({ queryKey: ['snapshot', id], queryFn: () => api.get<SnapshotInfo | null>(`/servers/${id}/snapshot`) });
  const discover = useMutation({
    mutationFn: () => api.post(`/servers/${id}/discover`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['snapshot', id] }),
  });

  if (server.error) return <ErrorText error={server.error} />;
  if (!server.data) return <p className="text-sm text-slate-500">Loading…</p>;
  const s = server.data;
  const snap = snapshot.data;

  const ctx: ServerContext = {
    id,
    server: s,
    snap,
    canWrite: !!snap?.canWrite,
    discover: () => discover.mutate(),
    discovering: discover.isPending,
    onConnectionReady: (r) => {
      if (!r.privilege || discover.isPending || snapshot.isLoading) return;
      if (!snap || (r.privilege.canWrite && !snap.canWrite)) discover.mutate();
    },
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-slate-200 pb-4">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold text-slate-900">{s.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs text-slate-500">
              {s.username}@{s.host}:{s.port}
            </span>
            {snap?.nginx.installed && <Badge tone={snap.nginx.running ? 'green' : 'red'}>{snap.nginx.running ? 'Nginx running' : 'Nginx stopped'}</Badge>}
            {snap && <Badge tone={snap.canWrite ? 'blue' : 'slate'}>{snap.canWrite ? `Can apply changes (${privilegeLabel[snap.privilege]})` : 'View only'}</Badge>}
            {!s.hostKey && <Badge tone="amber">Setup not finished</Badge>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          {snap && (
            <span className="text-xs text-slate-500" title={new Date(snap.finishedAt).toLocaleString()}>
              Discovered {ago(snap.finishedAt)}
            </span>
          )}
          {s.hostKey && (
            <Button
              onClick={() => discover.mutate()}
              busy={discover.isPending}
              variant={snap || snapshot.isLoading ? 'secondary' : 'primary'}
              title="Read the configuration from the server again"
            >
              {!discover.isPending && <Icon name="refresh" className="size-3.5" />}
              {snap || snapshot.isLoading ? 'Refresh' : 'Discover configuration'}
            </Button>
          )}
        </div>
      </header>
      <ErrorText error={discover.error} />
      <Outlet context={ctx} />
    </div>
  );
}
