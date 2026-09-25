import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AuthProvider, RequireAuth, RequirePermission } from './auth';
import { AppShell } from './components/AppShell';
import { TooltipProvider } from './components/ui/tooltip';
import './index.css';
import { AddServerPage } from './pages/AddServerPage';
import { AdminDashboardPage, AdminServersPage, AuditPage, RolesPage, SettingsPage, UserPage, UsersPage } from './pages/admin/AdminPages';
import { LoginPage, SignupPage } from './pages/AuthPages';
import { ProfilePage } from './pages/ProfilePage';
import { CertificatesPage } from './pages/CertificatesPage';
import { ConfigFilesPage } from './pages/ConfigFilesPage';
import { ConnectionPage } from './pages/ConnectionPage';
import { FilePage } from './pages/FilePage';
import { HistoryPage } from './pages/HistoryPage';
import { LogsPage } from './pages/LogsPage';
import { ServerLayout } from './pages/ServerLayout';
import { ServerPage } from './pages/ServerPage';
import { ServersPage } from './pages/ServersPage';
import { WebsitePage } from './pages/WebsitePage';
import { WebsitesPage } from './pages/WebsitesPage';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

/** Old file links (/servers/:id/file?path=…) keep working. */
function LegacyFile() {
  const { search } = useLocation();
  return <Navigate to={`../files/view${search}`} relative="path" replace />;
}

const admin = (p: Parameters<typeof RequirePermission>[0]['permission'], el: ReactNode) => <RequirePermission permission={p}>{el}</RequirePermission>;

function App() {
  return (
    <Routes>
      {/* Public */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      {/* Everything else needs a login; the API enforces the same rules. */}
      <Route
        path="*"
        element={
          <RequireAuth>
            <AppShell>
              <Routes>
                <Route path="/" element={<ServersPage />} />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/servers/new" element={admin('servers.manage', <AddServerPage />)} />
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
                <Route path="/admin" element={admin('users.manage', <AdminDashboardPage />)} />
                <Route path="/admin/users" element={admin('users.manage', <UsersPage />)} />
                <Route path="/admin/users/:uid" element={admin('users.manage', <UserPage />)} />
                <Route path="/admin/servers" element={admin('servers.manage', <AdminServersPage />)} />
                <Route path="/admin/roles" element={admin('users.manage', <RolesPage />)} />
                <Route path="/admin/audit" element={admin('audit.view', <AuditPage />)} />
                <Route path="/admin/settings" element={admin('audit.view', <SettingsPage />)} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </AppShell>
          </RequireAuth>
        }
      />
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <TooltipProvider delayDuration={300}>
            <App />
          </TooltipProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
