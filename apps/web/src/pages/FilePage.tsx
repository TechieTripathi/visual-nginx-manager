import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api';
import { Card, ErrorText, PageHeader } from '../components/ui';
import { useServer } from './ServerLayout';

/** Read-only raw file view; ?from=&to= highlights a website's lines. */
export function FilePage() {
  const { id } = useServer();
  const [params] = useSearchParams();
  const path = params.get('path') ?? '';
  const from = Number(params.get('from') ?? 0);
  const to = Number(params.get('to') ?? from);
  const file = useQuery({
    queryKey: ['file', id, path],
    queryFn: () => api.get<{ path: string; realPath: string; text: string }>(`/servers/${id}/file?path=${encodeURIComponent(path)}`),
  });
  const first = useRef<HTMLDivElement>(null);

  useEffect(() => {
    first.current?.scrollIntoView({ block: 'center' });
  }, [file.data]);

  return (
    <div className="space-y-3">
      <PageHeader
        level={2}
        breadcrumbs={[{ label: 'Config files', to: `/servers/${id}/files` }, { label: path.split('/').pop() }]}
        title={<span className="font-mono text-base break-all">{path}</span>}
        description={file.data && file.data.realPath !== file.data.path ? <span className="font-mono text-xs">Link to {file.data.realPath}</span> : 'Read-only view.'}
      />
      <ErrorText error={file.error} />
      {file.data && (
        <Card>
          <pre className="overflow-x-auto text-xs leading-5">
            {file.data.text.split('\n').map((line, i) => {
              const n = i + 1;
              const hit = from > 0 && n >= from && n <= to;
              return (
                <div key={i} ref={n === from ? first : undefined} className={hit ? 'bg-amber-100' : ''}>
                  <span className="inline-block w-10 pr-3 text-right text-slate-400 select-none">{n}</span>
                  {line || ' '}
                </div>
              );
            })}
          </pre>
        </Card>
      )}
    </div>
  );
}
