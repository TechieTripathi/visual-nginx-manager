import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusIcon, SearchIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { api, type AuditEntry, type ServerInfo, type UserInfo } from '../../api';
import { useAuth } from '../../auth';
import { EmptyState, ErrorText, Field, Modal, Notice, PageHeader, Panel, selectClass } from '../../components/app';

/* ---------- shared ---------- */

interface RoleInfo {
  id: string;
  label: string;
  description: string;
  permissions: string[];
  users: number;
}
interface RolesInfo {
  permissions: { id: string; description: string }[];
  roles: RoleInfo[];
}
type AdminUser = UserInfo & { serverCount: number };
type ServerStatus = 'connected-recently' | 'not-connected-recently' | 'never-connected' | 'disabled';
type AdminServer = ServerInfo & { status: ServerStatus; users: { id: string; name: string; email: string }[] };

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const statusView: Record<ServerStatus, { label: string; variant: 'success' | 'warning' | 'muted' | 'danger' }> = {
  'connected-recently': { label: 'Connected in the last 24 h', variant: 'success' },
  'not-connected-recently': { label: 'Not connected for over 24 h', variant: 'warning' },
  'never-connected': { label: 'Never connected', variant: 'muted' },
  disabled: { label: 'Disabled', variant: 'danger' },
};
const useRoles = () => useQuery({ queryKey: ['admin', 'roles'], queryFn: () => api.get<RolesInfo>('/admin/roles') });
const roleLabel = (roles: RolesInfo | undefined, id: string) => roles?.roles.find((r) => r.id === id)?.label ?? id;

function Table({ head, children, empty }: { head: string[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
      {empty}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function AuditList({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>;
  return (
    <ul className="divide-y text-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-wrap gap-x-3 gap-y-0.5 py-2">
          <span className="w-40 shrink-0 text-xs text-muted-foreground">{when(e.at)}</span>
          <span className="min-w-0 flex-1">
            {e.summary}
            {e.server && <span className="text-muted-foreground"> · {e.server.name}</span>}
          </span>
          <span className="text-xs text-muted-foreground">{e.actor ? e.actor.name : 'system'}</span>
        </li>
      ))}
    </ul>
  );
}

/* ---------- dashboard ---------- */

interface Stats {
  users: { total: number; active: number; disabled: number; byRole: Record<string, number>; signedInNow: number };
  servers: { total: number; connectedRecently: number; notConnectedRecently: number; neverConnected: number; disabled: number };
  recentSignups: UserInfo[];
  recentActivity: AuditEntry[];
}

export function AdminDashboardPage() {
  const stats = useQuery({ queryKey: ['admin', 'stats'], queryFn: () => api.get<Stats>('/admin/stats') });
  const roles = useRoles();
  const s = stats.data;
  return (
    <div className="space-y-6">
      <PageHeader title="Admin" description="Users, servers and what happened recently." />
      <ErrorText error={stats.error} />
      {s && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Users" value={s.users.total} hint={`${s.users.active} active · ${s.users.disabled} deactivated`} />
            <Stat label="Signed in now" value={s.users.signedInNow} hint="Users with a current session" />
            <Stat label="Servers" value={s.servers.total} hint={`${s.servers.connectedRecently} connected in the last 24 h`} />
            <Stat
              label="Servers needing a look"
              value={s.servers.notConnectedRecently + s.servers.neverConnected}
              hint={`${s.servers.neverConnected} never connected · ${s.servers.disabled} disabled`}
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Users by role" actions={<Link to="/admin/users" className="text-xs text-primary hover:underline">Manage users</Link>}>
              <ul className="space-y-1 text-sm">
                {Object.entries(s.users.byRole).map(([r, n]) => (
                  <li key={r} className="flex justify-between">
                    <span>{roleLabel(roles.data, r)}</span>
                    <span className="tabular-nums">{n}</span>
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel title="New in the last 7 days">
              {s.recentSignups.length ? (
                <ul className="space-y-1 text-sm">
                  {s.recentSignups.map((u) => (
                    <li key={u.id} className="flex justify-between gap-2">
                      <Link to={`/admin/users/${u.id}`} className="truncate text-primary hover:underline">
                        {u.name} <span className="text-muted-foreground">{u.email}</span>
                      </Link>
                      <span className="shrink-0 text-xs text-muted-foreground">{when(u.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No new accounts.</p>
              )}
            </Panel>
          </div>
          <Panel title="Recent activity" actions={<Link to="/admin/audit" className="text-xs text-primary hover:underline">Full audit log</Link>}>
            <AuditList entries={s.recentActivity} />
          </Panel>
        </>
      )}
    </div>
  );
}

/* ---------- users ---------- */

export function UsersPage() {
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const roles = useRoles();
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(role ? { role } : {}), ...(status ? { status } : {}) }).toString();
  const users = useQuery({ queryKey: ['admin', 'users', qs], queryFn: () => api.get<AdminUser[]>(`/admin/users${qs ? `?${qs}` : ''}`) });
  const navigate = useNavigate();
  return (
    <div className="space-y-4">
      <PageHeader title="Users" description="People who can log in to VNM. New accounts are Users with no servers until you give them access." />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-60 flex-1">
          <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden />
          <Input className="pl-8" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />
        </div>
        <select className={selectClass} value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
          <option value="">All roles</option>
          {roles.data?.roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="disabled">Deactivated</option>
        </select>
      </div>
      <ErrorText error={users.error} />
      <Table head={['User', 'Role', 'Status', 'Servers', 'Last login']} empty={users.data?.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No users match.</p> : undefined}>
        {users.data?.map((u) => (
          <tr key={u.id} className="cursor-pointer hover:bg-muted/40" onClick={() => navigate(`/admin/users/${u.id}`)}>
            <td className="px-3 py-2">
              <Link to={`/admin/users/${u.id}`} className="font-medium text-foreground hover:underline" onClick={(e) => e.stopPropagation()}>
                {u.name}
              </Link>
              <div className="text-xs text-muted-foreground">{u.email}</div>
            </td>
            <td className="px-3 py-2">
              <Badge variant={u.role === 'admin' ? 'info' : 'muted'}>{roleLabel(roles.data, u.role)}</Badge>
            </td>
            <td className="px-3 py-2">{u.status === 'active' ? <Badge variant="success">Active</Badge> : <Badge variant="danger">Deactivated</Badge>}</td>
            <td className="px-3 py-2 tabular-nums">{u.role === 'admin' ? 'All' : u.serverCount}</td>
            <td className="px-3 py-2 text-xs text-muted-foreground">{when(u.lastLoginAt)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

export function UserPage() {
  const { uid = '' } = useParams();
  const { me } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const user = useQuery({ queryKey: ['admin', 'user', uid], queryFn: () => api.get<UserInfo & { servers: { serverId: string }[]; activeSessions: number }>(`/admin/users/${uid}`) });
  const servers = useQuery({ queryKey: ['admin', 'servers'], queryFn: () => api.get<AdminServer[]>('/admin/servers') });
  const roles = useRoles();
  const [role, setRole] = useState<string | null>(null);
  const [access, setAccess] = useState<Set<string> | null>(null);
  const [confirming, setConfirming] = useState<'deactivate' | 'delete' | null>(null);
  const [typed, setTyped] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin'] });
  const patch = useMutation({ mutationFn: (body: object) => api.patch(`/admin/users/${uid}`, body), onSuccess: () => { setConfirming(null); setRole(null); void refresh(); } });
  const saveAccess = useMutation({ mutationFn: (ids: string[]) => api.put(`/admin/users/${uid}/servers`, { serverIds: ids }), onSuccess: () => { setAccess(null); void refresh(); } });
  const remove = useMutation({ mutationFn: () => api.del(`/admin/users/${uid}`), onSuccess: () => { void refresh(); navigate('/admin/users', { replace: true }); } });

  const u = user.data;
  if (user.error) return <ErrorText error={user.error} />;
  if (!u) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const self = me?.user.id === u.id;
  const assigned = new Set(u.servers.map((s) => s.serverId));
  const chosen = access ?? assigned;
  const accessChanged = access !== null && (access.size !== assigned.size || [...access].some((id) => !assigned.has(id)));
  const currentRole = role ?? u.role;

  return (
    <div className="space-y-6">
      <PageHeader
        title={u.name}
        description={
          <>
            {u.email} · joined {when(u.createdAt)} · last login {when(u.lastLoginAt)} · {u.activeSessions} active session{u.activeSessions === 1 ? '' : 's'}
          </>
        }
        actions={u.status === 'active' ? <Badge variant="success">Active</Badge> : <Badge variant="danger">Deactivated</Badge>}
      />
      {self && <Notice tone="info">This is your own account. Another admin has to change your role or status.</Notice>}

      <Panel title="Role">
        <div className="flex flex-wrap items-end gap-2">
          <select className={selectClass} value={currentRole} onChange={(e) => setRole(e.target.value)} disabled={self} aria-label="Role">
            {roles.data?.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
          <Button variant="outline" disabled={self || currentRole === u.role} busy={patch.isPending} onClick={() => patch.mutate({ role: currentRole })}>
            Save role
          </Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">{roles.data?.roles.find((r) => r.id === currentRole)?.description}</p>
        <ErrorText error={patch.error} />
      </Panel>

      <Panel title="Server access" actions={<Button size="sm" disabled={!accessChanged} busy={saveAccess.isPending} onClick={() => saveAccess.mutate([...chosen])}>Save changes</Button>}>
        {u.role === 'admin' && <Notice tone="info" className="mb-3">Admins can open every server. These assignments apply if the role changes to User.</Notice>}
        {servers.data?.length === 0 && <p className="text-sm text-muted-foreground">No servers yet.</p>}
        <ul className="grid gap-2 sm:grid-cols-2">
          {servers.data?.map((s) => (
            <li key={s.id}>
              <label className="flex items-center gap-2.5 rounded-md border p-2.5 text-sm">
                <Checkbox
                  checked={chosen.has(s.id)}
                  onCheckedChange={(v) => {
                    const next = new Set(chosen);
                    if (v === true) next.add(s.id);
                    else next.delete(s.id);
                    setAccess(next);
                  }}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{s.name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">{s.host}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <ErrorText error={saveAccess.error} />
        <p className="mt-2 text-xs text-muted-foreground">Removing access takes effect immediately, also in open browser tabs.</p>
      </Panel>

      {!self && (
        <Panel title="Account">
          <div className="flex flex-wrap gap-2">
            {u.status === 'active' ? (
              <Button variant="outline" onClick={() => setConfirming('deactivate')}>
                Deactivate…
              </Button>
            ) : (
              <Button variant="outline" busy={patch.isPending} onClick={() => patch.mutate({ status: 'active' })}>
                Activate
              </Button>
            )}
            <Button variant="ghost-destructive" onClick={() => setConfirming('delete')}>
              Delete user…
            </Button>
          </div>
        </Panel>
      )}

      {confirming && (
        <Modal title={confirming === 'delete' ? `Delete ${u.name}` : `Deactivate ${u.name}`} onClose={() => { setConfirming(null); setTyped(''); }}>
          <div className="space-y-4 text-sm">
            <p>
              {confirming === 'delete'
                ? 'The account, its sessions and its server access are removed. Their past changes and audit entries stay, with their name.'
                : 'They are logged out everywhere and cannot log in until you activate the account again.'}
            </p>
            {confirming === 'delete' && (
              <Field label={`Type ${u.email} to confirm`}>
                <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
              </Field>
            )}
            <ErrorText error={confirming === 'delete' ? remove.error : patch.error} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
              {confirming === 'delete' ? (
                <Button variant="destructive" disabled={typed !== u.email} busy={remove.isPending} onClick={() => remove.mutate()}>
                  Delete user
                </Button>
              ) : (
                <Button variant="destructive" busy={patch.isPending} onClick={() => patch.mutate({ status: 'disabled' })}>
                  Deactivate
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------- servers ---------- */

function ManageAccess({ server, onClose }: { server: AdminServer; onClose: () => void }) {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['admin', 'users', ''], queryFn: () => api.get<AdminUser[]>('/admin/users') });
  const [chosen, setChosen] = useState(() => new Set(server.users.map((u) => u.id)));
  const save = useMutation({ mutationFn: () => api.put(`/admin/servers/${server.id}/users`, { userIds: [...chosen] }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose(); } });
  const regular = users.data?.filter((u) => u.role !== 'admin') ?? [];
  const admins = users.data?.filter((u) => u.role === 'admin') ?? [];
  return (
    <Modal title={`Access to ${server.name}`} description="Users can open only the servers ticked here. Admins can open every server." onClose={onClose} wide>
      <div className="space-y-4">
        {regular.length === 0 && users.data && <EmptyState title="No users yet">People who sign up appear here.</EmptyState>}
        <ul className="grid gap-2 sm:grid-cols-2">
          {regular.map((u) => (
            <li key={u.id}>
              <label className="flex items-center gap-2.5 rounded-md border p-2.5 text-sm">
                <Checkbox
                  checked={chosen.has(u.id)}
                  onCheckedChange={(v) => {
                    const next = new Set(chosen);
                    if (v === true) next.add(u.id);
                    else next.delete(u.id);
                    setChosen(next);
                  }}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {u.name} {u.status === 'disabled' && <Badge variant="danger">Deactivated</Badge>}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{u.email}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {admins.length > 0 && <p className="text-xs text-muted-foreground">Admins (always have access): {admins.map((a) => a.name).join(', ')}</p>}
        <ErrorText error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={save.isPending} onClick={() => save.mutate()}>
            Save access
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function AdminServersPage() {
  const qc = useQueryClient();
  const servers = useQuery({ queryKey: ['admin', 'servers'], queryFn: () => api.get<AdminServer[]>('/admin/servers') });
  const [managing, setManaging] = useState<AdminServer | null>(null);
  const [disabling, setDisabling] = useState<AdminServer | null>(null);
  const toggle = useMutation({
    mutationFn: (s: AdminServer) => api.patch(`/admin/servers/${s.id}`, { disabled: !s.disabled }),
    onSuccess: () => {
      setDisabling(null);
      void qc.invalidateQueries({ queryKey: ['admin'] });
      void qc.invalidateQueries({ queryKey: ['servers'] });
    },
  });
  return (
    <div className="space-y-4">
      <PageHeader
        title="Servers"
        description="Every server in VNM, who can open it, and whether it is enabled."
        actions={
          <Button asChild>
            <Link to="/servers/new">
              <PlusIcon aria-hidden />
              Connect server
            </Link>
          </Button>
        }
      />
      <ErrorText error={servers.error} />
      <Table head={['Server', 'Status', 'Users with access', '']} empty={servers.data?.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No servers yet.</p> : undefined}>
        {servers.data?.map((s) => (
          <tr key={s.id}>
            <td className="px-3 py-2">
              <Link to={`/servers/${s.id}`} className="font-medium text-foreground hover:underline">
                {s.name}
              </Link>
              <div className="font-mono text-xs text-muted-foreground">
                {s.username}@{s.host}:{s.port}
              </div>
            </td>
            <td className="px-3 py-2">
              <Badge variant={statusView[s.status].variant}>{statusView[s.status].label}</Badge>
              {s.lastConnectedAt && <div className="mt-0.5 text-xs text-muted-foreground">Last: {when(s.lastConnectedAt)}</div>}
            </td>
            <td className="px-3 py-2 text-sm">{s.users.length ? s.users.map((u) => u.name).join(', ') : <span className="text-muted-foreground">Admins only</span>}</td>
            <td className="px-3 py-2">
              <div className="flex flex-wrap justify-end gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setManaging(s)}>
                  Manage access
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to={`/servers/${s.id}/connection`}>Connection</Link>
                </Button>
                {s.disabled ? (
                  <Button size="sm" variant="outline" busy={toggle.isPending} onClick={() => toggle.mutate(s)}>
                    Enable
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost-destructive" onClick={() => setDisabling(s)}>
                    Disable…
                  </Button>
                )}
              </div>
            </td>
          </tr>
        ))}
      </Table>
      {managing && <ManageAccess server={managing} onClose={() => setManaging(null)} />}
      {disabling && (
        <Modal title={`Disable ${disabling.name}`} onClose={() => setDisabling(null)}>
          <div className="space-y-4 text-sm">
            <p>Nobody (admins included) can connect to it or change it until you enable it again. Its SSH connection is closed. Nothing on the server itself changes.</p>
            <ErrorText error={toggle.error} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDisabling(null)}>
                Cancel
              </Button>
              <Button variant="destructive" busy={toggle.isPending} onClick={() => toggle.mutate(disabling)}>
                Disable server
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------- roles, audit, settings ---------- */

export function RolesPage() {
  const roles = useRoles();
  const r = roles.data;
  return (
    <div className="space-y-4">
      <PageHeader title="Roles & permissions" description="What each role may do. Where they may do it is set per user under Server access." />
      <ErrorText error={roles.error} />
      {r && (
        <Table head={['Permission', ...r.roles.map((x) => `${x.label} (${x.users})`)]}>
          {r.permissions.map((p) => (
            <tr key={p.id}>
              <td className="px-3 py-2">
                <div>{p.description}</div>
                <div className="font-mono text-xs text-muted-foreground">{p.id}</div>
              </td>
              {r.roles.map((role) => (
                <td key={role.id} className="px-3 py-2 text-center">
                  {role.permissions.includes(p.id) ? <span aria-label="allowed">✓</span> : <span className="text-muted-foreground" aria-label="not allowed">—</span>}
                </td>
              ))}
            </tr>
          ))}
        </Table>
      )}
      <p className="text-xs text-muted-foreground">Risk decides which change permission is needed to apply: low, medium or high (shared or global configuration, stopping Nginx).</p>
    </div>
  );
}

const ACTIONS = [
  ['', 'All actions'],
  ['change.', 'Configuration changes'],
  ['server.', 'Servers and access'],
  ['user.', 'Users and roles'],
  ['auth.', 'Logins and logouts'],
] as const;

export function AuditPage() {
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [pages, setPages] = useState<AuditEntry[][]>([]);
  const qs = new URLSearchParams({ ...(action ? { action } : {}), ...(actor.includes('@') ? { actor } : {}) }).toString();
  const first = useQuery({ queryKey: ['admin', 'audit', qs], queryFn: () => api.get<{ entries: AuditEntry[]; more: boolean }>(`/admin/audit${qs ? `?${qs}` : ''}`) });
  const all = [...(first.data?.entries ?? []), ...pages.flat()];
  const more = useMutation({
    mutationFn: () => api.get<{ entries: AuditEntry[]; more: boolean }>(`/admin/audit?${new URLSearchParams({ ...(action ? { action } : {}), ...(actor.includes('@') ? { actor } : {}), before: all.at(-1)!.at })}`),
    onSuccess: (r) => setPages((p) => [...p, r.entries]),
  });
  const hasMore = pages.length ? more.data?.more : first.data?.more;
  return (
    <div className="space-y-4">
      <PageHeader title="Audit log" description="Who did what, on which server, and when. Newest first." />
      <div className="flex flex-wrap gap-2">
        <select className={selectClass} value={action} onChange={(e) => { setAction(e.target.value); setPages([]); }} aria-label="Action">
          {ACTIONS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <Input className="max-w-xs" placeholder="Filter by user email" value={actor} onChange={(e) => { setActor(e.target.value); setPages([]); }} aria-label="User email" />
      </div>
      <ErrorText error={first.error} />
      <Table head={['Time', 'User', 'What', 'Server']} empty={first.data && all.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nothing recorded.</p> : undefined}>
        {all.map((e) => (
          <tr key={e.id}>
            <td className="px-3 py-2 text-xs whitespace-nowrap text-muted-foreground">{when(e.at)}</td>
            <td className="px-3 py-2 text-xs">{e.actor ? <span title={e.actor.email}>{e.actor.name}</span> : 'system'}</td>
            <td className="px-3 py-2">
              {e.summary}
              <div className="font-mono text-xs text-muted-foreground">{e.action}</div>
            </td>
            <td className="px-3 py-2 text-xs">{e.server ? <Link to={`/servers/${e.server.id}/history`} className="text-primary hover:underline">{e.server.name}</Link> : '—'}</td>
          </tr>
        ))}
      </Table>
      {hasMore && (
        <Button variant="outline" busy={more.isPending} onClick={() => more.mutate()}>
          Load older entries
        </Button>
      )}
    </div>
  );
}

export function SettingsPage() {
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<{ name: string; value: string; env: string }[]>('/admin/settings') });
  return (
    <div className="space-y-4">
      <PageHeader title="System settings" description="The settings VNM is running with. Change them with the environment variables shown (in .env or .env.prod), then restart VNM." />
      <ErrorText error={settings.error} />
      <Table head={['Setting', 'Value', 'Environment variable']}>
        {settings.data?.map((s) => (
          <tr key={s.name}>
            <td className="px-3 py-2">{s.name}</td>
            <td className="px-3 py-2 font-mono text-xs">{s.value}</td>
            <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{s.env || '—'}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
