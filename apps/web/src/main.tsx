import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import './index.css';
import { AddServerPage } from './pages/AddServerPage';
import { FilePage } from './pages/FilePage';
import { ServerPage } from './pages/ServerPage';
import { ServersPage } from './pages/ServersPage';
import { WebsitePage } from './pages/WebsitePage';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

function App() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
          <Link to="/" className="flex items-center gap-2 font-semibold text-slate-900">
            <span className="rounded bg-emerald-700 px-1.5 py-0.5 font-mono text-xs text-white">VNM</span>
            Visual Nginx Manager
          </Link>
          <nav className="text-sm">
            <Link to="/" className="text-slate-600 hover:text-slate-900">
              Servers
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Routes>
          <Route path="/" element={<ServersPage />} />
          <Route path="/servers/new" element={<AddServerPage />} />
          <Route path="/servers/:id" element={<ServerPage />} />
          <Route path="/servers/:id/websites/:wid" element={<WebsitePage />} />
          <Route path="/servers/:id/file" element={<FilePage />} />
        </Routes>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
