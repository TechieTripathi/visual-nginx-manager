import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useMatch } from 'react-router';
import { api, type ServerInfo, type SnapshotInfo } from '../api';
import { Icon, type IconName } from './Icon';
import { cx } from './ui';

const itemCls = ({ isActive }: { isActive: boolean }) =>
  cx(
    'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-600',
    isActive ? 'bg-emerald-50 font-medium text-emerald-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
  );

function Item({ to, icon, end, count, children }: { to: string; icon: IconName; end?: boolean; count?: number; children: ReactNode }) {
  return (
    <NavLink to={to} end={end} className={itemCls}>
      <Icon name={icon} className="size-4 opacity-80" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {count !== undefined && <span className="text-xs text-slate-500 tabular-nums">{count}</span>}
    </NavLink>
  );
}

/** The sections of one server, shown under it while it is open. */
function ServerSections({ id }: { id: string }) {
  const snapshot = useQuery({ queryKey: ['snapshot', id], queryFn: () => api.get<SnapshotInfo | null>(`/servers/${id}/snapshot`) });
  const snap = snapshot.data;
  const base = `/servers/${id}`;
  return (
    <ul className="mt-0.5 ml-4 space-y-0.5 border-l border-slate-200 pl-2" aria-label="Server sections">
      <li>
        <Item to={base} icon="overview" end>
          Overview
        </Item>
      </li>
      <li>
        <Item to={`${base}/websites`} icon="globe" count={snap?.model?.websites.length}>
          Websites
        </Item>
      </li>
      <li>
        <Item to={`${base}/files`} icon="file" count={snap?.files.length}>
          Config files
        </Item>
      </li>
      <li>
        <Item to={`${base}/history`} icon="history">
          History
        </Item>
      </li>
      <li>
        <Item to={`${base}/connection`} icon="plug">
          Connection
        </Item>
      </li>
    </ul>
  );
}

function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<ServerInfo[]>('/servers') });
  const match = useMatch('/servers/:id/*');
  const current = match?.params.id !== 'new' ? match?.params.id : undefined;

  return (
    <div className="flex h-full flex-col" onClick={(e) => (e.target as HTMLElement).closest('a') && onNavigate()}>
      <Link to="/" className="flex items-center gap-2 px-4 py-4 font-semibold text-slate-900">
        <span className="rounded bg-emerald-700 px-1.5 py-0.5 font-mono text-xs text-white">VNM</span>
        Nginx Manager
      </Link>

      <nav aria-label="Main" className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        <ul>
          <li>
            <Item to="/" icon="servers" end>
              All servers
            </Item>
          </li>
        </ul>

        <div>
          <h2 className="px-2.5 pb-1 text-xs font-medium text-slate-500">Servers</h2>
          <ul className="space-y-0.5">
            {servers.data?.map((s) => {
              const open = s.id === current;
              return (
                <li key={s.id}>
                  <Link
                    to={`/servers/${s.id}`}
                    className={cx(
                      'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-600',
                      open ? 'font-medium text-slate-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                    )}
                  >
                    <Icon name="chevronRight" className={cx('size-3.5 text-slate-400 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    {!s.hostKey && <span className="text-xs text-amber-700">Setup</span>}
                  </Link>
                  {open && <ServerSections id={s.id} />}
                </li>
              );
            })}
            <li>
              <Item to="/servers/new" icon="plus">
                Connect server
              </Item>
            </li>
          </ul>
        </div>
      </nav>

      <p className="border-t border-slate-200 px-4 py-3 text-xs text-slate-500">Every change is previewed before it is applied.</p>
    </div>
  );
}

/** Sidebar navigation on wide screens; a top bar with a drawer on narrow ones. */
export function AppShell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow">
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-64 border-r border-slate-200 bg-white lg:block">
        <Sidebar onNavigate={() => {}} />
      </aside>

      <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-slate-200 bg-white px-2 py-2 lg:hidden">
        <button onClick={() => setDrawer(true)} className="rounded-md p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-emerald-600" aria-label="Open navigation" aria-expanded={drawer}>
          <Icon name="menu" className="size-5" />
        </button>
        <Link to="/" className="flex items-center gap-2 font-semibold text-slate-900">
          <span className="rounded bg-emerald-700 px-1.5 py-0.5 font-mono text-xs text-white">VNM</span>
          Nginx Manager
        </Link>
      </header>

      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setDrawer(false)} aria-hidden />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-white shadow-xl" aria-label="Navigation">
            <button onClick={() => setDrawer(false)} className="absolute top-3 right-3 rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close navigation" autoFocus>
              <Icon name="close" />
            </button>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </aside>
        </div>
      )}

      <main id="main" className="lg:pl-64">
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">{children}</div>
      </main>
    </div>
  );
}
