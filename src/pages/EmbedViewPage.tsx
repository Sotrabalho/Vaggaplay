import React, { useEffect, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Episode, MediaItem, VideoSource } from '../types/vagaplay';
import { VagaPlay } from '../player/VagaPlay';

interface EmbedViewPageProps {
  rawPath: string;
}

type EmbedKind = 'movie' | 'series' | null;

function parseEmbedParams(pathname: string): {
  id: string;
  season: number | null;
  episode: number | null;
  kind: EmbedKind;
} {
  // Supports:
  // /filme/19995, /filme/fuga-mortal-1294189
  // /serie/1396/1/2, /serie/campus-drivers-7256/1/1
  // /embed/19995, /embed/tt0499549, /embed/1396/1/2, /embed/1396-1-2
  const prefixMatch = pathname.match(/^\/(embed|filme|serie|movie|series)(?:\/|$)/i);
  const prefix = prefixMatch ? prefixMatch[1].toLowerCase() : '';
  const kind: EmbedKind =
    prefix === 'filme' || prefix === 'movie'
      ? 'movie'
      : prefix === 'serie' || prefix === 'series'
        ? 'series'
        : null;

  const cleaned = pathname
    .replace(/^\/(embed|filme|serie|movie|series)\/?/i, '')
    .replace(/\/+$/, '');
  const parts = cleaned.split('/').filter(Boolean);

  if (parts.length >= 3) {
    return {
      id: extractTrailingId(parts[0]),
      season: Number(parts[1]) || null,
      episode: Number(parts[2]) || null,
      kind,
    };
  }

  if (parts.length === 1 && parts[0].includes('-')) {
    const dashParts = parts[0].split('-');
    const isId = (v: string) => /^\d{1,9}$/.test(v) || /^tt\d{6,10}$/i.test(v);
    // Adaptador numérico id-s-e (ex: 1396-1-2), NÃO slug-id
    if (
      dashParts.length === 3 &&
      isId(dashParts[0]) &&
      /^\d+$/.test(dashParts[1]) &&
      /^\d+$/.test(dashParts[2])
    ) {
      return {
        id: dashParts[0],
        season: Number(dashParts[1]) || null,
        episode: Number(dashParts[2]) || null,
        kind,
      };
    }
    // slug-id (ex: fuga-mortal-1294189)
    const last = dashParts[dashParts.length - 1];
    if (/^\d{1,9}$/.test(last)) {
      return { id: last, season: null, episode: null, kind };
    }
  }

  return {
    id: extractTrailingId(parts[0] || ''),
    season: null,
    episode: null,
    kind,
  };
}

// Extrai o ID numérico no fim de um slug (ex: fuga-mortal-1294189 -> 1294189).
function extractTrailingId(raw: string): string {
  const s = raw.trim();
  if (/^\d{1,9}$/.test(s)) return s;
  if (/^tt\d{6,10}$/i.test(s)) return s.toLowerCase();
  const m = s.match(/-(\d{1,9})$/);
  if (m) return m[1];
  return s;
}

const GENERIC_EPISODE_TITLE = /^(?:epis[oó]dio|episode|ep)\s*\.?\s*\d+$/i;

export const EmbedViewPage: React.FC<EmbedViewPageProps> = ({ rawPath }) => {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [media, setMedia] = useState<Partial<MediaItem> | null>(null);
  const [episode, setEpisode] = useState<Partial<Episode> | null>(null);
  const [sources, setSources] = useState<VideoSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);

  useEffect(() => {
    const { id, season, episode: ep, kind } = parseEmbedParams(rawPath);
    if (!id) {
      setErrorMsg('Identificador de embed não especificado.');
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setErrorMsg(null);

    const qs = new URLSearchParams({ id });
    if (season) qs.set('season', String(season));
    if (ep) qs.set('episode', String(ep));
    if (kind) qs.set('type', kind);

    fetch(`/api/embed/resolve?${qs.toString()}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok || !data.available) {
          throw new Error(data.error || 'Conteúdo indisponível para embed.');
        }
        return data;
      })
      .then((data) => {
        if (!active) return;
        setMedia(data.media);
        setEpisode(data.episode);
        setSources(data.sources || []);
        setSelectedSourceId(data.defaultSource?.id || null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Conteúdo indisponível.'
          );
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [rawPath]);

  if (loading) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-black text-white">
        <Loader2 className="h-8 w-8 animate-spin text-red-500" />
      </div>
    );
  }

  if (errorMsg || !media) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center bg-[#08090C] p-6 text-center text-white">
        <AlertCircle className="h-10 w-10 text-red-500 mb-3" />
        <h1 className="font-display text-lg font-semibold">VagaPlay Embed</h1>
        <p className="text-sm text-slate-400 mt-1.5 max-w-md">
          {errorMsg || 'Conteúdo indisponível.'}
        </p>
      </div>
    );
  }

  const episodeTitle = (episode?.title || '').trim();
  const episodeSubtitle = episode
    ? !episodeTitle || GENERIC_EPISODE_TITLE.test(episodeTitle)
      ? `T${episode.seasonNumber} · E${episode.episodeNumber}`
      : `T${episode.seasonNumber} · E${episode.episodeNumber} — ${episodeTitle}`
    : undefined;

  return (
    <div className="fixed inset-0 bg-black">
      <VagaPlay
        title={media.title || 'VagaPlay'}
        subtitle={episodeSubtitle}
        posterUrl={episode?.thumbnailUrl || media.backdropUrl || media.posterUrl}
        sources={sources}
        selectedSourceId={selectedSourceId}
        onSelectSource={(src) => setSelectedSourceId(src.id)}
        compactEmbed
      />
    </div>
  );
};
