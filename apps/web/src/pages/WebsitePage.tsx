import { GlobeIcon, LockIcon } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, type ChangeInfo, type ChangeRequest, type Route } from '../api';
import { ActionButton } from '../components/ActionButton';
import { CertificateBadge } from '../components/CertificateBadge';
import { ManageCertificate } from '../components/ManageCertificate';
import { TargetChange } from '../components/TargetForm';
import { WorkTargetProvider } from '../components/WorkTarget';
import { Modal, Notice, Panel, levelLabel, levelTone } from '../components/app';
import { NotDiscovered } from './NotDiscovered';
import { fileLink, useServer } from './ServerLayout';

const matchLabel: Record<Route['match'], string> = { prefix: '', exact: '= ', regex: '~ ', regex_nocase: '~* ', prefix_priority: '^~ ', named: '' };

export function WebsitePage() {
  const { id, server, snap } = useServer();
  const { wid = '' } = useParams();
  const [editing, setEditing] = useState<Route | null>(null);
  const [https, setHttps] = useState(false);

  const model = snap?.model;
  const w = model?.websites.find((x) => x.id === wid);
  if (!snap || !model) return <NotDiscovered title="Website" />;
  if (!w)
    return (
      <Notice tone="warning" title="Website not found">
        The configuration changed since this page was opened.{' '}
        <Link to={`/servers/${id}/websites`} className="underline">
          Back to websites
        </Link>
      </Notice>
    );

  const servers = model.servers.filter((s) => w.serverIds.includes(s.id));
  const plan = (request: ChangeRequest) => () => api.post<ChangeInfo>(`/servers/${id}/changes`, request);
  const canHttps = w.enabled && !w.isDefault;
  const currentCert = servers.find((s) => s.listen.some((l) => l.ssl) && s.ssl.certificate)?.ssl.certificate;
  const certInfo = snap.certificates.find((c) => c.path === currentCert);

  return (
    <WorkTargetProvider value={{ server: { id, name: server.name, host: server.host }, website: { name: w.name } }}>
    <div className="space-y-4">
      {/* Stays visible while scrolling, so the actions are never separated from the website they act on. */}
      <div className="sticky top-14 z-10 -mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-background/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="flex min-w-0 items-center gap-2.5">
          <GlobeIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
          <h2 className="truncate text-xl font-semibold tracking-tight">
            <span className="sr-only">Website </span>
            {w.name}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canHttps && (
            <Button variant={w.https ? 'outline' : 'default'} onClick={() => setHttps(true)} disabled={!snap.canWrite} title={snap.canWrite ? '' : 'Read-only connection'}>
              <LockIcon aria-hidden />
              {w.https ? 'Manage certificate' : 'Enable HTTPS'}
            </Button>
          )}
          {w.enabled ? (
            <ActionButton label="Disable" title={`Disable ${w.name}`} canWrite={snap.canWrite} create={plan({ kind: 'disable-website', websiteId: w.id })} />
          ) : (
            <ActionButton label="Enable" title={`Enable ${w.name}`} variant="default" canWrite={snap.canWrite} create={plan({ kind: 'enable-website', websiteId: w.id })} />
          )}
          <ActionButton label="Delete" title={`Delete ${w.name}`} variant="ghost-destructive" canWrite={snap.canWrite} create={plan({ kind: 'delete-website', websiteId: w.id })} />
        </div>
      </div>

      <div className="space-y-2 text-sm text-muted-foreground">
        {w.isDefault && <p>Catch-all site: Nginx sends it any request whose domain no other site claims, including requests to the server's IP.</p>}
        {w.domains.length > 1 && <p>Also answers: {w.domains.filter((d) => d !== w.name).join(', ')}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={w.enabled ? 'success' : 'muted'}>{w.enabled ? 'Enabled' : 'Disabled'}</Badge>
          <Badge variant={w.https ? 'success' : 'muted'}>HTTPS: {w.https ? 'on' : 'off'}</Badge>
          {w.https && <Badge variant={w.httpToHttps ? 'success' : 'warning'}>HTTP → HTTPS: {w.httpToHttps ? 'on' : 'off'}</Badge>}
          {w.https && certInfo && (
            <span className="inline-flex items-center gap-1.5">
              <span>Certificate{certInfo.source ? `: ${certInfo.source.label}` : ''}</span>
              <CertificateBadge cert={certInfo} />
            </span>
          )}
          <Badge variant={levelTone[w.managementLevel]}>{levelLabel[w.managementLevel]}</Badge>
          <span className="font-mono text-xs">{(w.sourceFiles ?? []).join(', ')}</span>
        </div>
        <p className="text-xs">Disable keeps the file; Delete removes it. Both are backed up and can be undone from History.</p>
      </div>

      {servers.map((s) => (
        <Panel
          key={s.id}
          title={
            <span>
              Server block · listen {s.listen.map((l) => l.raw).join(', ')}
            </span>
          }
          actions={
            <Link to={fileLink(id, s.source.file, s.source.line, s.source.endLine)} className="font-mono text-xs text-primary hover:underline">
              {s.source.file}:{s.source.line}–{s.source.endLine}
            </Link>
          }
        >
          <div className="space-y-3 text-sm">
            {s.realFile !== s.source.file && <p className="text-xs text-muted-foreground">Symlink to {s.realFile}</p>}
            {s.redirect && (
              <p>
                Redirects with <strong>{s.redirect.code}</strong> to <span className="font-mono">{s.redirect.url}</span>
              </p>
            )}
            {s.root && (
              <p>
                Root directory: <span className="font-mono">{s.root}</span>
              </p>
            )}
            {s.ssl.certificate && (
              <p>
                Certificate: <span className="font-mono text-xs">{s.ssl.certificate}</span> {s.ssl.inherited && <Badge>inherited from http</Badge>}
              </p>
            )}
            {s.reasons.length > 0 && (
              <Notice tone={s.managementLevel === 'readonly' ? 'info' : 'warning'} title={levelLabel[s.managementLevel]}>
                <ul className="list-disc pl-4">
                  {s.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <div className="mt-1 text-xs">VNM keeps these parts exactly as they are.</div>
              </Notice>
            )}

            {s.routes.length > 0 && (
              <div className="-mx-4 overflow-x-auto px-4">
                <table className="w-full text-left">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Location</th>
                      <th className="pr-3 font-medium">Goes to</th>
                      <th className="pr-3 font-medium">Line</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {s.routes.map((r) => (
                      <tr key={r.id}>
                        <td className="py-1.5 pr-3 font-mono text-xs">
                          {matchLabel[r.match]}
                          {r.path}
                        </td>
                        <td className="pr-3 font-mono text-xs">
                          {r.target ? r.target.raw : r.redirect ? `return ${r.redirect.code} ${r.redirect.url}` : (r.root ?? r.alias ?? (s.root ? `files in ${s.root}` : '—'))}
                          {r.target?.upstream && <div className="text-muted-foreground">upstream: {r.target.upstream.servers.join(', ')}</div>}
                          {!r.editable && r.reasons.length > 0 && <div className="text-muted-foreground">({r.reasons.join(', ')})</div>}
                        </td>
                        <td className="pr-3">
                          <Link to={fileLink(id, r.source.file, r.source.line, r.source.endLine)} className="font-mono text-xs text-primary hover:underline">
                            {r.source.line}
                          </Link>
                        </td>
                        <td className="space-x-2 text-right whitespace-nowrap">
                          {r.editable && (
                            <Button variant="outline" size="sm" onClick={() => setEditing(r)} disabled={!snap.canWrite} title={snap.canWrite ? '' : 'Read-only connection'}>
                              Change target
                            </Button>
                          )}
                          {w.enabled && !r.nested && s.managementLevel !== 'readonly' && (
                            <ActionButton label="Remove" title={`Remove route ${r.path} from ${w.name}`} variant="ghost" size="sm" canWrite={snap.canWrite} create={plan({ kind: 'remove-route', routeId: r.id })} />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Panel>
      ))}

      {https && (
        <Modal title={`${w.https ? 'Manage certificate' : 'Enable HTTPS'} — ${w.name}`} onClose={() => setHttps(false)} wide>
          <ManageCertificate serverId={id} websiteId={w.id} snapshotId={snap.id} canWrite={snap.canWrite} certificates={snap.certificates} onClose={() => setHttps(false)} />
        </Modal>
      )}

      {editing && (
        <Modal title={`Change proxy target — ${w.name} ${editing.path}`} onClose={() => setEditing(null)} wide>
          <TargetChange
            serverId={id}
            canWrite={snap.canWrite}
            current={editing.target?.raw}
            initial={{ scheme: editing.target?.scheme === 'https' ? 'https' : 'http', host: editing.target?.host, port: editing.target?.port ?? undefined }}
            toRequest={(target) => ({ kind: 'set-proxy-target', routeId: editing.id, target })}
            onClose={() => setEditing(null)}
          />
        </Modal>
      )}
    </div>
    </WorkTargetProvider>
  );
}
