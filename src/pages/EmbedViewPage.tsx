import React, { useEffect, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Episode, MediaItem, PlayerSkinId, VideoSource } from '../types/vagaplay';
import { VagaPlay } from '../player/VagaPlay';
import { VagaPlayerCinemaHybrid } from '../cinema-player/VagaPlayerCinemaHybrid';

interface EmbedViewPageProps {
  rawPath: string;
}

function parseEmbedParams(pathname: string): {
  id: string;
  season: number | null;
  episode: number | null;
} {
  // Supports:
  // /embed/19995
  // /embed/tt0499549
  // /embed/1396/1/2
  // /embed/tt0903747/1/2
  // /embed/1396-1-2
  // /embed/tt0903747-1-2
  const cleaned = pathname.replace(/^\/embed\/?/, '').replace(/\/+$/, '');
  const parts = cleaned.split('/').filter(Boolean);

  if (parts.length >= 3) {
    return {
      id: parts[0],
      season: Number(parts[1]) || null,
      episode: Number(parts[2]) || null,
    };
  }

  if (parts.length === 1 && parts[0].includes('-')) {
    const dashParts = parts[0].split('-');
    if (dashParts.length === 3) {
      return {
        id: dashParts[0],
        season: Number(dashParts[1]) || null,
        episode: Number(dashParts[2]) || null,
      };
    }
  }

  return {
    id: parts[0] || '',
    season: null,
    episode: null,
  };
}

export const EmbedViewPage: React.FC<EmbedViewPageProps> = ({ rawPath }) => {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [media, setMedia] = useState<Partial<MediaItem> | null>(null);
  const [episode, setEpisode] = useState<Partial<Episode> | null>(null);
  const [sources, setSources] = useState<VideoSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [activePlayerSkin, setActivePlayerSkin] = useState<PlayerSkinId>('vagaplay');

  useEffect(() => {
    const { id, season, episode: ep } = parseEmbedParams(rawPath);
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
        setActivePlayerSkin(
          data.activePlayerSkin === 'cinema-hybrid'
            ? 'cinema-hybrid'
            : 'vagaplay'
        );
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
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
      </div>
    );
  }

  if (errorMsg || !media) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center bg-[#08090C] p-6 text-center text-white">
        <AlertCircle className="h-10 w-10 text-amber-400 mb-3" />
        <h1 className="font-display text-lg font-semibold">VagaPlay Embed</h1>
        <p className="text-sm text-slate-400 mt-1.5 max-w-md">
          {errorMsg || 'Conteúdo indisponível.'}
        </p>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black">
      {activePlayerSkin === 'cinema-hybrid' ? (
        <VagaPlayerCinemaHybrid
          title={media.title || 'VagaFilme'}
          subtitle={
            episode
              ? `T${episode.seasonNumber} · E${episode.episodeNumber} — ${episode.title}`
              : undefined
          }
          posterUrl={media.backdropUrl || media.posterUrl}
          sources={sources}
          selectedSourceId={selectedSourceId}
          onSelectSource={(src) => setSelectedSourceId(src.id)}
          compactEmbed
        />
      ) : (
        <VagaPlay
          title={media.title || 'VagaPlay'}
          subtitle={
            episode
              ? `T${episode.seasonNumber} · E${episode.episodeNumber} — ${episode.title}`
              : undefined
          }
          posterUrl={media.backdropUrl || media.posterUrl}
          sources={sources}
          selectedSourceId={selectedSourceId}
          onSelectSource={(src) => setSelectedSourceId(src.id)}
          compactEmbed
        />
      )}
    </div>
  );
};
