import { Link, Navigate, useSearchParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, type ChangeInfo, type ServiceAction } from '../api';
import { ActionButton } from '../components/ActionButton';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { EmptyState, Notice, Panel, privilegeLabel } from '../components/app';
import { fileLink, useServer } from './ServerLayout';

const CardLink = ({ to, children }: { to: string; children: string }) => (
  <Link to={to} className="text-sm text-primary hover:underline">
    {children}
  </Link>
);

const serviceLabel: Record<ServiceAction, string> = { reload: 'Reload', restart: 'Restart', start: 'Start', stop: 'Stop' };

/** Server dashboard (FR-701): what needs attention first, then Nginx, websites, access and the machine. */
export function ServerPage() {
  const { id, server: s, snap, canWrite, discover, discovering, onConnectionReady } = useServer();
  const [params] = useSearchParams();

  // Links from before sub-pages had their own routes.
  const legacyTab = params.get('tab');
  if (legacyTab === 'websites' || legacyTab === 'files' || legacyTab === 'history') return <Navigate to={`/servers/${id}/${legacyTab}`} replace />;

  const model = snap?.model;
  const needsSetup = !s.hostKey || snap === null || params.get('connect') === '1' || (snap && !snap.canWrite && s.privilege === 'sudo-password');
  // US-704: certificates expiring within 30 days (or broken) are alerts too.
  const certAlerts = (snap?.certificates ?? [])
    .filter((c) => c.state !== 'ok' || (c.expiry && c.expiry.level !== 'valid'))
    .map((c) => ({
      key: `cert:${c.path}`,
      severity: c.state !== 'ok' || c.expiry?.level === 'expired' || c.expiry?.level === 'critical' ? ('error' as const) : ('warning' as const),
      message:
        c.state !== 'ok'
          ? `Certificate ${c.path}: ${c.error ?? c.state}`
          : `Certificate for ${c.websites.map((w) => w.name).join(', ') || c.subject} ${c.expiry!.daysLeft < 0 ? `expired ${-c.expiry!.daysLeft} days ago` : `expires in ${c.expiry!.daysLeft} days`}`,
      source: undefined,
    }));
  const alerts = [...certAlerts, ...(snap?.problems.map((p) => ({ key: p, severity: 'warning' as const, message: p, source: undefined })) ?? []), ...(model?.issues.map((i, k) => ({ key: String(k), ...i })) ?? [])];

  return (
    <div className="space-y-6">
      {needsSetup && (
        <ConnectionPanel server={s} autoTest={params.get('connect') === '1' || !s.hostKey} onReady={onConnectionReady} />
      )}

      {snap === undefined && <p className="text-sm text-muted-foreground">Loading…</p>}

      {snap === null && s.hostKey && (
        <EmptyState
          title="This server hasn't been discovered yet"
          action={
            <Button variant="default" onClick={discover} busy={discovering}>
              Discover configuration
            </Button>
          }
        >
          Discovery reads the Nginx configuration and system details. It changes nothing on the server.
        </EmptyState>
      )}

      {snap && (
        <>
          {alerts.length > 0 && (
            <Notice tone="warning" title={alerts.length === 1 ? '1 thing needs attention' : `${alerts.length} things need attention`}>
              <ul className="space-y-1">
                {alerts.map((a) => (
                  <li key={a.key}>
                    {a.severity === 'error' ? '✕' : '•'} {a.message}
                    {a.source && (
                      <Link className="ml-1 font-mono text-xs underline" to={fileLink(id, a.source.file, a.source.line, a.source.endLine)}>
                        {a.source.file}:{a.source.line}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </Notice>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <Panel title="Nginx">
              {snap.nginx.installed ? (
                <div className="space-y-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={snap.nginx.running ? 'success' : 'danger'}>{snap.nginx.running ? '● Running' : '○ Not running'}</Badge>
                    <span className="text-muted-foreground">{snap.nginx.version}</span>
                  </div>
                  <div className="text-muted-foreground">
                    {snap.files.filter((f) => f.loaded).length} config files · {snap.nginx.serviceManager}
                    <div className="truncate font-mono text-xs">{snap.nginx.confPath}</div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(snap.nginx.running ? (['reload', 'restart', 'stop'] as ServiceAction[]) : (['start'] as ServiceAction[])).map((a) => (
                      <ActionButton
                        key={a}
                        label={serviceLabel[a]}
                        title={`${serviceLabel[a]} Nginx`}
                        variant={a === 'stop' ? 'destructive' : a === 'restart' ? 'ghost' : 'outline'}
                        canWrite={canWrite}
                        create={() => api.post<ChangeInfo>(`/servers/${id}/service`, { action: a })}
                      />
                    ))}
                  </div>
                  {snap.nginx.running && <p className="text-xs text-muted-foreground">Reload applies the configuration without dropping connections. Restart briefly interrupts every site. Stop takes every site offline.</p>}
                </div>
              ) : (
                <p className="text-sm">Nginx is not installed on this server.</p>
              )}
            </Panel>

            <Panel title="Websites" actions={model && <CardLink to={`/servers/${id}/websites`}>View websites</CardLink>}>
              {model ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                  {[
                    ['Total', model.websites.length],
                    ['With HTTPS', model.websites.filter((w) => w.https).length],
                    ['Reverse proxies', model.websites.filter((w) => w.type === 'reverse_proxy').length],
                    ['Disabled', model.websites.filter((w) => !w.enabled).length],
                  ].map(([label, n]) => (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="text-lg font-semibold text-foreground tabular-nums">{n}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">No Nginx configuration could be read.</p>
              )}
            </Panel>

            <Panel title="Access" actions={<CardLink to={`/servers/${id}/connection`}>Connection details</CardLink>}>
              <div className="space-y-2 text-sm">
                <Badge variant={canWrite ? 'success' : 'muted'}>{privilegeLabel[snap.privilege]}</Badge>
                <p className="text-muted-foreground">{canWrite ? 'You can preview and apply changes.' : 'View only. You can preview changes but not apply them.'}</p>
                <p className="text-xs text-muted-foreground">
                  {s.authType === 'key' ? 'SSH key' : 'Password'} login · host key {s.hostKey ? 'trusted' : 'not confirmed'}
                </p>
              </div>
            </Panel>
          </div>

          <Panel title="System">
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              {[
                ['Operating system', snap.system.os],
                ['Hostname', snap.system.hostname],
                ['Kernel', snap.system.kernel],
                ['Resources', `${snap.system.cpus} CPU · ${Math.round(Number(snap.system.memoryKb) / 1024 / 1024) || '?'} GB RAM · up ${Math.floor(Number(snap.system.uptimeSeconds) / 86400) || 0} days`],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="truncate text-foreground" title={value}>
                    {value || '—'}
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>
        </>
      )}
    </div>
  );
}
