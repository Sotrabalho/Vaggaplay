import React from 'react';
import { Settings } from 'lucide-react';
import { QualityLevel } from '../types';

function qualityBadge(height?: number): string | null {
  if (!height) return null;
  if (height >= 2160) return '4K';
  if (height >= 1440) return '2K';
  if (height >= 1080) return 'Full HD';
  if (height >= 720) return 'HD';
  return null;
}

export interface QualitySelectorProps {
  qualities: QualityLevel[];
  currentQuality: number; // -1 = AUTO
  detectedResolution: string;
  onSetQuality: (index: number) => void;
  /** Quando a fonte externa não permite controlar a qualidade. */
  supported?: boolean;
  className?: string;
}

/**
 * Seletor de qualidade real.
 * - AUTO por defeito (-1).
 * - Só mostra resoluções que a fonte tem mesmo.
 * - Seleção manual desliga a adaptação automática; voltar a AUTO reativa.
 */
export const QualitySelector: React.FC<QualitySelectorProps> = ({
  qualities,
  currentQuality,
  detectedResolution,
  onSetQuality,
  supported = true,
  className = '',
}) => {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const sorted = React.useMemo(
    () => [...qualities].sort((a, b) => (a.height ?? 0) - (b.height ?? 0)),
    [qualities]
  );

  const canSelect = supported && sorted.length > 0;
  const isAuto = currentQuality < 0;
  const activeLabel = isAuto
    ? `AUTO${detectedResolution && detectedResolution !== 'Auto' ? ` (${detectedResolution})` : ''}`
    : sorted.find((q) => q.index === currentQuality)?.label || detectedResolution || '';

  // Fontes externas / sem níveis reais: não criamos botão decorativo.
  if (!canSelect) return null;

  return (
    <div className={`relative ${className}`} ref={ref}>
      <button
        type="button"
        data-vp-control="true"
        onClick={() => setOpen((v) => !v)}
        aria-label="Qualidade de vídeo"
        aria-expanded={open}
        title={`Qualidade: ${activeLabel}`}
        className="flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-2.5 text-white transition hover:bg-white/15 active:scale-95 touch-manipulation backdrop-blur-md"
      >
        <Settings className="h-4 w-4" />
        <span className="text-[11px] font-bold tabular-nums">{activeLabel}</span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute bottom-12 right-0 z-50 min-w-[180px] overflow-hidden rounded-xl border border-white/10 bg-[#0B0D11]/95 p-1 shadow-2xl backdrop-blur-md animate-in fade-in zoom-in-95"
        >
          <button
            role="menuitemradio"
            aria-checked={isAuto}
            onClick={() => { onSetQuality(-1); setOpen(false); }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition hover:bg-white/10 ${isAuto ? 'bg-[var(--vp-accent,#ef4444)]/20 text-white' : 'text-slate-300'}`}
          >
            <span className="font-semibold">Automático</span>
            {isAuto && <span className="text-[10px] tabular-nums text-[var(--vp-accent,#ef4444)]">{detectedResolution}</span>}
          </button>

          {sorted.map((q) => {
            const selected = !isAuto && q.index === currentQuality;
            const badge = qualityBadge(q.height);
            return (
              <button
                key={q.index}
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => { onSetQuality(q.index); setOpen(false); }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition hover:bg-white/10 ${selected ? 'bg-[var(--vp-accent,#ef4444)]/20 text-white' : 'text-slate-300'}`}
              >
                <span className="font-semibold">{q.label}</span>
                {badge && <span className="text-[10px] font-bold text-[var(--vp-accent,#ef4444)]">{badge}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
