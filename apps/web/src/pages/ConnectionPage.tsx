import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '../api';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { EditConnection } from '../components/EditConnection';
import { ErrorText, Modal, PageHeader } from '../components/app';
import { useAuth } from '../auth';
import { useServer } from './ServerLayout';

/** Connection checks, host key, sudo password, editing the connection — and removing the server from VNM. */
export function ConnectionPage() {
  const { id, server: s, onConnectionReady } = useServer();
  const nav = useNavigate();
  const qc = useQueryClient();
  const canManage = useAuth().can('servers.manage');
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const remove = useMutation({
    mutationFn: () => api.del(`/servers/${id}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['servers'] });
      nav('/');
    },
  });

  return (
    <div className="space-y-4">
      <PageHeader level={2} title="Connection" description="Check that VNM can reach this server, what it is allowed to do there, and edit how it connects." />
      <ConnectionPanel server={s} autoTest={!s.hostKey} onReady={onConnectionReady} />
      {canManage ? <EditConnection server={s} /> : <p className="text-sm text-muted-foreground">Only administrators can edit this connection or remove the server.</p>}

      {canManage && (
      <section className="rounded-lg border border-red-200 bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Remove server from VNM</h3>
            <p className="mt-0.5 text-sm text-muted-foreground">Deletes its credentials, host key and history from VNM. Nothing on the server itself changes.</p>
          </div>
          <Button variant="destructive" onClick={() => setDeleting(true)}>
            Remove server
          </Button>
        </div>
      </section>
      )}

      {deleting && (
        <Modal title="Remove server" onClose={() => setDeleting(false)}>
          <div className="space-y-3 text-sm">
            <p>This removes {s.name} from VNM: its credentials, host key and history. Nothing on the server itself is changed.</p>
            <label className="block">
              Type <span className="font-mono font-semibold">{s.name}</span> to confirm
              <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} className="mt-1" autoComplete="off" autoFocus />
            </label>
            <ErrorText error={remove.error} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDeleting(false)}>Cancel</Button>
              <Button variant="destructive" disabled={confirmName !== s.name} busy={remove.isPending} onClick={() => remove.mutate()}>
                Remove server
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
