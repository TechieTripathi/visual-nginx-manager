import { HistoryTab } from '../components/HistoryTab';
import { PageHeader, Panel } from '../components/app';
import { useServer } from './ServerLayout';

export function HistoryPage() {
  const { id, canWrite } = useServer();
  return (
    <div className="space-y-4">
      <PageHeader level={2} title="Change history" description="Every change VNM previewed or applied on this server. Restore puts back the configuration from before a change." />
      <Panel>
        <HistoryTab serverId={id} canWrite={canWrite} />
      </Panel>
    </div>
  );
}
