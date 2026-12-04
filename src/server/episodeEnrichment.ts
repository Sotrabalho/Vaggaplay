import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { episodes } from '../db/schema.ts';

/**
 * Episode metadata enrichment.
 *
 * Titles imported from embed providers are often just "Episódio 1",
 * "Episódio 2"... and every episode reuses the series poster as thumbnail.
 * This module fills real episode titles, synopses and distinct stills using a
 * keyless public metadata API. TMDB (when configured) is tried first in
 * server.ts; this is the fallback so the feature also works without a key.
 */

export interface EpisodeEnrichMedia {
  id: number;
  title: string;
  originalTitle?: string | null;
  mediaType: string;
  releaseYear?: number | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
}

interface TvmazeEpisode {
  season: number;
  number: number;
  name: string;
  summary?: string | null;
  runtime?: number | null;
  image?: { medium?: string; original?: string } | null;
}

interface TvmazeShow {
  id: number;
  name: string;
  premiered?: string | null;
  image?: { medium?: string; original?: string } | null;
  _embedded?: { episodes?: TvmazeEpisode[] };
}

const TVMAZE_BASE = 'https://api.tvmaze.com';
const SHOW_CACHE_TTL = 1000 * 60 * 60 * 6;
const showCache = new Map<string, { show: TvmazeShow | null; at: number }>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Cloud Postgres poolers (Supabase, Neon) occasionally drop a pooled socket.
 * Retrying a couple of times turns a transient drop into a successful write
 * instead of losing the enrichment for 30 minutes.
 */
async function withDbRetry<T>(operation: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await delay(400 * (attempt + 1));
    }
  }
  throw lastError;
}

// Episode titles from TVMaze arrive in the original language (usually English).
// The catalogue is Portuguese, so titles are localized through a keyless
// translation endpoint. TMDB (when configured) already returns pt-PT and takes
// priority, so this is only the fallback path.
const translationCache = new Map<string, string>();

async function translateTitles(titles: string[]): Promise<string[]> {
  if (titles.length === 0) return [];

  const result = [...titles];
  const pending: Array<{ index: number; text: string }> = [];
  titles.forEach((title, index) => {
    const cached = translationCache.get(title);
    if (cached) result[index] = cached;
    else pending.push({ index, text: title });
  });

  // Titles are translated one by one. Batches are tempting but unreliable: the
  // detector treats a mixed list as Portuguese and leaves the English names
  // untouched, which is exactly what happened with The Walking Dead.
  const CONCURRENCY = 4;
  let cursor = 0;
  async function worker() {
    while (true) {
      const position = cursor;
      cursor += 1;
      if (position >= pending.length) return;
      const entry = pending[position];
      const single = await translateOne(entry.text, 'pt');
      if (single) {
        result[entry.index] = single;
        translationCache.set(entry.text, single);
      }
      await delay(90);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  return result;
}

async function translateOne(text: string, target: 'pt' | 'en'): Promise<string | null> {
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${target}&dt=t&q=` +
    encodeURIComponent(text);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return translateWithMyMemory(text, target);
    const data = (await response.json()) as unknown;
    const chunks =
      Array.isArray(data) && Array.isArray((data as unknown[])[0])
        ? ((data as unknown[])[0] as Array<unknown>)
        : [];
    const out = chunks
      .map((chunk) => (Array.isArray(chunk) ? String(chunk[0] ?? '') : ''))
      .join('')
      .trim();
    return out || null;
  } catch {
    return translateWithMyMemory(text, target);
  } finally {
    clearTimeout(timer);
  }
}

// Fallback used when the main translator throttles automated requests (HTTP
// 429). MyMemory is keyless and good enough for short episode titles.
async function translateWithMyMemory(text: string, target: 'pt' | 'en'): Promise<string | null> {
  const langpair = target === 'pt' ? 'en|pt-PT' : 'pt|en';
  const url =
    'https://api.mymemory.translated.net/get?q=' +
    encodeURIComponent(text) +
    '&langpair=' +
    encodeURIComponent(langpair);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'VagaPlay/1.0' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      responseData?: { translatedText?: string };
    };
    const out = String(data?.responseData?.translatedText || '').trim();
    if (!out || /^MYMEMORY WARNING/i.test(out)) return null;
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Localizes already-enriched TVMaze titles to Portuguese. Used for series that
 * were enriched before the translation fallback existed.
 */
export async function translateEpisodeTitlesToPortuguese(mediaId: number): Promise<number> {
  const list = await withDbRetry(() =>
    db.select().from(episodes).where(eq(episodes.mediaItemId, mediaId))
  );

  const targets = list.filter((episode) => looksEnglishTitle(episode.title));
  if (targets.length === 0) return 0;

  let changed = 0;
  const translated = await translateTitles(targets.map((episode) => episode.title.trim()));
  for (let index = 0; index < targets.length; index += 1) {
    const next = translated[index];
    if (next && next !== targets[index].title) {
      await withDbRetry(() =>
        db.update(episodes).set({ title: next }).where(eq(episodes.id, targets[index].id))
      );
      changed += 1;
    }
  }
  return changed;
}

function normalize(value: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "Episódio 3", "Episode 3", "EP 3" or empty. */
export function isGenericEpisodeTitle(value: string | null | undefined): boolean {
  const title = (value || '').trim();
  if (!title) return true;
  return /^(?:epis[oó]dio|episode|ep)\s*\.?\s*\d+$/i.test(title);
}

// Most catalogue titles are already Portuguese, so only titles that clearly
// read as English are ever sent to the translator. Ambiguous PT/EN words
// ("a", "no", "do", "as", "e", "so") are intentionally absent.
const ENGLISH_ONLY_WORDS = new Set<string>([
  'the','of','to','and','in','on','for','with','my','your','you','is','are','was','were',
  'it','this','that','at','by','from','not','what','when','who','how','why','all','one','two',
  'we','they','he','she','his','her','our','their','have','has','had','does','did','will',
  'would','can','could','should','up','out','down','over','again','here','there','then','than',
  'if','but','because','just','never','always','love','night','home','world','man','woman',
  'girl','boy','city','time','war','fire','water','king','queen','bye','gone','got','tell',
  'say','said','know','think','want','need','make','made','take','took','come','came','see',
  'saw','look','way','thing','things','life','death','dead','new','old','last','first','good',
  'bad','big','small','little','long','great','best','better','more','most','some','any',
  'every','each','other','into','about','after','before','between','under','through','during',
  'without','against','among','own','same','both','few','many','much','such','only','very',
  'too','also','back','still','even','ever','once','twice','yes','okay','ok','hey','hello',
  'goodbye','whom','whose','which','while','until','unless','though','although','yet',
]);

export function looksEnglishTitle(value: string | null | undefined): boolean {
  const title = (value || '').trim();
  if (!title || isGenericEpisodeTitle(title)) return false;
  if (/[ãõçáéíóúâêôà]/i.test(title)) return false;
  const words = title.toLowerCase().split(/[^a-z]+/i).filter(Boolean);
  return words.some((word) => ENGLISH_ONLY_WORDS.has(word));
}

// TVMaze serves the same still at several sizes. Thumbnails are ~80px wide, so
// the medium landscape variant (≈13 KB) loads far faster than the original
// untouched one (≈300 KB) without any visible quality loss.
function optimizeTvmazeThumb(url: string): string {
  return url.replace('/original_untouched/', '/medium_landscape/');
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchJson(url: string, attempt = 0): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'VagaPlay/1.0 (+https://vagaplay.netlify.app)',
      },
      signal: controller.signal,
    });
    // TVMaze throttles bursts with HTTP 429. Back off and retry so a busy
    // enrichment run does not silently skip whole series.
    if (response.status === 429 && attempt < 3) {
      const retryAfter = Number(response.headers.get('retry-after') || 0);
      const wait = retryAfter > 0 ? retryAfter * 1000 : 2000 * (attempt + 1);
      await delay(wait);
      return fetchJson(url, attempt + 1);
    }
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function titleCandidates(media: EpisodeEnrichMedia): string[] {
  const out = new Set<string>();
  for (const raw of [media.title, media.originalTitle || '']) {
    const value = (raw || '').trim();
    if (value) out.add(value);
  }
  // Strip common season suffixes that break matching, e.g.
  // "The Last of Us – 2ª Temporada", "Dexter (Temporada 2)", "Show Season 3".
  for (const value of [...out]) {
    const cleaned = value
      .replace(/\s*[-–—:]\s*(?:[0-9]+ª?\s*)?temporada\b.*$/i, '')
      .replace(/\s*\((?:temporada|season)\s*\d+\)\s*$/i, '')
      .replace(/\s+(?:temporada|season)\s*\d+\s*$/i, '')
      .trim();
    if (cleaned) out.add(cleaned);
  }
  return [...out];
}

function scoreShow(show: TvmazeShow, candidates: string[], year?: number | null): number {
  const name = normalize(show.name);
  // Leading articles differ constantly between localized and original titles
  // ("Death of the Pastor's Wife" vs "The Death of the Pastor's Wife").
  const stripArticle = (value: string) => value.replace(/^(?:the|a|an)\s+/, '');
  const bareName = stripArticle(name);
  let score = 0;
  let exact = false;
  for (const candidate of candidates) {
    const target = normalize(candidate);
    if (!target) continue;
    const bareTarget = stripArticle(target);
    if (name === target || bareName === bareTarget) {
      score = Math.max(score, 100);
      exact = true;
    } else if (name.startsWith(target) || target.startsWith(name)) score = Math.max(score, 70);
    else if (
      bareName.startsWith(bareTarget) ||
      bareTarget.startsWith(bareName)
    ) {
      score = Math.max(score, 70);
    } else if (name.includes(target) || target.includes(name)) score = Math.max(score, 45);
  }
  if (score === 0) return 0;
  if (year && show.premiered) {
    const premieredYear = Number(String(show.premiered).slice(0, 4));
    if (premieredYear) {
      const diff = Math.abs(premieredYear - year);
      // An exact title match is authoritative; a wrong release year (the
      // catalogue often stores the import year) must not let a similarly named
      // show win, e.g. "The Chosen in the Wild" over "The Chosen".
      if (exact) {
        if (diff === 0) score += 15;
        else if (diff <= 1) score += 8;
      } else if (diff === 0) score += 15;
      else if (diff <= 1) score += 8;
      else if (diff > 3) score -= 20;
    }
  }
  return score;
}

const wikiCache = new Map<string, string | null>();

/**
 * Maps a Portuguese (or localized) title to the English original through the
 * Portuguese Wikipedia interlanguage links. Keyless and much more accurate than
 * machine translation for proper names.
 */
async function resolveEnglishTitle(title: string): Promise<string | null> {
  const cached = wikiCache.get(title);
  if (cached !== undefined) return cached;

  const url =
    'https://pt.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=langlinks&lllang=en&titles=' +
    encodeURIComponent(title);
  const data = (await fetchJson(url)) as {
    query?: { pages?: Record<string, { title?: string; langlinks?: Array<{ '*': string }> }> };
  } | null;

  const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
  const page = pages[0];
  let english = page?.langlinks?.[0]?.['*'] || null;

  // Some pages redirect straight to the English name even without langlinks.
  if (!english && page?.title && normalize(page.title) !== normalize(title)) {
    english = page.title;
  }
  if (english) {
    english = english
      .replace(/\s*\((?:TV series|television series|série|serie)[^)]*\)\s*$/i, '')
      .trim();
  }

  const result =
    english && english.trim().toLowerCase() !== title.trim().toLowerCase()
      ? english
      : null;
  wikiCache.set(title, result);
  return result;
}

async function findShow(media: EpisodeEnrichMedia): Promise<TvmazeShow | null> {
  const candidates = titleCandidates(media);
  if (candidates.length === 0) return null;

  const cacheKey = normalize(candidates.join('|'));
  const cached = showCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SHOW_CACHE_TTL) return cached.show;

  let best: { show: TvmazeShow; score: number } | null = null;
  for (const query of candidates.slice(0, 3)) {
    const results = await fetchJson(`${TVMAZE_BASE}/search/shows?q=${encodeURIComponent(query)}`);
    if (!Array.isArray(results)) continue;
    for (const entry of results as Array<{ show?: TvmazeShow }>) {
      const show = entry?.show;
      if (!show) continue;
      const score = scoreShow(show, candidates, media.releaseYear ?? null);
      if (!best || score > best.score) best = { show, score };
    }
    if (best && best.score >= 100) break;
  }

  let show = best && best.score >= 60 ? best.show : null;

  // Catalogue titles are often Portuguese, while TVMaze indexes the original
  // (usually English) title. Translate the title and search again so shows like
  // "O Agente da Noite" still match "The Night Agent".
  if (!show) {
    for (const candidate of candidates.slice(0, 2)) {
      const english = await translateOne(candidate, 'en');
      if (!english || normalize(english) === normalize(candidate)) continue;
      const results = await fetchJson(
        `${TVMAZE_BASE}/search/shows?q=${encodeURIComponent(english)}`
      );
      if (!Array.isArray(results)) continue;
      let translatedBest: { show: TvmazeShow; score: number } | null = null;
      for (const entry of results as Array<{ show?: TvmazeShow }>) {
        const match = entry?.show;
        if (!match) continue;
        const score = scoreShow(
          match,
          [english, ...candidates],
          media.releaseYear ?? null
        );
        if (!translatedBest || score > translatedBest.score) {
          translatedBest = { show: match, score };
        }
      }
      // Higher threshold than the direct search to avoid false positives.
      if (translatedBest && translatedBest.score >= 70) {
        show = translatedBest.show;
        break;
      }
    }
  }

  // 3) Portuguese titles are often localizations of an English original
  // ("Wandinha" → "Wednesday", "Round 6" → "Squid Game"). Wikipedia knows that
  // mapping even when machine translation does not.
  if (!show) {
    for (const candidate of candidates.slice(0, 2)) {
      const english = await resolveEnglishTitle(candidate);
      if (!english) continue;
      const results = await fetchJson(
        `${TVMAZE_BASE}/search/shows?q=${encodeURIComponent(english)}`
      );
      if (!Array.isArray(results)) continue;
      let wikiBest: { show: TvmazeShow; score: number } | null = null;
      for (const entry of results as Array<{ show?: TvmazeShow }>) {
        const match = entry?.show;
        if (!match) continue;
        const score = scoreShow(
          match,
          [english, ...candidates],
          media.releaseYear ?? null
        );
        if (!wikiBest || score > wikiBest.score) {
          wikiBest = { show: match, score };
        }
      }
      if (wikiBest && wikiBest.score >= 70) {
        show = wikiBest.show;
        break;
      }
    }
  }

  if (show && !show._embedded?.episodes) {
    const list = await fetchJson(`${TVMAZE_BASE}/shows/${show.id}/episodes`);
    if (Array.isArray(list)) {
      show._embedded = { episodes: list as TvmazeEpisode[] };
    }
  }

  showCache.set(cacheKey, { show, at: Date.now() });
  return show;
}

export async function enrichEpisodesFromTvmaze(media: EpisodeEnrichMedia): Promise<number> {
  if (media.mediaType === 'movie') return 0;

  const show = await findShow(media);
  const showEpisodes = show?._embedded?.episodes;
  if (!show || !Array.isArray(showEpisodes) || showEpisodes.length === 0) return 0;

  const byKey = new Map<string, TvmazeEpisode>();
  for (const episode of showEpisodes) {
    if (!episode || typeof episode.season !== 'number' || typeof episode.number !== 'number') {
      continue;
    }
    byKey.set(`${episode.season}:${episode.number}`, episode);
  }
  if (byKey.size === 0) return 0;

  const dbEpisodes = await withDbRetry(() =>
    db.select().from(episodes).where(eq(episodes.mediaItemId, media.id))
  );
  if (dbEpisodes.length === 0) return 0;

  const thumbCounts = new Map<string, number>();
  for (const episode of dbEpisodes) {
    const thumb = (episode.thumbnailUrl || '').trim();
    if (thumb) thumbCounts.set(thumb, (thumbCounts.get(thumb) || 0) + 1);
  }

  // Some providers store every season under a single season with continuous
  // numbering (Wandinha: 16 episodes as 1..16, while TVMaze splits them into
  // two seasons of 8). In that case, match by broadcast order instead of by
  // "season:episode", otherwise half the episodes stay generic.
  const dbSeasonNumbers = [...new Set(dbEpisodes.map((e) => e.seasonNumber))];
  const dbMaxEpisode = Math.max(...dbEpisodes.map((e) => e.episodeNumber));
  const seasonMax = new Map<number, number>();
  for (const episode of showEpisodes) {
    if (typeof episode.season !== 'number' || typeof episode.number !== 'number') continue;
    seasonMax.set(
      episode.season,
      Math.max(seasonMax.get(episode.season) || 0, episode.number)
    );
  }
  const onlySeason = dbSeasonNumbers.length === 1 ? dbSeasonNumbers[0] : null;
  const flatten =
    onlySeason !== null &&
    onlySeason <= 1 &&
    (seasonMax.get(onlySeason) || 0) > 0 &&
    dbMaxEpisode > (seasonMax.get(onlySeason) || 0);
  const flatEpisodes = flatten
    ? [...showEpisodes]
        .filter(
          (episode) => typeof episode.season === 'number' && typeof episode.number === 'number'
        )
        .sort((a, b) => (a.season! - b.season!) || (a.number! - b.number!))
    : null;

  const resolveMatch = (dbEpisode: typeof dbEpisodes[number]): TvmazeEpisode | undefined => {
    if (flatEpisodes) {
      const byOrder = flatEpisodes[dbEpisode.episodeNumber - 1];
      if (byOrder) return byOrder;
    }
    return byKey.get(`${dbEpisode.seasonNumber}:${dbEpisode.episodeNumber}`);
  };

  // Collect the original titles first so they can be translated in batches.
  const titleTargets = new Map<string, string>();
  for (const dbEpisode of dbEpisodes) {
    const key = `${dbEpisode.seasonNumber}:${dbEpisode.episodeNumber}`;
    const match = resolveMatch(dbEpisode);
    if (!match) continue;
    const matchTitle = (match.name || '').trim();
    if (isGenericEpisodeTitle(dbEpisode.title) && matchTitle && !isGenericEpisodeTitle(matchTitle)) {
      titleTargets.set(key, matchTitle);
    }
  }
  const translatedList = await translateTitles([...titleTargets.values()]);
  const translatedTitles = new Map<string, string>();
  [...titleTargets.keys()].forEach((key, index) => {
    translatedTitles.set(key, translatedList[index] || titleTargets.get(key) || '');
  });

  let changed = 0;
  for (const dbEpisode of dbEpisodes) {
    const key = `${dbEpisode.seasonNumber}:${dbEpisode.episodeNumber}`;
    const match = resolveMatch(dbEpisode);
    if (!match) continue;

    const patch: Partial<typeof episodes.$inferInsert> = {};

    const localizedTitle = translatedTitles.get(key);
    if (localizedTitle) {
      patch.title = localizedTitle;
    }

    const currentThumb = (dbEpisode.thumbnailUrl || '').trim();
    const matchThumb = optimizeTvmazeThumb(
      (match.image?.medium || match.image?.original || '').trim()
    );
    const optimizedCurrent = optimizeTvmazeThumb(currentThumb);
    const sharedOrMissing =
      !currentThumb ||
      (thumbCounts.get(currentThumb) || 0) > 1 ||
      currentThumb === (media.posterUrl || '') ||
      currentThumb === (media.backdropUrl || '');
    if (matchThumb && sharedOrMissing) {
      patch.thumbnailUrl = matchThumb;
    } else if (optimizedCurrent && optimizedCurrent !== currentThumb) {
      patch.thumbnailUrl = optimizedCurrent;
    }

    if (!(dbEpisode.synopsis || '').trim() && match.summary) {
      const clean = stripHtml(match.summary);
      if (clean) patch.synopsis = clean;
    }

    if (!dbEpisode.durationSeconds && match.runtime) {
      patch.durationSeconds = Math.round(match.runtime * 60);
    }

    if (Object.keys(patch).length > 0) {
      await withDbRetry(() =>
        db.update(episodes).set(patch).where(eq(episodes.id, dbEpisode.id))
      );
      changed += 1;
    }
  }

  return changed;
}

export function hasGenericEpisodeMetadata(
  list: Array<{ title?: string | null; thumbnailUrl?: string | null }>
): boolean {
  return list.some(
    (episode) => isGenericEpisodeTitle(episode.title) || !(episode.thumbnailUrl || '').trim()
  );
}
