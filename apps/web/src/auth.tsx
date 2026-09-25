import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { api, ApiError, type MeInfo, type Permission } from './api';

interface Auth {
  me: MeInfo | null;
  loading: boolean;
  can: (p: Permission) => boolean;
  isAdmin: boolean;
  /** After login/signup: store the answer of /auth/me. */
  setMe: (me: MeInfo | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<Auth | null>(null);

async function fetchMe(): Promise<MeInfo | null> {
  try {
    return await api.get<MeInfo>('/auth/me');
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

/**
 * Who is logged in, and what they may do. The API is the security boundary; this only decides
 * what to show (hidden buttons, the Admin section) and sends logged-out visitors to /login.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: fetchMe, staleTime: 60_000 });
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    // Any API call answered 401: the session ended. Forget everything cached for that user.
    const onLost = () => {
      if (qc.getQueryData(['me']) === null) return;
      qc.clear();
      qc.setQueryData(['me'], null);
      if (!['/login', '/signup'].includes(location.pathname)) navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}&expired=1`, { replace: true });
    };
    window.addEventListener('vnm:unauthenticated', onLost);
    return () => window.removeEventListener('vnm:unauthenticated', onLost);
  }, [qc, navigate, location]);

  const value: Auth = {
    me: me.data ?? null,
    loading: me.isLoading,
    can: (p) => !!me.data?.permissions.includes(p),
    isAdmin: !!me.data?.permissions.includes('users.manage'),
    setMe: (m) => {
      qc.clear();
      qc.setQueryData(['me'], m);
    },
    logout: async () => {
      await api.post('/auth/logout').catch(() => {});
      qc.clear();
      qc.setQueryData(['me'], null);
      navigate('/login', { replace: true });
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const a = useContext(AuthContext);
  if (!a) throw new Error('useAuth outside AuthProvider');
  return a;
}

/** Logged-in pages: visitors go to /login and come back afterwards. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <p className="p-8 text-sm text-muted-foreground">Loading…</p>;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

/** Admin pages. The API refuses non-admins anyway; this shows a clear message instead of errors. */
export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(permission)) {
    return (
      <div className="rounded-lg border bg-card p-6 text-sm">
        <h1 className="text-lg font-semibold">Not available</h1>
        <p className="mt-1 text-muted-foreground">This page is for administrators. Ask an admin if you need access.</p>
      </div>
    );
  }
  return <>{children}</>;
}
