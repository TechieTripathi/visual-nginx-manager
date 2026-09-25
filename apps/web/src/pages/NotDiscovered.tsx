import { Button } from '@/components/ui/button';
import { EmptyState, PageHeader } from '../components/app';
import { useServer } from './ServerLayout';

/** Placeholder for pages that need a discovery snapshot. */
export function NotDiscovered({ title }: { title: string }) {
  const { server, snap, discover, discovering } = useServer();
  if (snap === undefined) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <div className="space-y-4">
      <PageHeader level={2} title={title} />
      {snap === null ? (
        <EmptyState
          title="Nothing discovered yet"
          action={
            <Button variant="default" onClick={discover} busy={discovering} disabled={!server.hostKey}>
              Discover configuration
            </Button>
          }
        >
          {server.hostKey ? 'Discovery reads the Nginx configuration. It changes nothing on the server.' : 'Confirm the host key on the Overview page first.'}
        </EmptyState>
      ) : (
        <EmptyState title="No Nginx configuration could be read">Check the alerts on the Overview page, then refresh.</EmptyState>
      )}
    </div>
  );
}
