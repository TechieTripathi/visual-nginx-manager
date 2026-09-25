import { useQuery } from '@tanstack/react-query';
import { FileTextIcon, GlobeIcon, HistoryIcon, LayoutDashboardIcon, PlugIcon, PlusIcon, ScrollTextIcon, ServerIcon, ShieldCheckIcon, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useMatch, useSearchParams } from 'react-router';
import { api, type ServerInfo, type SnapshotInfo } from '@/api';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { ServerAvatar } from './app';
import { ServerSwitcher } from './ServerSwitcher';

const sections: { path: string; label: string; icon: LucideIcon }[] = [
  { path: '', label: 'Overview', icon: LayoutDashboardIcon },
  { path: '/websites', label: 'Websites', icon: GlobeIcon },
  { path: '/certificates', label: 'Certificates', icon: ShieldCheckIcon },
  { path: '/logs', label: 'Logs', icon: ScrollTextIcon },
  { path: '/files', label: 'Config files', icon: FileTextIcon },
  { path: '/history', label: 'History', icon: HistoryIcon },
  { path: '/connection', label: 'Connection', icon: PlugIcon },
];

/** The id of the server the current page belongs to, if any. */
function useCurrentServerId() {
  const m = useMatch('/servers/:id/*');
  return m?.params.id && m.params.id !== 'new' ? m.params.id : undefined;
}

const useSnapshot = (id?: string) =>
  useQuery({ queryKey: ['snapshot', id], queryFn: () => api.get<SnapshotInfo | null>(`/servers/${id}/snapshot`), enabled: !!id });

function NavItem({ to, end, icon: I, label, badge }: { to: string; end?: boolean; icon: LucideIcon; label: string; badge?: number }) {
  const { setOpenMobile } = useSidebar();
  const active = !!useMatch({ path: to, end: !!end });
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={label}>
        <NavLink to={to} end={end} onClick={() => setOpenMobile(false)}>
          <I />
          <span>{label}</span>
        </NavLink>
      </SidebarMenuButton>
      {badge !== undefined && <SidebarMenuBadge className="tabular-nums">{badge}</SidebarMenuBadge>}
    </SidebarMenuItem>
  );
}

function AppSidebar() {
  const id = useCurrentServerId();
  const snap = useSnapshot(id).data;
  const { setOpenMobile } = useSidebar();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-3">
        <Link to="/" onClick={() => setOpenMobile(false)} className="flex items-center gap-2 px-1 pt-1 font-semibold group-data-[collapsible=icon]:justify-center" aria-label="VNM home: all servers">
          <span className="rounded bg-primary px-1.5 py-0.5 font-mono text-xs text-primary-foreground">VNM</span>
          <span className="group-data-[collapsible=icon]:hidden">Nginx Manager</span>
        </Link>
        <ServerSwitcher currentId={id} />
      </SidebarHeader>

      <SidebarContent>
        {id ? (
          <SidebarGroup>
            <SidebarGroupLabel>This server</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {sections.map((s) => (
                  <NavItem
                    key={s.label}
                    to={`/servers/${id}${s.path}`}
                    end={s.path === ''}
                    icon={s.icon}
                    label={s.label}
                    badge={s.path === '/websites' ? snap?.model?.websites.length : s.path === '/files' ? snap?.files.length : undefined}
                  />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <NavItem to="/" end icon={ServerIcon} label="All servers" />
                <NavItem to="/servers/new" icon={PlusIcon} label="Connect server" />
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter className="group-data-[collapsible=icon]:hidden">
        <p className="px-2 text-xs text-muted-foreground">Every change is previewed before it is applied.</p>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** Sticky "where am I" trail: server › section › website or file. Always visible, on every width. */
function ContextBar() {
  const id = useCurrentServerId();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<ServerInfo[]>('/servers') });
  const snap = useSnapshot(id).data;
  const website = useMatch('/servers/:id/websites/:wid');
  const server = servers.data?.find((s) => s.id === id);

  const crumbs: { label: ReactNode; to?: string }[] = [];
  if (!id) crumbs.push(pathname === '/servers/new' ? { label: 'Servers', to: '/' } : { label: 'Servers' });
  if (pathname === '/servers/new') crumbs.push({ label: 'Connect server' });
  if (id) {
    const section = sections.find((s) => (s.path ? pathname.startsWith(`/servers/${id}${s.path}`) : pathname.replace(/\/$/, '') === `/servers/${id}`));
    const detail = website ? (snap?.model?.websites.find((w) => w.id === website.params.wid)?.name ?? 'Website') : pathname.endsWith('/files/view') ? (params.get('path') ?? '').split('/').pop() : undefined;
    crumbs.push({
      label: (
        <span className="flex min-w-0 items-center gap-2">
          {server && <ServerAvatar id={server.id} name={server.name} className="size-6 text-[10px]" />}
          <span className="truncate font-medium text-foreground">{server?.name ?? 'Server'}</span>
          {server && <span className="hidden truncate font-mono text-xs text-muted-foreground md:inline">{server.host}</span>}
        </span>
      ),
      to: `/servers/${id}`,
    });
    if (section) crumbs.push({ label: section.label, to: detail ? `/servers/${id}${section.path}` : undefined });
    if (detail) crumbs.push({ label: <span className="font-medium text-foreground">{detail}</span> });
  }

  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-4">
      <SidebarTrigger aria-label="Toggle navigation (Ctrl+B)" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-5" />
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          {crumbs.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem className={i === crumbs.length - 1 ? 'min-w-0' : 'min-w-0 shrink'}>
                {c.to ? (
                  <BreadcrumbLink asChild>
                    <Link to={c.to} className="flex min-w-0 items-center">
                      {c.label}
                    </Link>
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbPage className="flex min-w-0 items-center truncate">{c.label}</BreadcrumbPage>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
    </header>
  );
}

/** Sidebar (server switcher + that server's sections) and the page, under a sticky context bar. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-background focus:px-3 focus:py-2 focus:shadow">
        Skip to content
      </a>
      <AppSidebar />
      <SidebarInset>
        <ContextBar />
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
