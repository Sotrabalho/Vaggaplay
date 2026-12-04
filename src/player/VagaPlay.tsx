import React, { useEffect, useMemo, useRef } from 'react';
import {
  RotateCcw,
  RotateCw,
  Send,
  Sun,
  Tv,
  Volume2,
  X,
} from 'lucide-react';
import { DEFAULT_PLAYER_CONFIG } from './config';
import { VagaPlayProps } from './types';
import { useEpisodeNavigation } from './useEpisodeNavigation';
import { useFullscreenOrientation } from './useFullscreenOrientation';
import { useMobileAdaptation } from './useMobileAdaptation';
import { usePlaybackEngine } from './usePlaybackEngine';
import { useArtworkTheme } from './useArtworkTheme';
import { EmbedControlBar, VideoControlsOverlay } from './components/PlayerControls';
import { MinimalControls } from './components/MinimalControls';
import { PlayerErrorOverlay } from './components/PlayerErrorOverlay';
import { PlayerSheets } from './components/PlayerSheets';
import { proxiedImage } from '../lib/imageProxy';

const BRIGHTNESS_CLASS_STEPS: Array<{ min: number; className: string }> = [
  { min: 1.4, className: 'brightness-150' },
  { min: 1.2, className: 'brightness-125' },
  { min: 1.08, className: 'brightness-110' },
  { min: 0.92, className: 'brightness-100' },
  { min: 0.78, className: 'brightness-90' },
  { min: 0.6, className: 'brightness-75' },
  { min: 0, className: 'brightness-50' },
];

function getBrightnessClass(brightness: number): string {
  const found = BRIGHTNESS_CLASS_STEPS.find((step) => brightness >= step.min);
  return found ? found.className : 'brightness-100';
}

export const VagaPlay: React.FC<VagaPlayProps> = ({
  title,
  subtitle,
  posterUrl,
  sources,
  selectedSourceId,
  onSelectSource,
  onRequestContent,
  onBack,
  episodes = [],
  seasons = [],
  currentEpisodeId = null,
  onSelectEpisode,
  onPrevEpisode,
  onNextEpisode,
  hasPrevEpisode,
  hasNextEpisode,
  autoplay = true,
  compactEmbed = false,
  episodeContext,
  config,
}) => {
  const mergedConfig = useMemo(
    () => ({
      ...DEFAULT_PLAYER_CONFIG,
      ...config,
      autoPlay: autoplay ?? config?.autoPlay ?? DEFAULT_PLAYER_CONFIG.autoPlay,
    }),
    [autoplay, config]
  );

  const resolvedEpisodeContext = useMemo(() => {
    if (episodeContext) return episodeContext;
    if (!currentEpisodeId) return null;
    const ep = episodes.find((e) => e.id === currentEpisodeId);
    return ep
      ? { seasonNumber: ep.seasonNumber, episodeNumber: ep.episodeNumber }
      : null;
  }, [currentEpisodeId, episodeContext, episodes]);

  const theme = useArtworkTheme(posterUrl, title);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const engine = usePlaybackEngine({
    videoRef,
    sources,
    selectedSourceId,
    onSelectSource,
    autoplay: mergedConfig.autoPlay,
    defaultVolume: mergedConfig.defaultVolume,
    episodeContext: resolvedEpisodeContext,
  });

  const isEmbedMode = engine.resolvedSource?.mode === 'embed';
  const hasSources = engine.orderedSources.length > 0;
  const isPlaying = engine.media.state.status === 'playing';

  const episodeNav = useEpisodeNavigation({
    episodes,
    seasons,
    currentEpisodeId,
    onSelectEpisode,
    onPrevEpisode,
    onNextEpisode,
    hasPrevEpisode,
    hasNextEpisode,
  });

  const fullscreen = useFullscreenOrientation({
    containerRef,
    videoRef,
    capabilities: engine.capabilities,
    autoLandscapeFullscreen: mergedConfig.autoLandscapeFullscreen,
    isEmbedMode,
  });

  const mobile = useMobileAdaptation({
    controlsHideDelayMs: mergedConfig.controlsHideDelayMs,
    enableGestures: mergedConfig.enableGestures,
    isTouchDevice: engine.capabilities.isTouchDevice,
    isCssRotatedLandscape: fullscreen.isCssRotatedLandscape,
    isPlaying,
    isEmbedMode,
    volume: engine.media.state.volume,
    brightness: engine.media.state.brightness,
    seekStepSeconds: mergedConfig.seekStepSeconds,
    onVolumeChange: engine.media.setVolume,
    onBrightnessChange: engine.media.setBrightness,
    onSeekBy: engine.seekBy,
    onTogglePlay: engine.togglePlay,
  });

  // Keyboard shortcuts
  useEffect(() => {
    if (!mergedConfig.enableKeyboardShortcuts) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape' && mobile.activeSheet) {
        mobile.closeSheet();
        return;
      }

      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void fullscreen.toggleFullscreen();
        return;
      }

      if (isEmbedMode) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          engine.togglePlay();
          mobile.showControls();
          break;
        case 'm':
          e.preventDefault();
          engine.media.toggleMute();
          mobile.showControls();
          break;
        case 'arrowleft':
          e.preventDefault();
          engine.seekBy(-mergedConfig.seekStepSeconds);
          mobile.showControls();
          break;
        case 'arrowright':
          e.preventDefault();
          engine.seekBy(mergedConfig.seekStepSeconds);
          mobile.showControls();
          break;
        case 'arrowup':
          e.preventDefault();
          engine.media.setVolume(engine.media.state.volume + 0.1);
          mobile.showControls();
          break;
        case 'arrowdown':
          e.preventDefault();
          engine.media.setVolume(engine.media.state.volume - 0.1);
          mobile.showControls();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    engine,
    fullscreen,
    isEmbedMode,
    mergedConfig.enableKeyboardShortcuts,
    mergedConfig.seekStepSeconds,
    mobile,
  ]);

  const containerSizeClass = fullscreen.isPseudoFullscreen
    ? 'fixed inset-0 z-[9999] w-screen h-[100dvh] rounded-none border-0'
    : compactEmbed
      ? 'relative w-full h-full min-h-[240px] rounded-none border-0'
      : fullscreen.isFullscreen
        ? 'relative w-full h-full rounded-none border-0'
        : 'relative w-full aspect-video min-h-[220px] sm:min-h-[340px] rounded-2xl border border-white/[0.08] shadow-2xl';

  const rotatedViewportClass = fullscreen.isCssRotatedLandscape
    ? 'fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rotate-90 w-[100dvh] h-[100vw] z-[9999]'
    : 'relative flex-1 w-full h-full';

  const subtitles = engine.resolvedSource?.subtitles || [];
  const hasEpisodes = episodeNav.orderedEpisodes.length > 0;
  const errorMessage = engine.media.state.errorMessage;
  const canTryEmbedFallback = Boolean(
    engine.resolvedSource &&
      engine.resolvedSource.mode === 'video' &&
      engine.activeSource &&
      engine.activeSource.sourceNature === 'embed'
  );

  return (
    <div
      ref={containerRef}
      style={
        {
          '--vp-accent': theme.accent,
          '--vp-accent-hover': theme.accentHover,
          '--vp-accent-glow': theme.accentGlow,
          '--vp-accent-bg': theme.accentBg,
          '--vp-accent-border': theme.accentBorder,
        } as React.CSSProperties
      }
      className={`${containerSizeClass} bg-black overflow-hidden select-none flex flex-col`}
    >
      <div className={`${rotatedViewportClass} bg-black overflow-hidden flex flex-col`}>
      {/* Fallback Source Notification Banner */}
      {engine.fallbackNotice && (
        <div
          data-vp-control="true"
          className="absolute top-14 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full border border-[var(--vp-accent-border,rgba(59,130,246,0.4))] bg-[#0D1322]/95 px-3.5 py-1.5 text-xs text-white shadow-lg backdrop-blur-md max-w-[92%]"
        >
          <span className="truncate">{engine.fallbackNotice}</span>
          <button
            type="button"
            data-vp-control="true"
            onClick={engine.dismissFallbackNotice}
            aria-label="Fechar aviso"
            className="shrink-0 rounded-full p-0.5 text-slate-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Empty Sources State */}
      {!hasSources && (
        <div className="relative flex-1 flex items-center justify-center bg-[#090B10] p-6 text-center">
          {posterUrl && (
            <img
              src={proxiedImage(posterUrl)}
              alt={title}
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full object-cover opacity-20 blur-sm"
            />
          )}
          <div className="relative z-10 max-w-md space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-slate-300">
              <Tv className="h-6 w-6" />
            </div>
            <h3 className="text-base font-semibold text-white">
              Sem fonte disponível
            </h3>
            <p className="text-xs sm:text-sm text-slate-300">
              Após a solicitação, aguarde 1 dia ou 3
            </p>
            {onRequestContent && (
              <button
                type="button"
                data-vp-control="true"
                onClick={onRequestContent}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--vp-accent,#3b82f6)] px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:brightness-110 active:scale-95 transition-all touch-manipulation shadow-lg shadow-[var(--vp-accent-glow,rgba(59,130,246,0.4))]"
              >
                <Send className="h-4 w-4" />
                Solicitar vídeo
              </button>
            )}
          </div>
        </div>
      )}

      {/* External Embed Mode — Controls sit cleanly outside the iframe so zero click conflicts can occur */}
      {hasSources && isEmbedMode && engine.resolvedSource && (
        <div className="flex flex-col flex-1 w-full h-full bg-black">
          <EmbedControlBar
            title={title}
            subtitle={subtitle}
            compactEmbed={compactEmbed}
            detectedResolution={engine.media.state.detectedResolution}
            onBack={onBack}
            hasEpisodes={hasEpisodes}
            hasPrevEpisode={episodeNav.hasPrevEpisode}
            hasNextEpisode={episodeNav.hasNextEpisode}
            onPrevEpisode={episodeNav.goToPrevEpisode}
            onNextEpisode={episodeNav.goToNextEpisode}
            onOpenSheet={mobile.toggleSheet}
            isFullscreen={fullscreen.isFullscreen}
            onToggleFullscreen={() => void fullscreen.toggleFullscreen()}
            onToggleRotate={
              engine.capabilities.isTouchDevice
                ? () => void fullscreen.toggleManualRotation()
                : undefined
            }
          />

          <div className="relative flex-1 w-full bg-black overflow-hidden">
            <iframe
              key={`${engine.resolvedSource.sourceId}-${engine.resolvedSource.url}`}
              src={engine.resolvedSource.url}
              title={title}
              className="w-full h-full border-0"
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              allowFullScreen
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
        </div>
      )}

      {/* Native Video Playback Mode (MP4 / WebM / MKV / HLS M3U8) */}
      {hasSources && !isEmbedMode && (
        <div
          className="relative flex-1 w-full h-full bg-black overflow-hidden"
          onTouchStart={mobile.handleSurfaceTouchStart}
          onTouchMove={mobile.handleSurfaceTouchMove}
          onTouchEnd={mobile.handleSurfaceTouchEnd}
          onClick={mobile.handleSurfaceMouseClick}
          onMouseMove={mobile.handleSurfaceMouseMove}
        >
          <video
            ref={videoRef}
            poster={posterUrl || undefined}
            playsInline
            preload="metadata"
            crossOrigin="anonymous"
            className={`w-full h-full object-contain transition-[filter] duration-150 ${getBrightnessClass(
              engine.media.state.brightness
            )}`}
          >
            {subtitles.map((sub, idx) => (
              <track
                key={`${sub.url}-${idx}`}
                kind="subtitles"
                src={sub.url}
                srcLang={sub.lang || 'pt'}
                label={sub.label || sub.lang || `Legenda ${idx + 1}`}
                default={idx === engine.media.state.activeSubtitleIdx}
              />
            ))}
          </video>

          {/* Double-Tap Seek Feedback */}
          {mobile.seekFeedback && (
            <div
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-30 flex items-center gap-1.5 rounded-full bg-black/75 px-4 py-2 text-xs sm:text-sm font-semibold text-white backdrop-blur-sm ${
                mobile.seekFeedback.side === 'left' ? 'left-6' : 'right-6'
              }`}
            >
              {mobile.seekFeedback.side === 'left' ? (
                <>
                  <RotateCcw className="h-4 w-4" />-
                  {mobile.seekFeedback.seconds}s
                </>
              ) : (
                <>
                  +{mobile.seekFeedback.seconds}s
                  <RotateCw className="h-4 w-4" />
                </>
              )}
            </div>
          )}

          {/* Vertical Swipe Brightness/Volume Feedback */}
          {mobile.gestureFeedback && (
            <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 flex items-center gap-2 rounded-2xl bg-black/80 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white backdrop-blur-md">
              {mobile.gestureFeedback.type === 'brightness' ? (
                <>
                  <Sun className="h-4 w-4 text-amber-400" />
                  Brilho {Math.round(mobile.gestureFeedback.value * 100)}%
                </>
              ) : (
                <>
                  <Volume2 className="h-4 w-4 text-blue-400" />
                  Volume {Math.round(mobile.gestureFeedback.value * 100)}%
                </>
              )}
            </div>
          )}

          {/* Immediate Interactive Controls Overlay */}
          {!errorMessage && (mergedConfig.minimal ? (
            <MinimalControls
              mediaState={engine.media.state}
              controlsVisible={mobile.controlsVisible}
              isFullscreen={fullscreen.isFullscreen}
              isPlaying={isPlaying}
              onTogglePlay={engine.togglePlay}
              onSeekTo={engine.seekTo}
              onSeekBy={engine.seekBy}
              onVolumeChange={engine.media.setVolume}
              onToggleMute={engine.media.toggleMute}
              onToggleFullscreen={() => void fullscreen.toggleFullscreen()}
            />
          ) : (
            <VideoControlsOverlay
              title={title}
              subtitle={subtitle}
              compactEmbed={compactEmbed}
              controlsVisible={mobile.controlsVisible}
              isLocked={mobile.isLocked}
              showUnlockPrompt={mobile.showUnlockPrompt}
              mediaState={engine.media.state}
              capabilities={engine.capabilities}
              hasEpisodes={hasEpisodes}
              hasPrevEpisode={episodeNav.hasPrevEpisode}
              hasNextEpisode={episodeNav.hasNextEpisode}
              isFullscreen={fullscreen.isFullscreen}
              autoMutedByBrowser={engine.autoMutedByBrowser}
              seekStepSeconds={mergedConfig.seekStepSeconds}
              onBack={onBack}
              onTogglePlay={engine.togglePlay}
              onSeekTo={engine.seekTo}
              onSeekBy={engine.seekBy}
              onVolumeChange={engine.media.setVolume}
              onToggleMute={engine.media.toggleMute}
              onUnmuteAutoplay={engine.unmuteAutoplay}
              onPrevEpisode={episodeNav.goToPrevEpisode}
              onNextEpisode={episodeNav.goToNextEpisode}
              onToggleLock={() => mobile.setIsLocked((l) => !l)}
              onOpenSheet={mobile.toggleSheet}
              onTogglePip={() => void engine.togglePip()}
              onPromptCast={() => void engine.promptCast()}
              onToggleFullscreen={() => void fullscreen.toggleFullscreen()}
              onToggleRotate={
                engine.capabilities.isTouchDevice
                  ? () => void fullscreen.toggleManualRotation()
                  : undefined
              }
              onSetQuality={engine.setQuality}
            />
          ))}
        </div>
      )}

      {/* Error State Overlay */}
      {hasSources && errorMessage && (
        <PlayerErrorOverlay
          message={errorMessage}
          hasMultipleSources={engine.orderedSources.length > 1}
          canTryEmbedFallback={canTryEmbedFallback}
          onRetry={engine.retryPlayback}
          onNextSource={engine.switchToNextSource}
          onTryEmbedFallback={engine.switchToEmbedMode}
          onRequestContent={onRequestContent}
          activeSource={engine.activeSource}
        />
      )}

      {/* Sheets (Episodes only - Clutter removed) */}
      <PlayerSheets
        activeSheet={mobile.activeSheet}
        onClose={mobile.closeSheet}
        seasonNumbers={episodeNav.seasonNumbers}
        selectedSeasonTab={episodeNav.selectedSeasonTab}
        onSelectSeasonTab={episodeNav.setSelectedSeasonTab}
        episodesInSelectedSeason={episodeNav.episodesInSelectedSeason}
        currentEpisodeId={currentEpisodeId}
        onSelectEpisode={episodeNav.selectEpisode}
      />
      </div>
    </div>
  );
};
