import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Calendar,
  CheckCircle2,
  Film,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

interface TmdbUpdate {
  tmdbId: number;
  title: string;
  mediaType: 'movie' | 'series' | 'anime';
  releaseYear: number | null;
  synopsis: string;
  posterUrl: string;
  backdropUrl: string;
  alreadyInLibrary: boolean;
  hasSources?: boolean;
  libraryId: number | null;
}

const TmdbPoster: React.FC<{ src: string; title: string }> = ({ src, title }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div className="h-28 w-20 rounded-xl bg-white/5 flex items-center justify-center shrink-0 text-slate-500">
        <Film className="h-6 w-6" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={title}
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-28 w-20 rounded-xl object-cover shrink-0 border border-white/10 shadow"
    />
  );
};

export const AdminTmdbNotificationsTab: React.FC<{
  onSelectTitleForSource?: (title: string, tmdbId: number, mediaType: string) => void;
  onRefreshAll?: () => void;
}> = ({ onRefreshAll }) => {
  const { authFetch } = useAuth();
  const [updates, setUpdates] = useState<TmdbUpdate[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedYear, setSelectedYear] = useState<string>('all');
  const [selectedType, setSelectedType] = useState<'all' | 'movie' | 'series' | 'anime'>('all');
  const [searchQ, setSearchQ] = useState<string>('');

  // Quick add source modal
  const [activeItem, setActiveItem] = useState<TmdbUpdate | null>(null);
  const [sourceUrl, setSourceUrl] = useState('');
  const [seasonNumber, setSeasonNumber] = useState('1');
  const [episodeNumber, setEpisodeNumber] = useState('1');
  const [savingSource, setSavingSource] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const availableYears = useMemo(() => {
    const current = new Date().getFullYear();
    const list: number[] = [];
    for (let y = current + 1; y >= 1985; y -= 1) {
      list.push(y);
    }
    return list;
  }, []);

  const quickYears = useMemo(() => {
    const current = new Date().getFullYear();
    return [current, current - 1, current - 2, current - 3, current - 4];
  }, []);

  const loadNotifications = useCallback(
    async (yearVal = selectedYear, typeVal = selectedType, qVal = searchQ) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams();
        if (yearVal !== 'all') qs.set('year', yearVal);
        if (typeVal !== 'all') qs.set('type', typeVal);
        if (qVal.trim()) qs.set('q', qVal.trim());
        const query = qs.toString();
        const resp = await authFetch(
          `/api/admin/tmdb-notifications${query ? `?${query}` : ''}`
        );
        if (resp.ok) {
          const data = await resp.json();
          setUpdates(data.updates || []);
        }
      } catch {
        // transient network error
      } finally {
        setLoading(false);
      }
    },
    [authFetch, searchQ, selectedType, selectedYear]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadNotifications(selectedYear, selectedType, searchQ);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [loadNotifications, searchQ, selectedYear, selectedType]);

  const handleQuickAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeItem || !sourceUrl.trim()) return;

    setSavingSource(true);
    setFeedback(null);

    try {
      // 1. Create or reuse media item
      let mediaId = activeItem.libraryId;
      if (!mediaId) {
        const createResp = await authFetch('/api/admin/media', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: activeItem.title,
            mediaType: activeItem.mediaType,
            synopsis: activeItem.synopsis,
            posterUrl: activeItem.posterUrl,
            backdropUrl: activeItem.backdropUrl,
            releaseYear: activeItem.releaseYear || new Date().getFullYear(),
            tmdbId: activeItem.tmdbId,
            importTmdbSeasons: activeItem.mediaType !== 'movie',
          }),
        });
        const mData = await createResp.json().catch(() => ({}));
        if (!createResp.ok) {
          throw new Error(mData.error || 'Erro ao registar media na biblioteca.');
        }
        mediaId = mData.item?.id || mData.media?.id;
      }

      if (!mediaId) {
        throw new Error('Não foi possível identificar o conteúdo criado.');
      }

      // 2. Add source (for series/anime, structure under Season + Episode)
      if (activeItem.mediaType === 'series' || activeItem.mediaType === 'anime') {
        const sNum = Math.max(1, Number(seasonNumber) || 1);
        const eNum = Math.max(1, Number(episodeNumber) || 1);
        const batchResp = await authFetch('/api/admin/sources/batch-season', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mediaItemId: mediaId,
            seasonNumber: sNum,
            seasonTitle: `Temporada ${sNum}`,
            quality: '1080p',
            language: 'PT-PT',
            downloadable: true,
            entries: [
              {
                episodeNumber: eNum,
                title: `Episódio ${eNum}`,
                url: sourceUrl.trim(),
              },
            ],
          }),
        });
        if (!batchResp.ok) {
          const bData = await batchResp.json().catch(() => ({}));
          throw new Error(bData.error || 'Erro ao associar episódio ao conteúdo.');
        }
      } else {
        const srcResp = await authFetch('/api/admin/sources', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mediaItemId: mediaId,
            url: sourceUrl.trim(),
            quality: '1080p',
            language: 'PT-PT',
            downloadable: true,
          }),
        });
        if (!srcResp.ok) {
          const srcData = await srcResp.json().catch(() => ({}));
          throw new Error(srcData.error || 'Erro ao associar fonte ao conteúdo.');
        }
      }

      setFeedback({
        type: 'ok',
        text: `Sucesso! "${activeItem.title}" adicionado com fonte ativa. A lista e o site já foram atualizados.`,
      });
      setSourceUrl('');
      setActiveItem(null);
      await loadNotifications(selectedYear, selectedType);
      onRefreshAll?.();
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: err.message || 'Erro ao processar nova fonte.',
      });
    } finally {
      setSavingSource(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
            <Bell className="h-6 w-6 text-amber-400" />
            Notificações e Novidades do Catálogo TMDB
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Selecione o ano ou categoria para descobrir filmes, séries e animes que ainda não existem no site ou não têm fontes ativas.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadNotifications(selectedYear, selectedType)}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[#12151C] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:text-white transition-all shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-amber-400' : ''}`} />
          Verificar Novidades TMDB
        </button>
      </div>

      {/* Year Selector & Type Filter */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#12151C] p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300">
              <Calendar className="h-4 w-4 text-amber-400" />
              Ano de Lançamento:
            </span>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              aria-label="Selecionar ano"
              className="rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs font-semibold text-white focus:border-amber-400 focus:outline-none"
            >
              <option value="all">Todos os Anos (Tendências Atuais)</option>
              {availableYears.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedYear('all')}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  selectedYear === 'all'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'border border-white/10 bg-[#090B10] text-slate-300 hover:text-white'
                }`}
              >
                Tendências
              </button>
              {quickYears.map((y) => (
                <button
                  key={y}
                  type="button"
                  onClick={() => setSelectedYear(String(y))}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-mono font-medium transition-colors ${
                    selectedYear === String(y)
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'border border-white/10 bg-[#090B10] text-slate-300 hover:text-white'
                  }`}
                >
                  {y}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadNotifications(selectedYear, selectedType, searchQ);
              }}
              className="relative w-48 sm:w-56"
            >
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="search"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Pesquisar título..."
                aria-label="Pesquisar no TMDB"
                className="w-full rounded-xl border border-white/10 bg-[#090B10] pl-8 pr-7 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
              {searchQ && (
                <button
                  type="button"
                  onClick={() => setSearchQ('')}
                  aria-label="Limpar pesquisa"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </form>

            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#090B10] p-1">
              {(['all', 'movie', 'series', 'anime'] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setSelectedType(type)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    selectedType === type
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {type === 'all'
                    ? 'Todos'
                    : type === 'movie'
                      ? 'Filmes'
                      : type === 'series'
                        ? 'Séries'
                        : 'Animes'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <p className="text-[11px] text-slate-400">
          {searchQ.trim()
            ? `A pesquisar "${searchQ.trim()}" no TMDB (apenas títulos sem registo ou sem fontes no site).`
            : selectedYear === 'all'
              ? 'A mostrar tendências globais ainda sem registo ou sem fontes ativas no site.'
              : `A mostrar filmes, séries e animes de ${selectedYear} que ainda não existem no site ou estão sem fontes.`}
        </p>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border p-4 text-xs flex items-center gap-2 ${
            feedback.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Updates Cards Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-48 rounded-2xl border border-white/[0.08] bg-[#12151C] animate-pulse" />
          ))}
        </div>
      ) : updates.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#12151C] p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-white">
            Nenhum título em falta encontrado para este filtro
          </p>
          <p className="text-xs text-slate-400">
            Todos os títulos encontrados para {selectedYear === 'all' ? 'as tendências' : selectedYear} já estão no catálogo com fontes ativas, ou tente selecionar outro ano/categoria.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {updates.map((item) => (
            <div
              key={`${item.mediaType}-${item.tmdbId}`}
              className="flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-[#12151C] overflow-hidden p-4 space-y-4 shadow-lg hover:border-amber-500/40 transition-colors"
            >
              <div className="flex gap-3">
                <TmdbPoster src={item.posterUrl} title={item.title} />

                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="rounded bg-blue-500/20 px-2 py-0.5 text-[10px] font-bold text-blue-300 uppercase">
                      {item.mediaType === 'movie'
                        ? 'Filme'
                        : item.mediaType === 'anime'
                          ? 'Anime'
                          : 'Série'}
                    </span>
                    {item.releaseYear && (
                      <span className="text-[11px] text-slate-400 font-mono">
                        {item.releaseYear}
                      </span>
                    )}
                  </div>

                  <h3 className="font-display text-sm font-bold text-white truncate">
                    {item.title}
                  </h3>

                  <p className="text-xs text-slate-400 line-clamp-3 leading-relaxed">
                    {item.synopsis || 'Sinopse indisponível no momento.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/[0.06] pt-3 text-xs">
                {item.alreadyInLibrary ? (
                  <span className="text-amber-300 font-medium">
                    Sem fontes ativas
                  </span>
                ) : (
                  <span className="text-slate-400">Não está no site</span>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setActiveItem(item);
                    setSeasonNumber('1');
                    setEpisodeNumber('1');
                    setFeedback(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-md shadow-amber-500/20 hover:bg-amber-400 active:scale-95 transition-all"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Adicionar Fonte
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Quick Add Source Modal */}
      {activeItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn">
          <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#12151C] p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-amber-400" />
                Adicionar Fonte para: {activeItem.title}
              </h3>
              <button
                type="button"
                onClick={() => setActiveItem(null)}
                className="text-slate-400 hover:text-white"
              >
                X
              </button>
            </div>

            <form onSubmit={handleQuickAddSource} className="space-y-4">
              {(activeItem.mediaType === 'series' ||
                activeItem.mediaType === 'anime') && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-300">
                      Temporada
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={seasonNumber}
                      onChange={(e) => setSeasonNumber(e.target.value)}
                      className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-300">
                      Episódio
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={episodeNumber}
                      onChange={(e) => setEpisodeNumber(e.target.value)}
                      className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs text-white"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  URL da Fonte de Streaming (.mp4, .m3u8 ou Embed)
                </label>
                <input
                  type="url"
                  required
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://exemplo.com/stream-do-filme.mp4"
                  className="w-full rounded-xl border border-white/10 bg-[#090B10] px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>

              <p className="text-[11px] text-slate-400 leading-relaxed">
                A capa, sinopse e detalhes oficiais serão associados automaticamente a este conteúdo no catálogo.
              </p>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveItem(null)}
                  className="rounded-xl border border-white/10 bg-[#090B10] px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingSource}
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2 text-xs font-semibold text-slate-950 shadow-lg shadow-amber-500/25 hover:bg-amber-400 disabled:opacity-50 transition-all"
                >
                  {savingSource && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Confirmar e Guardar Fonte
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
