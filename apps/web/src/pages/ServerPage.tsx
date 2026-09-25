import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, type ChangeInfo, type ServerInfo, type ServiceAction, type SnapshotInfo } from '../api';
import { ActionButton } from '../components/ActionButton';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { HistoryTab } from '../components/HistoryTab';
import { TargetChange } from '../components/TargetForm';
import { Alert, Badge, Button, Card, ErrorText, Input, levelLabel, levelTone, Modal, privilegeLabel } from '../components/ui';

const typeLabel = { reverse_proxy: 'Reverse proxy', static: 'Static', redirect: 'Redirect', other: 'Other' } as const;

export function ServerPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const tab = params.get('tab') ?? 'websites';
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState('');

  const server = useQuery({ queryKey: ['server', id], queryFn: () => api.get<ServerInfo>(`/servers/${id}`) });
  const snapshot = useQuery({ queryKey: ['snapshot', id], queryFn: () => api.get<SnapshotInfo | null>(`/servers/${id}/snapshot`) });
  const discover = useMutation({
    mutationFn: () => api.post(`/servers/${id}/discover`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['snapshot', id] }),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/servers/${id}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['servers'] });
      nav('/');
    },
  });

  if (server.error) return <ErrorText error={server.error} />;
  if (!server.data) return <p className="text-sm text-slate-500">Loading…</p>;
  const s = server.data;
  const snap = snapshot.data;
  const model = snap?.model;
  const canWrite = !!snap?.canWrite;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{s.name}</h1>
          <div className="font-mono text-xs text-slate-500">
            {s.username}@{s.host}:{s.port}
          </div>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => discover.mutate()} busy={discover.isPending} disabled={!s.hostKey} variant={snap ? 'secondary' : 'primary'}>
            {snap ? 'Refresh discovery' : 'Discover configuration'}
          </Button>
          <Button variant="ghost" onClick={() => setDeleting(true)}>
            Delete
          </Button>
        </div>
      </div>

      <ConnectionPanel
        server={s}
        autoTest={params.get('connect') === '1' || !s.hostKey}
        onReady={(r) => {
          if (r.privilege && !snap && !discover.isPending) discover.mutate();
        }}
      />
      <ErrorText error={discover.error} />

      {snap && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Card title="System">
              <dl className="space-y-1 text-sm">
                <div>{snap.system.os}</div>
                <div className="text-slate-500">
                  {snap.system.hostname} · {snap.system.kernel}
                </div>
                <div className="text-slate-500">
                  {snap.system.cpus} CPU · {Math.round(Number(snap.system.memoryKb) / 1024 / 1024) || '?'} GB RAM · up {Math.floor(Number(snap.system.uptimeSeconds) / 86400) || 0} days
                </div>
              </dl>
            </Card>
            <Card title="Nginx">
              {snap.nginx.installed ? (
                <div className="space-y-1 text-sm">
                  <div>
                    <Badge tone={snap.nginx.running ? 'green' : 'red'}>{snap.nginx.running ? '● Running' : '○ Not running'}</Badge> {snap.nginx.version}
                  </div>
                  <div className="text-slate-500">{snap.files.filter((f) => f.loaded).length} config files · {snap.nginx.serviceManager}</div>
                  <div className="font-mono text-xs text-slate-500">{snap.nginx.confPath}</div>
                  <div className="flex flex-wrap gap-2 pt-2">
                    {(snap.nginx.running ? (['reload', 'restart', 'stop'] as ServiceAction[]) : (['start'] as ServiceAction[])).map((a) => (
                      <ActionButton
                        key={a}
                        label={a[0]!.toUpperCase() + a.slice(1)}
                        title={`${a[0]!.toUpperCase() + a.slice(1)} Nginx`}
                        variant={a === 'stop' ? 'danger' : 'secondary'}
                        canWrite={canWrite}
                        create={() => api.post<ChangeInfo>(`/servers/${id}/service`, { action: a })}
                      />
                    ))}
                  </div>
                  <p className="text-xs text-slate-500">Reload applies config without dropping connections. Restart briefly interrupts all sites. Stop takes all sites offline.</p>
                </div>
              ) : (
                <p className="text-sm">Nginx is not installed.</p>
              )}
            </Card>
            <Card title="Access">
              <div className="space-y-1 text-sm">
                <Badge tone={canWrite ? 'green' : 'slate'}>{privilegeLabel[snap.privilege]}</Badge>
                <div className="text-slate-500">{canWrite ? 'Can preview and apply changes.' : 'View only. Changes can be previewed but not applied.'}</div>
                <div className="text-xs text-slate-400">Discovered {new Date(snap.finishedAt).toLocaleString()}</div>
              </div>
            </Card>
          </div>

          {(snap.problems.length > 0 || (model?.issues.length ?? 0) > 0) && (
            <Card title="Alerts">
              <ul className="space-y-1 text-sm">
                {snap.problems.map((p) => (
                  <li key={p}>⚠ {p}</li>
                ))}
                {model?.issues.map((i, k) => (
                  <li key={k}>
                    {i.severity === 'error' ? '✕' : '⚠'} {i.message}
                    {i.source && (
                      <Link className="ml-1 font-mono text-xs text-emerald-800 underline" to={`/servers/${id}/file?path=${encodeURIComponent(i.source.file)}&from=${i.source.line}&to=${i.source.endLine}`}>
                        {i.source.file}:{i.source.line}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div className="flex gap-1 border-b border-slate-200" role="tablist">
            {['websites', 'files', 'history'].map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setParams({ tab: t })}
                className={`-mb-px border-b-2 px-3 py-2 text-sm capitalize ${tab === t ? 'border-emerald-700 font-medium text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
              >
                {t}
              </button>
            ))}
          </div>

          {tab === 'websites' && model && (
            <Card
              title={`Websites (${model.websites.length})`}
              actions={
                <Button variant="primary" onClick={() => setAdding(true)} disabled={!snap.nginx.installed}>
                  + Add website
                </Button>
              }
            >
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Domain</th>
                      <th className="pr-3 font-medium">Type</th>
                      <th className="pr-3 font-medium">Target</th>
                      <th className="pr-3 font-medium">HTTPS</th>
                      <th className="pr-3 font-medium">Status</th>
                      <th className="font-medium">Management</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {model.websites.map((w) => (
                      <tr key={w.id} className="align-top hover:bg-slate-50">
                        <td className="py-2 pr-3">
                          <Link to={`/servers/${id}/websites/${w.id}`} className="font-medium text-emerald-800 hover:underline">
                            {w.name}
                          </Link>
                          {w.isDefault && <div className="text-xs text-slate-500">Catch-all: answers any domain or IP that no other site claims</div>}
                          {!w.isDefault && w.domains.length > 1 && <div className="text-xs text-slate-500">+ {w.domains.filter((d) => d !== w.name).join(', ')}</div>}
                          {(!w.enabled || model.websites.filter((x) => x.name === w.name).length > 1) && (
                            <div className="font-mono text-xs text-slate-500">{(w.sourceFiles ?? []).map((f) => f.split('/').pop()).join(', ')}</div>
                          )}
                        </td>
                        <td className="pr-3">
                          {typeLabel[w.type]}
                          {w.type !== 'reverse_proxy' && (w.proxyRoutes ?? []).length > 0 && <span className="text-slate-500"> + proxy</span>}
                        </td>
                        <td className="max-w-72 pr-3 font-mono text-xs">
                          <div className="truncate">{w.target ?? '—'}</div>
                          {(w.proxyRoutes ?? []).map((r) => (
                            <div key={r} className="truncate text-slate-500">
                              {r}
                            </div>
                          ))}
                        </td>
                        <td className="pr-3">{w.https ? (w.httpToHttps ? 'Yes + redirect' : 'Yes') : 'No'}</td>
                        <td className="pr-3">
                          <Badge tone={w.enabled ? 'green' : 'slate'}>{w.enabled ? 'Enabled' : 'Disabled'}</Badge>
                        </td>
                        <td>
                          <Badge tone={levelTone[w.managementLevel]}>{levelLabel[w.managementLevel]}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {tab === 'files' && (
            <Card title={`Configuration files (${snap.files.length})`}>
              <ul className="divide-y divide-slate-100 text-sm">
                {snap.files.map((f) => (
                  <li key={f.path} className="flex flex-wrap items-center gap-2 py-1.5">
                    <Link to={`/servers/${id}/file?path=${encodeURIComponent(f.path)}`} className="font-mono text-xs text-emerald-800 hover:underline">
                      {f.path}
                    </Link>
                    {f.realPath !== f.path && <span className="font-mono text-xs text-slate-500">→ {f.realPath}</span>}
                    {!f.loaded && (snap.files.some((x) => x.loaded && x.realPath === f.path) ? <Badge tone="blue">enabled via link</Badge> : <Badge>not loaded</Badge>)}
                    {f.error && <Badge tone="red">{f.error}</Badge>}
                    {!f.utf8 && !f.error && <Badge tone="amber">not UTF-8 (read-only)</Badge>}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {tab === 'history' && (
            <Card title="Change history">
              <HistoryTab serverId={id} canWrite={canWrite} />
            </Card>
          )}
        </>
      )}

      {!snap && s.hostKey && !discover.isPending && <Alert tone="blue">Run discovery to read this server's Nginx configuration.</Alert>}

      {adding && (
        <Modal title="Add a reverse-proxy website" onClose={() => setAdding(false)} wide>
          <TargetChange
            serverId={id}
            canWrite={canWrite}
            withDomain
            toRequest={(target, domain) => ({ kind: 'create-reverse-proxy', domain, target })}
            onClose={() => setAdding(false)}
          />
        </Modal>
      )}

      {deleting && (
        <Modal title="Delete server" onClose={() => setDeleting(false)}>
          <div className="space-y-3 text-sm">
            <p>This removes {s.name} from VNM: its credentials, host key and history. Nothing on the server itself is changed.</p>
            <p>Type the server name to confirm.</p>
            <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={s.name} />
            <ErrorText error={remove.error} />
            <div className="flex justify-end gap-2">
              <Button onClick={() => setDeleting(false)}>Cancel</Button>
              <Button variant="danger" disabled={confirmName !== s.name} busy={remove.isPending} onClick={() => remove.mutate()}>
                Delete server
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
