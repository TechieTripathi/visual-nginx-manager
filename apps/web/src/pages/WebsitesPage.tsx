import { PlusIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TargetChange } from '../components/TargetForm';
import { EmptyState, Modal, PageHeader, Panel, levelLabel, levelTone } from '../components/app';
import { NotDiscovered } from './NotDiscovered';
import { CertificateBadge } from '../components/CertificateBadge';
import { useServer } from './ServerLayout';

const typeLabel = { reverse_proxy: 'Reverse proxy', static: 'Static', redirect: 'Redirect', php: 'PHP', other: 'Other' } as const;

export function WebsitesPage() {
  const { id, snap, canWrite } = useServer();
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');

  if (!snap?.model) return <NotDiscovered title="Websites" />;
  const websites = snap.model.websites;
  const q = query.trim().toLowerCase();
  const shown = q ? websites.filter((w) => w.domains.some((d) => d.toLowerCase().includes(q)) || w.target?.toLowerCase().includes(q)) : websites;
  const addButton = (
    <Button variant="default" onClick={() => setAdding(true)} disabled={!snap.nginx.installed}>
      <PlusIcon aria-hidden />
      Add website
    </Button>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        level={2}
        title="Websites"
        description={`${websites.length} total · ${websites.filter((w) => w.https).length} with HTTPS · ${websites.filter((w) => !w.enabled).length} disabled`}
        actions={addButton}
      />

      {websites.length === 0 ? (
        <EmptyState title="No websites on this server yet" action={addButton}>
          Add a website to send a domain to an app running on this server. You'll see a preview before anything changes.
        </EmptyState>
      ) : (
        <Panel>
          {websites.length > 5 && (
            <div className="relative mb-3 max-w-sm">
              <SearchIcon className="pointer-events-none absolute top-2 left-2.5  text-muted-foreground" aria-hidden />
              <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by domain or target" aria-label="Filter websites" className="pl-8" />
            </div>
          )}
          <div className="-mx-4 overflow-x-auto px-4">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Domain</th>
                  <th className="pr-3 font-medium">Type</th>
                  <th className="pr-3 font-medium">Target</th>
                  <th className="pr-3 font-medium">HTTPS</th>
                  <th className="pr-3 font-medium">Status</th>
                  <th className="font-medium">Management</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.map((w) => (
                  <tr key={w.id} className="align-top hover:bg-muted/50">
                    <td className="py-2.5 pr-3">
                      <Link to={`/servers/${id}/websites/${w.id}`} className="font-medium text-primary hover:underline">
                        {w.name}
                      </Link>
                      {w.isDefault && <div className="text-xs text-muted-foreground">Catch-all: answers any domain or IP that no other site claims</div>}
                      {!w.isDefault && w.domains.length > 1 && <div className="text-xs text-muted-foreground">+ {w.domains.filter((d) => d !== w.name).join(', ')}</div>}
                      {(!w.enabled || websites.filter((x) => x.name === w.name).length > 1) && (
                        <div className="font-mono text-xs text-muted-foreground">{(w.sourceFiles ?? []).map((f) => f.split('/').pop()).join(', ')}</div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      {typeLabel[w.type]}
                      {w.type !== 'reverse_proxy' && (w.proxyRoutes ?? []).length > 0 && <span className="text-muted-foreground"> + proxy</span>}
                    </td>
                    <td className="max-w-72 py-2.5 pr-3 font-mono text-xs">
                      <div className="truncate">{w.target ?? '—'}</div>
                      {(w.proxyRoutes ?? []).map((r) => (
                        <div key={r} className="truncate text-muted-foreground">
                          {r}
                        </div>
                      ))}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      {w.https ? (w.httpToHttps ? 'Yes + redirect' : 'Yes') : 'No'}
                      {(() => {
                        const cert = snap.certificates.find((c) => c.websites.some((x) => x.id === w.id));
                        return cert && (cert.state !== 'ok' || cert.expiry?.level !== 'valid') ? (
                          <div className="mt-0.5">
                            <CertificateBadge cert={cert} />
                          </div>
                        ) : null;
                      })()}
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge variant={w.enabled ? 'success' : 'muted'}>{w.enabled ? 'Enabled' : 'Disabled'}</Badge>
                    </td>
                    <td className="py-2.5">
                      <Badge variant={levelTone[w.managementLevel]}>{levelLabel[w.managementLevel]}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No website matches “{query}”.</p>}
          </div>
        </Panel>
      )}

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
    </div>
  );
}
