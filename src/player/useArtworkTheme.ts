import { useEffect, useState } from 'react';

export interface ArtworkTheme {
  accent: string;
  accentHover: string;
  accentGlow: string;
  accentBg: string;
  accentBorder: string;
  accentRgb: string;
}

// Identidade VagaPlay: preto + vermelho em todo o player.
const BRAND_THEME: ArtworkTheme = {
  accent: '#EF4444',
  accentHover: '#DC2626',
  accentGlow: 'rgba(239, 68, 68, 0.5)',
  accentBg: 'rgba(239, 68, 68, 0.16)',
  accentBorder: 'rgba(239, 68, 68, 0.38)',
  accentRgb: '239, 68, 68',
};

const DEFAULT_THEME: ArtworkTheme = BRAND_THEME;

const themeCache = new Map<string, ArtworkTheme>();

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  h /= 360;
  s /= 100;
  l /= 100;
  let r: number, g: number, b: number;

  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  };
}

function toHex(val: number): string {
  const hex = Math.max(0, Math.min(255, Math.round(val))).toString(16);
  return hex.length === 1 ? `0${hex}` : hex;
}

function buildThemeFromHsl(_h: number, _s: number): ArtworkTheme {
  // Mantemos a identidade da marca; antes a cor vinha da capa do filme.
  return BRAND_THEME;
}

function hashStringToTheme(_str: string): ArtworkTheme {
  return BRAND_THEME;
}

export function useArtworkTheme(
  posterUrl?: string | null,
  fallbackTitle?: string
): ArtworkTheme {
  const [theme, setTheme] = useState<ArtworkTheme>(() => {
    if (posterUrl && themeCache.has(posterUrl)) {
      return themeCache.get(posterUrl)!;
    }
    if (fallbackTitle) {
      return hashStringToTheme(fallbackTitle);
    }
    return DEFAULT_THEME;
  });

  useEffect(() => {
    if (!posterUrl) {
      if (fallbackTitle) {
        setTheme(hashStringToTheme(fallbackTitle));
      } else {
        setTheme(DEFAULT_THEME);
      }
      return;
    }

    if (themeCache.has(posterUrl)) {
      setTheme(themeCache.get(posterUrl)!);
      return;
    }

    let active = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = posterUrl;

    img.onload = () => {
      if (!active) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          throw new Error('Canvas not available');
        }

        ctx.drawImage(img, 0, 0, 24, 24);
        const imgData = ctx.getImageData(0, 0, 24, 24).data;

        let bestH = 215;
        let bestS = 80;
        let highestScore = -1;

        for (let i = 0; i < imgData.length; i += 4) {
          const r = imgData[i];
          const g = imgData[i + 1];
          const b = imgData[i + 2];
          const a = imgData[i + 3];

          if (a < 128) continue;
          const { h, s, l } = rgbToHsl(r, g, b);

          // Discard dark muddy pixels, extreme highlights, or grays
          if (l < 18 || l > 82 || s < 22) continue;

          // Prefer vivid, moderately saturated colors with good luminescence
          const score = s * (1 - Math.abs((l - 54) / 50));
          if (score > highestScore) {
            highestScore = score;
            bestH = h;
            bestS = s;
          }
        }

        const generated =
          highestScore > 0
            ? buildThemeFromHsl(bestH, bestS)
            : fallbackTitle
              ? hashStringToTheme(fallbackTitle)
              : DEFAULT_THEME;

        themeCache.set(posterUrl, generated);
        if (active) setTheme(generated);
      } catch {
        // Fallback on CORS taint
        const fallback = fallbackTitle
          ? hashStringToTheme(fallbackTitle)
          : DEFAULT_THEME;
        themeCache.set(posterUrl, fallback);
        if (active) setTheme(fallback);
      }
    };

    img.onerror = () => {
      if (!active) return;
      const fallback = fallbackTitle
        ? hashStringToTheme(fallbackTitle)
        : DEFAULT_THEME;
      themeCache.set(posterUrl, fallback);
      setTheme(fallback);
    };

    return () => {
      active = false;
    };
  }, [fallbackTitle, posterUrl]);

  return theme;
}
