import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, type ChangeInfo, type ChangeRequest, type Route, type SnapshotInfo } from '../api';
import { ActionButton } from '../components/ActionButton';
import { HttpsForm } from '../components/HttpsForm';
import { TargetChange } from '../components/TargetForm';
import { Alert, Badge, Button, Card, ErrorText, levelLabel, levelTone, Modal } from '../components/ui';

const matchLabel: Record<Route['match'], string> = { prefix: '', exact: '= ', regex: '~ ', regex_nocase: '~* ', prefix_priority: '^~ ', named: '' };

export function WebsitePage() {
  const { id = '', wid = '' } = useParams();
  const snapshot = useQuery({ queryKey: ['snapshot', id], queryFn: () => api.get<SnapshotInfo | null>(`/servers/${id}/snapshot`) });
  const [editing, setEditing] = useState<Route | null>(null);
  const [https, setHttps] = useState(false);

  if (snapshot.error) return <ErrorText error={snapshot.error} />;
  const snap = snapshot.data;
  const model = snap?.model;
  const w = model?.websites.find((x) => x.id === wid);
  if (!snap || !model) return <p className="text-sm text-slate-500">Loading…</p>;
  if (!w)
    return (
      <Alert tone="amber" title="Website not found">
        The configuration changed since this page was opened. <Link to={`/servers/${id}`} className="underline">Back to the server</Link>
      </Alert>
    );

  const servers = model.servers.filter((s) => w.serverIds.includes(s.id));
  const plan = (request: ChangeRequest) => () => api.post<ChangeInfo>(`/servers/${id}/changes`, request);
  const fileLink = (file: string, from: number, to: number) => `/servers/${id}/file?path=${encodeURIComponent(file)}&from=${from}&to=${to}`;

  return (
    <div className="space-y-4">
      <div>
        <Link to={`/servers/${id}`} className="text-sm text-emerald-800 hover:underline">
          ← Back to server
        </Link>
        <h1 className="mt-1 text-xl font-semibold">{w.name}</h1>
        {w.isDefault && <p className="text-sm text-slate-600">Catch-all site: Nginx sends it any request whose domain no other site claims, including requests to the server's IP.</p>}
        <p className="font-mono text-xs text-slate-500">{(w.sourceFiles ?? []).join(', ')}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge tone={w.enabled ? 'green' : 'slate'}>{w.enabled ? 'Enabled' : 'Disabled'}</Badge>
          <Badge tone={levelTone[w.managementLevel]}>Management: {levelLabel[w.managementLevel]}</Badge>
          <Badge tone={w.https ? 'green' : 'slate'}>HTTPS: {w.https ? 'on' : 'off'}</Badge>
          {w.https && <Badge tone={w.httpToHttps ? 'green' : 'amber'}>HTTP → HTTPS: {w.httpToHttps ? 'on' : 'off'}</Badge>}
        </div>
        {w.domains.length > 1 && <p className="mt-2 text-sm text-slate-600">Names: {w.domains.join(', ')}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          {w.enabled && !w.https && !w.isDefault && (
            <Button variant="primary" onClick={() => setHttps(true)} disabled={!snap.canWrite}>
              🔒 Enable HTTPS
            </Button>
          )}
          {w.enabled ? (
            <ActionButton label="Disable website" title={`Disable ${w.name}`} canWrite={snap.canWrite} create={plan({ kind: 'disable-website', websiteId: w.id })} />
          ) : (
            <ActionButton label="Enable website" title={`Enable ${w.name}`} canWrite={snap.canWrite} create={plan({ kind: 'enable-website', websiteId: w.id })} />
          )}
          <ActionButton label="Delete website" title={`Delete ${w.name}`} variant="danger" canWrite={snap.canWrite} create={plan({ kind: 'delete-website', websiteId: w.id })} />
        </div>
        <p className="mt-1 text-xs text-slate-500">Disable keeps the file and removes its sites-enabled link. Delete removes the file; both are backed up and can be undone from History.</p>
      </div>

      {servers.map((s) => (
        <Card
          key={s.id}
          title={
            <span>
              server block · listen {s.listen.map((l) => l.raw).join(', ')}
            </span>
          }
          actions={
            <Link to={fileLink(s.source.file, s.source.line, s.source.endLine)} className="font-mono text-xs text-emerald-800 hover:underline">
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
                        <Link to={fileLink(r.source.file, r.source.line, r.source.endLine)} className="font-mono text-xs text-emerald-800 hover:underline">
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
