import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FastForward,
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
import { Advertisement } from '../types/vagaplay';
import { useEpisodeNavigation } from './useEpisodeNavigation';
import { useFullscreenOrientation } from './useFullscreenOrientation';
import { useMobileAdaptation, isInteractiveControlTarget } from './useMobileAdaptation';
import { usePlaybackEngine } from './usePlaybackEngine';
import { useArtworkTheme } from './useArtworkTheme';
import { EmbedControlBar, VideoControlsOverlay } from './components/PlayerControls';
import { PlayerErrorOverlay } from './components/PlayerErrorOverlay';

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

function extractAdClickUrl(ad: Advertisement | undefined): string | null {
  if (!ad) return null;
  const direct = (ad.targetUrl || '').trim();
  if (/^https?:\/\//i.test(direct)) return direct;
  const html = (ad.htmlCode || '').trim();
  if (!html) return null;
  const hrefMatch = html.match(/href\s*=\s*["'](https?:\/\/[^"'\s<>]+)["']/i);
  if (hrefMatch?.[1]) return hrefMatch[1];
  const openMatch = html.match(/window\.open\(\s*["'](https?:\/\/[^"'\s<>]+)["']/i);
  if (openMatch?.[1]) return openMatch[1];
  return null;
}

function buildSandboxedPlayerAdDoc(rawCode: string): string {
  const trimmed = rawCode.trim();
  const hasHtmlTag = /<[a-z][\s\S]*>/i.test(trimmed);
  const bodyContent = hasHtmlTag ? trimmed : `<script>${trimmed}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8" /><base target="_blank" /></head><body style="margin:0;padding:0;width:100vw;height:100vh;background:transparent;cursor:pointer;overflow:hidden;">${bodyContent}<script>document.addEventListener('click',function(){try{window.parent.postMessage({type:'vp-player-ad-triggered'},'*');}catch(e){}},true);</script></body></html>`;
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
  disableAds = false,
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
  const errorMessage = engine.media.state.errorMessage;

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
  const canTryEmbedFallback = Boolean(
    engine.resolvedSource &&
      engine.resolvedSource.mode === 'video' &&
      engine.activeSource &&
      engine.activeSource.sourceNature === 'embed'
  );

  // Full-player Ad Overlay state (re-arms every playerAdCooldownSeconds, default 30s)
  const isAdminRoute =
    typeof window !== 'undefined' &&
    window.location.pathname.startsWith('/admin');
  const adsDisabled = disableAds || isAdminRoute;

  const [playerAds, setPlayerAds] = useState<Advertisement[]>([]);
  const [adCooldownSeconds, setAdCooldownSeconds] = useState<number>(30);
  const [adArmed, setAdArmed] = useState<boolean>(true);
  const [adCycleIdx, setAdCycleIdx] = useState<number>(0);
  const adRearmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (adsDisabled) return;
    let active = true;
    fetch('/api/ads/public?placement=watch_only', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const list: Advertisement[] = Array.isArray(data.ads)
          ? data.ads.filter(
              (ad: Advertisement) =>
                Boolean(ad.targetUrl && ad.targetUrl.trim()) ||
                Boolean(ad.htmlCode && ad.htmlCode.trim())
            )
          : [];
        setPlayerAds(list);
        const rawCd = Number(data.playerAdCooldownSeconds);
        if (Number.isFinite(rawCd) && rawCd >= 1) {
          setAdCooldownSeconds(Math.min(3600, Math.round(rawCd)));
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [adsDisabled]);

  useEffect(() => {
    return () => {
      if (adRearmTimerRef.current !== null) {
        window.clearTimeout(adRearmTimerRef.current);
      }
    };
  }, []);

  const disarmAndScheduleAd = useCallback(() => {
    setAdArmed(false);
    setAdCycleIdx((prev) => prev + 1);
    if (adRearmTimerRef.current !== null) {
      window.clearTimeout(adRearmTimerRef.current);
    }
    const delayMs = Math.max(1, adCooldownSeconds) * 1000;
    adRearmTimerRef.current = window.setTimeout(() => {
      adRearmTimerRef.current = null;
      setAdArmed(true);
    }, delayMs);
  }, [adCooldownSeconds]);

  useEffect(() => {
    if (adsDisabled || !adArmed || playerAds.length === 0) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data && e.data.type === 'vp-player-ad-triggered') {
        disarmAndScheduleAd();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [adArmed, adsDisabled, disarmAndScheduleAd, playerAds.length]);

  const activePlayerAd = useMemo(() => {
    if (adsDisabled || playerAds.length === 0) return undefined;
    return playerAds[adCycleIdx % playerAds.length];
  }, [adCycleIdx, adsDisabled, playerAds]);

  const activeAdClickUrl = useMemo(
    () => extractAdClickUrl(activePlayerAd),
    [activePlayerAd]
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
                src={posterUrl}
                alt={title}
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

        {/* External Embed Mode */}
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
              isFullscreen={fullscreen.isFullscreen}
              onToggleFullscreen={() => void fullscreen.toggleFullscreen()}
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

        {/* Native Video Playback Mode */}
        {hasSources && !isEmbedMode && (
          <div
            className="relative flex-1 w-full h-full bg-black overflow-hidden"
            onTouchStart={mobile.handleSurfaceTouchStart}
            onTouchMove={mobile.handleSurfaceTouchMove}
            onTouchEnd={mobile.handleSurfaceTouchEnd}
            onTouchCancel={mobile.handleSurfaceTouchCancel}
            onMouseDown={mobile.handleSurfaceMouseDown}
            onMouseUp={mobile.handleSurfaceMouseUp}
            onMouseLeave={mobile.handleSurfaceMouseLeave}
            onClick={mobile.handleSurfaceMouseClick}
            onMouseMove={mobile.handleSurfaceMouseMove}
            onContextMenu={(e) => {
              if (!isInteractiveControlTarget(e.target)) {
                e.preventDefault();
              }
            }}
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

            {/* Continuous Hold-to-Advance Indicator (Stops immediately on release) */}
            {mobile.holdSeekState?.active && (
              <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 rounded-full border border-white/20 bg-black/85 px-4 py-1.5 text-xs font-mono font-bold tabular-nums text-white shadow-2xl backdrop-blur-md">
                <FastForward className="h-4 w-4 text-amber-400" />
                <span>Avançar</span>
                <span className="text-amber-300">
                  +{mobile.holdSeekState.secondsAdded}s
                </span>
              </div>
            )}

            {/* Double-Tap Seek Feedback (Clean Text Only, No Preview Images) */}
            {mobile.seekFeedback && !mobile.holdSeekState?.active && (
              <div
                className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-30 flex items-center gap-1.5 rounded-full border border-white/20 bg-black/85 px-3.5 py-2 text-xs font-mono font-bold tabular-nums text-white shadow-2xl backdrop-blur-md ${
                  mobile.seekFeedback.side === 'left'
                    ? 'left-4 sm:left-8'
                    : 'right-4 sm:right-8'
                }`}
              >
                {mobile.seekFeedback.side === 'left' ? (
                  <>
                    <RotateCcw className="h-4 w-4" />
                    <span>-{mobile.seekFeedback.seconds}s</span>
                  </>
                ) : (
                  <>
                    <span>+{mobile.seekFeedback.seconds}s</span>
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

            {/* Legacy VagaPlay Controls Overlay */}
            {!errorMessage && (
              <VideoControlsOverlay
                title={title}
                subtitle={subtitle}
                compactEmbed={compactEmbed}
                controlsVisible={mobile.controlsVisible}
                isLocked={mobile.isLocked}
                showUnlockPrompt={mobile.showUnlockPrompt}
                isCssRotatedLandscape={fullscreen.isCssRotatedLandscape}
                mediaState={engine.media.state}
                capabilities={engine.capabilities}
                sources={engine.orderedSources}
                activeSourceId={engine.activeSource?.id || null}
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
                onSelectQuality={engine.setQuality}
                onSelectSource={engine.selectSource}
                onVolumeChange={engine.media.setVolume}
                onToggleMute={engine.media.toggleMute}
                onUnmuteAutoplay={engine.unmuteAutoplay}
                onPrevEpisode={episodeNav.goToPrevEpisode}
                onNextEpisode={episodeNav.goToNextEpisode}
                onToggleLock={() => mobile.setIsLocked((l) => !l)}
                onTogglePip={() => void engine.togglePip()}
                onPromptCast={() => void engine.promptCast()}
                onToggleFullscreen={() => void fullscreen.toggleFullscreen()}
              />
            )}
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

        {/* Full-Player Clickable Ad Overlay (covers all sides of the player; re-arms after configured seconds) */}
        {!adsDisabled && hasSources && adArmed && activePlayerAd && (
          activeAdClickUrl ? (
            <a
              href={activeAdClickUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              data-vp-control="true"
              aria-label="Abrir anúncio"
              onClick={() => {
                disarmAndScheduleAd();
                if (!isPlaying && !isEmbedMode) {
                  engine.togglePlay();
                }
              }}
              className="absolute inset-0 z-[45] block cursor-pointer bg-transparent"
            />
          ) : (
            <div
              data-vp-control="true"
              onClick={() => disarmAndScheduleAd()}
              className="absolute inset-0 z-[45] cursor-pointer bg-transparent"
            >
              <iframe
                title={`Anúncio ${activePlayerAd.id}`}
                sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-top-navigation-by-user-activation"
                referrerPolicy="no-referrer"
                srcDoc={buildSandboxedPlayerAdDoc(activePlayerAd.htmlCode)}
                className="h-full w-full border-0 bg-transparent"
              />
            </div>
          )
        )}
      </div>
    </div>
  );
};
