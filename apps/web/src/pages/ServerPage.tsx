import { Link, Navigate, useSearchParams } from 'react-router';
import { api, type ChangeInfo, type ServiceAction } from '../api';
import { ActionButton } from '../components/ActionButton';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { Alert, Badge, Button, Card, EmptyState, privilegeLabel } from '../components/ui';
import { fileLink, useServer } from './ServerLayout';

const CardLink = ({ to, children }: { to: string; children: string }) => (
  <Link to={to} className="text-sm text-emerald-800 hover:underline">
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
  const alerts = [...(snap?.problems.map((p) => ({ key: p, severity: 'warning' as const, message: p, source: undefined })) ?? []), ...(model?.issues.map((i, k) => ({ key: String(k), ...i })) ?? [])];

  return (
    <div className="space-y-6">
      {needsSetup && (
        <ConnectionPanel server={s} autoTest={params.get('connect') === '1' || !s.hostKey} onReady={onConnectionReady} />
      )}

      {snap === undefined && <p className="text-sm text-slate-500">Loading…</p>}

      {snap === null && s.hostKey && (
        <EmptyState
          title="This server hasn't been discovered yet"
          action={
            <Button variant="primary" onClick={discover} busy={discovering}>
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
            <Alert tone="amber" title={alerts.length === 1 ? '1 thing needs attention' : `${alerts.length} things need attention`}>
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
            </Alert>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Nginx">
              {snap.nginx.installed ? (
                <div className="space-y-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={snap.nginx.running ? 'green' : 'red'}>{snap.nginx.running ? '● Running' : '○ Not running'}</Badge>
                    <span className="text-slate-600">{snap.nginx.version}</span>
                  </div>
                  <div className="text-slate-500">
                    {snap.files.filter((f) => f.loaded).length} config files · {snap.nginx.serviceManager}
                    <div className="truncate font-mono text-xs">{snap.nginx.confPath}</div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(snap.nginx.running ? (['reload', 'restart', 'stop'] as ServiceAction[]) : (['start'] as ServiceAction[])).map((a) => (
                      <ActionButton
                        key={a}
                        label={serviceLabel[a]}
                        title={`${serviceLabel[a]} Nginx`}
                        variant={a === 'stop' ? 'danger' : a === 'restart' ? 'ghost' : 'secondary'}
                        canWrite={canWrite}
                        create={() => api.post<ChangeInfo>(`/servers/${id}/service`, { action: a })}
                      />
                    ))}
                  </div>
                  {snap.nginx.running && <p className="text-xs text-slate-500">Reload applies the configuration without dropping connections. Restart briefly interrupts every site. Stop takes every site offline.</p>}
                </div>
              ) : (
                <p className="text-sm">Nginx is not installed on this server.</p>
              )}
            </Card>

            <Card title="Websites" actions={model && <CardLink to={`/servers/${id}/websites`}>View websites</CardLink>}>
              {model ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                  {[
                    ['Total', model.websites.length],
                    ['With HTTPS', model.websites.filter((w) => w.https).length],
                    ['Reverse proxies', model.websites.filter((w) => w.type === 'reverse_proxy').length],
                    ['Disabled', model.websites.filter((w) => !w.enabled).length],
                  ].map(([label, n]) => (
                    <div key={label}>
                      <dt className="text-slate-500">{label}</dt>
                      <dd className="text-lg font-semibold text-slate-900 tabular-nums">{n}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-sm text-slate-600">No Nginx configuration could be read.</p>
              )}
            </Card>

            <Card title="Access" actions={<CardLink to={`/servers/${id}/connection`}>Connection details</CardLink>}>
              <div className="space-y-2 text-sm">
                <Badge tone={canWrite ? 'green' : 'slate'}>{privilegeLabel[snap.privilege]}</Badge>
                <p className="text-slate-600">{canWrite ? 'You can preview and apply changes.' : 'View only. You can preview changes but not apply them.'}</p>
                <p className="text-xs text-slate-500">
                  {s.authType === 'key' ? 'SSH key' : 'Password'} login · host key {s.hostKey ? 'trusted' : 'not confirmed'}
                </p>
              </div>
            </Card>
          </div>

          <Card title="System">
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              {[
                ['Operating system', snap.system.os],
                ['Hostname', snap.system.hostname],
                ['Kernel', snap.system.kernel],
                ['Resources', `${snap.system.cpus} CPU · ${Math.round(Number(snap.system.memoryKb) / 1024 / 1024) || '?'} GB RAM · up ${Math.floor(Number(snap.system.uptimeSeconds) / 86400) || 0} days`],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-slate-500">{label}</dt>
                  <dd className="truncate text-slate-900" title={value}>
                    {value || '—'}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        </>
      )}
    </div>
  );
}
