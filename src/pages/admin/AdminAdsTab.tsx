import React, { useEffect, useState } from 'react';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Advertisement } from '../../types/vagaplay';

const AD_TYPE_LABELS: Record<string, string> = {
  pop_under: 'Pop Under',
  direct_link: 'Link direto',
};

export const AdminAdsTab: React.FC = () => {
  const { authFetch } = useAuth();
  const [ads, setAds] = useState<Advertisement[]>([]);
  const [internalName, setInternalName] = useState('');
  const [adType, setAdType] = useState<'pop_under' | 'direct_link'>('pop_under');
  const [codeOrUrl, setCodeOrUrl] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAds = async () => {
    const resp = await authFetch('/api/admin/ads');
    if (resp.ok) {
      const data = await resp.json();
      setAds(data.ads || []);
    }
  };

  useEffect(() => {
    loadAds();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const trimmed = codeOrUrl.trim();
    if (!trimmed) {
      setErrorMsg('Insira um código de anúncio ou URL direta.');
      return;
    }

    const resp = await authFetch('/api/admin/ads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        internalName,
        adType,
        placement: 'watch_only',
        codeOrUrl: trimmed,
        isActive: true,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Erro ao criar anúncio.');
    } else {
      setInternalName('');
      setCodeOrUrl('');
      await loadAds();
    }
  };

  const toggleAd = async (ad: Advertisement) => {
    await authFetch(`/api/admin/ads/${ad.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !ad.isActive }),
    });
    await loadAds();
  };

  const deleteAd = async (id: number) => {
    await authFetch(`/api/admin/ads/${id}`, { method: 'DELETE' });
    await loadAds();
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3 text-xs text-emerald-300">
        <ShieldCheck className="h-4 w-4 shrink-0" />
        <span>
          Os anúncios são exibidos exclusivamente na página de reprodução (Apenas no Assistir) em sandbox isolada e aceitam qualquer código HTML/Script ou URL direta.
        </span>
      </div>

      <section className="rounded-2xl border border-white/[0.08] bg-[#12151C] p-6 space-y-5">
        <h2 className="font-display text-lg font-semibold text-white">
          Configurar Anúncio
        </h2>

        <form onSubmit={handleCreate} className="grid sm:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Nome interno *</label>
            <input
              type="text"
              required
              value={internalName}
              onChange={(e) => setInternalName(e.target.value)}
              placeholder="Ex: Pop Under Principal"
              className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Tipo de propaganda</label>
            <select
              value={adType}
              onChange={(e) =>
                setAdType(e.target.value as 'pop_under' | 'direct_link')
              }
              className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-white"
            >
              <option value="pop_under">Pop Under</option>
              <option value="direct_link">Link direto</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Local de exibição</label>
            <select
              value="watch_only"
              disabled
              aria-label="Local de exibição"
              className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-slate-200"
            >
              <option value="watch_only">Apenas no Assistir</option>
            </select>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-slate-400 mb-1">
              Código ou URL do anúncio *
            </label>
            <textarea
              rows={4}
              required
              value={codeOrUrl}
              onChange={(e) => setCodeOrUrl(e.target.value)}
              placeholder={'Cole aqui o código (<script>...</script>, HTML/iframe) ou a URL direta (https://...)'}
              className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2.5 font-mono text-white resize-y"
            />
          </div>

          {errorMsg && (
            <p className="sm:col-span-3 text-rose-400">{errorMsg}</p>
          )}

          <div className="sm:col-span-3 flex justify-end">
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-5 py-2 font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Plus className="h-4 w-4" />
              Guardar Anúncio
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl border border-white/[0.08] bg-[#12151C] overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.08]">
          <h3 className="font-display text-base font-semibold text-white">
            Anúncios Registados ({ads.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] text-slate-400">
              <tr>
                <th className="px-4 py-3 font-medium">Nome Interno</th>
                <th className="px-4 py-3 font-medium">Tipo</th>
                <th className="px-4 py-3 font-medium">Local</th>
                <th className="px-4 py-3 font-medium">Código / URL</th>
                <th className="px-4 py-3 font-medium">Estado</th>
                <th className="px-4 py-3 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {ads.map((ad) => (
                <tr key={ad.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-medium text-white">
                    {ad.internalName}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {AD_TYPE_LABELS[ad.adType] || 'Link direto'}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    Apenas no Assistir
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-400 max-w-xs truncate">
                    {ad.targetUrl || ad.htmlCode || '—'}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => toggleAd(ad)}
                      className={`font-medium ${
                        ad.isActive ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {ad.isActive ? 'Ativo' : 'Desativado'}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => deleteAd(ad.id)}
                      className="text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5 inline" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
