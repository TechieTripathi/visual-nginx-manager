import { useQuery } from '@tanstack/react-query';
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, ServerIcon } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api, type ServerInfo } from '@/api';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { ServerAvatar } from './app';

/** The page on another server that matches this one. Never a detail page: that website or file may not exist there. */
function sameSection(pathname: string) {
  const m = pathname.match(/^\/servers\/[^/]+\/(websites|files|history|connection)/);
  return m ? `/${m[1]}` : '';
}

/** Picks which server the rest of the sidebar (and every page under it) is about. */
export function ServerSwitcher({ currentId }: { currentId?: string }) {
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<ServerInfo[]>('/servers') });
  const nav = useNavigate();
  const { pathname } = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const current = servers.data?.find((s) => s.id === currentId);

  const go = (to: string) => {
    nav(to);
    setOpenMobile(false);
  };

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" tooltip={current ? `Server: ${current.name}` : 'Choose a server'} className="border bg-card data-[state=open]:bg-sidebar-accent">
              {current ? (
                <ServerAvatar id={current.id} name={current.name} />
              ) : (
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <ServerIcon className="size-4" />
                </span>
              )}
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate font-semibold text-foreground">{current?.name ?? 'Choose a server'}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{current ? current.host : `${servers.data?.length ?? 0} connected`}</span>
              </span>
              <ChevronsUpDownIcon className="ml-auto text-muted-foreground" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-64" align="start" side={isMobile ? 'bottom' : 'right'} sideOffset={4}>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Switch server</DropdownMenuLabel>
            {servers.data?.map((s) => (
              <DropdownMenuItem key={s.id} onSelect={() => go(`/servers/${s.id}${s.id === currentId ? '' : sameSection(pathname)}`)} className="gap-2 py-1.5">
                <ServerAvatar id={s.id} name={s.name} className="size-6 text-[10px]" />
                <span className="grid min-w-0 flex-1 leading-tight">
                  <span className="truncate">{s.name}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {s.host}
                    {!s.hostKey && <span className="font-sans text-amber-700"> · setup not finished</span>}
                  </span>
                </span>
                {s.id === currentId && <CheckIcon aria-label="current server" />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/" onClick={() => setOpenMobile(false)}>
                <ServerIcon /> All servers
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/servers/new" onClick={() => setOpenMobile(false)}>
                <PlusIcon /> Connect server
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
