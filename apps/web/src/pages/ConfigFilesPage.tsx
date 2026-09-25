import { Link } from 'react-router';
import { Badge, Card, PageHeader } from '../components/ui';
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
      <Card>
        <ul className="-my-2 divide-y divide-slate-100 text-sm">
          {snap.files.map((f) => (
            <li key={f.path} className="flex flex-wrap items-center gap-2 py-2">
              <Link to={fileLink(id, f.path)} className="font-mono text-xs text-emerald-800 hover:underline">
                {f.path}
              </Link>
              {f.realPath !== f.path && <span className="font-mono text-xs text-slate-500">→ {f.realPath}</span>}
              {!f.loaded && (snap.files.some((x) => x.loaded && x.realPath === f.path) ? <Badge tone="blue">enabled via link</Badge> : <Badge>not loaded</Badge>)}
              {f.error && <Badge tone="red">{f.error}</Badge>}
              {!f.utf8 && !f.error && <Badge tone="amber">not UTF-8 (read-only)</Badge>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
