import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Panel } from '../components/app';
import { NotDiscovered } from './NotDiscovered';
import { fileLink, useServer } from './ServerLayout';

/** Every configuration file discovery read, loaded or not. */
export function ConfigFilesPage() {
  const { id, snap } = useServer();
  if (!snap) return <NotDiscovered title="Config files" />;
  const loaded = snap.files.filter((f) => f.loaded).length;

  return (
    <div className="space-y-4">
      <PageHeader level={2} title="Config files" description={`${snap.files.length} files, ${loaded} loaded by Nginx. Files open read-only.`} />
      <Panel>
        <ul className="-my-2 divide-y divide-border text-sm">
          {snap.files.map((f) => (
            <li key={f.path} className="flex flex-wrap items-center gap-2 py-2">
              <Link to={fileLink(id, f.path)} className="font-mono text-xs text-primary hover:underline">
                {f.path}
              </Link>
              {f.realPath !== f.path && <span className="font-mono text-xs text-muted-foreground">→ {f.realPath}</span>}
              {!f.loaded && (snap.files.some((x) => x.loaded && x.realPath === f.path) ? <Badge variant="info">enabled via link</Badge> : <Badge>not loaded</Badge>)}
              {f.error && <Badge variant="destructive">{f.error}</Badge>}
              {!f.utf8 && !f.error && <Badge variant="warning">not UTF-8 (read-only)</Badge>}
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
