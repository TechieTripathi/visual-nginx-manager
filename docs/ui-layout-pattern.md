# Multi-entity admin layout: sidebar, switcher, context bar, "Applies to"

A layout for admin apps where the user manages **several independent entities** (servers, workspaces, projects, accounts, clusters). Each entity has sections, and each section contains **child items** that can be changed or deleted (websites, repos, databases).

The layout answers four questions on every screen:

| Question | Answered by |
|---|---|
| Where am I? | Entity switcher (sidebar top) + sticky context bar breadcrumbs + entity header |
| What can I do here? | The current entity's sections in the sidebar; page header actions |
| What is the primary action? | One filled (primary) button in the page header, on the right |
| What am I about to change? | "Applies to" block and "Apply to *X*" button in every change dialog |

This document is extracted from Visual Nginx Manager (VNM, `apps/web`). Code blocks are copied from the working app and keep its names (`server`, `website`, `snapshot`).

**Rename table for porting:**

| VNM | Your app |
|---|---|
| server (`/servers/:id`) | the entity (`/workspaces/:id`) |
| website (`/servers/:id/websites/:wid`) | a child item |
| sections: Overview, Websites, Certificates, Logs, Config files, History, Connection | your entity's sections |
| snapshot (`['snapshot', id]`) | the entity's detail data |
| `ServerAvatar`, `ServerSwitcher`, `useServer` | `EntityAvatar`, `EntitySwitcher`, `useEntity` |
| "Discovered N ago" + Refresh | your data freshness + reload |

---

## 1. Layout map

```
┌──────────────────────┬──────────────────────────────────────────────────────────┐
│ [VNM] Nginx Manager  │ [☰] │ [LD] lab-debian 203.0.113.10 › Websites › api.lab.test │ ← context bar
│ ┌──────────────────┐ │─────┴─────────────────────────────────────────────────────│   sticky top-0, h-14
│ │[LD] lab-debian  ⇅│ │                                                           │
│ │     203.0.113.10 │ │  ┌─────────────────────────────────────────────────────┐  │
│ └──────────────────┘ │  │ [LD] lab-debian          Discovered 3 min ago [↻ Refresh]│ ← entity header
│ This server          │  │      root@203.0.113.10:22 [Nginx running] [Can apply]   │   (every entity page)
│ ▣ Overview           │  └─────────────────────────────────────────────────────┘  │
│ ◍ Websites        6  │  (environment / error notices)                            │
│ ◈ Certificates       │  ─────────────────────────────────────────────────────── │
│ ≣ Logs               │  🌐 api.lab.test        [🔒 Enable HTTPS] [Disable] Delete│ ← sticky detail header
│ ▤ Config files   12  │  ─────────────────────────────────────────────────────── │   (item pages, top-14)
│ ↺ History            │  badges · source file · help text                         │
│ ⏚ Connection         │  ┌ Panel ───────────────────────────────────────────┐    │
│                      │  │ Title                                   text link│    │
│                      │  ├──────────────────────────────────────────────────┤    │
│                      │  │ content                                          │    │
│ Every change is      │  └──────────────────────────────────────────────────┘    │
│ previewed…  (footer) │                                                           │
└──────────────────────┴──────────────────────────────────────────────────────────┘
 ↑ Sidebar 16rem, collapses to 3rem icons (Ctrl/⌘+B); a Sheet drawer (18rem) below 768px
```

Section-list pages (e.g. Websites) put a `PageHeader` (h2 + description + primary action) where the sticky detail header is shown above.

---

## 2. Principles

1. **The sidebar holds entities, not child items.** At the top, a switcher picks the current entity. Below it, only that entity's sections. Child items (websites) never appear in the sidebar. A long list of similar-looking items in permanent navigation invites clicking the wrong one, and they don't scale.
2. **Switching entity never carries you into a detail page.** You keep the section (Websites → Websites), but a website id or file path from one server must not open a look-alike on another.
3. **"Where am I" is always visible.** The context bar is sticky on every width. The item name stays on screen while you scroll a detail page.
4. **Every change names its target.** Change dialogs start with "Applies to: *server (host) › item*". The apply button says "Apply to *item*". Destructive changes also require typing the name.
5. **One primary action per page.** It's filled (`default` variant) and sits on the right of the page header. Secondary actions are `outline`, and destructive ones are `ghost-destructive` (quiet red text), set apart.
6. **Colour never carries status alone.** Badges and alerts always have text. The avatar colour only helps, and the name always sits next to it.
7. **Navigation vs. action:** links that only navigate ("View websites", "Connection details") are text links (`text-primary hover:underline`), not buttons.

---

## 3. Stack and setup

| Piece | Version used |
|---|---|
| React / React DOM | 19 |
| React Router | 7 (`react-router`, `BrowserRouter`, nested routes, `useOutletContext`) |
| TanStack Query | 5 |
| Tailwind CSS | v4 via `@tailwindcss/vite` |
| shadcn/ui | style `new-york`, base colour `slate`, CSS variables |
| Radix | `radix-ui` (single package) |
| Icons | `lucide-react` |
| Animation | `tw-animate-css` (dev) |
| Fonts | `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` (bundled, work offline) |
| Class helpers | `clsx`, `tailwind-merge`, `class-variance-authority` |

```sh
npm i radix-ui class-variance-authority clsx tailwind-merge lucide-react \
      @fontsource-variable/inter @fontsource-variable/jetbrains-mono @tanstack/react-query react-router
npm i -D tw-animate-css tailwindcss @tailwindcss/vite
```

**Path alias `@/` → `src/`**

`tsconfig.json` (`compilerOptions`):
```json
"baseUrl": ".",
"paths": { "@/*": ["./src/*"] }
```

`vite.config.ts`:
```ts
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
```

**`components.json`** (written by hand, so `shadcn init` doesn't overwrite `index.css`):
```json
{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "new-york",
  "rsc": false,
  "tsx": true,
  "tailwind": { "config": "", "css": "src/index.css", "baseColor": "slate", "cssVariables": true, "prefix": "" },
  "iconLibrary": "lucide",
  "aliases": { "components": "@/components", "utils": "@/lib/utils", "ui": "@/components/ui", "lib": "@/lib", "hooks": "@/hooks" }
}
```

**`src/lib/utils.ts`:**
```ts
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
```

**Components:**
```sh
npx shadcn@latest add -y button badge card dialog dropdown-menu input textarea select radio-group checkbox \
  sidebar sheet separator tooltip alert breadcrumb skeleton
```

> **CLI gotchas seen in practice:** with a hand-written `components.json`, the CLI generated `import { cn } from "cn"` in every component and installed an unrelated npm package called `cn`. Fix:
> `grep -rl 'from "cn"' src/components/ui src/hooks | xargs sed -i 's#from "cn"#from "@/lib/utils"#'` then `npm uninstall cn`. The CLI also adds `sidebar` CSS variables to `index.css`; replace them with the tokens below.
>
> **Name clash:** shadcn owns `src/components/ui/`. Keep app-level wrappers in a separate file (`src/components/app.tsx`), not `ui.tsx`.

---

## 4. Design tokens (`src/index.css`)

Slate neutrals, emerald for primary actions and the current location. Light theme only. The `.dark` variant hook is in place for later.

```css
@import 'tailwindcss';
@import 'tw-animate-css';

@custom-variant dark (&:is(.dark *));

/* Slate neutrals, emerald for primary actions and the current location. */
:root {
  --radius: 0.5rem;
  --background: oklch(0.984 0.003 247.858); /* slate-50 */
  --foreground: oklch(0.208 0.042 265.755); /* slate-900 */
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.208 0.042 265.755);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.208 0.042 265.755);
  --primary: oklch(0.508 0.118 165.612); /* emerald-700 */
  --primary-foreground: oklch(1 0 0);
  --secondary: oklch(0.968 0.007 247.896); /* slate-100 */
  --secondary-foreground: oklch(0.208 0.042 265.755);
  --muted: oklch(0.968 0.007 247.896);
  --muted-foreground: oklch(0.446 0.043 257.281); /* slate-600: AA on white and slate-50 */
  --accent: oklch(0.968 0.007 247.896);
  --accent-foreground: oklch(0.208 0.042 265.755);
  --destructive: oklch(0.505 0.213 27.518); /* red-700 */
  --border: oklch(0.929 0.013 255.508); /* slate-200 */
  --input: oklch(0.869 0.022 252.894); /* slate-300 */
  --ring: oklch(0.596 0.145 163.225); /* emerald-600 */

  --sidebar: oklch(1 0 0);
  --sidebar-foreground: oklch(0.372 0.044 257.287); /* slate-700 */
  --sidebar-primary: oklch(0.508 0.118 165.612);
  --sidebar-primary-foreground: oklch(1 0 0);
  --sidebar-accent: oklch(0.979 0.021 166.113); /* emerald-50: hover + active item */
  --sidebar-accent-foreground: oklch(0.378 0.077 168.94); /* emerald-900 */
  --sidebar-border: oklch(0.929 0.013 255.508);
  --sidebar-ring: oklch(0.596 0.145 163.225);
}

@theme inline {
  --font-sans: 'Inter Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --font-mono: 'JetBrains Mono Variable', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;

  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);

  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-sidebar: var(--sidebar);
  --color-sidebar-foreground: var(--sidebar-foreground);
  --color-sidebar-primary: var(--sidebar-primary);
  --color-sidebar-primary-foreground: var(--sidebar-primary-foreground);
  --color-sidebar-accent: var(--sidebar-accent);
  --color-sidebar-accent-foreground: var(--sidebar-accent-foreground);
  --color-sidebar-border: var(--sidebar-border);
  --color-sidebar-ring: var(--sidebar-ring);
}

@layer base {
  * {
    @apply border-border outline-ring/50;
  }
  body {
    @apply bg-background text-foreground antialiased;
    /* Inter: tailed l and serifed I, so hostnames like "il1.example" read unambiguously. */
    font-feature-settings: 'cv05', 'cv08';
  }
  code,
  pre,
  .font-mono {
    font-feature-settings: normal;
  }
}
```

Fonts are imported once at the top of `main.tsx`:
```ts
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
```

**Usage rules**
- Prefer tokens (`bg-card`, `bg-background`, `text-muted-foreground`, `border`, `text-primary`, `bg-muted/50`) over raw palette classes (`slate-*`).
- Raw colours are used only for **status**: `emerald` (ok), `amber` (warning), `red` (error), `sky` (info). They live in the Badge and Alert variants.
- Mono (`font-mono`, usually `text-xs`) is for machine values only: hosts, paths, ports, config, fingerprints.
- Numbers in counts and tables use `tabular-nums`.
- Type scale: page h1 `text-2xl`, section h2 `text-xl`, entity header h1 `text-lg`, card titles `text-sm font-semibold`, body `text-sm`, hints `text-xs text-muted-foreground`. Headings use `font-semibold tracking-tight`.
- No ALL-CAPS labels. Small labels are sentence case `text-xs text-muted-foreground`.

---

## 5. Provider tree and routes (`src/main.tsx`)

```tsx
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './components/AppShell';
import { TooltipProvider } from './components/ui/tooltip';
import './index.css';
// …page imports

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

/** Old file links (/servers/:id/file?path=…) keep working. */
function LegacyFile() {
  const { search } = useLocation();
  return <Navigate to={`../files/view${search}`} relative="path" replace />;
}

function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<ServersPage />} />
        <Route path="/servers/new" element={<AddServerPage />} />
        <Route path="/servers/:id" element={<ServerLayout />}>
          <Route index element={<ServerPage />} />
          <Route path="websites" element={<WebsitesPage />} />
          <Route path="websites/:wid" element={<WebsitePage />} />
          <Route path="certificates" element={<CertificatesPage />} />
          <Route path="logs" element={<LogsPage />} />
          <Route path="files" element={<ConfigFilesPage />} />
          <Route path="files/view" element={<FilePage />} />
          <Route path="file" element={<LegacyFile />} />
          <Route path="history" element={<HistoryPage />} />
          <Route path="connection" element={<ConnectionPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <TooltipProvider delayDuration={300}>
          <App />
        </TooltipProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
```

Rules:
- The entity is a **layout route** (`/servers/:id` → `ServerLayout` with an `<Outlet>`). Sections are child routes, and the index child is Overview.
- Sections are **real URLs**, not `?tab=` params, so they can be linked and the sidebar active state comes from the URL. If you migrate from tabs, redirect old `?tab=x` links in the index page (`<Navigate to={`/servers/${id}/${tab}`} replace />`).
- `/servers/new` must not be read as an entity id (see `useCurrentServerId`).
- The catch-all goes to `/`.

---

## 6. App shell (`src/components/AppShell.tsx`)

The structure: `SidebarProvider` › skip link + `AppSidebar` + `SidebarInset` › `ContextBar` + `<main>`.

```tsx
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
```

**Dimensions and behaviour (shadcn `sidebar.tsx` constants + `hooks/use-mobile.ts`):**

| Constant | Value |
|---|---|
| `SIDEBAR_WIDTH` | `16rem` (desktop, expanded) |
| `SIDEBAR_WIDTH_ICON` | `3rem` (desktop, collapsed to icons) |
| `SIDEBAR_WIDTH_MOBILE` | `18rem` (Sheet drawer) |
| `MOBILE_BREAKPOINT` | `768` px (below it: drawer; at or above: docked sidebar) |
| `SIDEBAR_KEYBOARD_SHORTCUT` | `b` with Ctrl or ⌘ |
| `SIDEBAR_COOKIE_NAME` / max-age | `sidebar_state`, 7 days |

Main content: centred, `max-w-6xl` (72rem), gutters `px-4` → `sm:px-6` → `lg:px-8`, `py-6`. **The sticky detail header (§13) uses negative margins equal to these gutters**, so if you change them, change both.

### Remember the collapsed state across reloads

shadcn's `SidebarProvider` **writes** the `sidebar_state` cookie but only reads `defaultOpen`. Outside Next.js nothing reads the cookie back, so the sidebar re-expands on every reload. (VNM currently has this bug.) Fix:

```tsx
const sidebarDefaultOpen = () => !document.cookie.split('; ').includes('sidebar_state=false');

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider defaultOpen={sidebarDefaultOpen()}>
      {/* … */}
    </SidebarProvider>
  );
}
```

---

## 7. Sidebar (`AppSidebar`)

```tsx
import { useQuery } from '@tanstack/react-query';
import { FileTextIcon, GlobeIcon, HistoryIcon, LayoutDashboardIcon, PlugIcon, PlusIcon, ScrollTextIcon, ServerIcon, ShieldCheckIcon, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useMatch, useSearchParams } from 'react-router';
import { api, type ServerInfo, type SnapshotInfo } from '@/api';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail,
  SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar';
import { ServerAvatar } from './app';
import { ServerSwitcher } from './ServerSwitcher';

/** One source of truth for the entity's sections: sidebar items, breadcrumbs and the switcher all read it. */
export const sections: { path: string; label: string; icon: LucideIcon }[] = [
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
```

**Details that matter**
- **Brand link** (top): the product badge (`bg-primary`, mono, `text-xs`) plus the name. When collapsed, only the badge stays (`group-data-[collapsible=icon]:hidden` on the name, `justify-center` on the link). It goes to `/`, and its `aria-label` says where.
- **Sections only for the current entity.** The group label is "This server". With no entity selected (on `/` or `/servers/new`), the sidebar shows "All servers" and "Connect server" instead.
- **Count badges** (`SidebarMenuBadge`, `tabular-nums`) show only where a count helps (Websites, Config files). They come from the cached entity query, so no extra request is made.
- **No nested interactive elements:** `SidebarMenuButton asChild` makes the `NavLink` itself the menu button. Don't wrap a button in a link.
- **Active state:** `useMatch({ path: to, end })`. `end` is true only for the index (Overview). Otherwise Overview would light up on every sub-page. Non-index items stay active on their detail pages (`/websites/:wid` keeps "Websites" active). `NavLink` also sets `aria-current="page"`.
- **Active and hover styling** come from the `--sidebar-accent*` tokens: emerald-50 background, emerald-900 text, `font-medium` when active.
- **Tooltips** (`tooltip={label}`) appear **only when collapsed on desktop**. The shadcn component hides them otherwise.
- **Mobile:** every link calls `setOpenMobile(false)` so the drawer closes after navigating.
- **Footer:** one line of product reassurance, hidden when collapsed.
- **`SidebarRail`:** the thin edge strip that toggles the sidebar on click.

---

## 8. Entity switcher (`src/components/ServerSwitcher.tsx`)

```tsx
import { useQuery } from '@tanstack/react-query';
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, ServerIcon } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api, type ServerInfo } from '@/api';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { ServerAvatar } from './app';
import { sections } from './AppShell';

/**
 * The page on another server that matches this one: same section, never a detail page
 * (that website or file may not exist there, or may be a different one with a similar name).
 */
function sameSection(pathname: string) {
  const top = pathname.match(/^\/servers\/[^/]+(\/[^/]+)/)?.[1];
  return top && sections.some((s) => s.path === top) ? top : '';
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
```

**Trigger**
- `SidebarMenuButton size="lg"` (h-12) with a border and `bg-card`, so it reads as a control rather than a nav item. It turns `bg-sidebar-accent` while open.
- Content: avatar (`size-8`), then the name (`font-semibold`, truncated) over the host (`font-mono text-xs`, truncated), then `ChevronsUpDown`.
- With no entity: a muted server icon tile, "Choose a server" and "*N* connected".
- When collapsed, only the avatar shows (`size="lg"` becomes `p-0!` in icon mode), and the tooltip reads "Server: *name*".

**Menu**
- Width matches the trigger (`w-(--radix-dropdown-menu-trigger-width)`), with `min-w-64`.
- It opens to the **right** on desktop, which works even when collapsed, and **below** on mobile.
- Order: the "Switch server" label, then one row per entity (small avatar `size-6 text-[10px]`, name, mono host, an amber "setup not finished" hint when relevant, and a check on the current one), a separator, then **All servers** and **Connect server** as links.

**Switching rule (`sameSection`)**
- From `/servers/A/websites/web_123` → `/servers/B/websites` (section kept, detail page dropped).
- From `/servers/A/files/view?path=…` → `/servers/B/files`.
- From Overview, or any unknown path → `/servers/B`.
- Selecting the current entity goes to its Overview.
- Derive the allowed sections from the same `sections` array the sidebar uses. VNM's version hard-codes `(websites|files|history|connection)` and so **drops Certificates and Logs**. That's a bug the list-derived version above avoids.

---

## 9. The toggle (sidebar trigger)

- **Placement:** first element of the context bar, then a vertical `Separator` (`mr-1 data-[orientation=vertical]:h-5`), then the breadcrumbs.
- **Component:** `<SidebarTrigger aria-label="Toggle navigation (Ctrl+B)" />`, the shadcn ghost icon button with `PanelLeftIcon`.
- **Desktop (≥ 768px):** it toggles between expanded (16rem) and icon-only (3rem). In icon mode, labels, the footer, the group label and the brand name hide, and items show tooltips.
- **Mobile (< 768px):** it opens the sidebar as a left `Sheet` drawer (18rem) with an overlay. Escape or an overlay click closes it, and so does any navigation (`setOpenMobile(false)`).
- **Keyboard:** Ctrl+B or ⌘+B anywhere.
- **Persistence:** see §6 (read `sidebar_state` into `defaultOpen`).
- There is no separate mobile top bar. The same context bar is used at every width.

---

## 10. Context bar and breadcrumbs (`ContextBar`)

```tsx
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
```

**Bar styling:** `sticky top-0 z-20 h-14` (3.5rem; detail headers stick at `top-14` below it), `border-b`, translucent `bg-background/95` → `/80` with `backdrop-blur` where supported, padding `px-3 sm:px-4`.

**Crumb rules (every route type):**

| Route | Trail | Links |
|---|---|---|
| `/` | Servers | none (current page) |
| `/servers/new` | Servers › Connect server | "Servers" |
| `/servers/:id` | [avatar] **lab-debian** 203.0.113.10 › Overview | the entity |
| `/servers/:id/websites` | [avatar] **lab-debian** 203.0.113.10 › Websites | the entity |
| `/servers/:id/websites/:wid` | [avatar] **lab-debian** 203.0.113.10 › Websites › **api.lab.test** | entity, section |
| `/servers/:id/files/view?path=/etc/nginx/nginx.conf` | … › Config files › **nginx.conf** | entity, section |

- Every crumb except the last is a link. The last is `BreadcrumbPage` (`aria-current="page"`).
- **The entity crumb always links** to its Overview, and always shows the avatar (`size-6 text-[10px]`) and name (`font-medium text-foreground`). The **host** (`font-mono text-xs`) shows only from `md` up.
- **The detail crumb** gets its name from **already-cached data** (`['snapshot', id]`), so no extra request. It falls back to a generic label ("Website") while loading. File names come from the `?path=` param (last segment).
- **The section** is found from the shared `sections` array: `startsWith` for sections, exact match for the index.
- **Overflow:** `flex-nowrap` on the list, `min-w-0` + `truncate` on items, and the entity name truncates first. On a 390px phone "LD lab-debian › Websites › api.lab.test" still fits.
- Pages below this bar **don't repeat breadcrumbs**. Page headers carry only the title.

---

## 11. Entity avatar (`ServerAvatar` in `src/components/app.tsx`)

```tsx
const avatarColours = ['bg-emerald-700', 'bg-sky-700', 'bg-violet-700', 'bg-amber-700', 'bg-rose-700', 'bg-teal-700', 'bg-indigo-700', 'bg-fuchsia-700'];

/**
 * A server's initials on a colour derived from its id, so each server looks different at a glance.
 * Colour only helps; the name is always shown next to it.
 */
export function ServerAvatar({ id, name, className }: { id: string; name: string; className?: string }) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const initials = (name.match(/[a-z0-9]+/gi) ?? [name]).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
  return (
    <span aria-hidden className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white', avatarColours[h % avatarColours.length], className)}>
      {initials}
    </span>
  );
}
```

- **Colour** comes from the **id**, not the name, so renaming keeps the colour. The hash is 31-multiplier, unsigned 32-bit, modulo 8 colours. All colours are `-700` shades, so white text passes contrast.
- **Initials:** the first letter of the first two alphanumeric words ("lab-debian" → "LD", "staging box" → "SB", "web01" → "W").
- **Sizes:** `size-6 text-[10px]` (breadcrumb, switcher menu), `size-8 text-xs` (default: switcher trigger, "Applies to"), `size-10 text-sm` (entity header).
- Always `aria-hidden`, with the name always rendered next to it.
- Shape `rounded-md` (square-ish, not a circle), to read as a machine or workspace rather than a person.

---

## 12. Entity layout and header (`src/pages/ServerLayout.tsx`)

The layout route loads the entity and its data once, owns the "refresh" mutation, renders the entity header, and passes everything to sub-pages through outlet context.

```tsx
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { Outlet, useOutletContext, useParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, type ServerInfo, type SnapshotInfo, type TestResult } from '../api';
import { EnvironmentBanner } from '../components/EnvironmentBanner';
import { WorkTargetProvider } from '../components/WorkTarget';
import { ErrorText, privilegeLabel, ServerAvatar } from '../components/app';

export interface ServerContext {
  id: string;
  server: ServerInfo;
  /** undefined while loading, null when discovery has never run. */
  snap: SnapshotInfo | null | undefined;
  canWrite: boolean;
  discover: () => void;
  discovering: boolean;
  /** Pass to ConnectionPanel: discovers once the connection works, or again once it gains write access. */
  onConnectionReady: (r: TestResult) => void;
}

export const useServer = () => useOutletContext<ServerContext>();

function ago(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** Every page of one server: the server's identity and freshness on top, the page below. */
export function ServerLayout() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const server = useQuery({ queryKey: ['server', id], queryFn: () => api.get<ServerInfo>(`/servers/${id}`) });
  const snapshot = useQuery({ queryKey: ['snapshot', id], queryFn: () => api.get<SnapshotInfo | null>(`/servers/${id}/snapshot`) });
  const discover = useMutation({
    mutationFn: () => api.post(`/servers/${id}/discover`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['snapshot', id] }),
  });

  if (server.error) return <ErrorText error={server.error} />;
  if (!server.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const s = server.data;
  const snap = snapshot.data;

  const ctx: ServerContext = {
    id,
    server: s,
    snap,
    canWrite: !!snap?.canWrite,
    discover: () => discover.mutate(),
    discovering: discover.isPending,
    onConnectionReady: (r) => {
      if (!r.privilege || discover.isPending || snapshot.isLoading) return;
      if (!snap || (r.privilege.canWrite && !snap.canWrite)) discover.mutate();
    },
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border bg-card px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <ServerAvatar id={s.id} name={s.name} className="size-10 text-sm" />
          <div className="min-w-0">
            <h1 className="truncate text-lg leading-tight font-semibold">{s.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 font-mono text-xs text-muted-foreground">
                {s.username}@{s.host}:{s.port}
              </span>
              {snap?.nginx.installed && <Badge variant={snap.nginx.running ? 'success' : 'danger'}>{snap.nginx.running ? 'Nginx running' : 'Nginx stopped'}</Badge>}
              {snap && <Badge variant={snap.canWrite ? 'info' : 'muted'}>{snap.canWrite ? `Can apply changes (${privilegeLabel[snap.privilege]})` : 'View only'}</Badge>}
              {!s.hostKey && <Badge variant="warning">Setup not finished</Badge>}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {snap && (
            <span className="text-xs text-muted-foreground" title={new Date(snap.finishedAt).toLocaleString()}>
              Discovered {ago(snap.finishedAt)}
            </span>
          )}
          {s.hostKey && (
            <Button
              onClick={() => discover.mutate()}
              busy={discover.isPending}
              variant={snap || snapshot.isLoading ? 'outline' : 'default'}
              size="sm"
              title="Read the configuration from the server again"
            >
              {!discover.isPending && <RefreshCwIcon aria-hidden />}
              {snap || snapshot.isLoading ? 'Refresh' : 'Discover configuration'}
            </Button>
          )}
        </div>
      </header>
      <ErrorText error={discover.error} />
      <EnvironmentBanner env={snap?.environment} />
      <WorkTargetProvider value={{ server: { id: s.id, name: s.name, host: s.host } }}>
        <Outlet context={ctx} />
      </WorkTargetProvider>
    </div>
  );
}
```

**Entity header anatomy**
- A card (`rounded-lg border bg-card px-4 py-3`), wrapping on narrow screens (`flex-wrap`, `gap-x-6 gap-y-3`).
- **Left:** avatar `size-10`, then the **h1** entity name (`text-lg leading-tight font-semibold`, truncated), then a line with the connection string (`font-mono text-xs`) and **status badges with text**: running/stopped, can-apply/view-only, setup not finished.
- **Right:** freshness ("Discovered 3 min ago", `text-xs text-muted-foreground`, with the exact time in the `title` tooltip) and the refresh button (`size="sm"`, `RefreshCwIcon`). The button is `outline` normally, and **primary** ("Discover configuration") when there's no data yet, because then it *is* the next step. It's **hidden** while setup isn't finished, so it doesn't compete with the setup step. The icon is replaced by the spinner while busy.
- **Below the header,** in this order: the refresh error (`ErrorText`), then **environment notices** (e.g. the `EnvironmentBanner`: "Nginx is managed by *X*: VNM is read-only here", with can/cannot lists and a "Why VNM thinks so" toggle), then the page.
- **Outlet context contract:** every sub-page calls `useServer()` to get `{ id, server, snap, canWrite, discover, discovering, onConnectionReady }`. Sub-pages never refetch the entity themselves, and TanStack Query shares the same cache keys with the sidebar and context bar.
- A sub-page that needs data that isn't loaded yet renders a shared placeholder: "Nothing discovered yet" with a primary "Discover configuration" CTA, or a loading line while `snap === undefined`.

---

## 13. Page patterns

### Page / section header (`PageHeader`)
```tsx
/** Title row of a page or section: what this is on the left, what you can do on the right. */
export function PageHeader({ title, description, actions, level = 1, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; level?: 1 | 2; className?: string }) {
  const H = level === 1 ? 'h1' : 'h2';
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-x-4 gap-y-3', className)}>
      <div className="min-w-0">
        <H className={cn('font-semibold tracking-tight', level === 1 ? 'text-2xl' : 'text-xl')}>{title}</H>
        {description && <div className="mt-1 text-sm text-muted-foreground">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
```
- Top-level pages (`/`, `/servers/new`) use `level={1}`. Pages inside an entity use `level={2}`, because the entity header owns the h1.
- `description` is one line of summary, e.g. "6 total · 0 with HTTPS · 1 disabled".
- `actions`: **one primary button** (e.g. `+ Add website`), on the right, aligned to the bottom of the title.

### List page (e.g. Websites)
- `PageHeader` with the primary action.
- A `Panel` with a **filter input** at the top of the card (only when the list has more than 5 items; search icon inside the input; `aria-label="Filter websites"`), then a table in its own `-mx-4 overflow-x-auto px-4` wrapper.
- Rows: the item name is the link (`font-medium text-primary hover:underline`), with secondary info in `text-xs text-muted-foreground` below it. Status is shown with badges.
- No row-level destructive actions. Those live on the detail page, next to the item's name.
- Empty list: `EmptyState` with the same primary action as its CTA.
- Filter with no results: "No website matches “x”." centred inside the card.

### Sticky detail header (item pages)
```tsx
{/* Stays visible while scrolling, so the actions are never separated from the website they act on. */}
<div className="sticky top-14 z-10 -mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-background/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
  <div className="flex min-w-0 items-center gap-2.5">
    <GlobeIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
    <h2 className="truncate text-xl font-semibold tracking-tight">
      <span className="sr-only">Website </span>
      {w.name}
    </h2>
  </div>
  <div className="flex flex-wrap items-center gap-2">
    {canHttps && <Button onClick={…}><LockIcon aria-hidden />Enable HTTPS</Button>}          {/* primary */}
    {w.enabled ? <ActionButton label="Disable" … /> : <ActionButton label="Enable" variant="default" … />}
    <ActionButton label="Delete" variant="ghost-destructive" … />                               {/* set apart, quiet */}
  </div>
</div>
```
- `top-14` = the context bar's height, and `z-10` sits below the bar's `z-20`.
- Negative margins `-mx-4 sm:-mx-6 lg:-mx-8`, matched with padding, make the header span the full main width. They **must equal the main gutters**.
- Below it: badges, the source, a one-line explanation of the actions ("Disable keeps the file; Delete removes it. Both are backed up and can be undone from History."), then the content panels.
- Row actions inside tables use `size="sm"`.

### Panel (titled card)
```tsx
/** A titled card: heading and header actions on top, content below. */
export function Panel({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn('gap-0 py-0', className)}>
      {(title || actions) && (
        <header className="flex min-h-12 items-center justify-between gap-3 border-b px-4 py-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-4">{children}</div>
    </Card>
  );
}
```
- `min-h-12` keeps headers the same height whether or not they have actions, so cards in a grid line up.
- Header "actions" that only navigate are text links:
  ```tsx
  <Link to={to} className="text-sm font-medium text-primary hover:underline">View websites</Link>
  ```

### Empty state
```tsx
/** Shown where a list or page has nothing yet: say why, and offer the next step. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed bg-card px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-4 flex justify-center gap-2">{action}</div>}
    </div>
  );
}
```

### Overview (dashboard) page order
1. **Attention first:** a single warning `Notice` titled "*N* things need attention", listing issues, each with a link to its source.
2. **A 3-card grid** (`grid gap-4 lg:grid-cols-3`) of Panels: the service card with its controls (Reload `outline`, Restart `ghost`, Stop `destructive`, plus a one-line explanation), a summary card with counts (`dl`, `text-lg font-semibold tabular-nums`) and a "View websites" link, and an access card with a "Connection details" link.
3. **Facts:** a full-width Panel with a `dl` in `sm:grid-cols-2 lg:grid-cols-4`.
4. While setup isn't finished, the setup/connection checklist replaces the dashboard at the top.

### Destructive entity-level action
Put it in its own "danger zone" section at the bottom of a settings-type page (VNM: Connection → "Remove server from VNM"), never next to everyday buttons:
```tsx
<section className="rounded-lg border border-red-200 bg-card p-4">
  <div className="flex flex-wrap items-center justify-between gap-3">
    <div>
      <h3 className="text-sm font-semibold text-foreground">Remove server from VNM</h3>
      <p className="mt-0.5 text-sm text-muted-foreground">Deletes its credentials, host key and history from VNM. Nothing on the server itself changes.</p>
    </div>
    <Button variant="destructive" onClick={() => setDeleting(true)}>Remove server</Button>
  </div>
</section>
```
The confirmation modal asks you to type the name: "Type **lab-debian** to confirm", with the confirm button disabled until it matches.

---

## 14. Safety pattern: "Applies to"

**Context (`src/components/WorkTarget.tsx`):**
```tsx
import { createContext, useContext, type ReactNode } from 'react';
import { ServerAvatar } from './app';

/** What a change on the current page would touch: always a server, sometimes one website. */
export interface WorkTarget {
  server: { id: string; name: string; host: string };
  website?: { name: string };
}

const Ctx = createContext<WorkTarget | null>(null);

export function WorkTargetProvider({ value, children }: { value: WorkTarget; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useWorkTarget = () => useContext(Ctx);

/** "Applies to" block at the top of every change dialog, so nobody applies a change to the wrong place. */
export function TargetSummary() {
  const t = useWorkTarget();
  if (!t) return null;
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/60 px-3 py-2.5">
      <ServerAvatar id={t.server.id} name={t.server.name} />
      <div className="min-w-0 text-sm">
        <div className="text-xs text-muted-foreground">Applies to</div>
        <div className="flex flex-wrap items-baseline gap-x-1.5 font-medium">
          <span className="break-all">{t.server.name}</span>
          <span className="font-mono text-xs font-normal text-muted-foreground">{t.server.host}</span>
          {t.website && (
            <>
              <span aria-hidden className="text-muted-foreground">
                ›
              </span>
              <span className="sr-only">website</span>
              <span className="break-all">{t.website.name}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
```

**Who provides what**
- The **entity layout** wraps `<Outlet>` with the entity (`ServerLayout`, above).
- **Detail pages** wrap their whole tree again, adding the child: `<WorkTargetProvider value={{ server: {…}, website: { name: w.name } }}>`.
- **List pages** that open a change for one row wrap just that modal: `CertificatesPage` wraps its "replace certificate" dialog with `website: { name: replacing.name }`.
- React context passes through Radix portals, so dialogs see it.

**Where it shows**
- At the top of **every form step** (add item, change target, enable HTTPS) and at the top of the **preview/apply step** (`ChangeFlow`).
- The apply button names the target:
  ```tsx
  {change.kind === 'service' ? change.summary : `Apply to ${target?.website?.name ?? target?.server.name ?? 'server'}`}
  ```
  Service actions use their summary, e.g. "Reload Nginx on lab-debian".
- **Typed confirmation** for destructive changes: when the change carries `confirmText` (the domain for delete, the server name for stop/restart), show "Type **x** to confirm" + an input. The apply button is `destructive` and disabled until the text matches (the server checks it again).
- **Every mutation goes through one component** (`ActionButton` → `Modal` → `ChangeFlow`: plan → preview → apply → progress → result). Pages never call mutating endpoints directly, so every action gets the same target block, preview and confirmation.

**Form step layout** (e.g. add item):
- **Order:** TargetSummary → main identity field (Domain + live DNS check under it) → a `fieldset` "Your app" (short one-line labels Protocol | Host | Port in `grid grid-cols-[6rem_minmax(0,1fr)_6rem] items-end gap-2`) → one hint line → a **live result line** → error → Cancel (`outline`) + primary "Preview change", right-aligned.
- **Live result line** (`rounded-md border bg-muted/50 px-3 py-2 font-mono text-xs`, `aria-live="polite"`): "Visitors to shop.example.com → http://127.0.0.1:3000". When editing, it shows the old value struck through: "Target ~~http://127.0.0.1:3000~~ → http://127.0.0.1:4001".
- Choice groups with explanations are selectable cards: `rounded-md border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-sidebar-accent` around a `RadioGroupItem`.

---

## 15. Primitives reference

### Button (`components/ui/button.tsx`, shadcn + two additions)
Added: the `busy` prop and the `ghost-destructive` variant.
```tsx
// in variants.variant:
"ghost-destructive": "text-destructive hover:bg-destructive/10",

// Button props + body:
function Button({ className, variant = "default", size = "default", asChild = false, busy = false, disabled, children, ...props }:
  React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Shows a spinner and disables the button while an action runs. */
    busy?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...props}
    >
      {asChild ? children : (<>{busy && <Loader2Icon className="animate-spin" aria-hidden />}{children}</>)}
    </Comp>
  )
}
```
| Variant | Use |
|---|---|
| `default` | the one primary action |
| `outline` | secondary actions, Cancel, Refresh |
| `ghost` | tertiary (Restart, "Show diff", row "Remove") |
| `destructive` | confirming a destructive action; Stop |
| `ghost-destructive` | the entry point to a destructive action next to others (Delete) |
| `link` | rarely; prefer a plain text `Link` |

Sizes: `default` h-9 (page actions), `sm` h-8 (entity header, table rows), `xs`, `icon*`. A navigating button is `<Button asChild><Link to="…">…</Link></Button>`.

### Badge tones (`components/ui/badge.tsx`)
```ts
// Status tones. Always pair with text: status is never colour alone.
success: "border-emerald-600/25 bg-emerald-50 text-emerald-800",
warning: "border-amber-600/30 bg-amber-50 text-amber-900",
danger: "border-red-600/25 bg-red-50 text-red-800",
info: "border-sky-600/25 bg-sky-50 text-sky-800",
muted: "border-slate-500/20 bg-slate-100 text-slate-700",
```
The base class is changed from `rounded-full … px-2` to `rounded-md … px-1.5` (tags, not pills), and the function default is `muted`.

### Alert tones + `Notice` wrapper
```ts
// components/ui/alert.tsx variants:
destructive: "border-red-600/25 bg-red-50 text-red-900 *:data-[slot=alert-description]:text-red-900/90",
warning: "border-amber-600/30 bg-amber-50 text-amber-950 *:data-[slot=alert-description]:text-amber-950/90",
success: "border-emerald-600/25 bg-emerald-50 text-emerald-900 *:data-[slot=alert-description]:text-emerald-900/90",
info: "border-sky-600/25 bg-sky-50 text-sky-900 *:data-[slot=alert-description]:text-sky-900/90",
// AlertTitle: remove line-clamp-1 (titles can be long), use font-semibold
```
```tsx
const noticeIcon = { danger: CircleAlertIcon, warning: TriangleAlertIcon, success: CircleCheckIcon, info: InfoIcon } as const;

export function Notice({ tone = 'danger', title, children, className }: { tone?: 'danger' | 'warning' | 'success' | 'info'; title?: ReactNode; children?: ReactNode; className?: string }) {
  const I = noticeIcon[tone];
  return (
    <Alert variant={tone === 'danger' ? 'destructive' : tone} role={tone === 'danger' ? 'alert' : 'status'} className={className}>
      <I aria-hidden />
      {title && <AlertTitle>{title}</AlertTitle>}
      {children && <AlertDescription className="text-inherit">{children}</AlertDescription>}
    </Alert>
  );
}
```
Only errors use `role="alert"`, and everything else is `role="status"`, so screen readers aren't interrupted by info messages.

`ErrorText` = a `Notice tone="danger"` with the error message, plus a `<details>` "Show technical details" list when the API error body has `details`.

### Modal (always-open dialog wrapper)
```tsx
/** Always-open dialog; the parent mounts it to open and unmounts it (via onClose) to close. */
export function Modal({ title, description, onClose, children, wide }: { title: string; description?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  // The parent unmounts the dialog to close it, so Radix can't restore focus itself: return it to the opener.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => opener?.focus?.(), [opener]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn('max-h-[calc(100dvh-2rem)] overflow-y-auto', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
```
- Usage: `{open && <Modal title="Disable api.lab.test" onClose={() => setOpen(false)}>…</Modal>}`.
- **The opener is captured during the first render.** Capturing it in an effect is too late: `autoFocus` inside the dialog has already moved focus.
- The title names the item ("Disable *api.lab.test*", "Change proxy target — *api.lab.test* /").
- `text-left` overrides shadcn's centred mobile header. `pr-6` keeps the title clear of the close ✕.
- `max-h` + `overflow-y-auto` let long forms scroll inside the dialog on phones.
- Escape, overlay click and ✕ all close it (Radix).

### Field
```tsx
/** Label, control and hint. The label wraps the control, so clicking it focuses the control. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm leading-none font-medium">{label}</span>
      <div>{children}</div>
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}
```
Keep labels to one line when fields sit side by side, and use `items-end` on the grid so controls line up even when a label wraps. Group related fields in a `fieldset` with a `legend`.

---

## 16. Responsive and accessibility checklist

- [ ] **< 768px:** sidebar is a Sheet drawer opened from the context bar trigger. It closes on navigation and on Escape.
- [ ] **≥ 768px:** docked sidebar that collapses to icons (Ctrl/⌘+B, trigger, or rail). Tooltips show in icon mode. The state persists (§6).
- [ ] **No horizontal page scroll at 390px.** Tables scroll inside their own `overflow-x-auto` container, and long names use `truncate` or `break-all`.
- [ ] Context bar and detail header stay visible while scrolling (`sticky top-0` / `top-14`).
- [ ] Skip link "Skip to content" → `#main`, visible on focus.
- [ ] `aria-current="page"` on the active nav item (NavLink) and the last breadcrumb (BreadcrumbPage).
- [ ] One `h1` per page: the entity header on entity pages, the `PageHeader` on top-level pages.
- [ ] Dialogs: focus goes inside on open and returns to the opener on close. Escape closes them.
- [ ] Every icon is `aria-hidden` or has an `aria-label`. Icon-only buttons have labels.
- [ ] Status is always text plus colour. The avatar is `aria-hidden` with the name next to it.
- [ ] `--muted-foreground` is slate-600, which meets WCAG AA on white and slate-50. Don't lighten it to slate-500 for body text.
- [ ] Focus rings: shadcn's `focus-visible:ring-[3px] ring-ring/50` (emerald). Custom clickable cards get the same (`focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none`).
- [ ] `motion-reduce` is respected by the shadcn/tw-animate defaults. Don't add decorative motion.

---

## 17. Porting checklist

1. Set up the stack, alias, `components.json`, `utils.ts` and components (§3). Fix the `from "cn"` imports.
2. Paste the tokens (§4) and change `--primary`, `--ring` and `--sidebar-*` to your brand colour. Keep status colours semantic.
3. Build the provider tree and a layout route for your entity (§5).
4. Copy `AppShell` (§6–7, §10), `ServerSwitcher` (§8), `ServerAvatar` and the helpers in `app.tsx` (§11, §13, §15), `WorkTarget` (§14), and the entity layout (§12). Rename using the table at the top.
5. Define your **`sections` array once** and use it for the sidebar, the breadcrumbs and `sameSection`.
6. Replace the query keys (`['servers']`, `['server', id]`, `['snapshot', id]`) with yours. Keep the sidebar, context bar and layout on the **same keys** so they share the cache.
7. Change the detail-crumb lookup (website name / file path) to your child routes.
8. Apply the §6 cookie fix so the collapsed state persists.
9. Route every mutation through one preview/confirm component that renders `TargetSummary` and names the target on its apply button.
10. **Verify in a browser** at 1440px and 390px: run Vite, mock `/api/**` with Playwright route interception, then visit every route. Check that there are no console errors and `document.documentElement.scrollWidth <= viewport width`. Also check:
    - the switcher lands on the same section and never a detail page
    - breadcrumbs match the table in §10
    - the drawer closes on navigation
    - Ctrl+B collapses the sidebar
    - dialogs show "Applies to" and focus returns to the opener after Escape.
