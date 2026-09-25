import { useQuery } from '@tanstack/react-query';
import { ChevronsUpDownIcon, FileTextIcon, GaugeIcon, GlobeIcon, HistoryIcon, KeyRoundIcon, LayoutDashboardIcon, ListChecksIcon, LogOutIcon, PlugIcon, PlusIcon, ScrollTextIcon, ServerCogIcon, ServerIcon, SettingsIcon, ShieldCheckIcon, UserIcon, UsersIcon, type LucideIcon } from 'lucide-react';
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
import { useAuth } from '@/auth';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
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

/** Administration (admins only; the API enforces it too). */
const adminSections: { path: string; label: string; icon: LucideIcon }[] = [
  { path: '/admin', label: 'Dashboard', icon: GaugeIcon },
  { path: '/admin/users', label: 'Users', icon: UsersIcon },
  { path: '/admin/servers', label: 'Servers', icon: ServerCogIcon },
  { path: '/admin/roles', label: 'Roles & permissions', icon: KeyRoundIcon },
  { path: '/admin/audit', label: 'Audit log', icon: ListChecksIcon },
  { path: '/admin/settings', label: 'System settings', icon: SettingsIcon },
];

/** Who is logged in, with Profile and Log out. */
function UserMenu() {
  const { me, logout } = useAuth();
  const { isMobile, setOpenMobile } = useSidebar();
  if (!me) return null;
  const initials = me.user.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent" aria-label={`Account: ${me.user.name}`}>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold" aria-hidden>
                {initials}
              </span>
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate text-sm font-medium">{me.user.name}</span>
                <span className="truncate text-xs text-muted-foreground">{me.roleLabel}</span>
              </span>
              <ChevronsUpDownIcon className="ml-auto size-4" aria-hidden />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" align="start" side={isMobile ? 'bottom' : 'right'} sideOffset={4}>
            <DropdownMenuLabel className="font-normal">
              <div className="truncate text-sm font-medium">{me.user.name}</div>
              <div className="truncate text-xs text-muted-foreground">{me.user.email}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/profile" onClick={() => setOpenMobile(false)}>
                <UserIcon aria-hidden />
                Profile
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void logout()}>
              <LogOutIcon aria-hidden />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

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
  const { can, isAdmin } = useAuth();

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
                {can('servers.manage') && <NavItem to="/servers/new" icon={PlusIcon} label="Connect server" />}
                <NavItem to="/profile" icon={UserIcon} label="Profile" />
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {isAdmin && (
          <SidebarGroup>
            <SidebarGroupLabel>Administration</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {adminSections.map((s) => (
                  <NavItem key={s.path} to={s.path} end={s.path === '/admin'} icon={s.icon} label={s.label} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter>
        <UserMenu />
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
  const admin = adminSections.find((s) => (s.path === '/admin' ? pathname === '/admin' : pathname.startsWith(s.path)));
  if (pathname.startsWith('/admin')) {
    crumbs.push({ label: 'Administration', to: pathname === '/admin' ? undefined : '/admin' });
    if (admin && admin.path !== '/admin') crumbs.push({ label: admin.label, to: /^\/admin\/users\/./.test(pathname) ? admin.path : undefined });
    if (/^\/admin\/users\/./.test(pathname)) crumbs.push({ label: 'User' });
  } else if (pathname === '/profile') crumbs.push({ label: 'Profile' });
  else if (!id) crumbs.push(pathname === '/servers/new' ? { label: 'Servers', to: '/' } : { label: 'Servers' });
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
