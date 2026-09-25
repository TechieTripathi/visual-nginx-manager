import { useState, type ReactNode } from 'react';
import type { ChangeInfo } from '../api';
import { ChangeFlow } from './ChangeFlow';
import { Button, ErrorText, Modal } from './ui';

/**
 * A button that asks the API to plan a change (nothing happens on the server yet), then opens the
 * preview. Refusals from the planner ("this file also contains …") are shown in the dialog.
 */
export function ActionButton({
  label,
  title,
  variant = 'secondary',
  canWrite,
  create,
}: {
  label: ReactNode;
  title: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  canWrite: boolean;
  create: () => Promise<ChangeInfo>;
}) {
  const [open, setOpen] = useState(false);
  const [change, setChange] = useState<ChangeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    setError(null);
    setChange(null);
    setOpen(true);
    try {
      setChange(await create());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant={variant} onClick={start} busy={busy} disabled={!canWrite} title={canWrite ? title : 'Read-only connection'}>
        {label}
      </Button>
      {open && (
        <Modal title={title} onClose={() => setOpen(false)} wide>
          {change ? <ChangeFlow change={change} canWrite={canWrite} onClose={() => setOpen(false)} /> : busy ? <p className="text-sm text-slate-500">Preparing preview…</p> : <ErrorText error={error} />}
        </Modal>
      )}
    </>
  );
}
