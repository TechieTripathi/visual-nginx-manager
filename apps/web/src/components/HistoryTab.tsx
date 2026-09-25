import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ChangeInfo } from '../api';
import { ChangeFlow, Diff, statusView, Steps } from './ChangeFlow';
import { Badge, Button, ErrorText, Modal } from './ui';

/** FR-1401: every change attempt with its steps and outcome; restore goes through the full pipeline (FR-1402). */
export function HistoryTab({ serverId, canWrite }: { serverId: string; canWrite: boolean }) {
  const changes = useQuery({ queryKey: ['changes', serverId], queryFn: () => api.get<ChangeInfo[]>(`/servers/${serverId}/changes`), refetchInterval: 5000 });
  const [open, setOpen] = useState<string | null>(null);
  const [restore, setRestore] = useState<ChangeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function startRestore(id: string) {
    setError(null);
    try {
      setRestore(await api.post<ChangeInfo>(`/changes/${id}/restore`));
    } catch (e) {
      setError(e);
    }
  }

  if (changes.data?.length === 0) return <p className="text-sm text-slate-600">No changes yet.</p>;

  return (
    <div className="space-y-2">
      <ErrorText error={error ?? changes.error} />
      {changes.data?.map((c) => {
        const v = statusView[c.status];
        return (
          <div key={c.id} className="rounded-md ring-1 ring-slate-200">
            <div className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <span className="w-36 shrink-0 text-xs text-slate-500">{new Date(c.createdAt).toLocaleString()}</span>
              <span className="min-w-0 flex-1 truncate">{c.summary}</span>
              <Badge tone={v.tone}>{v.label}</Badge>
              <Button variant="ghost" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                {open === c.id ? 'Hide' : 'Details'}
              </Button>
              {(c.status === 'applied' || c.status === 'applied-with-warnings' || c.status === 'partially-applied') && c.kind !== 'service' && (
                <Button onClick={() => startRestore(c.id)} disabled={!canWrite}>
                  Restore
                </Button>
              )}
            </div>
            {open === c.id && (
              <div className="space-y-3 border-t border-slate-200 p-3">
                {c.error && <p className="text-sm text-red-800">{c.error}</p>}
                <Steps steps={c.steps} />
                {c.backupDir && <p className="text-xs text-slate-500">Backup on server: {c.backupDir}</p>}
                <Diff text={c.diff} />
              </div>
            )}
          </div>
        );
      })}
      {restore && (
        <Modal title="Restore previous configuration" onClose={() => setRestore(null)} wide>
          <ChangeFlow change={restore} canWrite={canWrite} onClose={() => setRestore(null)} />
        </Modal>
      )}
    </div>
  );
}
