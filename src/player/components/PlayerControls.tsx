import React from 'react';
import {
  ArrowLeft,
  Cast,
  ListVideo,
  Loader2,
  Lock,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Unlock,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatClock } from '../config';
import { QualitySelector } from './QualitySelector';
import {
  ActiveSheet,
  BrowserCapabilities,
  MediaPlaybackState,
} from '../types';

interface EmbedControlBarProps {
  title: string;
  subtitle?: string;
  compactEmbed?: boolean;
  detectedResolution?: string;
  onBack?: () => void;
  hasEpisodes: boolean;
  hasPrevEpisode: boolean;
  hasNextEpisode: boolean;
  onPrevEpisode: () => void;
  onNextEpisode: () => void;
  onOpenSheet: (sheet: Exclude<ActiveSheet, null>) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onToggleRotate?: () => void;
}

export const EmbedControlBar: React.FC<EmbedControlBarProps> = ({
  title,
  subtitle,
  compactEmbed,
  detectedResolution = '1080p',
  onBack,
  hasEpisodes,
  hasPrevEpisode,
  hasNextEpisode,
  onPrevEpisode,
  onNextEpisode,
  onOpenSheet,
  isFullscreen,
  onToggleFullscreen,
  onToggleRotate,
}) => {
  return (
    <div
      data-vp-control="true"
      className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0B0E17]/95 backdrop-blur-md px-3 sm:px-4 py-2.5 text-white shrink-0"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        {onBack && !compactEmbed && (
          <button
            type="button"
            data-vp-control="true"
            onClick={onBack}
            aria-label="Voltar"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 hover:bg-white/15 hover:text-white active:scale-95 transition-all touch-manipulation"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        )}
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-semibold text-white truncate">
            {title}
          </p>
          {subtitle && (
            <p className="text-[11px] text-slate-400 truncate">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {/* Adaptive Quality Badge */}
        <div
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-white/15 bg-white/5 text-xs font-semibold text-white/90 backdrop-blur-md select-none"
          title="Qualidade adaptativa automática"
        >
          <span className="h-2 w-2 rounded-full bg-[var(--vp-accent,#3b82f6)] shadow-[0_0_8px_var(--vp-accent,#3b82f6)] animate-pulse" />
          <span className="text-[11px] sm:text-xs font-medium tracking-wide">
            {detectedResolution
              ? detectedResolution.startsWith('Auto')
                ? detectedResolution
                : `Auto · ${detectedResolution}`
              : 'Auto'}
          </span>
        </div>

        {hasEpisodes && (
          <>
            <button
              type="button"
              data-vp-control="true"
              disabled={!hasPrevEpisode}
              onClick={onPrevEpisode}
              aria-label="Episódio anterior"
              className="flex h-10 min-w-[38px] items-center justify-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 text-xs font-medium text-slate-200 hover:bg-white/15 disabled:opacity-30 disabled:pointer-events-none active:scale-95 transition-all touch-manipulation"
            >
              <SkipBack className="h-4 w-4" />
              <span className="hidden md:inline">Anterior</span>
            </button>

            <button
              type="button"
              data-vp-control="true"
              disabled={!hasNextEpisode}
              onClick={onNextEpisode}
              aria-label="Próximo episódio"
              className="flex h-10 min-w-[38px] items-center justify-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 text-xs font-medium text-slate-200 hover:bg-white/15 disabled:opacity-30 disabled:pointer-events-none active:scale-95 transition-all touch-manipulation"
            >
              <span className="hidden md:inline">Próximo</span>
              <SkipForward className="h-4 w-4" />
            </button>

            <button
              type="button"
              data-vp-control="true"
              onClick={() => onOpenSheet('episodes')}
              aria-label="Episódios"
              className="flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 hover:bg-white/15 active:scale-95 transition-all touch-manipulation"
            >
              <ListVideo className="h-4 w-4 text-[var(--vp-accent,#3b82f6)]" />
              <span className="hidden sm:inline">Episódios</span>
            </button>
          </>
        )}

        {onToggleRotate && (
          <button
            type="button"
            data-vp-control="true"
            onClick={onToggleRotate}
            aria-label="Rodar ecrã"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white hover:bg-white/15 active:scale-95 transition-all touch-manipulation sm:hidden"
          >
            <RotateCw className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          data-vp-control="true"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white hover:bg-white/15 active:scale-95 transition-all touch-manipulation"
        >
          {isFullscreen ? (
            <Minimize className="h-4 w-4" />
          ) : (
            <Maximize className="h-4 w-4" />
          )}
        </button>
      </div>
    </div>
  );
};

interface VideoControlsOverlayProps {
  title: string;
  subtitle?: string;
  compactEmbed?: boolean;
  controlsVisible: boolean;
  isLocked: boolean;
  showUnlockPrompt: boolean;
  mediaState: MediaPlaybackState;
  capabilities: BrowserCapabilities;
  hasEpisodes: boolean;
  hasPrevEpisode: boolean;
  hasNextEpisode: boolean;
  isFullscreen: boolean;
  autoMutedByBrowser: boolean;
  seekStepSeconds: number;
  onBack?: () => void;
  onTogglePlay: () => void;
  onSeekTo: (sec: number) => void;
  onSeekBy: (delta: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onUnmuteAutoplay: () => void;
  onPrevEpisode: () => void;
  onNextEpisode: () => void;
  onToggleLock: () => void;
  onOpenSheet: (sheet: Exclude<ActiveSheet, null>) => void;
  onTogglePip: () => void;
  onPromptCast: () => void;
  onToggleFullscreen: () => void;
  onToggleRotate?: () => void;
  onSetQuality?: (index: number) => void;
}

export const VideoControlsOverlay: React.FC<VideoControlsOverlayProps> = ({
  title,
  subtitle,
  compactEmbed,
  controlsVisible,
  isLocked,
  showUnlockPrompt,
  mediaState,
  capabilities,
  hasEpisodes,
  hasPrevEpisode,
  hasNextEpisode,
  isFullscreen,
  autoMutedByBrowser,
  seekStepSeconds,
  onBack,
  onTogglePlay,
  onSeekTo,
  onSeekBy,
  onVolumeChange,
  onToggleMute,
  onUnmuteAutoplay,
  onPrevEpisode,
  onNextEpisode,
  onToggleLock,
  onOpenSheet,
  onTogglePip,
  onPromptCast,
  onToggleFullscreen,
  onToggleRotate,
  onSetQuality,
}) => {
  const isPlaying = mediaState.status === 'playing';
  const isBuffering =
    mediaState.status === 'loading' || mediaState.status === 'buffering';
  const progressPct =
    mediaState.duration > 0
      ? Math.min(100, (mediaState.currentTime / mediaState.duration) * 100)
      : 0;
  const bufferedPct =
    mediaState.duration > 0
      ? Math.min(100, (mediaState.bufferedEnd / mediaState.duration) * 100)
      : 0;

  if (isLocked) {
    return (
      <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
        {showUnlockPrompt && (
          <button
            type="button"
            data-vp-control="true"
            onClick={onToggleLock}
            className="pointer-events-auto inline-flex min-h-[46px] items-center gap-2 rounded-full border border-white/25 bg-black/85 px-6 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-2xl backdrop-blur-xl active:scale-95 transition-all touch-manipulation"
          >
            <Unlock className="h-4 w-4 text-[var(--vp-accent,#3b82f6)] drop-shadow" />
            Desbloquear controlos
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-20 flex flex-col justify-between transition-opacity duration-300 ${
        controlsVisible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* Top Bar */}
      <div
        className={`flex items-center justify-between gap-3 bg-gradient-to-b from-black/90 via-black/50 to-transparent px-3 sm:px-6 pt-3.5 pb-8 ${
          controlsVisible ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          {onBack && !compactEmbed && (
            <button
              type="button"
              data-vp-control="true"
              onClick={onBack}
              aria-label="Voltar"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-white/10 bg-black/40 text-white hover:bg-black/60 hover:border-white/25 active:scale-95 transition-all touch-manipulation backdrop-blur-md shadow-lg"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="min-w-0">
            <h2 className="text-xs sm:text-base font-semibold text-white truncate drop-shadow">
              {title}
            </h2>
            {subtitle && (
              <p className="text-[11px] sm:text-xs text-slate-300/90 truncate drop-shadow">
                {subtitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Automatic Adaptive Quality Badge */}
          <div
            className="inline-flex items-center gap-2 px-3 sm:px-3.5 py-1.5 rounded-full border border-white/15 bg-black/45 text-xs font-semibold text-white/95 backdrop-blur-md shadow-lg select-none"
            title="Qualidade adaptativa automática baseada na disponibilidade da internet"
          >
            <span className="h-2 w-2 rounded-full bg-[var(--vp-accent,#3b82f6)] shadow-[0_0_10px_var(--vp-accent,#3b82f6)] animate-pulse" />
            <span className="text-[11px] sm:text-xs font-medium tracking-wide">
              {mediaState.detectedResolution
                ? mediaState.detectedResolution.startsWith('Auto')
                  ? mediaState.detectedResolution
                  : `Auto · ${mediaState.detectedResolution}`
                : 'Auto'}
            </span>
          </div>

          {autoMutedByBrowser && (
            <button
              type="button"
              data-vp-control="true"
              onClick={onUnmuteAutoplay}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[var(--vp-accent,#3b82f6)] px-3.5 py-1 text-xs font-semibold text-white shadow-lg shadow-[var(--vp-accent-glow,rgba(59,130,246,0.4))] hover:brightness-110 active:scale-95 transition-all touch-manipulation"
            >
              <VolumeX className="h-3.5 w-3.5" />
              Ativar som
            </button>
          )}

          {capabilities.supportsCast && (
            <button
              type="button"
              data-vp-control="true"
              onClick={onPromptCast}
              aria-label="Transmitir"
              className="flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-2xl border border-white/10 bg-black/40 text-white hover:bg-black/60 hover:text-[var(--vp-accent,#3b82f6)] active:scale-95 transition-all touch-manipulation backdrop-blur-md shadow-lg"
            >
              <Cast className="h-4 w-4" />
            </button>
          )}

          {capabilities.supportsPip && (
            <button
              type="button"
              data-vp-control="true"
              onClick={onTogglePip}
              aria-label="Picture-in-Picture"
              className="flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-2xl border border-white/10 bg-black/40 text-white hover:bg-black/60 hover:text-[var(--vp-accent,#3b82f6)] active:scale-95 transition-all touch-manipulation backdrop-blur-md shadow-lg"
            >
              <PictureInPicture2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Center Transport Controls with Modern Animated Seek & Play Buttons */}
      <div
        className={`flex items-center justify-center gap-6 sm:gap-12 px-4 ${
          controlsVisible ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
      >
        {/* Seek Backward / Previous Episode Button */}
        {hasEpisodes ? (
          <button
            type="button"
            data-vp-control="true"
            disabled={!hasPrevEpisode}
            onClick={onPrevEpisode}
            aria-label="Episódio anterior"
            className="group relative flex h-13 w-13 sm:h-14 sm:w-14 items-center justify-center rounded-2xl bg-black/45 hover:bg-black/65 border border-white/15 hover:border-[var(--vp-accent-border,rgba(59,130,246,0.5))] backdrop-blur-xl shadow-xl hover:shadow-[0_0_20px_var(--vp-accent-glow,rgba(59,130,246,0.3))] text-white disabled:opacity-25 disabled:pointer-events-none active:scale-90 transition-all duration-200 touch-manipulation"
          >
            <SkipBack className="h-5 w-5 group-hover:scale-110 group-hover:text-[var(--vp-accent,#3b82f6)] transition-all duration-200" />
          </button>
        ) : (
          <button
            type="button"
            data-vp-control="true"
            onClick={() => onSeekBy(-seekStepSeconds)}
            aria-label={`Recuar ${seekStepSeconds} segundos`}
            className="group relative flex h-13 w-13 sm:h-14 sm:w-14 items-center justify-center rounded-2xl bg-black/45 hover:bg-black/65 border border-white/15 hover:border-[var(--vp-accent-border,rgba(59,130,246,0.5))] backdrop-blur-xl shadow-xl hover:shadow-[0_0_20px_var(--vp-accent-glow,rgba(59,130,246,0.3))] text-white active:scale-90 transition-all duration-200 touch-manipulation cursor-pointer"
          >
            <div className="flex flex-col items-center justify-center">
              <RotateCcw className="h-5 w-5 text-slate-100 group-hover:text-[var(--vp-accent,#3b82f6)] transition-transform duration-300 group-hover:-rotate-12 group-active:-rotate-45" />
              <span className="text-[9px] font-mono font-bold tracking-tight text-slate-300 group-hover:text-[var(--vp-accent,#3b82f6)] mt-0.5">
                -{seekStepSeconds}s
              </span>
            </div>
          </button>
        )}

        {/* Center Play / Pause Orb */}
        <button
          type="button"
          data-vp-control="true"
          onClick={onTogglePlay}
          aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
          className="relative flex h-16 w-16 sm:h-20 sm:w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[var(--vp-accent,#3b82f6)] to-[var(--vp-accent-hover,#60a5fa)] text-white shadow-2xl hover:scale-105 active:scale-95 transition-all duration-200 touch-manipulation cursor-pointer border border-white/25"
          style={{
            boxShadow: '0 0 35px var(--vp-accent-glow, rgba(59,130,246,0.5)), 0 10px 20px rgba(0,0,0,0.4)',
          }}
        >
          {isBuffering ? (
            <Loader2 className="h-8 w-8 animate-spin text-white" />
          ) : isPlaying ? (
            <Pause className="h-8 w-8 fill-current drop-shadow-md" />
          ) : (
            <Play className="h-8 w-8 fill-current ml-1 drop-shadow-md" />
          )}
        </button>

        {/* Seek Forward / Next Episode Button */}
        {hasEpisodes ? (
          <button
            type="button"
            data-vp-control="true"
            disabled={!hasNextEpisode}
            onClick={onNextEpisode}
            aria-label="Próximo episódio"
            className="group relative flex h-13 w-13 sm:h-14 sm:w-14 items-center justify-center rounded-2xl bg-black/45 hover:bg-black/65 border border-white/15 hover:border-[var(--vp-accent-border,rgba(59,130,246,0.5))] backdrop-blur-xl shadow-xl hover:shadow-[0_0_20px_var(--vp-accent-glow,rgba(59,130,246,0.3))] text-white disabled:opacity-25 disabled:pointer-events-none active:scale-90 transition-all duration-200 touch-manipulation"
          >
            <SkipForward className="h-5 w-5 group-hover:scale-110 group-hover:text-[var(--vp-accent,#3b82f6)] transition-all duration-200" />
          </button>
        ) : (
          <button
            type="button"
            data-vp-control="true"
            onClick={() => onSeekBy(seekStepSeconds)}
            aria-label={`Avançar ${seekStepSeconds} segundos`}
            className="group relative flex h-13 w-13 sm:h-14 sm:w-14 items-center justify-center rounded-2xl bg-black/45 hover:bg-black/65 border border-white/15 hover:border-[var(--vp-accent-border,rgba(59,130,246,0.5))] backdrop-blur-xl shadow-xl hover:shadow-[0_0_20px_var(--vp-accent-glow,rgba(59,130,246,0.3))] text-white active:scale-90 transition-all duration-200 touch-manipulation cursor-pointer"
          >
            <div className="flex flex-col items-center justify-center">
              <RotateCw className="h-5 w-5 text-slate-100 group-hover:text-[var(--vp-accent,#3b82f6)] transition-transform duration-300 group-hover:rotate-12 group-active:rotate-45" />
              <span className="text-[9px] font-mono font-bold tracking-tight text-slate-300 group-hover:text-[var(--vp-accent,#3b82f6)] mt-0.5">
                +{seekStepSeconds}s
              </span>
            </div>
          </button>
        )}
      </div>

      {/* Bottom Timeline & Modern Action Bar (Without Bottom Dock) */}
      <div
        className={`bg-gradient-to-t from-black/95 via-black/80 to-transparent px-3 sm:px-6 pt-8 pb-3 sm:pb-4 space-y-2.5 ${
          controlsVisible ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
      >
        {/* Scrubber Track with Dynamic Glow */}
        <div
          data-vp-control="true"
          className="relative w-full h-7 flex items-center group cursor-pointer"
        >
          {/* Background Rail */}
          <div className="w-full h-1.5 sm:h-2 rounded-full bg-white/20 backdrop-blur-md overflow-hidden relative">
            {/* Buffered Stream Bar */}
            <div
              className="h-full bg-white/35 transition-[width] duration-200 rounded-full"
              style={{ width: `${bufferedPct}%` }}
            />
          </div>

          {/* Played Progress Bar (Dynamic Gradient) */}
          <div
            className="pointer-events-none absolute left-0 h-1.5 sm:h-2 rounded-full bg-gradient-to-r from-[var(--vp-accent,#3b82f6)] to-[var(--vp-accent-hover,#60a5fa)] shadow-[0_0_12px_var(--vp-accent-glow,rgba(59,130,246,0.5))]"
            style={{ width: `${progressPct}%` }}
          />

          {/* Glowing Scrubber Thumb */}
          <div
            className="pointer-events-none absolute h-4 w-4 sm:h-4.5 sm:w-4.5 -translate-x-1/2 rounded-full bg-white border-2 border-[var(--vp-accent,#3b82f6)] shadow-[0_0_10px_var(--vp-accent-glow,rgba(59,130,246,0.7))] opacity-0 group-hover:opacity-100 transition-opacity"
            style={{ left: `${progressPct}%` }}
          />

          {/* Native Slider Input */}
          <input
            type="range"
            data-vp-control="true"
            min={0}
            max={mediaState.duration || 0}
            step={0.5}
            value={Math.min(mediaState.currentTime, mediaState.duration || 0)}
            onChange={(e) => onSeekTo(parseFloat(e.target.value))}
            aria-label="Progresso do vídeo"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer touch-manipulation z-10"
          />
        </div>

        {/* Lower Row: Chronometer, Audio Quick Toggle, Episodes Button, Lock, Fullscreen */}
        <div className="flex items-center justify-between gap-3">
          {/* Chronometer styled with dynamic artwork theme */}
          <div className="flex items-center gap-1.5 font-mono tabular-nums text-xs sm:text-sm font-bold min-w-[70px]">
            <span className="text-[var(--vp-accent,#3b82f6)] drop-shadow-[0_0_10px_var(--vp-accent-glow,rgba(59,130,246,0.5))]">
              {formatClock(mediaState.currentTime)}
            </span>
            <span className="text-white/30 text-xs">/</span>
            <span className="text-white/60 text-xs font-normal">
              {formatClock(mediaState.duration)}
            </span>
          </div>

          {/* Action Tools */}
          <div className="flex items-center gap-2">
            {/* Desktop & Mobile Volume Controller */}
            <div
              className="relative flex items-center group/volume"
              onWheel={(e) => {
                e.stopPropagation();
                const delta = e.deltaY < 0 ? 0.05 : -0.05;
                const nextVol = Math.max(
                  0,
                  Math.min(1, (mediaState.isMuted ? 0 : mediaState.volume) + delta)
                );
                if (mediaState.isMuted && nextVol > 0) {
                  onToggleMute();
                }
                onVolumeChange(nextVol);
              }}
            >
              <button
                type="button"
                data-vp-control="true"
                onClick={onToggleMute}
                aria-label={mediaState.isMuted ? 'Ativar som' : 'Silenciar'}
                title={
                  mediaState.isMuted
                    ? 'Ativar som (M)'
                    : `Volume: ${Math.round((mediaState.isMuted ? 0 : mediaState.volume) * 100)}%`
                }
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 hover:bg-white/15 text-slate-200 hover:text-[var(--vp-accent,#3b82f6)] active:scale-95 transition-all touch-manipulation backdrop-blur-md"
              >
                {mediaState.isMuted || mediaState.volume === 0 ? (
                  <VolumeX className="h-4 w-4 text-amber-400" />
                ) : mediaState.volume < 0.5 ? (
                  <Volume1 className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>

              {/* Computer Mode Volume Slider */}
              <div className="hidden sm:flex items-center w-0 overflow-hidden group-hover/volume:w-32 group-focus-within/volume:w-32 transition-all duration-300 ease-out pl-0 group-hover/volume:pl-2 group-focus-within/volume:pl-2">
                <div className="relative flex items-center w-20 h-6">
                  {/* Background Track */}
                  <div className="w-full h-1.5 rounded-full bg-white/20 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[var(--vp-accent,#3b82f6)] to-[var(--vp-accent-hover,#60a5fa)] rounded-full transition-[width] duration-75"
                      style={{
                        width: `${mediaState.isMuted ? 0 : Math.round(mediaState.volume * 100)}%`,
                      }}
                    />
                  </div>
                  {/* Range Input for Drag/Click */}
                  <input
                    type="range"
                    data-vp-control="true"
                    min={0}
                    max={1}
                    step={0.02}
                    value={mediaState.isMuted ? 0 : mediaState.volume}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (mediaState.isMuted && v > 0) {
                        onToggleMute();
                      }
                      onVolumeChange(v);
                    }}
                    aria-label="Volume"
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer touch-manipulation"
                  />
                </div>
                <span className="text-[10px] font-mono tabular-nums text-slate-300 ml-1.5 select-none min-w-[28px]">
                  {mediaState.isMuted ? '0%' : `${Math.round(mediaState.volume * 100)}%`}
                </span>
              </div>
            </div>

            {/* Episodes Drawer Button (Only for series/anime) */}
            {hasEpisodes && (
              <button
                type="button"
                data-vp-control="true"
                onClick={() => onOpenSheet('episodes')}
                aria-label="Lista de episódios"
                className="flex h-10 items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 hover:bg-white/20 px-3 text-xs font-semibold text-white active:scale-95 transition-all touch-manipulation backdrop-blur-md"
              >
                <ListVideo className="h-4 w-4 text-[var(--vp-accent,#3b82f6)]" />
                <span className="hidden sm:inline">Episódios</span>
              </button>
            )}

            {/* Screen Lock Button */}
            <button
              type="button"
              data-vp-control="true"
              onClick={onToggleLock}
              aria-label="Bloquear controlos"
              title="Bloquear controlos no ecrã"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 hover:bg-white/15 text-slate-300 hover:text-white active:scale-95 transition-all touch-manipulation backdrop-blur-md"
            >
              <Lock className="h-4 w-4" />
            </button>

            {/* Mobile Rotate Button */}
            {onToggleRotate && (
              <button
                type="button"
                data-vp-control="true"
                onClick={onToggleRotate}
                aria-label="Rodar ecrã"
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white hover:bg-white/15 active:scale-95 transition-all touch-manipulation backdrop-blur-md sm:hidden"
              >
                <RotateCw className="h-4 w-4" />
              </button>
            )}

            {/* Seletor de qualidade real (AUTO + níveis disponíveis) */}
            {onSetQuality && (
              <QualitySelector
                qualities={mediaState.qualities}
                currentQuality={mediaState.currentQuality}
                detectedResolution={mediaState.detectedResolution}
                onSetQuality={onSetQuality}
                supported={true}
              />
            )}

            {/* Fullscreen Button */}
            <button
              type="button"
              data-vp-control="true"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              className="group flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-white/10 hover:bg-white/20 text-white active:scale-95 transition-all touch-manipulation backdrop-blur-md shadow-sm"
            >
              {isFullscreen ? (
                <Minimize className="h-4 w-4 group-hover:text-[var(--vp-accent,#3b82f6)] transition-colors" />
              ) : (
                <Maximize className="h-4 w-4 group-hover:text-[var(--vp-accent,#3b82f6)] transition-colors" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
