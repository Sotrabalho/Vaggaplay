import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  Code2,
  Film,
  LayoutGrid,
  Loader2,
  Search,
  Shield,
  Sparkles,
  Tv,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { RequestModal, RequestPrefill } from './components/RequestModal';
import type { AdminTab } from './pages/AdminDashboard';
import { CatalogPage, CatalogTypeFilter } from './pages/CatalogPage';
import { MediaItem } from './types/vagaplay';

const AdminDashboard = lazy(() =>
  import('./pages/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const EmbedDocsPage = lazy(() =>
  import('./pages/EmbedDocsPage').then((m) => ({ default: m.EmbedDocsPage }))
);
const EmbedViewPage = lazy(() =>
  import('./pages/EmbedViewPage').then((m) => ({ default: m.EmbedViewPage }))
);
const WatchPage = lazy(() =>
  import('./pages/WatchPage').then((m) => ({ default: m.WatchPage }))
);

const RouteFallback = () => (
  <div className="flex min-h-[45vh] items-center justify-center">
    <Loader2 className="h-7 w-7 animate-spin text-blue-500" />
  </div>
);

type AppRoute =
  | { view: 'catalog' }
  | {
      view: 'watch';
      slug: string;
      sourceId?: number | null;
      episodeId?: number | null;
    }
  | { view: 'embed'; path: string }
  | { view: 'embed-docs' }
  | { view: 'admin'; tab?: AdminTab };

function parseLocation(pathname: string, search = ''): AppRoute {
  if (
    pathname.startsWith('/embed') ||
    pathname.startsWith('/filme') ||
    pathname.startsWith('/serie') ||
    pathname.startsWith('/movie') ||
    pathname.startsWith('/series')
  ) {
    return { view: 'embed', path: pathname };
  }
  if (pathname.startsWith('/admin')) {
    const params = new URLSearchParams(search);
    const tab = params.get('tab') as AdminTab | null;
    return { view: 'admin', tab: tab || undefined };
  }
  if (pathname.startsWith('/watch/')) {
    const params = new URLSearchParams(search);
    const sId = params.get('sourceId');
    const eId = params.get('episodeId');
    return {
      view: 'watch',
      slug: decodeURIComponent(pathname.replace('/watch/', '')),
      sourceId: sId ? Number(sId) : null,
      episodeId: eId ? Number(eId) : null,
    };
  }
  if (pathname === '/docs/embed') {
    return { view: 'embed-docs' };
  }
  if (pathname === '/admin') {
    return { view: 'admin' };
  }
  return { view: 'catalog' };
}

function VagaPlayShell() {
  const { isAdmin, signOut } = useAuth();
  const [route, setRoute] = useState<AppRoute>(() =>
    parseLocation(window.location.pathname, window.location.search)
  );
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [requestPrefill, setRequestPrefill] = useState<RequestPrefill | null>(null);
  const [catalogFilter, setCatalogFilter] = useState<CatalogTypeFilter>('all');
  const [navigating, setNavigating] = useState(false);
  const [headerSearch, setHeaderSearch] = useState('');
  document.documentElement.classList.add('dark');
  document.documentElement.classList.remove('light');

  // Favicon definido pela administração (com fallback para o incluído no projeto).
  useEffect(() => {
    fetch('/api/branding')
      .then((r) => r.json())
      .then((d) => {
        if (!d.faviconUrl) return;
        let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
        if (!link) {
          link = document.createElement('link');
          link.rel = 'icon';
          document.head.appendChild(link);
        }
        link.href = d.faviconUrl;
      })
      .catch(() => {});
  }, []);

  // Visita REAL e anónima: um identificador aleatório guardado só no navegador.
  useEffect(() => {
    let vid = localStorage.getItem('vp-vid');
    if (!vid) {
      vid = crypto.randomUUID();
      localStorage.setItem('vp-vid', vid);
    }
    fetch('/api/analytics/view', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: vid }),
    }).catch(() => {});
  }, [route.view]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseLocation(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (path: string) => {
    // Indica carregamento, apresenta já a informação (o conteúdo faz fetch próprio com skeleton).
    setNavigating(true);
    const fullCurrent = window.location.pathname + window.location.search;
    if (fullCurrent !== path) {
      window.history.pushState({}, '', path);
    }
    const [p, qs] = path.split('?');
    setRoute(parseLocation(p, qs ? `?${qs}` : ''));
    window.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(() => setNavigating(false), 100);
  };

  if (route.view === 'embed') {
    return (
      <Suspense fallback={<RouteFallback />}>
        <EmbedViewPage rawPath={route.path} />
      </Suspense>
    );
  }

  const handleWatch = (item: MediaItem) => {
    clearSearch();
    navigate(`/watch/${encodeURIComponent(item.slug || String(item.id))}`);
  };

  const handleWatchMediaId = (
    mediaItemId: number,
    sourceId?: number,
    episodeId?: number | null
  ) => {
    const params = new URLSearchParams();
    if (sourceId) params.set('sourceId', String(sourceId));
    if (episodeId) params.set('episodeId', String(episodeId));
    const qs = params.toString();
    navigate(`/watch/${mediaItemId}${qs ? `?${qs}` : ''}`);
  };

  const handleOpenRequest = (prefill?: RequestPrefill) => {
    setRequestPrefill(prefill || null);
    setRequestModalOpen(true);
  };

  const clearSearch = () => {
    setHeaderSearch('');
    window.dispatchEvent(new CustomEvent('vp-search', { detail: '' }));
  };

  const handleBrowseCategory = (filter: CatalogTypeFilter) => {
    clearSearch();
    setCatalogFilter(filter);
    // Se já estamos no catálogo, não precisamos de navegar outra vez (resposta imediata).
    if (route.view !== 'catalog') navigate('/');
  };

  const handleHeaderSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = headerSearch.trim();
    // Atalho secreto para a área administrativa.
    if (q.toUpperCase() === 'ADMV') {
      clearSearch();
      navigate('/admin');
      return;
    }
    window.dispatchEvent(new CustomEvent('vp-search', { detail: q }));
    if (route.view !== 'catalog') navigate('/');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#090B10] text-[#F1F5F9] overflow-x-clip">
      {navigating && (
        <div className="fixed inset-x-0 top-0 z-[60] h-1 bg-blue-500 shadow-lg shadow-blue-500/50 animate-pulse" aria-label="A carregar" />
      )}

      {/* EmbedMovies-Inspired Compact Sticky Top Bar (Mobile Safe <= 56px) */}
      <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-[#090B10]/90 backdrop-blur-md">
        <div className="relative mx-auto flex h-14 sm:h-16 max-w-[1360px] items-center justify-between gap-2 sm:gap-4 px-3 sm:px-6 lg:px-8">
          {/* Left: Hamburger Button (Mobile Only) + Brand Lockup */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                handleBrowseCategory('all');
              }}
              className="flex items-center gap-2 font-display text-base sm:text-xl font-bold tracking-tight text-white whitespace-nowrap"
            >
              <span className="font-display lowercase tracking-tight">
                vaga<span className="text-red-500">play</span>
              </span>
            </a>
          </div>

          {/* Always-visible navigation (centered, never hidden behind search) */}
          <nav className="vp-nav-scroll hidden min-w-0 flex-1 items-center justify-center gap-4 overflow-x-auto text-sm font-medium md:flex lg:gap-6">
            <button
              type="button"
              onClick={() => handleBrowseCategory('all')}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                route.view === 'catalog'
                  ? 'text-white font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="h-4 w-4 text-red-400" />
              Catálogo
            </button>
            <button
              type="button"
              onClick={() => { clearSearch(); navigate('/docs/embed'); }}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                route.view === 'embed-docs'
                  ? 'text-white font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Code2 className="h-4 w-4 text-red-400" />
              Documentação
            </button>
          </nav>

          {/* Pesquisa no topo (o admin já tem a sua própria pesquisa) */}
          {route.view !== 'admin' && (
          <form onSubmit={handleHeaderSearch} className="relative shrink-0 w-36 sm:w-40 md:w-44 lg:w-52">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-red-400" />
            <input
              type="search"
              value={headerSearch}
              onChange={(e) => setHeaderSearch(e.target.value)}
              placeholder="Pesquisar..."
              aria-label="Pesquisar no catálogo"
              className="w-full min-h-[38px] rounded-xl border border-white/10 bg-[#111520] pl-9 pr-3 py-1.5 text-xs sm:text-sm text-white placeholder-slate-500 focus:border-red-500 focus:outline-none"
            />
          </form>
          )}
          {/* Right: Authenticated Admin shortcut (only shown when already signed in as Admin) */}
          {isAdmin && (
            <div className="flex items-center gap-2 shrink-0">
              {route.view !== 'admin' && (
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-blue-500/40 bg-blue-600/20 px-3 py-2 text-xs font-semibold text-blue-300 hover:bg-blue-600 hover:text-white transition-colors"
                >
                  <Shield className="h-3.5 w-3.5" />
                  Admin
                </button>
              )}
              <button
                type="button"
                onClick={signOut}
                className="rounded-xl border border-white/10 bg-[#111520] px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap"
              >
                Sair
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Filtros do catálogo — sempre no topo */}
      <div className="sticky top-14 z-30 border-b border-white/[0.06] bg-[#090B10]/95 backdrop-blur-md max-md:order-last max-md:bottom-0 max-md:top-auto">
        <div className="vp-nav-scroll mx-auto flex max-w-[1360px] flex-wrap items-center justify-center gap-2 overflow-x-auto px-3 py-2 sm:px-6 lg:px-8 md:flex-nowrap md:justify-end">
          {([
            ['all', 'Todos', LayoutGrid],
            ['movie', 'Filmes', Film],
            ['series', 'Séries', Tv],
            ['anime', 'Animes', Sparkles],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => handleBrowseCategory(id)}
              className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                catalogFilter === id
                  ? 'bg-red-600 text-white shadow-lg shadow-red-600/25'
                  : 'border border-white/10 bg-[#111520] text-slate-300 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Viewport */}
      <main className="mx-auto w-full min-w-0 max-w-[1360px] flex-1 px-3 sm:px-6 lg:px-8 pt-4 sm:pt-8">
        <Suspense fallback={<RouteFallback />}>
          {route.view === 'catalog' && (
            <CatalogPage
              onWatch={handleWatch}
              onOpenRequest={handleOpenRequest}
              onOpenEmbedDocs={() => navigate('/docs/embed')}
              typeFilter={catalogFilter}
              onTypeFilterChange={setCatalogFilter}
              onAdminSecretCode={() => navigate('/admin')}
            />
          )}
          {route.view === 'watch' && (
            <WatchPage
              mediaIdOrSlug={route.slug}
              initialSourceId={route.sourceId}
              initialEpisodeId={route.episodeId}
              onBack={() => navigate('/')}
              onOpenEmbedDocs={() => navigate('/docs/embed')}
              onOpenRequest={handleOpenRequest}
            />
          )}
          {route.view === 'embed-docs' && <EmbedDocsPage />}
          {route.view === 'admin' && (
            <AdminDashboard
              initialTab={route.tab}
              onViewSite={(filter) => handleBrowseCategory(filter || 'all')}
              onWatchMedia={handleWatchMediaId}
            />
          )}
        </Suspense>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-white/[0.06] py-5 px-3 sm:px-6 lg:px-8">
        <div className="mx-auto flex max-w-[1360px] flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500">
          <span>VagaPlay — Plataforma Independente de Reprodução Multimédia</span>
          <div className="flex items-center gap-5">
            <a
              href="/docs/embed"
              onClick={(e) => {
                e.preventDefault();
                clearSearch();
                navigate('/docs/embed');
              }}
              className="hover:text-slate-300 transition-colors"
            >
              Documentação API
            </a>
          </div>
        </div>
      </footer>

      <RequestModal
        isOpen={requestModalOpen}
        onClose={() => setRequestModalOpen(false)}
        prefill={requestPrefill}
      />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <VagaPlayShell />
    </AuthProvider>
  );
}
