import { useQuery } from '@tanstack/react-query';
import { DownloadIcon, PauseIcon, PlayIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type LogSourceInfo, type ParsedLine } from '../api';
import { EmptyState, ErrorText, PageHeader, Panel } from '../components/app';
import { NotDiscovered } from './NotDiscovered';
import { useServer } from './ServerLayout';

const MAX_BUFFER = 2000;
const selectCls = 'h-9 rounded-md border bg-background px-2 text-sm shadow-xs focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none';

function size(n: number | null) {
  if (n === null) return 'missing';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const statusVariant = (s?: number) => (!s ? 'muted' : s >= 500 ? 'danger' : s >= 400 ? 'warning' : s >= 300 ? 'info' : 'success');
const levelVariant = (l?: string) => (l === 'emerg' || l === 'alert' || l === 'crit' || l === 'error' ? 'danger' : l === 'warn' ? 'warning' : 'muted');
const time = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');

type Mode = 'recent' | 'live';

/** FR-1201–1203: access and error logs per site, recent lines with search, and live tail. */
export function LogsPage() {
  const { id, snap } = useServer();
  const [params, setParams] = useSearchParams();
  const sources = useQuery({ queryKey: ['logs', id], queryFn: () => api.get<{ sources: LogSourceInfo[] }>(`/servers/${id}/logs`), enabled: !!snap });
  const website = params.get('website');
  const list = useMemo(() => (sources.data?.sources ?? []).filter((s) => !website || s.websites.includes(website) || s.global), [sources.data, website]);
  const path = params.get('path') ?? list.find((s) => s.kind === 'access' && (!website || s.websites.includes(website)))?.path ?? list[0]?.path ?? '';
  const source = list.find((s) => s.path === path);

  const [mode, setMode] = useState<Mode>('recent');
  const [lines, setLines] = useState(1000);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [previous, setPrevious] = useState(false);
  const [status, setStatus] = useState<'all' | '2' | '3' | '4' | '5'>('all');
  const [level, setLevel] = useState('all');
  const [within, setWithin] = useState<'all' | '15' | '60' | '1440'>('all');

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  const recent = useQuery({
    queryKey: ['log', id, path, lines, query, previous],
    queryFn: () => api.get<{ file: string; lines: ParsedLine[]; missing: boolean }>(`/servers/${id}/logs/read?path=${encodeURIComponent(path)}&lines=${lines}&search=${encodeURIComponent(query)}&previous=${previous ? 1 : 0}`),
    enabled: !!path && mode === 'recent',
  });

  // Live tail: SSE with a bounded buffer; pausing keeps receiving but freezes the view.
  const [live, setLive] = useState<ParsedLine[]>([]);
  const [liveState, setLiveState] = useState<'connecting' | 'connected' | 'ended' | 'error'>('connecting');
  const [liveNote, setLiveNote] = useState('');
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const held = useRef<ParsedLine[]>([]);
  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && held.current.length) {
      const add = held.current;
      held.current = [];
      setLive((l) => [...l, ...add].slice(-MAX_BUFFER));
    }
  }, [paused]);
  useEffect(() => {
    if (mode !== 'live' || !path) return;
    setLive([]);
    setLiveState('connecting');
    setLiveNote('');
    const es = new EventSource(`/api/servers/${id}/logs/stream?path=${encodeURIComponent(path)}`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'start') setLiveState('connected');
      else if (e.type === 'lines') {
        if (pausedRef.current) held.current = [...held.current, ...e.lines].slice(-MAX_BUFFER);
        else setLive((l) => [...l, ...e.lines].slice(-MAX_BUFFER));
      } else if (e.type === 'end') {
        setLiveState('ended');
        if (e.reason) setLiveNote(e.reason);
        es.close();
      }
    };
    es.onerror = () => {
      setLiveState((s) => (s === 'ended' ? s : 'error'));
      es.close();
    };
    return () => es.close();
  }, [mode, path, id]);

  const shown = useMemo(() => {
    const base = mode === 'recent' ? recent.data?.lines ?? [] : live;
    const since = within === 'all' ? 0 : Date.now() - Number(within) * 60_000;
    const needle = mode === 'live' ? search.trim().toLowerCase() : '';
    return base.filter(
      (l) =>
        (status === 'all' || String(l.status ?? '').startsWith(status)) &&
        (level === 'all' || l.level === level) &&
        (!since || (l.time && new Date(l.time).getTime() >= since)) &&
        (!needle || l.raw.toLowerCase().includes(needle)),
    );
  }, [mode, recent.data, live, status, level, within, search]);

  if (!snap) return <NotDiscovered title="Logs" />;
  const isError = source?.kind === 'error';
  const newest = mode === 'live' ? [...shown].reverse() : [...shown].reverse();

  return (
    <div className="space-y-4">
      <PageHeader
        level={2}
        title="Logs"
        description={website ? 'Logs of one website (and the server-wide logs).' : 'Access and error logs written by this server’s Nginx configuration.'}
        actions={
          website && (
            <Button variant="outline" size="sm" onClick={() => setParams({})}>
              Show all logs
            </Button>
          )
        }
      />
      <ErrorText error={sources.error} />
      {sources.data && list.length === 0 &&
        (snap.observed ? (
          <EmptyState title="No log files found">The configuration doesn't write to any log file (or uses syslog).</EmptyState>
        ) : (
          <EmptyState title="Logs haven't been listed yet">The last discovery ran before VNM listed log files. Click Refresh at the top of the page (read-only).</EmptyState>
        ))}

      {list.length > 0 && (
        <Panel>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm">
              <span className="font-medium">Log file</span>
              <select className={selectCls} value={path} onChange={(e) => setParams({ ...(website ? { website } : {}), path: e.target.value })}>
                {list.map((s) => (
                  <option key={s.path} value={s.path}>
                    {s.kind === 'access' ? 'Access' : 'Error'} · {s.global ? 'server-wide' : s.websites.map((w) => snap.model?.websites.find((x) => x.id === w)?.name ?? w).join(', ')} · {s.path} ({size(s.size)})
                  </option>
                ))}
              </select>
            </label>
            <div className="flex rounded-md border p-0.5" role="radiogroup" aria-label="Mode">
              {(['recent', 'live'] as const).map((m) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => setMode(m)}
                  className={`rounded px-3 py-1 text-sm ${mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {m === 'recent' ? 'Recent' : 'Live'}
                </button>
              ))}
            </div>
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/servers/${id}/logs/download?path=${encodeURIComponent(path)}&previous=${previous ? 1 : 0}`} download>
                <DownloadIcon aria-hidden /> Download
              </a>
            </Button>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Input className="h-9 max-w-xs" placeholder={mode === 'recent' ? 'Search (on the server)…' : 'Filter live lines…'} value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
            {!isError ? (
              <select className={selectCls} value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Status">
                <option value="all">All statuses</option>
                <option value="2">2xx success</option>
                <option value="3">3xx redirect</option>
                <option value="4">4xx client error</option>
                <option value="5">5xx server error</option>
              </select>
            ) : (
              <select className={selectCls} value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level">
                <option value="all">All levels</option>
                {['emerg', 'alert', 'crit', 'error', 'warn', 'notice', 'info'].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            )}
            <select className={selectCls} value={within} onChange={(e) => setWithin(e.target.value as typeof within)} aria-label="Time">
              <option value="all">Any time</option>
              <option value="15">Last 15 min</option>
              <option value="60">Last hour</option>
              <option value="1440">Last 24 h</option>
            </select>
            {mode === 'recent' ? (
              <>
                <select className={selectCls} value={lines} onChange={(e) => setLines(Number(e.target.value))} aria-label="Lines">
                  {[200, 1000, 5000].map((n) => (
                    <option key={n} value={n}>
                      Last {n} lines
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} /> Previous file (.1)
                </label>
                <Button variant="ghost" size="sm" onClick={() => recent.refetch()} busy={recent.isFetching}>
                  {!recent.isFetching && <RefreshCwIcon aria-hidden />} Reload
                </Button>
              </>
            ) : (
              <>
                <Badge variant={liveState === 'connected' ? (paused ? 'warning' : 'success') : liveState === 'connecting' ? 'info' : 'muted'}>
                  {liveState === 'connected' ? (paused ? `● Paused${held.current.length ? ` (${held.current.length} new)` : ''}` : '● Live') : liveState === 'connecting' ? 'Connecting…' : liveState === 'ended' ? 'Stopped' : 'Disconnected'}
                </Badge>
                <Button variant="outline" size="sm" onClick={() => setPaused(!paused)} disabled={liveState !== 'connected'}>
                  {paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />} {paused ? 'Resume' : 'Pause'}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setLive([])}>
                  <Trash2Icon aria-hidden /> Clear
                </Button>
                {(liveState === 'ended' || liveState === 'error') && (
                  <Button variant="ghost" size="sm" onClick={() => setMode('recent')}>
                    Back to recent
                  </Button>
                )}
              </>
            )}
          </div>
          {liveNote && <p className="mt-2 text-sm text-muted-foreground">{liveNote}</p>}
          {mode === 'recent' && recent.data?.missing && <p className="mt-2 text-sm text-muted-foreground">{recent.data.file} does not exist (yet).</p>}
          <ErrorText error={recent.error} />
        </Panel>
      )}

      {list.length > 0 && (
        <Panel title={`${shown.length} line${shown.length === 1 ? '' : 's'}${mode === 'live' ? ' (newest first)' : ' (newest first)'}`}>
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">{mode === 'live' ? 'Waiting for new requests…' : recent.isFetching ? 'Loading…' : 'No matching lines.'}</p>
          ) : (
            <div className="max-h-[65vh] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-card text-muted-foreground">
                  {isError ? (
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Time</th>
                      <th className="pr-3 font-medium">Level</th>
                      <th className="font-medium">Message</th>
                    </tr>
                  ) : (
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Time</th>
                      <th className="pr-3 font-medium">Client</th>
                      <th className="pr-3 font-medium">Request</th>
                      <th className="pr-3 font-medium">Status</th>
                      <th className="font-medium">Size</th>
                    </tr>
                  )}
                </thead>
                <tbody className="divide-y divide-border font-mono">
                  {newest.map((l, i) =>
                    !l.time && !l.status && !l.level ? (
                      <tr key={i}>
                        <td colSpan={5} className="py-1 break-all whitespace-pre-wrap">
                          {l.raw}
                        </td>
                      </tr>
                    ) : isError ? (
                      <tr key={i} className="align-top">
                        <td className="py-1 pr-3 whitespace-nowrap">{time(l.time)}</td>
                        <td className="pr-3">
                          <Badge variant={levelVariant(l.level)}>{l.level}</Badge>
                        </td>
                        <td className="break-all">{l.message}</td>
                      </tr>
                    ) : (
                      <tr key={i} className="align-top" title={l.userAgent}>
                        <td className="py-1 pr-3 whitespace-nowrap">{time(l.time)}</td>
                        <td className="pr-3 whitespace-nowrap">{l.ip}</td>
                        <td className="max-w-[28rem] pr-3 break-all">
                          <span className="text-muted-foreground">{l.method}</span> {l.path}
                        </td>
                        <td className="pr-3">
                          <Badge variant={statusVariant(l.status)}>{l.status}</Badge>
                        </td>
                        <td>{l.bytes ?? ''}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
