import React, { useEffect, useState } from 'react';
import { Check, Copy, Play } from 'lucide-react';

const FALLBACK_DOMAIN = 'https://vagaplay.netlify.app';

function cleanDomain(d: string): string {
  if (!d) return FALLBACK_DOMAIN;
  if (d.includes('run.app')) return FALLBACK_DOMAIN;
  return d.replace(/\/+$/, '');
}

export const EmbedDocsPage: React.FC = () => {
  const [domain, setDomain] = useState(FALLBACK_DOMAIN);
  const [testId, setTestId] = useState('19995');
  const [testType, setTestType] = useState<'movie' | 'series'>('movie');
  const [testSeason, setTestSeason] = useState('1');
  const [testEpisode, setTestEpisode] = useState('1');
  const [previewUrl, setPreviewUrl] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/embed/config')
      .then((r) => r.json())
      .then((d) => setDomain(cleanDomain(d.domain || FALLBACK_DOMAIN)))
      .catch(() => setDomain(FALLBACK_DOMAIN));
  }, []);

  const baseDomain = cleanDomain(domain);

  // Conteúdos já no site, com ID TMDB, para testar.
  const [library, setLibrary] = useState<{ tmdbId: number; tmdbReal: boolean; title: string; mediaType: string; hasSources: boolean }[]>([]);
  useEffect(() => {
    fetch('/api/catalog')
      .then((r) => r.json())
      .then((d) => {
        const items = (d.items || d.media || d.data || []) as any[];
        const list = items
          .filter((i) => i.tmdbId || i.id)
          .map((i) => ({ tmdbId: Number(i.tmdbId || i.id), tmdbReal: Boolean(i.tmdbId), title: i.title, mediaType: i.mediaType, hasSources: (i.sourcesCount || 0) > 0 || (i.episodesCount || 0) > 0 }));
        setLibrary(list);
        // Start the tester on a title that actually exists, so "Testar Embed"
        // never falls back to an empty/home page.
        const first = list.find((i) => i.hasSources) || list[0];
        if (first) {
          setTestId(String(first.tmdbId));
          setTestType(first.mediaType === 'movie' ? 'movie' : 'series');
        }
      })
      .catch(() => {});
  }, []);

  // O preview usa a origem ATUAL (não o domínio de produção), para testar no mesmo site.
  const testOrigin = typeof window !== 'undefined' ? window.location.origin : baseDomain;

  // Filme e série/anime usam endpoints DIFERENTES.
  const generatedPath =
    testType === 'movie'
      ? `/filme/${testId.trim()}`
      : `/serie/${testId.trim()}/${testSeason || 1}/${testEpisode || 1}`;

  const fullEmbedUrl = `${baseDomain}${generatedPath}`;
  const fullTestUrl = `${testOrigin}${generatedPath}`;

  const iframeCode =
    `<iframe src="${fullEmbedUrl}" width="100%" height="100%" frameborder="0" ` +
    `allowfullscreen allow="autoplay; encrypted-media; picture-in-picture"></iframe>`;

  const responsiveCode =
    `<div style="position:relative;width:100%;padding-top:56.25%;">\n` +
    `  <iframe src="${fullEmbedUrl}" frameborder="0" allowfullscreen ` +
    `allow="autoplay; encrypted-media; picture-in-picture" ` +
    `style="position:absolute;inset:0;width:100%;height:100%;border:0;"></iframe>\n</div>`;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div className="mx-auto min-w-0 max-w-5xl space-y-6 pb-12 sm:space-y-10 sm:pb-16">
      <div className="space-y-2.5 border-b border-white/[0.08] pb-6 sm:pb-8">
        <p className="text-xs font-medium text-red-400">VagaPlay Embed API</p>
        <h1 className="font-display text-2xl font-bold text-white sm:text-4xl">
          Documentação Pública & Integração
        </h1>
        <p className="max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-base">
          O nosso player funciona <b>exclusivamente via iframe</b>. Monta a URL com o tipo,
          o <b>ID TMDB</b>, e — no caso de séries e animes — <b>temporada</b> e <b>episódio</b>.
          <b> Filme e série usam endpoints diferentes.</b> Sem chave de API nem token.
        </p>
      </div>

      <section className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6">
        <h2 className="font-display text-base font-semibold text-white sm:text-lg">Domínio Ativo</h2>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#090B10] px-3.5 py-2.5">
          <code className="break-all font-mono text-xs text-red-300 sm:text-sm">{baseDomain}</code>
          <button type="button" onClick={() => copyText('domain', baseDomain)} className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white">
            {copiedKey === 'domain' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            Copiar domínio
          </button>
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6">
        <h2 className="font-display text-base font-semibold text-white sm:text-lg">Integração simplificada</h2>
        <p className="text-xs text-slate-400">Basta montar a URL com o tipo, ID e, no caso de séries, temporada e episódio.</p>
        <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#090B10] p-3.5 font-mono text-xs text-slate-200">{`${baseDomain}/filme/{id_tmdb}\n${baseDomain}/serie/{id_tmdb}/{temporada}/{episodio}`}</pre>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2">
        <div className="min-w-0 space-y-4 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6">
          <h2 className="font-display text-base font-semibold text-white sm:text-lg">Player de Filmes</h2>
          <p className="text-xs text-slate-400">Retorna a página de reprodução em HTML pronta para iframe. ID TMDB do filme. (Também aceita <code>/embed/{'{id}'}</code>.)</p>
          <code className="block break-all rounded-lg border border-white/10 bg-[#090B10] p-2.5 font-mono text-xs text-slate-200">GET {baseDomain}/filme/{'{id_tmdb}'}</code>
          <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#090B10] p-3.5 font-mono text-xs text-slate-200">{`<iframe src="${baseDomain}/filme/19995" width="100%" height="100%" frameborder="0" allowfullscreen allow="autoplay; encrypted-media; picture-in-picture"></iframe>`}</pre>
        </div>

        <div className="min-w-0 space-y-4 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6">
          <h2 className="font-display text-base font-semibold text-white sm:text-lg">Player de Séries & Animes</h2>
          <p className="text-xs text-slate-400">ID TMDB da série/anime, temporada e episódio. Abre diretamente no episódio. (Também aceita <code>/embed/{'{id}'}/{'{s}'}/{'{e}'}</code>.)</p>
          <code className="block break-all rounded-lg border border-white/10 bg-[#090B10] p-2.5 font-mono text-xs text-slate-200">GET {baseDomain}/serie/{'{id_tmdb}'}/{'{temporada}'}/{'{episodio}'}</code>
          <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#090B10] p-3.5 font-mono text-xs text-slate-200">{`<iframe src="${baseDomain}/serie/86031/1/1" width="100%" height="100%" frameborder="0" allowfullscreen allow="autoplay; encrypted-media; picture-in-picture"></iframe>`}</pre>
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6">
        <h2 className="font-display text-base font-semibold text-white sm:text-lg">Responsivo (mobile + desktop)</h2>
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>Proporção 16:9 estável, sem layout shift</span>
          <button type="button" onClick={() => copyText('responsive', responsiveCode)} className="inline-flex items-center gap-1 text-red-400 hover:text-red-300">
            {copiedKey === 'responsive' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} Copiar
          </button>
        </div>
        <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#090B10] p-3.5 font-mono text-xs text-slate-200">{responsiveCode}</pre>
      </section>

      <section className="space-y-5 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white sm:text-xl">Testador Interativo</h2>
            <p className="mt-1 text-xs text-slate-400">Conteúdos ativos no site. Aceita ID TMDB, IMDb, ID interno e ID de episódio.</p>
          </div>
          <button type="button" onClick={() => setPreviewUrl(fullTestUrl)} className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-500">
            <Play className="h-3.5 w-3.5 fill-current" /> Testar Embed
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          {library.length > 0 && (
            <div className="sm:col-span-4">
              <label className="mb-1 block text-xs text-slate-400">Escolher conteúdo já no site (ID TMDB)</label>
              <select
                value=""
                onChange={(e) => {
                  const it = library.find((x) => `${x.mediaType}:${x.tmdbId}` === e.target.value);
                  if (!it) return;
                  setTestId(String(it.tmdbId));
                  setTestType(it.mediaType === 'movie' ? 'movie' : 'series');
                  setTestSeason('1');
                  setTestEpisode('1');
                }}
                className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs text-white"
              >
                <option value="">— Usar um título já no site ({library.length}) —</option>
                {library.map((it) => (
                  <option key={`${it.mediaType}:${it.tmdbId}`} value={`${it.mediaType}:${it.tmdbId}`}>
                    {it.title} · {it.mediaType === 'movie' ? 'Filme' : it.mediaType === 'anime' ? 'Anime' : 'Série'} · {it.tmdbReal ? 'TMDB' : 'ID'} {it.tmdbId}{it.hasSources ? '' : ' · sem fonte'}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs text-slate-400">Tipo (detetado automaticamente)</label>
            <select value={testType} onChange={(e) => setTestType(e.target.value as 'movie' | 'series')} className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs text-white">
              <option value="movie">Filme</option>
              <option value="series">Série / Anime</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">ID TMDB / ID do site</label>
            <input type="text" value={testId} onChange={(e) => setTestId(e.target.value)} placeholder="19995, 7256 (episódio)…" className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 font-mono text-xs text-white" />
            <p className="mt-1 text-[10px] leading-snug text-slate-500">Aceita TMDB, IMDb (tt…), ID do site e ID de episódio. O tipo (filme/série) é reconhecido pelo ID.</p>
          </div>
          {testType === 'series' && (
            <>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Temporada</label>
                <input type="number" min={1} value={testSeason} onChange={(e) => setTestSeason(e.target.value)} className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 font-mono text-xs tabular-nums text-white" />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Episódio</label>
                <input type="number" min={1} value={testEpisode} onChange={(e) => setTestEpisode(e.target.value)} className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 font-mono text-xs tabular-nums text-white" />
              </div>
            </>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Código HTML (iframe)</span>
            <button type="button" onClick={() => copyText('iframe', iframeCode)} className="inline-flex items-center gap-1 text-red-400 hover:text-red-300">
              {copiedKey === 'iframe' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} Copiar código
            </button>
          </div>
          <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#090B10] p-3.5 font-mono text-xs text-slate-200">{iframeCode}</pre>
        </div>

        {previewUrl && (
          <div className="aspect-video w-full overflow-hidden rounded-xl border border-white/10 bg-black">
            <iframe src={previewUrl} title="Teste VagaPlay Embed" className="h-full w-full border-0" allowFullScreen allow="autoplay; encrypted-media; picture-in-picture" />
          </div>
        )}
      </section>
    </div>
  );
};
