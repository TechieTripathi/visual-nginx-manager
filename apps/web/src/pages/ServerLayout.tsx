import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { Link, Outlet, useOutletContext, useParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, type ServerInfo, type SnapshotInfo, type TestResult } from '../api';
import { EnvironmentBanner } from '../components/EnvironmentBanner';
import { WorkTargetProvider } from '../components/WorkTarget';
import { EmptyState, ErrorText, privilegeLabel, ServerAvatar } from '../components/app';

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

  if (server.error) {
    // 404 is also what the API answers for a server you have no access to (no probing of ids).
    if ((server.error as { status?: number }).status === 404) {
      return (
        <EmptyState title="Server not found" action={<Button asChild variant="outline"><Link to="/">All servers</Link></Button>}>
          It doesn't exist, or you don't have access to it. Ask an administrator if you need access.
        </EmptyState>
      );
    }
    return <ErrorText error={server.error} />;
  }
  if (!server.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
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
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border bg-card px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <ServerAvatar id={s.id} name={s.name} className="size-10 text-sm" />
          <div className="min-w-0">
            <h1 className="truncate text-lg leading-tight font-semibold">{s.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 font-mono text-xs text-muted-foreground">
                {s.username}@{s.host}:{s.port}
              </span>
              {snap?.nginx.installed && <Badge variant={snap.nginx.running ? 'success' : 'danger'}>{snap.nginx.running ? 'Nginx running' : 'Nginx stopped'}</Badge>}
              {snap && <Badge variant={snap.canWrite ? 'info' : 'muted'}>{snap.canWrite ? `Can apply changes (${privilegeLabel[snap.privilege]})` : 'View only'}</Badge>}
              {!s.hostKey && <Badge variant="warning">Setup not finished</Badge>}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {snap && (
            <span className="text-xs text-muted-foreground" title={new Date(snap.finishedAt).toLocaleString()}>
              Discovered {ago(snap.finishedAt)}
            </span>
          )}
          {s.hostKey && (
            <Button
              onClick={() => discover.mutate()}
              busy={discover.isPending}
              variant={snap || snapshot.isLoading ? 'outline' : 'default'}
              size="sm"
              title="Read the configuration from the server again"
            >
              {!discover.isPending && <RefreshCwIcon aria-hidden />}
              {snap || snapshot.isLoading ? 'Refresh' : 'Discover configuration'}
            </Button>
          )}
        </div>
      </header>
      <ErrorText error={discover.error} />
      <EnvironmentBanner env={snap?.environment} />
      <WorkTargetProvider value={{ server: { id: s.id, name: s.name, host: s.host } }}>
        <Outlet context={ctx} />
      </WorkTargetProvider>
    </div>
  );
}
