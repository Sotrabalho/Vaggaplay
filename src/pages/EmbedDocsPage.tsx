import React, { useEffect, useState } from 'react';
import { Check, Copy, Play } from 'lucide-react';

export const EmbedDocsPage: React.FC = () => {
  const [domain, setDomain] = useState('');
  const [testId, setTestId] = useState('19995');
  const [testType, setTestType] = useState<'movie' | 'series'>('movie');
  const [testSeason, setTestSeason] = useState('1');
  const [testEpisode, setTestEpisode] = useState('1');
  const [useDashFormat, setUseDashFormat] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/embed/config')
      .then((r) => r.json())
      .then((d) => {
        if (d.domain && !d.domain.includes('run.app')) {
          setDomain(d.domain);
        } else {
          setDomain('https://vagaplay.stream');
        }
      })
      .catch(() => setDomain('https://vagaplay.stream'));
  }, []);

  const baseDomain =
    domain && !domain.includes('run.app') ? domain : 'https://vagaplay.stream';

  const generatedPath =
    testType === 'movie'
      ? `/embed/${testId}`
      : useDashFormat
        ? `/embed/${testId}-${testSeason}-${testEpisode}`
        : `/embed/${testId}/${testSeason}/${testEpisode}`;

  const fullEmbedUrl = `${baseDomain}${generatedPath}`;
  const iframeCode = `<iframe src="${fullEmbedUrl}" width="100%" height="100%" allowfullscreen allow="autoplay; encrypted-media; picture-in-picture"></iframe>`;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div className="space-y-6 sm:space-y-10 pb-12 sm:pb-16 max-w-5xl mx-auto min-w-0">
      <div className="space-y-2.5 sm:space-y-3 border-b border-white/[0.08] pb-6 sm:pb-8">
        <p className="text-xs font-medium text-blue-400">
          VagaPlay Embed API
        </p>
        <h1 className="font-display text-2xl sm:text-4xl font-bold text-white">
          Documentação Pública & Integração
        </h1>
        <p className="text-xs sm:text-base text-slate-300 max-w-2xl leading-relaxed">
          Incorpore o player VagaPlay em sites externos usando identificadores TMDB ou IMDb.
          A resolução é automática, segura e nunca expõe tokens administrativos ou URLs privados.
        </p>
      </div>

      {/* Configured Domain */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6 space-y-3">
        <h2 className="font-display text-base sm:text-lg font-semibold text-white">
          Domínio Ativo da API
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#090B10] px-3.5 py-2.5 sm:px-4 sm:py-3">
          <code className="font-mono text-xs sm:text-sm text-blue-300 break-all">
            {baseDomain}
          </code>
          <button
            type="button"
            onClick={() => copyText('domain', baseDomain)}
            className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white"
          >
            {copiedKey === 'domain' ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            Copiar domínio
          </button>
        </div>
      </section>

      {/* Endpoints Reference */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        <div className="min-w-0 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6 space-y-4">
          <h2 className="font-display text-base sm:text-lg font-semibold text-white">
            Endpoints com TMDB ID
          </h2>
          <div className="space-y-3 text-xs">
            <div>
              <p className="text-slate-400 mb-1">Filme</p>
              <code className="block rounded-lg bg-[#090B10] border border-white/10 p-2.5 font-mono text-slate-200 break-all">
                {baseDomain}/embed/{'{tmdb_id}'}
              </code>
            </div>
            <div>
              <p className="text-slate-400 mb-1">Série ou Anime (barra)</p>
              <code className="block rounded-lg bg-[#090B10] border border-white/10 p-2.5 font-mono text-slate-200 break-all">
                {baseDomain}/embed/{'{tmdb_id}'}/{'{season_number}'}/{'{episode_number}'}
              </code>
            </div>
            <div>
              <p className="text-slate-400 mb-1">Adaptador de compatibilidade (hífen)</p>
              <code className="block rounded-lg bg-[#090B10] border border-white/10 p-2.5 font-mono text-slate-200 break-all">
                {baseDomain}/embed/{'{tmdb_id}'}-{'{season_number}'}-{'{episode_number}'}
              </code>
            </div>
          </div>
        </div>

        <div className="min-w-0 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6 space-y-4">
          <h2 className="font-display text-base sm:text-lg font-semibold text-white">
            Endpoints com IMDb ID
          </h2>
          <div className="space-y-3 text-xs">
            <div>
              <p className="text-slate-400 mb-1">Filme</p>
              <code className="block rounded-lg bg-[#090B10] border border-white/10 p-2.5 font-mono text-slate-200 break-all">
                {baseDomain}/embed/{'{imdb_id}'}
              </code>
            </div>
            <div>
              <p className="text-slate-400 mb-1">Série ou Anime (barra)</p>
              <code className="block rounded-lg bg-[#090B10] border border-white/10 p-2.5 font-mono text-slate-200 break-all">
                {baseDomain}/embed/{'{imdb_id}'}/{'{season_number}'}/{'{episode_number}'}
              </code>
            </div>
            <div>
              <p className="text-slate-400 mb-1">Adaptador de compatibilidade (hífen)</p>
              <code className="block rounded-lg bg-[#090B10] border border-white/10 p-2.5 font-mono text-slate-200 break-all">
                {baseDomain}/embed/{'{imdb_id}'}-{'{season_number}'}-{'{episode_number}'}
              </code>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Tester */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
              Testador Interativo de Embed
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Experimente com os conteúdos ativos usando identificadores TMDB ou IMDb cadastrados.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPreviewUrl(generatedPath)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 transition-colors"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Testar Embed
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Tipo</label>
            <select
              value={testType}
              onChange={(e) => setTestType(e.target.value as 'movie' | 'series')}
              className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs text-white"
            >
              <option value="movie">Filme</option>
              <option value="series">Série / Anime</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">TMDB ou IMDb ID</label>
            <input
              type="text"
              value={testId}
              onChange={(e) => setTestId(e.target.value)}
              placeholder="19995 ou tt0499549"
              className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs font-mono text-white"
            />
          </div>
          {testType === 'series' && (
            <>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Temporada</label>
                <input
                  type="number"
                  min={1}
                  value={testSeason}
                  onChange={(e) => setTestSeason(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Episódio</label>
                <input
                  type="number"
                  min={1}
                  value={testEpisode}
                  onChange={(e) => setTestEpisode(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>
            </>
          )}
        </div>

        {testType === 'series' && (
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={useDashFormat}
              onChange={(e) => setUseDashFormat(e.target.checked)}
              className="accent-blue-500"
            />
            Usar formato compatível com hífen ({'{id}-{season}-{episode}'})
          </label>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Código HTML de integração (iframe)</span>
            <button
              type="button"
              onClick={() => copyText('iframe', iframeCode)}
              className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
            >
              {copiedKey === 'iframe' ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              Copiar código
            </button>
          </div>
          <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#090B10] p-3.5 font-mono text-xs text-slate-200">
            {iframeCode}
          </pre>
        </div>

        {previewUrl && (
          <div className="aspect-video w-full overflow-hidden rounded-xl border border-white/10 bg-black">
            <iframe
              src={previewUrl}
              title="Teste VagaPlay Embed"
              className="h-full w-full border-0"
              allowFullScreen
              allow="autoplay; encrypted-media; picture-in-picture"
            />
          </div>
        )}
      </section>

      {/* Compatibility, Errors & Security */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        <div className="min-w-0 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6 space-y-3">
          <h2 className="font-display text-lg font-semibold text-white">
            Códigos de Estado & Erros
          </h2>
          <ul className="space-y-2 text-xs text-slate-300">
            <li>
              <code className="font-mono text-blue-300">MISSING_IDENTIFIER</code> — Identificador ausente no pedido.
            </li>
            <li>
              <code className="font-mono text-blue-300">INVALID_IDENTIFIER</code> — Formato inválido (use número TMDB ou IMDb <code className="font-mono">tt...</code>).
            </li>
            <li>
              <code className="font-mono text-blue-300">CONTENT_NOT_FOUND</code> — Título não encontrado ou privado na biblioteca.
            </li>
            <li>
              <code className="font-mono text-blue-300">EPISODE_NOT_FOUND</code> — Temporada ou episódio indisponível.
            </li>
            <li>
              <code className="font-mono text-blue-300">NO_VALID_SOURCES</code> — Sem fontes ativas compatíveis.
            </li>
          </ul>
        </div>

        <div className="min-w-0 rounded-2xl border border-white/[0.08] bg-[#111520] p-4 sm:p-6 space-y-3">
          <h2 className="font-display text-lg font-semibold text-white">
            Regras de Segurança & Limitações
          </h2>
          <ul className="space-y-2 text-xs text-slate-300 leading-relaxed">
            <li>· Nenhuma credencial administrativa, chave de API ou token privado é exposto pelo endpoint público.</li>
            <li>· Fontes desativadas, rascunhos ou itens com visibilidade privada são automaticamente bloqueados.</li>
            <li>· Reprodução adaptativa suporta MP4, WebM e HLS (M3U8) via adaptador integrado; MKV depende dos codecs do browser.</li>
          </ul>
        </div>
      </section>
    </div>
  );
};
