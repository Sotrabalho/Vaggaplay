import React, { useState } from 'react';
import { Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, Volume1, Volume2, VolumeX } from 'lucide-react';
import { MediaPlaybackState } from '../types';
import { formatClock } from '../config';

export interface MinimalControlsProps {
  mediaState: MediaPlaybackState;
  controlsVisible: boolean;
  isFullscreen: boolean;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSeekTo: (t: number) => void;
  onSeekBy: (delta: number) => void;
  onVolumeChange: (v: number) => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
}

/**
 * Player "Minimal": preto + vermelho, controlos compactos, pouco ruído.
 * Play/Pause · barra · tempo · volume (a funcionar) · ecrã cheio.
 */
export const MinimalControls: React.FC<MinimalControlsProps> = ({
  mediaState,
  controlsVisible,
  isFullscreen,
  isPlaying,
  onTogglePlay,
  onSeekTo,
  onSeekBy,
  onVolumeChange,
  onToggleMute,
  onToggleFullscreen,
}) => {
  const [volOpen, setVolOpen] = useState(false);
  const duration = Number.isFinite(mediaState.duration) ? mediaState.duration : 0;
  const current = Number.isFinite(mediaState.currentTime) ? mediaState.currentTime : 0;
  const progress = duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0;
  const volume = mediaState.isMuted ? 0 : mediaState.volume;

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-30 transition-opacity duration-200 ${
        controlsVisible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* Play central */}
      <button
        type="button"
        data-vp-control="true"
        onClick={onTogglePlay}
        aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
        className={`pointer-events-auto absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white backdrop-blur-sm transition hover:bg-[var(--vp-accent,#ef4444)] active:scale-95 ${
          isPlaying ? 'opacity-0' : 'opacity-100'
        }`}
      >
        {isPlaying ? <Pause className="h-7 w-7" /> : <Play className="h-7 w-7 translate-x-0.5" />}
      </button>

      {/* Barra inferior */}
      <div
        className={`pointer-events-auto absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3.5 pb-2.5 pt-8 transition-opacity duration-200 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Progresso */}
        <div className="group/prog relative h-4 w-full cursor-pointer">
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/20" />
          <div
            className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-[var(--vp-accent,#ef4444)]"
            style={{ width: `${progress * 100}%` }}
          />
          <div
            className="absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-white shadow"
            style={{ left: `calc(${progress * 100}% - 5px)` }}
          />
          <input
            type="range"
            data-vp-control="true"
            min={0}
            max={duration || 0}
            step={0.1}
            value={current}
            onChange={(e) => onSeekTo(parseFloat(e.target.value))}
            aria-label="Posição"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-3 text-white">
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-vp-control="true"
              onClick={() => onSeekBy(-10)}
              aria-label="Recuar 10 segundos"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 transition hover:bg-white/15 active:scale-90"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-vp-control="true"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 transition hover:bg-white/15 active:scale-90"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
            </button>
            <button
              type="button"
              data-vp-control="true"
              onClick={() => onSeekBy(10)}
              aria-label="Avançar 10 segundos"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 transition hover:bg-white/15 active:scale-90"
            >
              <RotateCw className="h-4 w-4" />
            </button>
            <span className="text-[11px] tabular-nums text-white/85">
              {formatClock(current)} / {formatClock(duration)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* Volume a funcionar */}
            <div
              className="group/vol relative flex items-center"
              onWheel={(e) => {
                e.stopPropagation();
                const delta = e.deltaY < 0 ? 0.05 : -0.05;
                const next = Math.max(0, Math.min(1, volume + delta));
                if (mediaState.isMuted && next > 0) onToggleMute();
                onVolumeChange(next);
              }}
            >
              <button
                type="button"
                data-vp-control="true"
                onClick={() => {
                  const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(hover:none)').matches;
                  if (isTouch) setVolOpen((v) => !v);
                  onToggleMute();
                }}
                aria-label={mediaState.isMuted || volume === 0 ? 'Ativar som' : 'Silenciar'}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 transition hover:bg-white/15 active:scale-90"
              >
                {mediaState.isMuted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : volume < 0.5 ? (
                  <Volume1 className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <div
                className={`flex items-center overflow-hidden transition-all duration-200 group-hover/vol:w-24 group-hover/vol:pl-2 group-focus-within/vol:w-24 group-focus-within/vol:pl-2 ${
                  volOpen ? 'w-24 pl-2' : 'w-0'
                }`}
              >
                <input
                  type="range"
                  data-vp-control="true"
                  min={0}
                  max={1}
                  step={0.02}
                  value={volume}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    if (mediaState.isMuted && v > 0) onToggleMute();
                    onVolumeChange(v);
                  }}
                  aria-label="Volume"
                  className="w-20 cursor-pointer accent-[var(--vp-accent,#ef4444)]"
                />
              </div>
            </div>

            {/* Ecrã cheio */}
            <button
              type="button"
              data-vp-control="true"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Sair do ecrã cheio' : 'Ecrã cheio'}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 transition hover:bg-white/15 active:scale-90"
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
