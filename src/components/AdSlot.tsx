import React, { useEffect, useMemo, useState } from 'react';
import { Advertisement } from '../types/vagaplay';

interface AdSlotProps {
  placement: 'global' | 'watch_only';
  className?: string;
}

function buildSandboxedAdDoc(rawCode: string): string {
  const trimmed = rawCode.trim();
  const hasHtmlTag = /<[a-z][\s\S]*>/i.test(trimmed);
  const bodyContent = hasHtmlTag ? trimmed : `<script>${trimmed}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8" /><base target="_blank" /></head><body style="margin:0;padding:0;background:transparent;color:#e2e8f0;font-family:sans-serif;display:flex;align-items:center;justify-content:center;overflow:hidden;">${bodyContent}</body></html>`;
}

export const AdSlot: React.FC<AdSlotProps> = ({ placement, className = '' }) => {
  const [ads, setAds] = useState<Advertisement[]>([]);
  const isAdminRoute =
    typeof window !== 'undefined' &&
    window.location.pathname.startsWith('/admin');

  useEffect(() => {
    if (isAdminRoute || placement !== 'watch_only') return;
    let active = true;
    fetch(`/api/ads/public?placement=${encodeURIComponent(placement)}`, {
      cache: 'no-store',
    })
      .then((r) => r.json())
      .then((data) => {
        if (active && Array.isArray(data.ads)) {
          setAds(data.ads);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAdminRoute, placement]);

  const watchAds = useMemo(() => {
    if (isAdminRoute || placement !== 'watch_only') return [];
    return ads.filter(
      (ad) =>
        (ad.placement === 'watch_only' || ad.placement === 'global') &&
        (ad.adType === 'pop_under' || ad.adType === 'direct_link') &&
        Boolean(ad.htmlCode && ad.htmlCode.trim())
    );
  }, [ads, isAdminRoute, placement]);

  if (isAdminRoute || watchAds.length === 0) {
    return null;
  }

  return (
    <div className={`space-y-3 ${className}`}>
      {watchAds.map((ad) => (
        <div
          key={ad.id}
          className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#12151C]"
        >
          <iframe
            title={`Publicidade ${ad.id}`}
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-top-navigation-by-user-activation"
            referrerPolicy="no-referrer"
            srcDoc={buildSandboxedAdDoc(ad.htmlCode || '')}
            className="w-full min-h-[72px] h-24 border-0"
          />
        </div>
      ))}
    </div>
  );
};
