import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './components/AppShell';
import { TooltipProvider } from './components/ui/tooltip';
import './index.css';
import { AddServerPage } from './pages/AddServerPage';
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
