import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Code2,
  Play,
} from 'lucide-react';
import { MediaItem } from '../types/vagaplay';
import { AdSlot } from '../components/AdSlot';
import { MediaPoster } from '../components/MediaPoster';
import { RequestPrefill } from '../components/RequestModal';

export type CatalogTypeFilter = 'all' | 'movie' | 'series' | 'anime';

interface CatalogPageProps {
  onWatch: (item: MediaItem) => void;
  onOpenRequest: (prefill: RequestPrefill) => void;
  onOpenEmbedDocs?: () => void;
  typeFilter?: CatalogTypeFilter;
  onTypeFilterChange?: (filter: CatalogTypeFilter) => void;
  onAdminSecretCode?: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  movie: 'Filme',
  series: 'Série',
  anime: 'Anime',
};

function buildCatalogSignature(list: MediaItem[]): string {
  return list
    .map(
      (i) =>
        `${i.id}:${i.title}:${i.sourcesCount || 0}:${i.episodesCount || 0}:${i.posterUrl}:${i.backdropUrl}`
    )
    .join('|');
}

export const CatalogPage: React.FC<CatalogPageProps> = ({
  onWatch,
  onOpenRequest,
  onOpenEmbedDocs,
  typeFilter: controlledFilter,
  onTypeFilterChange,
  onAdminSecretCode,
}) => {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [localFilter, setLocalFilter] = useState<CatalogTypeFilter>('all');
  const PAGE_SIZE = 20; // 5 colunas x 4 linhas
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);


  const handleLoadMore = () => {
    // Os dados já estão no navegador; revelar o próximo bloco não é um carregamento fingido.
    setVisibleLimit((current) => {
      let next = current + PAGE_SIZE;
      const restantes = items.length - next;
      if (restantes > 0 && restantes < 3) next = items.length;
      return next;
    });
  };
  const signatureRef = useRef<string>('');

  const typeFilter = controlledFilter !== undefined ? controlledFilter : localFilter;

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [appliedSearch, typeFilter]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.toUpperCase() === 'ADMV') {
      setSearchInput('');
      setAppliedSearch('');
      onAdminSecretCode?.();
      return;
    }
    const timer = window.setTimeout(() => {
      if (trimmed.length > 0) {
        setAppliedSearch(trimmed);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [onAdminSecretCode, searchInput]);

  // Pesquisa lançada a partir da barra do topo
  useEffect(() => {
    const onSearch = (e: Event) => {
      const q = (e as CustomEvent<string>).detail || '';
      setAppliedSearch(q);
      setSearchInput('');
    };
    window.addEventListener('vp-search', onSearch);
    return () => window.removeEventListener('vp-search', onSearch);
  }, []);

  // Clear typed text from the search box automatically once search results appear
  useEffect(() => {
    if (!appliedSearch || loading || !searchInput.trim()) return;
    const clearTimer = window.setTimeout(() => {
      setSearchInput('');
    }, 1200);
    return () => window.clearTimeout(clearTimer);
  }, [appliedSearch, loading, searchInput]);

  const handleSearchInputChange = (val: string) => {
    if (val.trim().toUpperCase() === 'ADMV') {
      setSearchInput('');
      setAppliedSearch('');
      onAdminSecretCode?.();
      return;
    }
    setSearchInput(val);
  };

  const setTypeFilter = (val: CatalogTypeFilter) => {
    setAppliedSearch('');
    setSearchInput('');
    if (onTypeFilterChange) onTypeFilterChange(val);
    else setLocalFilter(val);
  };

  const fetchCatalog = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams();
        if (appliedSearch.trim()) params.set('q', appliedSearch.trim());
        if (typeFilter !== 'all') params.set('type', typeFilter);

        const resp = await fetch(`/api/catalog?${params.toString()}`);
        if (!resp.ok) return;
        const data = await resp.json();
        const nextItems: MediaItem[] = Array.isArray(data.items) ? data.items : [];
        const nextSig = buildCatalogSignature(nextItems);
        if (!silent || nextSig !== signatureRef.current) {
          signatureRef.current = nextSig;
          setItems(nextItems);
        }
      } catch {
        // Ignore transient network errors during background polling
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [appliedSearch, typeFilter]
  );

  useEffect(() => {
    fetchCatalog(false);
  }, [fetchCatalog]);

  // Auto-update user catalog periodically when content/sources change
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      fetchCatalog(true);
    }, 60000);

    const onVisibilityOrFocus = () => {
      if (!document.hidden) {
        fetchCatalog(true);
      }
    };

    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, [fetchCatalog]);

  const totalEpisodes = useMemo(
    () => items.reduce((acc, item) => acc + (item.episodesCount || 0), 0),
    [items]
  );
  const totalSources = useMemo(
    () => items.reduce((acc, item) => acc + (item.sourcesCount || 0), 0),
    [items]
  );

  const isDefaultBrowse = !appliedSearch.trim() && typeFilter === 'all';

  const catalogHeading =
    typeFilter === 'movie'
      ? 'Catálogo de filmes'
      : typeFilter === 'series'
        ? 'Catálogo de séries'
        : typeFilter === 'anime'
          ? 'Catálogo de animes'
          : 'Catálogo completo';

  const scrollToCatalog = () => {
    const el = document.getElementById('catalogo-grid');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="space-y-8 sm:space-y-12 pb-12 sm:pb-16 min-w-0">
      {/* EmbedMovies-Inspired Animated Hero */}
      {isDefaultBrowse && (
        <section className="relative overflow-hidden rounded-3xl border border-white/[0.06] bg-[#0B0E15] px-4 py-10 sm:px-8 sm:py-14 lg:py-16">
          <div className="pointer-events-none absolute inset-0 bg-grid-pattern bg-grid-mask" />
          <div className="pointer-events-none absolute -top-28 left-1/2 h-72 w-[min(90vw,640px)] -translate-x-1/2 rounded-full bg-blue-600/15 blur-3xl" />

          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 mx-auto max-w-3xl text-center space-y-5 sm:space-y-6"
          >
            <h1 className="font-display text-[clamp(1.85rem,4.8vw,3.5rem)] font-bold tracking-tight text-white leading-[1.1] [text-wrap:balance]">
              O catálogo cinema com{' '}
              <span className="bg-gradient-to-r from-blue-400 via-blue-500 to-indigo-400 bg-clip-text text-transparent">
                o seu cinema em qualquer lugar
              </span>
            </h1>

            <p className="mx-auto max-w-xl text-sm sm:text-base text-slate-400 leading-relaxed">
              Filmes, séries e animes com episódios organizados, reprodução direta no leitor
              VagaPlay e incorporação simples via API Embed.
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={scrollToCatalog}
                className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-blue-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/25 hover:bg-blue-500 active:scale-[0.98] transition-all"
              >
                Explorar catálogo
                <ArrowRight className="h-4 w-4" />
              </button>
              {onOpenEmbedDocs && (
                <button
                  type="button"
                  onClick={onOpenEmbedDocs}
                  className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#111520] px-6 py-3 text-sm font-medium text-slate-200 hover:border-white/25 hover:text-white active:scale-[0.98] transition-all"
                >
                  <Code2 className="h-4 w-4 text-blue-400" />
                  Ver documentação
                </button>
              )}
            </div>

            {/* Real Dynamic Totals Divider Row */}
            <div className="mx-auto mt-8 grid max-w-xl grid-cols-3 gap-3 border-t border-white/[0.08] pt-6 sm:pt-8">
              <div>
                <p className="font-display text-xl sm:text-3xl font-bold text-white tabular-nums">
                  {items.filter((i) => i.mediaType === 'movie').length}
                </p>
                <p className="mt-0.5 text-[11px] sm:text-xs text-slate-400">
                  Filmes disponíveis
                </p>
              </div>
              <div>
                <p className="font-display text-xl sm:text-3xl font-bold text-white tabular-nums">
                  {items.filter((i) => i.mediaType === 'series').length}
                </p>
                <p className="mt-0.5 text-[11px] sm:text-xs text-slate-400">
                  Séries disponíveis
                </p>
              </div>
              <div>
                <p className="font-display text-xl sm:text-3xl font-bold text-white tabular-nums">
                  {items.filter((i) => i.mediaType === 'anime').length}
                </p>
                <p className="mt-0.5 text-[11px] sm:text-xs text-slate-400">
                  Animes disponíveis
                </p>
              </div>
            </div>

          </motion.div>
        </section>
      )}

      {/* Global Advertisement Slot */}
      <AdSlot placement="global" />

      {/* Screenshot 2 Inspired Catalog Header + Segmented Tabs + Search */}
      <section id="catalogo-grid" className="scroll-mt-20 space-y-5 sm:space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 sm:gap-6">
          <div className="space-y-1.5 min-w-0">
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
              {catalogHeading}
            </h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Filmes, séries e animes. O que procura, num só lugar.
            </p>
          </div>

          {appliedSearch && (
            <button
              type="button"
              onClick={() => { setAppliedSearch(''); setSearchInput(''); }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/20 transition-colors"
            >
              Limpar pesquisa: {appliedSearch}
            </button>
          )}        </div>

        {/* Catalog Grid or Empty / Request State (NO imaginary covers or cards) */}
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="aspect-[2/3] rounded-2xl border border-white/[0.06] bg-[#111520] animate-pulse"
              />
            ))}
          </div>
        ) : items.length > 0 ? (
          <div className="space-y-8">
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-5">
              {items.slice(0, visibleLimit).map((item, idx) => (
                <motion.button
                  key={item.id}
                  type="button"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.16,
                    delay: Math.min(idx * 0.015, 0.12),
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  whileHover={{ y: -4 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => {
                    setAppliedSearch('');
                    setSearchInput('');
                    onWatch(item);
                  }}
                  className="vp-card-anim group text-left focus-visible:outline-none min-w-0"
                >
                  <div className="relative aspect-[2/3] w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111520] shadow-lg shadow-black/30 group-hover:border-blue-500/50 transition-colors">
                    <MediaPoster
                      src={item.posterUrl || item.backdropUrl}
                      alt={item.title}
                      title={item.title}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                    />

                    <span className="absolute top-2.5 left-2.5 z-10 rounded-md bg-blue-600/95 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white shadow">
                      {TYPE_LABELS[item.mediaType] || item.mediaType}
                    </span>

                    {item.releaseYear && (
                      <span className="absolute top-2.5 right-2.5 z-10 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-slate-200 backdrop-blur-xs">
                        {item.releaseYear}
                      </span>
                    )}

                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200 bg-black/25">
                      <div className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-600 text-white shadow-xl">
                        <Play className="h-5 w-5 fill-current ml-0.5" />
                      </div>
                    </div>

                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent p-3 sm:p-3.5 pt-10">
                      <p className="font-display text-xs sm:text-sm font-semibold text-white line-clamp-2 leading-snug">
                        {item.title}
                      </p>
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-300 tabular-nums">
                        <span>{TYPE_LABELS[item.mediaType] || item.mediaType}</span>
                        {item.mediaType !== 'movie' && (item.episodesCount || 0) > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.episodesCount} ep</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </motion.button>
              ))}
            </div>

            {visibleLimit < items.length && (
              <div className="pt-4 pb-2 text-center">
                <button
                  type="button"
                  onClick={handleLoadMore}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-red-500/40 bg-red-600/20 px-8 py-3 text-sm font-semibold text-red-300 hover:bg-red-600 hover:text-white transition-all shadow-lg shadow-red-600/20 active:scale-[0.98]"
                >
                  Ver mais ({items.length - visibleLimit} restantes)
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-6 sm:p-12 text-center max-w-2xl mx-auto">
            <h3 className="font-display text-lg sm:text-xl font-semibold text-white">
              {appliedSearch.trim()
                ? `“${appliedSearch.trim()}” ainda não existe ou não possui fonte ativa no VagaPlay.`
                : 'Nenhum conteúdo com fonte ativa disponível ainda.'}
            </h3>
            <p className="text-xs sm:text-sm text-slate-400 mt-3 leading-relaxed">
              {appliedSearch.trim()
                ? 'Este título ainda não foi adicionado com fonte ativa no site. Envie uma solicitação abaixo para que a administração analise e disponibilize.'
                : 'Nenhum título disponível ainda. A página atualiza-se automaticamente assim que houver novidades.'}
            </p>

            <p className="mt-6 text-xs text-slate-500">
              Para pedir um título, utiliza o botão «Solicitar» dentro do player.
            </p>
          </div>
        )}
      </section>
    </div>
  );
};
