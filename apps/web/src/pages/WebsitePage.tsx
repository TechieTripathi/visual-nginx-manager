import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, type ChangeInfo, type ChangeRequest, type Route } from '../api';
import { ActionButton } from '../components/ActionButton';
import { HttpsForm } from '../components/HttpsForm';
import { TargetChange } from '../components/TargetForm';
import { Icon } from '../components/Icon';
import { Alert, Badge, Button, Card, levelLabel, levelTone, Modal, PageHeader } from '../components/ui';
import { NotDiscovered } from './NotDiscovered';
import { fileLink, useServer } from './ServerLayout';

const matchLabel: Record<Route['match'], string> = { prefix: '', exact: '= ', regex: '~ ', regex_nocase: '~* ', prefix_priority: '^~ ', named: '' };

export function WebsitePage() {
  const { id, snap } = useServer();
  const { wid = '' } = useParams();
  const [editing, setEditing] = useState<Route | null>(null);
  const [https, setHttps] = useState(false);

  const model = snap?.model;
  const w = model?.websites.find((x) => x.id === wid);
  if (!snap || !model) return <NotDiscovered title="Website" />;
  if (!w)
    return (
      <Alert tone="amber" title="Website not found">
        The configuration changed since this page was opened.{' '}
        <Link to={`/servers/${id}/websites`} className="underline">
          Back to websites
        </Link>
      </Alert>
    );

  const servers = model.servers.filter((s) => w.serverIds.includes(s.id));
  const plan = (request: ChangeRequest) => () => api.post<ChangeInfo>(`/servers/${id}/changes`, request);
  const canHttps = w.enabled && !w.https && !w.isDefault;

  return (
    <div className="space-y-4">
      <PageHeader
        level={2}
        breadcrumbs={[{ label: 'Websites', to: `/servers/${id}/websites` }, { label: w.name }]}
        title={w.name}
        description={
          <>
            {w.isDefault && <p>Catch-all site: Nginx sends it any request whose domain no other site claims, including requests to the server's IP.</p>}
            {w.domains.length > 1 && <p>Also answers: {w.domains.filter((d) => d !== w.name).join(', ')}</p>}
            <p className="font-mono text-xs text-slate-500">{(w.sourceFiles ?? []).join(', ')}</p>
          </>
        }
        actions={
          <>
            {canHttps && (
              <Button variant="primary" onClick={() => setHttps(true)} disabled={!snap.canWrite} title={snap.canWrite ? '' : 'Read-only connection'}>
                <Icon name="lock" className="size-3.5" />
                Enable HTTPS
              </Button>
            )}
            {w.enabled ? (
              <ActionButton label="Disable" title={`Disable ${w.name}`} canWrite={snap.canWrite} create={plan({ kind: 'disable-website', websiteId: w.id })} />
            ) : (
              <ActionButton label="Enable" title={`Enable ${w.name}`} variant="primary" canWrite={snap.canWrite} create={plan({ kind: 'enable-website', websiteId: w.id })} />
            )}
            <ActionButton label="Delete" title={`Delete ${w.name}`} variant="ghost-danger" canWrite={snap.canWrite} create={plan({ kind: 'delete-website', websiteId: w.id })} />
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={w.enabled ? 'green' : 'slate'}>{w.enabled ? 'Enabled' : 'Disabled'}</Badge>
        <Badge tone={w.https ? 'green' : 'slate'}>HTTPS: {w.https ? 'on' : 'off'}</Badge>
        {w.https && <Badge tone={w.httpToHttps ? 'green' : 'amber'}>HTTP → HTTPS: {w.httpToHttps ? 'on' : 'off'}</Badge>}
        <Badge tone={levelTone[w.managementLevel]}>{levelLabel[w.managementLevel]}</Badge>
        <span className="text-xs text-slate-500">Disable keeps the file; Delete removes it. Both are backed up and can be undone from History.</span>
      </div>

      {servers.map((s) => (
        <Card
          key={s.id}
          title={
            <span>
              Server block · listen {s.listen.map((l) => l.raw).join(', ')}
            </span>
          }
          actions={
            <Link to={fileLink(id, s.source.file, s.source.line, s.source.endLine)} className="font-mono text-xs text-emerald-800 hover:underline">
              {s.source.file}:{s.source.line}–{s.source.endLine}
            </Link>
          }
        >
          <div className="space-y-3 text-sm">
            {s.realFile !== s.source.file && <p className="text-xs text-slate-500">Symlink to {s.realFile}</p>}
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
              <Alert tone={s.managementLevel === 'readonly' ? 'blue' : 'amber'} title={levelLabel[s.managementLevel]}>
                <ul className="list-disc pl-4">
                  {s.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <div className="mt-1 text-xs">VNM keeps these parts exactly as they are.</div>
              </Alert>
            )}

            {s.routes.length > 0 && (
              <div className="-mx-4 overflow-x-auto px-4">
                <table className="w-full text-left">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Location</th>
                      <th className="pr-3 font-medium">Goes to</th>
                      <th className="pr-3 font-medium">Line</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {s.routes.map((r) => (
                      <tr key={r.id}>
                        <td className="py-1.5 pr-3 font-mono text-xs">
                          {matchLabel[r.match]}
                          {r.path}
                        </td>
                        <td className="pr-3 font-mono text-xs">
                          {r.target ? r.target.raw : r.redirect ? `return ${r.redirect.code} ${r.redirect.url}` : (r.root ?? r.alias ?? (s.root ? `files in ${s.root}` : '—'))}
                          {r.target?.upstream && <div className="text-slate-500">upstream: {r.target.upstream.servers.join(', ')}</div>}
                          {!r.editable && r.reasons.length > 0 && <div className="text-slate-500">({r.reasons.join(', ')})</div>}
                        </td>
                        <td className="pr-3">
                          <Link to={fileLink(id, r.source.file, r.source.line, r.source.endLine)} className="font-mono text-xs text-emerald-800 hover:underline">
                            {r.source.line}
                          </Link>
                        </td>
                        <td className="space-x-2 text-right whitespace-nowrap">
                          {r.editable && (
                            <Button onClick={() => setEditing(r)} disabled={!snap.canWrite} title={snap.canWrite ? '' : 'Read-only connection'}>
                              Change target
                            </Button>
                          )}
                          {w.enabled && !r.nested && s.managementLevel !== 'readonly' && (
                            <ActionButton label="Remove" title={`Remove route ${r.path}`} variant="ghost" canWrite={snap.canWrite} create={plan({ kind: 'remove-route', routeId: r.id })} />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
      ))}

      {https && (
        <Modal title={`Enable HTTPS — ${w.name}`} onClose={() => setHttps(false)} wide>
          <HttpsForm serverId={id} websiteId={w.id} domains={w.domains.filter((d) => d !== '_')} canWrite={snap.canWrite} onClose={() => setHttps(false)} />
        </Modal>
      )}

      {editing && (
        <Modal title={`Change proxy target — ${w.name} ${editing.path}`} onClose={() => setEditing(null)} wide>
          <p className="mb-4 text-sm text-slate-600">
            Current target: <span className="font-mono">{editing.target?.raw}</span>
          </p>
          <TargetChange
            serverId={id}
            canWrite={snap.canWrite}
            initial={{ scheme: editing.target?.scheme === 'https' ? 'https' : 'http', host: editing.target?.host, port: editing.target?.port ?? undefined }}
            toRequest={(target) => ({ kind: 'set-proxy-target', routeId: editing.id, target })}
            onClose={() => setEditing(null)}
          />
        </Modal>
      )}
    </div>
  );
}
