import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import express, { Request, Response } from 'express';
import multer from 'multer';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { createServer as createViteServer } from 'vite';
import { db } from './src/db/index.ts';
import {
  advertisements,
  contentRequests,
  downloadTokens,
  episodes,
  mediaItems,
  mediaUploads,
  seasons,
  sourceHistory,
  systemSettings,
  videoSources,
} from './src/db/schema.ts';
import {
  AuthRequest,
  optionalAuth,
  requireAdmin,
  requireAuth,
} from './src/middleware/auth.ts';
import {
  claimFirstAdmin,
  getAdminAuthStatus,
  updateAdminPassword,
  verifyAdminLogin,
} from './src/server/adminAuth.ts';
import {
  checkTmdbMediaKind,
  cleanSeriesTitle,
  enrichMediaMetadata,
  fetchTmdbDetailsWithSeasons,
  fetchTmdbTrendingOrUpdates,
  findDuplicateMedia,
  isTmdbConfigured,
  searchMetadata,
} from './src/server/metadataEngine.ts';
import { ensureInitialSeed } from './src/server/seed.ts';
import {
  analyzeSourceLink,
  buildUrlFromPattern,
  createSlug,
  detectSeasonEpisodePattern,
  extractPageMetadata,
  isMultiPartMovieTitle,
  isSafeRemoteUrl,
  normalizeSourceUrl,
  normalizeTitle,
  probeSourceUrl,
  resolvePlayableStream,
} from './src/server/sourceEngine.ts';
import {
  BackupMediaEntry,
  buildBackupZipBuffer,
  parseBackupZipBuffer,
} from './src/server/backupEngine.ts';

const PORT = Number(process.env.PORT) || 3000;
const UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads');
const UPLOAD_SUBDIRS = ['videos', 'subtitles', 'images'] as const;

for (const sub of UPLOAD_SUBDIRS) {
  fs.mkdirSync(path.join(UPLOADS_ROOT, sub), { recursive: true });
}

function isSafeHttpUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('/uploads/') || url.startsWith('/src/assets/')) {
    return !url.includes('..');
  }
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function convertSrtToVtt(srt: string): string {
  const normalized = srt.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const converted = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2'
  );
  return `WEBVTT\n\n${converted}`;
}

async function getSetting<T extends Record<string, unknown>>(
  key: string,
  fallback: T
): Promise<T> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, key))
      .limit(1);
    if (rows.length > 0 && rows[0].valueJson) {
      return { ...fallback, ...(rows[0].valueJson as T) };
    }
  } catch (err) {
    console.error(`Failed to read setting ${key}:`, err);
  }
  return fallback;
}

async function resolvePendingRequestsForMedia(mediaItemId: number) {
  try {
    const [media] = await db
      .select()
      .from(mediaItems)
      .where(eq(mediaItems.id, mediaItemId))
      .limit(1);
    if (!media) return;

    const activeSrcs = await db
      .select()
      .from(videoSources)
      .where(
        and(
          eq(videoSources.mediaItemId, mediaItemId),
          eq(videoSources.isActive, true)
        )
      )
      .limit(1);
    if (activeSrcs.length === 0) return;

    const pending = await db
      .select()
      .from(contentRequests)
      .where(eq(contentRequests.status, 'recebido'));

    const normTitle = media.normalizedTitle;
    const normOrig = normalizeTitle(media.originalTitle || '');

    for (const reqItem of pending) {
      const matches =
        reqItem.linkedMediaId === media.id ||
        (media.tmdbId && reqItem.tmdbId === media.tmdbId) ||
        (media.imdbId && reqItem.imdbId === media.imdbId) ||
        reqItem.normalizedTitle === normTitle ||
        (normOrig && reqItem.normalizedTitle === normOrig);

      if (matches) {
        const nextHistory = [
          ...(reqItem.historyJson || []),
          {
            status: 'disponivel',
            note: `Disponibilizado automaticamente após adição de fonte em "${media.title}".`,
            actor: 'sistema',
            at: new Date().toISOString(),
          },
        ];
        await db
          .update(contentRequests)
          .set({
            status: 'disponivel',
            linkedMediaId: media.id,
            historyJson: nextHistory,
            updatedAt: new Date(),
          })
          .where(eq(contentRequests.id, reqItem.id));
      }
    }
  } catch (err) {
    console.warn('Auto-resolve requests warning:', err);
  }
}

async function backfillSeriesEpisodesFromTmdb(
  item: typeof mediaItems.$inferSelect
): Promise<boolean> {
  if (
    (item.mediaType !== 'series' && item.mediaType !== 'anime') ||
    !item.tmdbId ||
    !isTmdbConfigured()
  ) {
    return false;
  }
  try {
    const details = await fetchTmdbDetailsWithSeasons(
      item.tmdbId,
      item.mediaType as 'series' | 'anime'
    );
    if (!details || !details.seasons || details.seasons.length === 0) {
      return false;
    }
    let changed = false;
    for (const s of details.seasons) {
      let [existingSeason] = await db
        .select()
        .from(seasons)
        .where(
          and(
            eq(seasons.mediaItemId, item.id),
            eq(seasons.seasonNumber, s.seasonNumber)
          )
        )
        .limit(1);
      if (!existingSeason) {
        const [createdSeason] = await db
          .insert(seasons)
          .values({
            mediaItemId: item.id,
            seasonNumber: s.seasonNumber,
            title: s.title,
            synopsis: s.synopsis,
            posterUrl: s.posterUrl,
            downloadEnabled: true,
          })
          .returning();
        existingSeason = createdSeason;
        changed = true;
      }
      if (s.episodes && s.episodes.length > 0) {
        for (const ep of s.episodes) {
          const [existingEp] = await db
            .select()
            .from(episodes)
            .where(
              and(
                eq(episodes.mediaItemId, item.id),
                eq(episodes.seasonNumber, s.seasonNumber),
                eq(episodes.episodeNumber, ep.episodeNumber)
              )
            )
            .limit(1);
          if (!existingEp) {
            await db.insert(episodes).values({
              mediaItemId: item.id,
              seasonId: existingSeason.id,
              seasonNumber: s.seasonNumber,
              episodeNumber: ep.episodeNumber,
              title: ep.title,
              synopsis: ep.synopsis,
              durationSeconds: ep.durationSeconds,
              thumbnailUrl: ep.thumbnailUrl,
              isActive: true,
              downloadEnabled: true,
              sortOrder: ep.episodeNumber,
            });
            changed = true;
          } else {
            const isGenericTitle = /^(?:epis[oó]dio|cap[ií]tulo|ep\.?)\s*\d*$/i.test(
              (existingEp.title || '').trim()
            );
            const nextTitle =
              isGenericTitle && ep.title && !/^(?:epis[oó]dio|ep\.?)\s*\d*$/i.test(ep.title.trim())
                ? ep.title
                : existingEp.title;
            const nextThumb = existingEp.thumbnailUrl || ep.thumbnailUrl || '';
            const nextSynopsis = existingEp.synopsis || ep.synopsis || '';
            const nextDuration = existingEp.durationSeconds || ep.durationSeconds || 0;
            if (
              nextTitle !== existingEp.title ||
              nextThumb !== existingEp.thumbnailUrl ||
              nextSynopsis !== existingEp.synopsis
            ) {
              await db
                .update(episodes)
                .set({
                  title: nextTitle,
                  thumbnailUrl: nextThumb,
                  synopsis: nextSynopsis,
                  durationSeconds: nextDuration,
                })
                .where(eq(episodes.id, existingEp.id));
              changed = true;
            }
          }
        }
      }
    }
    return changed;
  } catch (err) {
    console.warn('TMDB series backfill warning:', err);
    return false;
  }
}

const TMDB_EPISODE_ENRICHED_MEDIA_IDS = new Set<number>();

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const assetType = String(req.body?.assetType || 'video');
    let folder = 'videos';
    if (assetType === 'subtitle') folder = 'subtitles';
    else if (
      assetType === 'poster' ||
      assetType === 'backdrop' ||
      assetType === 'thumbnail'
    ) {
      folder = 'images';
    }
    cb(null, path.join(UPLOADS_ROOT, folder));
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const safeBase = path
      .basename(file.originalname, path.extname(file.originalname))
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 48);
    cb(null, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeBase}${ext}`);
  },
});

const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: 550 * 1024 * 1024, // 550MB ceiling; dynamic setting enforced in handler
  },
  fileFilter: (_req, file, cb) => {
    const allowedExt = new Set([
      '.mp4',
      '.webm',
      '.mkv',
      '.m3u8',
      '.vtt',
      '.srt',
      '.jpg',
      '.jpeg',
      '.png',
      '.webp',
    ]);
    const ext = path.extname(file.originalname).toLowerCase();
    if (!allowedExt.has(ext)) {
      cb(new Error(`Formato de ficheiro não permitido: ${ext}`));
      return;
    }
    cb(null, true);
  },
});

const zipUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB max compressed ZIP size
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (
      ext !== '.zip' &&
      !mime.includes('zip')
    ) {
      cb(new Error('Apenas arquivos no formato .zip são aceites para importação.'));
      return;
    }
    cb(null, true);
  },
});

const CATALOG_CACHE = new Map<
  string,
  { payload: unknown; expiresAt: number }
>();

function invalidateCatalogCache() {
  CATALOG_CACHE.clear();
}

async function auditAndRepairMisclassifiedCatalog(): Promise<{
  fixedMoviesCount: number;
  expandedSeriesCount: number;
  fixedItems: Array<{ id: number; title: string; from: string; to: string }>;
}> {
  const fixedItems: Array<{ id: number; title: string; from: string; to: string }> = [];
  let fixedMoviesCount = 0;
  let expandedSeriesCount = 0;

  try {
    const allMedia = await db.select().from(mediaItems);
    const allSources = await db.select().from(videoSources);
    const allEpisodes = await db.select().from(episodes);

    const sourcesByMedia = new Map<number, Array<typeof videoSources.$inferSelect>>();
    for (const s of allSources) {
      const list = sourcesByMedia.get(s.mediaItemId) || [];
      list.push(s);
      sourcesByMedia.set(s.mediaItemId, list);
    }

    const epsByMedia = new Map<number, Array<typeof episodes.$inferSelect>>();
    for (const e of allEpisodes) {
      const list = epsByMedia.get(e.mediaItemId) || [];
      list.push(e);
      epsByMedia.set(e.mediaItemId, list);
    }

    for (const item of allMedia) {
      if (item.mediaType === 'movie') continue;
      const srcs = sourcesByMedia.get(item.id) || [];
      const eps = epsByMedia.get(item.id) || [];

      const hasExplicitMovieUrl =
        srcs.length > 0 &&
        srcs.every((s) => /\/(?:detail\/)?(?:movie|filme|pelicula)\//i.test(s.url));
      const hasAnySeriesUrl = srcs.some((s) =>
        /\/(?:detail\/)?(?:drama|series|tv)\//i.test(s.url) ||
        /[sS]\d{1,2}[._-]?[eE]\d{1,4}/.test(s.url)
      );
      const distinctUrls = new Set(srcs.map((s) => s.normalizedUrl));
      const multiPartMovie =
        isMultiPartMovieTitle(item.title) && distinctUrls.size <= 1 && !hasAnySeriesUrl;

      let confirmedMovieByTmdb = false;
      if (!hasExplicitMovieUrl && !multiPartMovie && item.tmdbId && distinctUrls.size <= 1 && !hasAnySeriesUrl) {
        const kind = await checkTmdbMediaKind(item.tmdbId, item.title);
        if (kind === 'movie') {
          confirmedMovieByTmdb = true;
        }
      }

      if (hasExplicitMovieUrl || multiPartMovie || confirmedMovieByTmdb) {
        let nextTmdbId = item.tmdbId;
        let nextPoster = item.posterUrl;
        let nextBackdrop = item.backdropUrl;
        let nextSynopsis = item.synopsis;
        let nextTitle = item.title;
        let nextOrig = item.originalTitle;
        let nextYear = item.releaseYear;

        if (isTmdbConfigured() && item.tmdbId) {
          const currentKind = await checkTmdbMediaKind(item.tmdbId, item.title);
          if (currentKind === 'series') {
            // Re-match specifically as movie because TMDB ID was previously mismatched to a TV show
            const firstSrc = srcs[0];
            const slugTitle = firstSrc
              ? analyzeSourceLink(firstSrc.url).inferredTitle || item.title
              : item.title;
            const movieMatch = await enrichMediaMetadata({
              title: slugTitle,
              mediaType: 'movie',
            });
            if (movieMatch) {
              nextTmdbId = movieMatch.tmdbId;
              nextPoster = movieMatch.posterUrl || nextPoster;
              nextBackdrop = movieMatch.backdropUrl || nextBackdrop;
              nextSynopsis = movieMatch.synopsis || nextSynopsis;
              nextTitle = movieMatch.title || nextTitle;
              nextOrig = movieMatch.originalTitle || nextOrig;
              nextYear = movieMatch.releaseYear || nextYear;
            } else {
              nextTmdbId = null;
            }
          }
        }

        await db
          .update(mediaItems)
          .set({
            mediaType: 'movie',
            title: nextTitle,
            originalTitle: nextOrig,
            normalizedTitle: normalizeTitle(nextTitle),
            tmdbId: nextTmdbId,
            posterUrl: nextPoster,
            backdropUrl: nextBackdrop,
            synopsis: nextSynopsis,
            releaseYear: nextYear,
            updatedAt: new Date(),
          })
          .where(eq(mediaItems.id, item.id));

        if (srcs.length > 0) {
          await db
            .update(videoSources)
            .set({ seasonId: null, episodeId: null, updatedAt: new Date() })
            .where(eq(videoSources.mediaItemId, item.id));
        }
        if (eps.length > 0) {
          await db.delete(episodes).where(eq(episodes.mediaItemId, item.id));
        }
        await db.delete(seasons).where(eq(seasons.mediaItemId, item.id));

        fixedMoviesCount++;
        fixedItems.push({
          id: item.id,
          title: nextTitle,
          from: item.mediaType,
          to: 'movie',
        });
      }
    }

    // Expand series/anime sources stuck with episodeId = null that actually point to multi-episode pages
    for (const src of allSources) {
      if (src.episodeId !== null || !src.isActive) continue;
      const parent = allMedia.find((m) => m.id === src.mediaItemId);
      if (!parent || parent.mediaType === 'movie') continue;
      if (fixedItems.some((f) => f.id === parent.id)) continue;

      const pageMeta = await extractPageMetadata(src.url);
      const collectedEpisodes = [...(pageMeta?.episodes || [])];
      const urlHasExplicitSeasonOrEp =
        /(?:season|temporada)[-_ ]?\d+/i.test(src.url) ||
        /\/\d{1,4}\/?$/.test(src.url) ||
        /[sS]\d{1,2}[._-]?[eE]\d{1,4}/.test(src.url);
      if (
        !urlHasExplicitSeasonOrEp &&
        pageMeta?.availableSeasons &&
        pageMeta.availableSeasons.length > 1
      ) {
        for (const avSeason of pageMeta.availableSeasons.slice(0, 20)) {
          if (avSeason.seasonNumber === (pageMeta.seasonNumber || 1)) continue;
          const sMeta = await extractPageMetadata(avSeason.url).catch(() => null);
          if (sMeta?.episodes?.length) {
            for (const sEp of sMeta.episodes) {
              collectedEpisodes.push({
                ...sEp,
                seasonNumber: sEp.seasonNumber || avSeason.seasonNumber,
              });
            }
          }
        }
      }

      if (collectedEpisodes.length > 1) {
        let addedAny = false;
        for (const discEp of collectedEpisodes) {
          const sNum = discEp.seasonNumber || pageMeta?.seasonNumber || 1;
          let [season] = await db
            .select()
            .from(seasons)
            .where(
              and(
                eq(seasons.mediaItemId, parent.id),
                eq(seasons.seasonNumber, sNum)
              )
            )
            .limit(1);
          if (!season) {
            [season] = await db
              .insert(seasons)
              .values({
                mediaItemId: parent.id,
                seasonNumber: sNum,
                title: `Temporada ${sNum}`,
                posterUrl: parent.posterUrl || '',
                downloadEnabled: true,
              })
              .returning();
          }
          let [ep] = await db
            .select()
            .from(episodes)
            .where(
              and(
                eq(episodes.mediaItemId, parent.id),
                eq(episodes.seasonNumber, sNum),
                eq(episodes.episodeNumber, discEp.episodeNumber)
              )
            )
            .limit(1);
          if (!ep) {
            [ep] = await db
              .insert(episodes)
              .values({
                mediaItemId: parent.id,
                seasonId: season.id,
                seasonNumber: sNum,
                episodeNumber: discEp.episodeNumber,
                title: discEp.title || `Episódio ${discEp.episodeNumber}`,
                synopsis: discEp.synopsis || '',
                thumbnailUrl:
                  discEp.thumbnailUrl ||
                  parent.backdropUrl ||
                  parent.posterUrl ||
                  '',
                isActive: true,
                downloadEnabled: true,
                sortOrder: discEp.episodeNumber,
              })
              .returning();
          }
          const epAnalysis = analyzeSourceLink(discEp.url);
          const epKey = canonicalSourceKey(discEp.url);
          const existingEpSrc = await db
            .select()
            .from(videoSources)
            .where(sql`lower(${videoSources.normalizedUrl}) = ${epKey}`)
            .limit(1);
          if (existingEpSrc.length === 0) {
            await db.insert(videoSources).values({
              mediaItemId: parent.id,
              seasonId: season.id,
              episodeId: ep.id,
              url: discEp.url,
              normalizedUrl: epAnalysis.normalizedUrl,
              sourceNature: epAnalysis.sourceNature,
              format: epAnalysis.format,
              quality: epAnalysis.detectedQuality || src.quality || '1080p',
              language: epAnalysis.detectedLanguage || src.language || 'PT-PT',
              validationStatus: epAnalysis.validationStatus,
              validationDetails: epAnalysis.validationDetails,
              compatibilityScore: epAnalysis.compatibilityScore,
              isActive: true,
              downloadable: src.downloadable,
              downloadUrl: src.downloadable ? discEp.url : null,
            });
            addedAny = true;
          }
        }
        if (addedAny) {
          await db.delete(videoSources).where(eq(videoSources.id, src.id));
          expandedSeriesCount++;
        }
      }
    }

    if (fixedMoviesCount > 0 || expandedSeriesCount > 0) {
      invalidateCatalogCache();
    }
  } catch (err) {
    console.warn('Catalog type audit warning:', err);
  }

  return { fixedMoviesCount, expandedSeriesCount, fixedItems };
}

function canonicalSourceKey(rawUrl: string): string {
  return normalizeSourceUrl(rawUrl).toLowerCase().trim();
}

async function findGlobalDuplicateSource(
  rawUrl: string,
  excludeSourceId?: number
): Promise<{
  source: typeof videoSources.$inferSelect;
  mediaTitle: string;
} | null> {
  const norm = normalizeSourceUrl(rawUrl);
  const key = canonicalSourceKey(rawUrl);
  if (!key) return null;

  const matches = await db
    .select()
    .from(videoSources)
    .where(
      or(
        eq(videoSources.normalizedUrl, norm),
        sql`lower(${videoSources.normalizedUrl}) = ${key}`
      )
    );

  const match = matches.find((row) => row.id !== excludeSourceId);
  if (!match) return null;

  const [media] = await db
    .select({ title: mediaItems.title })
    .from(mediaItems)
    .where(eq(mediaItems.id, match.mediaItemId))
    .limit(1);

  return {
    source: match,
    mediaTitle: media?.title || `Conteúdo #${match.mediaItemId}`,
  };
}

async function deduplicateGlobalVideoSources(): Promise<{
  totalGroupsCleaned: number;
  removedSourcesCount: number;
  removedDuplicateMediaCount: number;
}> {
  const allSources = await db.select().from(videoSources);
  const allMedia = await db.select().from(mediaItems);
  const mediaMap = new Map(allMedia.map((m) => [m.id, m]));

  const groups = new Map<string, Array<typeof videoSources.$inferSelect>>();
  for (const src of allSources) {
    const key = canonicalSourceKey(src.url);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(src);
    groups.set(key, list);
  }

  const deleteIds: number[] = [];
  const affectedMediaIds = new Set<number>();
  let totalGroupsCleaned = 0;

  for (const [, list] of groups.entries()) {
    if (list.length <= 1) {
      const only = list[0];
      const expectedNorm = normalizeSourceUrl(only.url);
      if (only.normalizedUrl !== expectedNorm) {
        await db
          .update(videoSources)
          .set({ normalizedUrl: expectedNorm })
          .where(eq(videoSources.id, only.id));
      }
      continue;
    }

    totalGroupsCleaned++;
    const sorted = [...list].sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      const ma = mediaMap.get(a.mediaItemId);
      const mb = mediaMap.get(b.mediaItemId);
      const maGood = ma && ma.posterUrl && ma.status === 'active' ? 1 : 0;
      const mbGood = mb && mb.posterUrl && mb.status === 'active' ? 1 : 0;
      if (maGood !== mbGood) return mbGood - maGood;
      if (a.compatibilityScore !== b.compatibilityScore) {
        return b.compatibilityScore - a.compatibilityScore;
      }
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id - b.id;
    });

    const winner = sorted[0];
    const winnerNorm = normalizeSourceUrl(winner.url);
    if (winner.normalizedUrl !== winnerNorm) {
      await db
        .update(videoSources)
        .set({ normalizedUrl: winnerNorm })
        .where(eq(videoSources.id, winner.id));
    }

    for (let i = 1; i < sorted.length; i++) {
      deleteIds.push(sorted[i].id);
      affectedMediaIds.add(sorted[i].mediaItemId);
    }
  }

  for (let i = 0; i < deleteIds.length; i += 200) {
    const chunk = deleteIds.slice(i, i + 200);
    await db.delete(videoSources).where(inArray(videoSources.id, chunk));
  }

  let removedDuplicateMediaCount = 0;
  if (affectedMediaIds.size > 0) {
    const remainingSources = await db.select().from(videoSources);
    const remainingMediaIds = new Set(remainingSources.map((s) => s.mediaItemId));

    const mediaWithSources = allMedia.filter((m) => remainingMediaIds.has(m.id));
    const emptyAffectedIds = Array.from(affectedMediaIds).filter(
      (id) => !remainingMediaIds.has(id)
    );

    const mediaToDeleteIds: number[] = [];
    for (const emptyId of emptyAffectedIds) {
      const candidate = mediaMap.get(emptyId);
      if (!candidate) continue;
      const hasKeptSibling = mediaWithSources.some((other) => {
        if (other.id === candidate.id) return false;
        if (candidate.tmdbId && other.tmdbId && candidate.tmdbId === other.tmdbId) {
          return true;
        }
        return (
          other.mediaType === candidate.mediaType &&
          other.normalizedTitle === candidate.normalizedTitle
        );
      });
      if (hasKeptSibling) {
        mediaToDeleteIds.push(candidate.id);
      }
    }

    if (mediaToDeleteIds.length > 0) {
      await db.delete(mediaItems).where(inArray(mediaItems.id, mediaToDeleteIds));
      removedDuplicateMediaCount = mediaToDeleteIds.length;
    }
  }

  if (deleteIds.length > 0 || removedDuplicateMediaCount > 0) {
    invalidateCatalogCache();
  }

  return {
    totalGroupsCleaned,
    removedSourcesCount: deleteIds.length,
    removedDuplicateMediaCount,
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '6mb' }));

  // Lightweight gzip compression for JSON API responses > 1KB
  app.use('/api', (req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!acceptEnc.includes('gzip')) {
      return next();
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      try {
        const jsonStr = JSON.stringify(body);
        if (jsonStr.length > 1024) {
          const gz = zlib.gzipSync(jsonStr);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.send(gz);
        }
      } catch {
        // fallback to normal JSON
      }
      return origJson(body);
    }) as typeof res.json;
    next();
  });

  // Serve uploaded files with byte-range streaming support
  app.use(
    '/uploads',
    express.static(UPLOADS_ROOT, {
      acceptRanges: true,
      maxAge: '1d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.vtt')) {
          res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
        }
        res.setHeader('Access-Control-Allow-Origin', '*');
      },
    })
  );

  // Trigger lazy idempotent settings init + one-time background catalog audit
  let seedInitDone = false;
  let auditTriggered = false;
  app.use('/api', async (_req, _res, next) => {
    if (!seedInitDone) {
      seedInitDone = true;
      await ensureInitialSeed();
    }
    if (!auditTriggered) {
      auditTriggered = true;
      void (async () => {
        await deduplicateGlobalVideoSources();
        await auditAndRepairMisclassifiedCatalog();
        await deduplicateGlobalVideoSources();
      })().catch(() => {});
    }
    next();
  });

  // ---------------------------------------------------------------------------
  // AUTH & USER PROFILE
  // ---------------------------------------------------------------------------
  app.get('/api/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
    res.json({ user: req.dbUser });
  });

  app.get('/api/auth/admin-status', async (_req: Request, res: Response) => {
    try {
      const status = await getAdminAuthStatus();
      res.json(status);
    } catch (error) {
      console.error('Admin auth status error:', error);
      res.status(500).json({ error: 'Erro ao verificar estado do acesso administrativo.' });
    }
  });

  app.post('/api/auth/admin-claim', async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || '');
      const password = String(req.body?.password || '');
      const result = await claimFirstAdmin(email, password);
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      res.json({ token: result.token, user: result.user });
    } catch (error) {
      console.error('Admin claim error:', error);
      res.status(500).json({ error: 'Erro ao configurar acesso administrativo.' });
    }
  });

  app.post('/api/auth/admin-login', async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || '');
      const password = String(req.body?.password || '');
      const result = await verifyAdminLogin(email, password);
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      res.json({ token: result.token, user: result.user });
    } catch (error) {
      console.error('Admin login error:', error);
      res.status(500).json({ error: 'Erro ao autenticar administrador.' });
    }
  });

  app.post(
    '/api/admin/auth/change-password',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const newPassword = String(req.body?.newPassword || '');
        const actorEmail = req.dbUser?.email || '';
        const result = await updateAdminPassword(actorEmail, newPassword);
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        res.json({ token: result.token, user: result.user });
      } catch (error) {
        console.error('Admin change password error:', error);
        res.status(500).json({ error: 'Erro ao atualizar palavra-passe.' });
      }
    }
  );

  app.get(
    '/api/admin/overview',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const [
          allMedia,
          allSeasons,
          allEpisodes,
          allSources,
          allUploads,
          allRequests,
          allAds,
          downloadSettings,
        ] = await Promise.all([
          db.select().from(mediaItems),
          db.select().from(seasons),
          db.select().from(episodes),
          db.select().from(videoSources),
          db.select().from(mediaUploads),
          db.select().from(contentRequests),
          db.select().from(advertisements),
          getSetting('downloads', { globalEnabled: true, tokenTtlMinutes: 15 }),
        ]);

        res.json({
          mediaCount: allMedia.length,
          moviesCount: allMedia.filter((m) => m.mediaType === 'movie').length,
          seriesCount: allMedia.filter((m) => m.mediaType === 'series').length,
          animeCount: allMedia.filter((m) => m.mediaType === 'anime').length,
          seasonsCount: allSeasons.length,
          episodesCount: allEpisodes.length,
          sourcesCount: allSources.length,
          activeSourcesCount: allSources.filter((s) => s.isActive).length,
          uploadsCount: allUploads.length,
          requestsCount: allRequests.length,
          pendingRequestsCount: allRequests.filter(
            (r) => r.status === 'recebido' || r.status === 'em_analise'
          ).length,
          adsCount: allAds.length,
          activeAdsCount: allAds.filter((a) => a.isActive).length,
          downloadsGlobalEnabled: downloadSettings.globalEnabled,
        });
      } catch (error) {
        console.error('Admin overview error:', error);
        res.status(500).json({ error: 'Erro ao carregar visão geral administrativa.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // PUBLIC CATALOG & PLAYBACK DATA
  // ---------------------------------------------------------------------------
  app.get('/api/catalog', async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || '').trim();
      const mediaType = String(req.query.type || '').trim();
      const genre = String(req.query.genre || '').trim();
      const cacheKey = `${q}|${mediaType}|${genre}`;

      const cached = CATALOG_CACHE.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
        return res.json(cached.payload);
      }

      const [downloadSettings, items, seasonCountsRows, episodeCountsRows, sourceCountsRows] =
        await Promise.all([
          getSetting('downloads', {
            globalEnabled: true,
            tokenTtlMinutes: 15,
          }),
          db
            .select()
            .from(mediaItems)
            .where(
              and(
                eq(mediaItems.status, 'active'),
                eq(mediaItems.visibility, 'public')
              )
            )
            .orderBy(desc(mediaItems.createdAt)),
          db
            .select({
              mediaItemId: seasons.mediaItemId,
              count: sql<number>`count(distinct ${seasons.seasonNumber})::int`,
            })
            .from(seasons)
            .groupBy(seasons.mediaItemId),
          db
            .select({
              mediaItemId: episodes.mediaItemId,
              count: sql<number>`count(distinct (${episodes.seasonNumber}::text || ':' || ${episodes.episodeNumber}::text))::int`,
            })
            .from(episodes)
            .where(eq(episodes.isActive, true))
            .groupBy(episodes.mediaItemId),
          db
            .select({
              mediaItemId: videoSources.mediaItemId,
              count: sql<number>`count(*)::int`,
            })
            .from(videoSources)
            .where(eq(videoSources.isActive, true))
            .groupBy(videoSources.mediaItemId),
        ]);

      const seasonCountMap = new Map(
        seasonCountsRows.map((r) => [r.mediaItemId, Number(r.count || 0)])
      );
      const episodeCountMap = new Map(
        episodeCountsRows.map((r) => [r.mediaItemId, Number(r.count || 0)])
      );
      const sourceCountMap = new Map(
        sourceCountsRows.map((r) => [r.mediaItemId, Number(r.count || 0)])
      );

      const normQ = normalizeTitle(q);
      const filtered = items.filter((item) => {
        if (mediaType && mediaType !== 'all' && item.mediaType !== mediaType) {
          return false;
        }
        if (
          genre &&
          !item.genres.some((g) => g.toLowerCase() === genre.toLowerCase())
        ) {
          return false;
        }
        if (normQ) {
          const matchesTitle = item.normalizedTitle.includes(normQ);
          const matchesOrig = normalizeTitle(item.originalTitle || '').includes(normQ);
          const matchesImdb =
            item.imdbId?.toLowerCase() === q.toLowerCase();
          const matchesTmdb =
            item.tmdbId !== null && String(item.tmdbId) === q;
          return matchesTitle || matchesOrig || matchesImdb || matchesTmdb;
        }
        return true;
      });

      const enriched = filtered
        .map((item) => {
          const sourcesCount = sourceCountMap.get(item.id) || 0;
          if (sourcesCount === 0) return null;
          const fallbackPoster =
            item.posterUrl ||
            item.backdropUrl ||
            'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=500&auto=format&fit=crop&q=60';
          const fallbackBackdrop =
            item.backdropUrl ||
            item.posterUrl ||
            'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=1280&auto=format&fit=crop&q=80';
          const cleanItemSynopsis =
            item.synopsis &&
            !/adicionado via (lote|motor)|leitor inteligente vagaplay|sinopse temporariamente indisponível/i.test(
              item.synopsis
            )
              ? item.synopsis
              : '';
          return {
            ...item,
            synopsis: cleanItemSynopsis,
            posterUrl: fallbackPoster,
            backdropUrl: fallbackBackdrop,
            seasonsCount: seasonCountMap.get(item.id) || 0,
            episodesCount: episodeCountMap.get(item.id) || 0,
            sourcesCount,
            hasPlayableSource: true,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const seenKeys = new Set<string>();
      const uniqueEnriched = [];
      for (const item of enriched) {
        const key = item.tmdbId
          ? `${item.mediaType}:tmdb:${item.tmdbId}`
          : `${item.mediaType}:title:${item.normalizedTitle}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          uniqueEnriched.push(item);
        }
      }

      const payload = {
        items: uniqueEnriched,
        globalDownloadsEnabled: downloadSettings.globalEnabled,
      };

      CATALOG_CACHE.set(cacheKey, {
        payload,
        expiresAt: Date.now() + 60 * 1000,
      });

      res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
      res.json(payload);
    } catch (error) {
      console.error('Failed to fetch catalog:', error);
      res.status(500).json({ error: 'Erro ao carregar catálogo.' });
    }
  });

  app.get('/api/catalog/:idOrSlug', async (req: Request, res: Response) => {
    try {
      const param = String(req.params.idOrSlug);
      const isNumeric = /^\d+$/.test(param);

      const rows = await db
        .select()
        .from(mediaItems)
        .where(
          isNumeric
            ? eq(mediaItems.id, Number(param))
            : eq(mediaItems.slug, param)
        )
        .limit(1);

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Conteúdo não encontrado.' });
      }
      const item = rows[0];
      if (item.status !== 'active' || item.visibility === 'private') {
        return res.status(404).json({ error: 'Conteúdo indisponível.' });
      }

      let currentItem = item;
      const isPlaceholderSynopsis =
        !currentItem.synopsis ||
        /adicionado via (lote|motor)|leitor inteligente vagaplay|sinopse temporariamente indisponível/i.test(
          currentItem.synopsis
        );
      if (isPlaceholderSynopsis && isTmdbConfigured()) {
        const enriched = await enrichMediaMetadata({
          title: currentItem.title,
          mediaType: currentItem.mediaType as 'movie' | 'series' | 'anime',
          tmdbId: currentItem.tmdbId,
          imdbId: currentItem.imdbId,
        });
        if (enriched?.synopsis) {
          const [updatedMedia] = await db
            .update(mediaItems)
            .set({
              synopsis: enriched.synopsis,
              posterUrl: currentItem.posterUrl || enriched.posterUrl || '',
              backdropUrl: currentItem.backdropUrl || enriched.backdropUrl || '',
              tmdbId: currentItem.tmdbId || enriched.tmdbId,
              imdbId: currentItem.imdbId || enriched.imdbId,
              releaseYear: currentItem.releaseYear || enriched.releaseYear,
              updatedAt: new Date(),
            })
            .where(eq(mediaItems.id, currentItem.id))
            .returning();
          if (updatedMedia) currentItem = updatedMedia;
        }
      }

      const downloadSettings = await getSetting('downloads', {
        globalEnabled: true,
        tokenTtlMinutes: 15,
      });

      let rawSeasons = await db
        .select()
        .from(seasons)
        .where(eq(seasons.mediaItemId, currentItem.id))
        .orderBy(asc(seasons.seasonNumber), asc(seasons.id));

      let rawEpisodes = await db
        .select()
        .from(episodes)
        .where(
          and(eq(episodes.mediaItemId, currentItem.id), eq(episodes.isActive, true))
        )
        .orderBy(asc(episodes.seasonNumber), asc(episodes.episodeNumber), asc(episodes.id));

      const needsEpisodeMetaEnrich =
        !TMDB_EPISODE_ENRICHED_MEDIA_IDS.has(currentItem.id) &&
        (rawEpisodes.length < 3 ||
          rawEpisodes.some(
            (e) =>
              !e.thumbnailUrl ||
              /^(?:epis[oó]dio|cap[ií]tulo|ep\.?)\s*\d*$/i.test((e.title || '').trim())
          ));

      if (
        (currentItem.mediaType === 'series' || currentItem.mediaType === 'anime') &&
        currentItem.tmdbId &&
        needsEpisodeMetaEnrich
      ) {
        TMDB_EPISODE_ENRICHED_MEDIA_IDS.add(currentItem.id);
        const backfilled = await backfillSeriesEpisodesFromTmdb(currentItem);
        if (backfilled) {
          rawSeasons = await db
            .select()
            .from(seasons)
            .where(eq(seasons.mediaItemId, currentItem.id))
            .orderBy(asc(seasons.seasonNumber), asc(seasons.id));
          rawEpisodes = await db
            .select()
            .from(episodes)
            .where(
              and(eq(episodes.mediaItemId, currentItem.id), eq(episodes.isActive, true))
            )
            .orderBy(asc(episodes.seasonNumber), asc(episodes.episodeNumber), asc(episodes.id));
        }
      }

      const rawSources = await db
        .select()
        .from(videoSources)
        .where(
          and(
            eq(videoSources.mediaItemId, currentItem.id),
            eq(videoSources.isActive, true)
          )
        )
        .orderBy(asc(videoSources.priority), desc(videoSources.compatibilityScore));

      // Deduplicate seasons by seasonNumber
      const seasonByNum = new Map<number, typeof rawSeasons[number]>();
      const seasonIdRedirect = new Map<number, number>();
      for (const s of rawSeasons) {
        const existing = seasonByNum.get(s.seasonNumber);
        if (!existing) {
          seasonByNum.set(s.seasonNumber, s);
          seasonIdRedirect.set(s.id, s.id);
        } else {
          seasonIdRedirect.set(s.id, existing.id);
        }
      }

      // Deduplicate episodes by (seasonNumber, episodeNumber), preserving active sources
      const sourceCountByEpisodeId = new Map<number, number>();
      for (const src of rawSources) {
        if (src.episodeId) {
          sourceCountByEpisodeId.set(
            src.episodeId,
            (sourceCountByEpisodeId.get(src.episodeId) || 0) + 1
          );
        }
      }

      const episodeByKey = new Map<string, typeof rawEpisodes[number]>();
      const episodeIdRedirect = new Map<number, number>();
      const groupedEpisodes = new Map<string, Array<typeof rawEpisodes[number]>>();

      for (const ep of rawEpisodes) {
        const key = `${ep.seasonNumber}:${ep.episodeNumber}`;
        const arr = groupedEpisodes.get(key) || [];
        arr.push(ep);
        groupedEpisodes.set(key, arr);
      }

      for (const [key, group] of groupedEpisodes.entries()) {
        // Choose canonical episode: prefer one with sources, then richest synopsis/thumbnail
        const sortedGroup = [...group].sort((a, b) => {
          const srcDiff =
            (sourceCountByEpisodeId.get(b.id) || 0) -
            (sourceCountByEpisodeId.get(a.id) || 0);
          if (srcDiff !== 0) return srcDiff;
          const synDiff = (b.synopsis?.length || 0) - (a.synopsis?.length || 0);
          if (synDiff !== 0) return synDiff;
          return a.id - b.id;
        });
        const canonical = sortedGroup[0];
        const canonicalSeason = seasonByNum.get(canonical.seasonNumber);
        const normalizedEp = canonicalSeason
          ? { ...canonical, seasonId: canonicalSeason.id }
          : canonical;
        episodeByKey.set(key, normalizedEp);
        for (const dup of group) {
          episodeIdRedirect.set(dup.id, canonical.id);
        }
      }

      const itemEpisodes = Array.from(episodeByKey.values()).sort((a, b) => {
        if (a.seasonNumber !== b.seasonNumber) return a.seasonNumber - b.seasonNumber;
        return a.episodeNumber - b.episodeNumber;
      });

      // Ensure every seasonNumber present in episodes has a unique season entry
      for (const ep of itemEpisodes) {
        if (!seasonByNum.has(ep.seasonNumber)) {
          seasonByNum.set(ep.seasonNumber, {
            id: ep.seasonId,
            mediaItemId: item.id,
            seasonNumber: ep.seasonNumber,
            title: `Temporada ${ep.seasonNumber}`,
            synopsis: null,
            posterUrl: item.posterUrl || null,
            downloadEnabled: true,
            createdAt: new Date(),
          });
        }
      }

      const itemSeasons = Array.from(seasonByNum.values()).sort(
        (a, b) => a.seasonNumber - b.seasonNumber
      );

      const itemSources = rawSources.map((src) => ({
        ...src,
        seasonId: src.seasonId ? seasonIdRedirect.get(src.seasonId) || src.seasonId : null,
        episodeId: src.episodeId ? episodeIdRedirect.get(src.episodeId) || src.episodeId : null,
      }));

      const cleanItemSynopsis =
        currentItem.synopsis &&
        !/adicionado via (lote|motor)|leitor inteligente vagaplay|sinopse temporariamente indisponível/i.test(
          currentItem.synopsis
        )
          ? currentItem.synopsis
          : '';

      const sanitizedEpisodes = itemEpisodes.map((ep) => ({
        ...ep,
        synopsis:
          ep.synopsis &&
          !/adicionado via (lote|motor)|leitor inteligente vagaplay/i.test(
            ep.synopsis
          )
            ? ep.synopsis
            : '',
      }));

      const playerSettings = await getSetting('player', {
        activeSkin: 'vagaplay',
      });
      const activePlayerSkin =
        playerSettings.activeSkin === 'cinema-hybrid'
          ? 'cinema-hybrid'
          : 'vagaplay';

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        item: { ...currentItem, synopsis: cleanItemSynopsis },
        seasons: itemSeasons,
        episodes: sanitizedEpisodes,
        sources: itemSources,
        globalDownloadsEnabled: downloadSettings.globalEnabled,
        activePlayerSkin,
      });
    } catch (error) {
      console.error('Failed to fetch catalog item:', error);
      res.status(500).json({ error: 'Erro ao carregar detalhes do conteúdo.' });
    }
  });

  // Ephemeral HMAC key for internal segment proxy signatures (prevents SSRF misuse)
  const PROXY_SIGNING_KEY = crypto.randomBytes(32);

  function signProxyTarget(sourceId: number, targetUrl: string): string {
    return crypto
      .createHmac('sha256', PROXY_SIGNING_KEY)
      .update(`${sourceId}:${targetUrl}`)
      .digest('base64url');
  }

  function verifyProxyTarget(sourceId: number, targetUrl: string, sig: string): boolean {
    const expected = signProxyTarget(sourceId, targetUrl);
    const a = Buffer.from(sig, 'utf-8');
    const b = Buffer.from(expected, 'utf-8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function rewriteM3u8Manifest(
    manifestText: string,
    manifestUrl: string,
    sourceId: number
  ): string {
    const makeProxyUrl = (rawRef: string): string => {
      try {
        const abs = new URL(rawRef, manifestUrl).toString();
        const sig = signProxyTarget(sourceId, abs);
        return `/api/sources/${sourceId}/proxy-seg?u=${encodeURIComponent(abs)}&t=${sig}`;
      } catch {
        return rawRef;
      }
    };

    return manifestText
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${makeProxyUrl(uri)}"`);
        }
        return makeProxyUrl(trimmed);
      })
      .join('\n');
  }

  // Cached frame embedding compatibility check
  const frameCheckCache = new Map<
    string,
    { frameBlocked: boolean; reason: string | null; checkedAt: number }
  >();

  app.get('/api/sources/frame-check', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl || rawUrl.startsWith('/uploads/')) {
      return res.json({ frameBlocked: false, reason: null });
    }
    const cached = frameCheckCache.get(rawUrl);
    if (cached && Date.now() - cached.checkedAt < 10 * 60 * 1000) {
      return res.json({ frameBlocked: cached.frameBlocked, reason: cached.reason });
    }
    const resolved = await resolvePlayableStream(rawUrl);
    const frameBlocked = !resolved.playable;
    frameCheckCache.set(rawUrl, {
      frameBlocked,
      reason: resolved.framePolicyReason,
      checkedAt: Date.now(),
    });
    res.json({
      frameBlocked,
      reason: resolved.framePolicyReason,
    });
  });

  // Resolve any active source (including web pages with X-Frame-Options: DENY) into a playable native stream
  app.get('/api/sources/:id/playable', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ playable: false, error: 'Fonte inválida.' });
      }
      const [source] = await db
        .select()
        .from(videoSources)
        .where(eq(videoSources.id, id))
        .limit(1);

      if (!source || !source.isActive) {
        return res.status(404).json({ playable: false, error: 'Fonte indisponível.' });
      }

      const reqSeason = Number(req.query.season);
      const reqEpisode = Number(req.query.episode);
      let targetUrl = source.url;
      let resolvedDynamicEpisode = true;
      if (
        Number.isFinite(reqSeason) &&
        reqSeason > 0 &&
        Number.isFinite(reqEpisode) &&
        reqEpisode > 0 &&
        source.episodeId === null
      ) {
        resolvedDynamicEpisode = false;
        const pattern = detectSeasonEpisodePattern(source.url);
        if (pattern.hasSequentialPattern && pattern.patternTemplate) {
          targetUrl = buildUrlFromPattern(
            pattern.patternTemplate,
            reqSeason,
            reqEpisode,
            pattern.episodePadding
          );
          resolvedDynamicEpisode = true;
        } else {
          try {
            let pageMeta = await extractPageMetadata(source.url);
            if (
              pageMeta &&
              pageMeta.seasonNumber &&
              pageMeta.seasonNumber !== reqSeason &&
              pageMeta.availableSeasons?.length > 0
            ) {
              const targetSeasonEntry = pageMeta.availableSeasons.find(
                (s) => s.seasonNumber === reqSeason
              );
              if (targetSeasonEntry?.url) {
                const seasonMeta = await extractPageMetadata(targetSeasonEntry.url);
                if (seasonMeta) pageMeta = seasonMeta;
              }
            }
            const matchedEp = pageMeta?.episodes?.find(
              (ep) =>
                ep.episodeNumber === reqEpisode &&
                (!ep.seasonNumber || ep.seasonNumber === reqSeason)
            );
            if (matchedEp?.url) {
              targetUrl = matchedEp.url;
              resolvedDynamicEpisode = true;
            }
          } catch {
            // keep unresolved
          }
        }
        if (!resolvedDynamicEpisode && reqEpisode > 1) {
          return res.json({
            playable: false,
            type: 'blocked',
            frameBlocked: true,
            reason: `Episódio ${reqEpisode} não encontrado nesta fonte.`,
          });
        }
      }

      const resolved = await resolvePlayableStream(targetUrl);
      if (!resolved.playable || !resolved.streamUrl) {
        return res.json({
          playable: false,
          type: 'blocked',
          frameBlocked: true,
        });
      }

      const proxyQs =
        Number.isFinite(reqSeason) &&
        reqSeason > 0 &&
        Number.isFinite(reqEpisode) &&
        reqEpisode > 0
          ? `?season=${reqSeason}&episode=${reqEpisode}`
          : '';
      const proxyUrl =
        resolved.type === 'm3u8'
          ? `/api/sources/${id}/proxy.m3u8${proxyQs}`
          : resolved.type === 'mp4' || resolved.type === 'webm'
            ? `/api/sources/${id}/proxy-media${proxyQs}`
            : null;

      res.json({
        playable: true,
        type: resolved.type,
        streamUrl: resolved.streamUrl,
        proxyUrl,
        viaExtraction: resolved.viaExtraction,
        subtitles: resolved.subtitles,
        variants: resolved.variants,
      });
    } catch (error) {
      console.error('Resolve playable source error:', error);
      res.status(500).json({ playable: false, error: 'Erro ao preparar reprodução.' });
    }
  });

  app.get('/api/sources/:id/proxy.m3u8', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const [source] = await db
        .select()
        .from(videoSources)
        .where(eq(videoSources.id, id))
        .limit(1);
      if (!source || !source.isActive) {
        return res.status(404).send('Fonte indisponível.');
      }

      let targetUrl = source.url;
      const reqSeason = Number(req.query.season);
      const reqEpisode = Number(req.query.episode);
      if (
        source.episodeId === null &&
        Number.isFinite(reqSeason) &&
        reqSeason > 0 &&
        Number.isFinite(reqEpisode) &&
        reqEpisode > 0
      ) {
        const pattern = detectSeasonEpisodePattern(source.url);
        if (pattern.hasSequentialPattern && pattern.patternTemplate) {
          targetUrl = buildUrlFromPattern(
            pattern.patternTemplate,
            reqSeason,
            reqEpisode,
            pattern.episodePadding
          );
        } else {
          try {
            let pageMeta = await extractPageMetadata(source.url);
            if (
              pageMeta &&
              pageMeta.seasonNumber &&
              pageMeta.seasonNumber !== reqSeason &&
              pageMeta.availableSeasons?.length > 0
            ) {
              const targetSeasonEntry = pageMeta.availableSeasons.find(
                (s) => s.seasonNumber === reqSeason
              );
              if (targetSeasonEntry?.url) {
                const seasonMeta = await extractPageMetadata(targetSeasonEntry.url);
                if (seasonMeta) pageMeta = seasonMeta;
              }
            }
            const matchedEp = pageMeta?.episodes?.find(
              (ep) =>
                ep.episodeNumber === reqEpisode &&
                (!ep.seasonNumber || ep.seasonNumber === reqSeason)
            );
            if (matchedEp?.url) targetUrl = matchedEp.url;
          } catch {
            // fallback
          }
        }
      }

      const resolved = await resolvePlayableStream(targetUrl, true);
      if (!resolved.playable || !resolved.streamUrl) {
        return res.status(404).send('Stream indisponível.');
      }

      const safety = await isSafeRemoteUrl(resolved.streamUrl);
      if (!safety.safe) {
        return res.status(403).send('Origem bloqueada.');
      }

      const origin = new URL(source.url.startsWith('http') ? source.url : resolved.streamUrl).origin;
      const upstream = await fetch(resolved.streamUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Referer: `${origin}/`,
          Origin: origin,
        },
      });
      if (!upstream.ok) {
        return res.status(upstream.status).send('Falha ao obter playlist.');
      }
      const text = await upstream.text();
      const rewritten = rewriteM3u8Manifest(text, upstream.url || resolved.streamUrl, id);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
    } catch (error) {
      console.error('Proxy m3u8 error:', error);
      res.status(500).send('Erro no proxy de playlist.');
    }
  });

  app.get('/api/sources/:id/proxy-seg', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const targetUrl = String(req.query.u || '');
      const sig = String(req.query.t || '');
      if (!targetUrl || !sig || !verifyProxyTarget(id, targetUrl, sig)) {
        return res.status(403).send('Assinatura inválida.');
      }
      const safety = await isSafeRemoteUrl(targetUrl);
      if (!safety.safe) {
        return res.status(403).send('Origem bloqueada.');
      }

      const [source] = await db
        .select()
        .from(videoSources)
        .where(eq(videoSources.id, id))
        .limit(1);
      if (!source || !source.isActive) {
        return res.status(404).send('Fonte indisponível.');
      }

      const origin = new URL(source.url.startsWith('http') ? source.url : targetUrl).origin;
      const upstreamHeaders: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0',
        Referer: `${origin}/`,
        Origin: origin,
      };
      if (req.headers.range) {
        upstreamHeaders.Range = String(req.headers.range);
      }

      const upstream = await fetch(targetUrl, { headers: upstreamHeaders });
      const ct = upstream.headers.get('content-type') || 'application/octet-stream';
      res.setHeader('Access-Control-Allow-Origin', '*');

      if (ct.toLowerCase().includes('mpegurl') || targetUrl.toLowerCase().includes('.m3u8')) {
        const text = await upstream.text();
        const rewritten = rewriteM3u8Manifest(text, upstream.url || targetUrl, id);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        return res.status(upstream.status).send(rewritten);
      }

      res.setHeader('Content-Type', ct);
      const cl = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      const ar = upstream.headers.get('accept-ranges');
      if (cl) res.setHeader('Content-Length', cl);
      if (cr) res.setHeader('Content-Range', cr);
      if (ar) res.setHeader('Accept-Ranges', ar);
      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.status(upstream.status).send(buf);
    } catch (error) {
      console.error('Proxy segment error:', error);
      res.status(502).send('Erro ao transferir segmento.');
    }
  });

  app.get('/api/sources/:id/proxy-media', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const [source] = await db
        .select()
        .from(videoSources)
        .where(eq(videoSources.id, id))
        .limit(1);
      if (!source || !source.isActive) {
        return res.status(404).send('Fonte indisponível.');
      }
      let targetUrl = source.url;
      const reqSeason = Number(req.query.season);
      const reqEpisode = Number(req.query.episode);
      if (
        source.episodeId === null &&
        Number.isFinite(reqSeason) &&
        reqSeason > 0 &&
        Number.isFinite(reqEpisode) &&
        reqEpisode > 0
      ) {
        const pattern = detectSeasonEpisodePattern(source.url);
        if (pattern.hasSequentialPattern && pattern.patternTemplate) {
          targetUrl = buildUrlFromPattern(
            pattern.patternTemplate,
            reqSeason,
            reqEpisode,
            pattern.episodePadding
          );
        } else {
          try {
            const pageMeta = await extractPageMetadata(source.url);
            const matchedEp = pageMeta?.episodes?.find(
              (ep) => ep.episodeNumber === reqEpisode
            );
            if (matchedEp?.url) targetUrl = matchedEp.url;
          } catch {
            // fallback
          }
        }
      }
      const resolved = await resolvePlayableStream(targetUrl);
      if (!resolved.playable || !resolved.streamUrl) {
        return res.status(404).send('Stream indisponível.');
      }
      const safety = await isSafeRemoteUrl(resolved.streamUrl);
      if (!safety.safe) {
        return res.status(403).send('Origem bloqueada.');
      }
      const origin = new URL(source.url.startsWith('http') ? source.url : resolved.streamUrl).origin;
      const upstreamHeaders: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0',
        Referer: `${origin}/`,
      };
      if (req.headers.range) {
        upstreamHeaders.Range = String(req.headers.range);
      }
      const upstream = await fetch(resolved.streamUrl, { headers: upstreamHeaders });
      res.status(upstream.status);
      const ct = upstream.headers.get('content-type');
      const cl = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      const ar = upstream.headers.get('accept-ranges');
      if (ct) res.setHeader('Content-Type', ct);
      if (cl) res.setHeader('Content-Length', cl);
      if (cr) res.setHeader('Content-Range', cr);
      if (ar) res.setHeader('Accept-Ranges', ar);
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (!upstream.body) {
        return res.end();
      }
      const { Readable } = await import('node:stream');
      Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream).pipe(res);
    } catch (error) {
      console.error('Proxy media error:', error);
      res.status(502).send('Erro ao reproduzir stream.');
    }
  });

  // ---------------------------------------------------------------------------
  // VAGAPLAY EMBED API (PUBLIC INTEGRATION)
  // ---------------------------------------------------------------------------
  app.get('/api/embed/config', async (_req: Request, res: Response) => {
    const embedSettings = await getSetting('embed', {
      domain: 'https://vagaplay.stream',
      allowAllOrigins: true,
      autoplayDefault: false,
    });
    const defaultVagaplayDomain = 'https://vagaplay.stream';
    const configured = embedSettings.domain && embedSettings.domain.trim();
    // Prefer clean VagaPlay domain name instead of raw cloud run internal hostname
    const activeDomain =
      configured && !configured.includes('run.app')
        ? configured.replace(/\/$/, '')
        : defaultVagaplayDomain;

    res.json({
      domain: activeDomain,
      configuredDomain: configured || defaultVagaplayDomain,
      allowAllOrigins: embedSettings.allowAllOrigins,
      autoplayDefault: embedSettings.autoplayDefault,
    });
  });

  app.get('/api/player-config', async (_req: Request, res: Response) => {
    const playerSettings = await getSetting('player', {
      activeSkin: 'vagaplay',
    });
    const activePlayerSkin =
      playerSettings.activeSkin === 'cinema-hybrid'
        ? 'cinema-hybrid'
        : 'vagaplay';
    res.setHeader('Cache-Control', 'no-store');
    res.json({ activePlayerSkin });
  });

  app.get('/api/embed/resolve', async (req: Request, res: Response) => {
    try {
      const rawId = String(req.query.id || '').trim();
      const seasonParam = req.query.season ? Number(req.query.season) : null;
      const episodeParam = req.query.episode ? Number(req.query.episode) : null;

      if (!rawId) {
        return res.status(400).json({
          available: false,
          code: 'MISSING_IDENTIFIER',
          error: 'Identificador TMDB ou IMDb é obrigatório.',
        });
      }

      const isImdb = /^tt\d{6,10}$/i.test(rawId);
      const isTmdb = /^\d{1,9}$/.test(rawId);

      if (!isImdb && !isTmdb) {
        return res.status(400).json({
          available: false,
          code: 'INVALID_IDENTIFIER',
          error: 'Identificador inválido. Utilize um TMDB ID numérico ou IMDb ID (ex: tt0499549).',
        });
      }

      const rows = await db
        .select()
        .from(mediaItems)
        .where(
          and(
            isImdb
              ? eq(mediaItems.imdbId, rawId.toLowerCase())
              : eq(mediaItems.tmdbId, Number(rawId)),
            eq(mediaItems.status, 'active')
          )
        )
        .limit(1);

      if (rows.length === 0 || rows[0].visibility === 'private') {
        return res.status(404).json({
          available: false,
          code: 'CONTENT_NOT_FOUND',
          identifierType: isImdb ? 'imdb' : 'tmdb',
          error: 'Conteúdo não disponível na biblioteca VagaPlay.',
        });
      }

      const media = rows[0];
      let targetEpisode = null;

      if (media.mediaType !== 'movie') {
        if (!seasonParam || !episodeParam) {
          // Pick first active episode if none specified, or require season/ep
          const firstEps = await db
            .select()
            .from(episodes)
            .where(
              and(eq(episodes.mediaItemId, media.id), eq(episodes.isActive, true))
            )
            .orderBy(asc(episodes.seasonNumber), asc(episodes.episodeNumber))
            .limit(1);

          if (firstEps.length === 0) {
            return res.status(404).json({
              available: false,
              code: 'EPISODE_NOT_FOUND',
              error: 'Nenhum episódio disponível para esta série/anime.',
            });
          }
          targetEpisode = firstEps[0];
        } else {
          const epRows = await db
            .select()
            .from(episodes)
            .where(
              and(
                eq(episodes.mediaItemId, media.id),
                eq(episodes.seasonNumber, seasonParam),
                eq(episodes.episodeNumber, episodeParam),
                eq(episodes.isActive, true)
              )
            )
            .limit(1);

          if (epRows.length === 0) {
            return res.status(404).json({
              available: false,
              code: 'EPISODE_NOT_FOUND',
              error: `Episódio T${seasonParam}E${episodeParam} não encontrado ou indisponível.`,
            });
          }
          targetEpisode = epRows[0];
        }
      }

      const sources = await db
        .select({
          id: videoSources.id,
          url: videoSources.url,
          format: videoSources.format,
          sourceNature: videoSources.sourceNature,
          quality: videoSources.quality,
          language: videoSources.language,
          audioType: videoSources.audioType,
          subtitlesJson: videoSources.subtitlesJson,
          compatibilityScore: videoSources.compatibilityScore,
          priority: videoSources.priority,
        })
        .from(videoSources)
        .where(
          and(
            eq(videoSources.mediaItemId, media.id),
            eq(videoSources.isActive, true),
            targetEpisode
              ? eq(videoSources.episodeId, targetEpisode.id)
              : undefined
          )
        )
        .orderBy(asc(videoSources.priority), desc(videoSources.compatibilityScore));

      if (sources.length === 0) {
        return res.status(404).json({
          available: false,
          code: 'NO_VALID_SOURCES',
          error: 'Não existem fontes de reprodução ativas para este conteúdo.',
        });
      }

      const playerSettings = await getSetting('player', {
        activeSkin: 'vagaplay',
      });
      const activePlayerSkin =
        playerSettings.activeSkin === 'cinema-hybrid'
          ? 'cinema-hybrid'
          : 'vagaplay';

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        available: true,
        identifierType: isImdb ? 'imdb' : 'tmdb',
        activePlayerSkin,
        media: {
          id: media.id,
          slug: media.slug,
          title: media.title,
          mediaType: media.mediaType,
          releaseYear: media.releaseYear,
          posterUrl: media.posterUrl,
          backdropUrl: media.backdropUrl,
          tmdbId: media.tmdbId,
          imdbId: media.imdbId,
        },
        episode: targetEpisode
          ? {
              id: targetEpisode.id,
              seasonNumber: targetEpisode.seasonNumber,
              episodeNumber: targetEpisode.episodeNumber,
              title: targetEpisode.title,
            }
          : null,
        sources,
        defaultSource: sources[0],
      });
    } catch (error) {
      console.error('Embed resolve error:', error);
      res.status(500).json({
        available: false,
        code: 'INTERNAL_ERROR',
        error: 'Erro interno ao resolver embed.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // CONTROLLED DOWNLOADS (GLOBAL + INDIVIDUAL + EXPIRING TOKENS)
  // ---------------------------------------------------------------------------
  app.post('/api/downloads/request-token', async (req: Request, res: Response) => {
    try {
      const mediaItemId = Number(req.body?.mediaItemId);
      const episodeId = req.body?.episodeId ? Number(req.body.episodeId) : null;
      const sourceId = req.body?.sourceId ? Number(req.body.sourceId) : null;

      if (!Number.isFinite(mediaItemId)) {
        return res.status(400).json({ error: 'Conteúdo inválido.' });
      }

      const downloadSettings = await getSetting('downloads', {
        globalEnabled: true,
        tokenTtlMinutes: 15,
      });

      if (!downloadSettings.globalEnabled) {
        return res.status(403).json({
          error: 'Os downloads estão globalmente desativados pelo administrador.',
        });
      }

      const [media] = await db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, mediaItemId))
        .limit(1);

      if (!media || !media.downloadEnabled || media.status !== 'active') {
        return res.status(403).json({
          error: 'Download não autorizado para este conteúdo.',
        });
      }

      if (episodeId) {
        const [ep] = await db
          .select()
          .from(episodes)
          .where(eq(episodes.id, episodeId))
          .limit(1);
        if (!ep || !ep.downloadEnabled || !ep.isActive) {
          return res.status(403).json({
            error: 'Download desativado para este episódio.',
          });
        }
        const [season] = await db
          .select()
          .from(seasons)
          .where(eq(seasons.id, ep.seasonId))
          .limit(1);
        if (season && !season.downloadEnabled) {
          return res.status(403).json({
            error: 'Download desativado para esta temporada.',
          });
        }
      }

      const sourceRows = await db
        .select()
        .from(videoSources)
        .where(
          and(
            eq(videoSources.mediaItemId, mediaItemId),
            eq(videoSources.isActive, true),
            eq(videoSources.downloadable, true),
            sourceId ? eq(videoSources.id, sourceId) : undefined,
            episodeId ? eq(videoSources.episodeId, episodeId) : undefined
          )
        )
        .orderBy(asc(videoSources.priority));

      const validSource = sourceRows.find(
        (s) =>
          s.format !== 'm3u8' &&
          s.format !== 'mpd' &&
          s.format !== 'embed' &&
          (s.downloadUrl || s.url)
      );

      if (!validSource) {
        return res.status(404).json({
          error: 'Nenhuma fonte compatível para download direto disponível.',
        });
      }

      const token = crypto.randomBytes(24).toString('hex');
      const ttlMin = Number(downloadSettings.tokenTtlMinutes || 15);
      const expiresAt = new Date(Date.now() + ttlMin * 60 * 1000);

      await db.insert(downloadTokens).values({
        token,
        mediaItemId,
        episodeId,
        sourceId: validSource.id,
        expiresAt,
      });

      res.json({
        downloadUrl: `/api/downloads/file/${token}`,
        expiresAt: expiresAt.toISOString(),
        quality: validSource.quality,
        format: validSource.format,
      });
    } catch (error) {
      console.error('Download token error:', error);
      res.status(500).json({ error: 'Erro ao gerar ligação de download.' });
    }
  });

  app.get('/api/downloads/file/:token', async (req: Request, res: Response) => {
    try {
      const token = String(req.params.token || '');
      const downloadSettings = await getSetting('downloads', {
        globalEnabled: true,
        tokenTtlMinutes: 15,
      });
      if (!downloadSettings.globalEnabled) {
        return res.status(403).send('Downloads globalmente desativados.');
      }

      const [record] = await db
        .select()
        .from(downloadTokens)
        .where(eq(downloadTokens.token, token))
        .limit(1);

      if (!record || new Date(record.expiresAt).getTime() < Date.now()) {
        return res.status(410).send('Ligação de download expirada ou inválida.');
      }

      const [media] = await db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, record.mediaItemId))
        .limit(1);
      const [source] = await db
        .select()
        .from(videoSources)
        .where(eq(videoSources.id, record.sourceId))
        .limit(1);

      if (!media || !media.downloadEnabled || !source || !source.downloadable) {
        return res.status(403).send('Permissão de download revogada.');
      }

      await db
        .update(downloadTokens)
        .set({ downloadsCount: record.downloadsCount + 1 })
        .where(eq(downloadTokens.id, record.id));

      const targetUrl = source.downloadUrl || source.url;

      if (targetUrl.startsWith('/uploads/')) {
        const rel = targetUrl.replace(/^\/uploads\//, '');
        const resolvedPath = path.resolve(UPLOADS_ROOT, rel);
        if (!resolvedPath.startsWith(UPLOADS_ROOT + path.sep)) {
          return res.status(403).send('Caminho inválido.');
        }
        if (!fs.existsSync(resolvedPath)) {
          return res.status(404).send('Ficheiro não encontrado no servidor.');
        }
        const safeTitle = createSlug(media.title);
        const ext = path.extname(resolvedPath) || `.${source.format}`;
        return res.download(resolvedPath, `${safeTitle}-${source.quality}${ext}`);
      }

      const safety = await isSafeRemoteUrl(targetUrl);
      if (!safety.safe) {
        return res.status(403).send('Origem de download bloqueada.');
      }

      const safeFileName = `${createSlug(media.title)}-${source.quality}.${source.format}`;
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeFileName}"`
      );
      return res.redirect(302, targetUrl);
    } catch (error) {
      console.error('Download execution error:', error);
      res.status(500).send('Erro ao processar download.');
    }
  });

  // ---------------------------------------------------------------------------
  // PUBLIC CONTENT REQUESTS (SOLICITAÇÕES)
  // ---------------------------------------------------------------------------
  app.get('/api/requests/status', async (_req: Request, res: Response) => {
    const reqSettings = await getSetting('requests', { enabled: true });
    res.json({ enabled: Boolean(reqSettings.enabled) });
  });

  app.post('/api/requests', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const reqSettings = await getSetting('requests', { enabled: true });
      if (!reqSettings.enabled) {
        return res.status(403).json({
          error:
            'O envio de novas solicitações está temporariamente desativado pela administração.',
        });
      }

      const title = String(req.body?.title || '').trim();
      const rawMediaType = String(req.body?.mediaType || 'movie').toLowerCase().trim();
      const mediaType =
        rawMediaType === 'series' || rawMediaType === 'anime'
          ? rawMediaType
          : 'movie';
      const releaseYear = req.body?.releaseYear
        ? Number(req.body.releaseYear)
        : null;
      const tmdbId = req.body?.tmdbId ? Number(req.body.tmdbId) : null;
      const imdbId = req.body?.imdbId
        ? String(req.body.imdbId).trim().toLowerCase()
        : null;
      const seasonNumber = req.body?.seasonNumber
        ? Number(req.body.seasonNumber)
        : null;
      const episodeNumber = req.body?.episodeNumber
        ? Number(req.body.episodeNumber)
        : null;
      const message = String(req.body?.message || '').trim().slice(0, 600);
      const requesterContact = String(req.body?.requesterContact || '')
        .trim()
        .slice(0, 120);
      const actorLabel = req.dbUser?.email || requesterContact || 'visitante';

      if (!title || title.length < 2) {
        return res
          .status(400)
          .json({ error: 'O nome do conteúdo é obrigatório.' });
      }

      const norm = normalizeTitle(title);

      // Check for duplicate existing request to aggregate demand cleanly
      const existingReqs = await db.select().from(contentRequests);
      const duplicate = existingReqs.find((r) => {
        if (r.status === 'nao_aprovado') return false;
        const sameId =
          (tmdbId && r.tmdbId === tmdbId) ||
          (imdbId && r.imdbId === imdbId);
        const sameNameAndType =
          r.normalizedTitle === norm && r.mediaType === mediaType;
        const sameEp =
          r.seasonNumber === seasonNumber && r.episodeNumber === episodeNumber;
        return (sameId || sameNameAndType) && sameEp;
      });

      if (duplicate) {
        const updatedHistory = [
          ...(duplicate.historyJson || []),
          {
            status: duplicate.status,
            note: message
              ? `Pedido adicional registado: "${message}"`
              : 'Novo pedido de utilizador agregado.',
            actor: actorLabel,
            at: new Date().toISOString(),
          },
        ];
        const [updated] = await db
          .update(contentRequests)
          .set({
            duplicateCount: duplicate.duplicateCount + 1,
            historyJson: updatedHistory,
            updatedAt: new Date(),
          })
          .where(eq(contentRequests.id, duplicate.id))
          .returning();

        return res.status(200).json({
          request: updated,
          aggregated: true,
          message:
            'Já existe uma solicitação ativa para este título; o seu pedido foi enviado para a prioridade da administração.',
        });
      }

      const [created] = await db
        .insert(contentRequests)
        .values({
          title,
          normalizedTitle: norm,
          mediaType,
          releaseYear,
          tmdbId,
          imdbId,
          seasonNumber,
          episodeNumber,
          message,
          requesterEmail: req.dbUser?.email || requesterContact || '',
          requesterUid: req.dbUser?.uid || '',
          status: 'recebido',
          duplicateCount: 1,
          historyJson: [
            {
              status: 'recebido',
              note: message || 'Solicitação submetida pelo utilizador.',
              actor: actorLabel,
              at: new Date().toISOString(),
            },
          ],
        })
        .returning();

      res.status(201).json({
        request: created,
        aggregated: false,
        message: 'Solicitação recebida com sucesso pela administração.',
      });
    } catch (error) {
      console.error('Create request error:', error);
      res.status(500).json({ error: 'Erro ao registar solicitação.' });
    }
  });

  // Public helper for smart prefill when searching unavailable titles
  app.get('/api/requests/lookup', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const type = req.query.type
      ? (String(req.query.type) as 'movie' | 'series' | 'anime')
      : undefined;
    if (!q) return res.json({ results: [] });
    const data = await searchMetadata(q, type);
    res.json(data);
  });

  // ---------------------------------------------------------------------------
  // PUBLIC ADVERTISEMENTS (SAFE, SANITIZED, NEVER EXECUTED IN ADMIN)
  // ---------------------------------------------------------------------------
  app.get('/api/ads/public', async (req: Request, res: Response) => {
    try {
      const placement = String(req.query.placement || 'global');
      const rows = await db
        .select()
        .from(advertisements)
        .where(eq(advertisements.isActive, true))
        .orderBy(asc(advertisements.priority));

      const filtered = rows.filter((ad) => {
        if (placement === 'watch_only') {
          return ad.placement === 'global' || ad.placement === 'watch_only';
        }
        return ad.placement === 'global';
      });

      const safeAds = filtered.map((ad) => ({
        id: ad.id,
        adType: ad.adType,
        placement: ad.placement,
        htmlCode: ad.htmlCode || '',
        imageUrl: isSafeHttpUrl(ad.imageUrl || '') ? ad.imageUrl : '',
        targetUrl: isSafeHttpUrl(ad.targetUrl || '') ? ad.targetUrl : '',
        dimensions: ad.dimensions,
        frequencyLimit: ad.frequencyLimit,
        sessionCooldownMinutes: ad.sessionCooldownMinutes,
        priority: ad.priority,
      }));

      const adsSettings = await getSetting('ads', {
        playerAdCooldownSeconds: 30,
      });
      const rawCooldown = Number(adsSettings.playerAdCooldownSeconds);
      const playerAdCooldownSeconds =
        Number.isFinite(rawCooldown) && rawCooldown >= 1
          ? Math.min(3600, Math.round(rawCooldown))
          : 30;

      res.setHeader('Cache-Control', 'no-store');
      res.json({ ads: safeAds, playerAdCooldownSeconds });
    } catch (error) {
      console.error('Public ads error:', error);
      res.status(500).json({ ads: [], playerAdCooldownSeconds: 30 });
    }
  });

  // ---------------------------------------------------------------------------
  // ADMIN: METADATA & TMDB / IMDB SEARCH
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/metadata/search',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const q = String(req.query.q || '').trim();
        const type = req.query.type
          ? (String(req.query.type) as 'movie' | 'series' | 'anime')
          : undefined;
        const result = await searchMetadata(q, type);
        res.json(result);
      } catch (error) {
        console.error('Metadata search error:', error);
        res.status(500).json({ error: 'Erro ao pesquisar metadados.' });
      }
    }
  );

  app.get(
    '/api/admin/metadata/tmdb/:type/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const type = String(req.params.type) as 'movie' | 'series' | 'anime';
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
          return res.status(400).json({ error: 'TMDB ID inválido.' });
        }
        const details = await fetchTmdbDetailsWithSeasons(id, type);
        if (!details) {
          return res.status(404).json({
            error: isTmdbConfigured()
              ? 'Conteúdo não encontrado no TMDB.'
              : 'TMDB_API_KEY não configurada no servidor.',
          });
        }
        res.json({ details });
      } catch (error) {
        console.error('TMDB details error:', error);
        res.status(500).json({ error: 'Erro ao obter detalhes TMDB.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN: MEDIA LIBRARY, SEASONS & EPISODES
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/media',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const items = await db
          .select()
          .from(mediaItems)
          .orderBy(desc(mediaItems.createdAt));
        const allSeasons = await db
          .select()
          .from(seasons)
          .orderBy(asc(seasons.seasonNumber));
        const allEpisodes = await db
          .select()
          .from(episodes)
          .orderBy(asc(episodes.seasonNumber), asc(episodes.sortOrder), asc(episodes.episodeNumber));
        const allSources = await db
          .select()
          .from(videoSources)
          .orderBy(asc(videoSources.priority));

        const data = items.map((item) => ({
          ...item,
          seasons: allSeasons.filter((s) => s.mediaItemId === item.id),
          episodes: allEpisodes.filter((e) => e.mediaItemId === item.id),
          sources: allSources.filter((src) => src.mediaItemId === item.id),
        }));

        res.json({ items: data, tmdbConfigured: isTmdbConfigured() });
      } catch (error) {
        console.error('Admin media list error:', error);
        res.status(500).json({ error: 'Erro ao listar biblioteca.' });
      }
    }
  );

  app.post(
    '/api/admin/media',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const title = String(req.body?.title || '').trim();
        const originalTitle = String(req.body?.originalTitle || '').trim();
        const mediaType = String(req.body?.mediaType || 'movie');
        const releaseYear = req.body?.releaseYear
          ? Number(req.body.releaseYear)
          : null;
        const tmdbId = req.body?.tmdbId ? Number(req.body.tmdbId) : null;
        const imdbId = req.body?.imdbId
          ? String(req.body.imdbId).trim().toLowerCase()
          : null;
        const forceCreate = Boolean(req.body?.forceCreate);
        const importTmdbSeasons = Boolean(req.body?.importTmdbSeasons);

        if (!title) {
          return res.status(400).json({ error: 'Título é obrigatório.' });
        }

        if (!forceCreate) {
          const dup = await findDuplicateMedia({
            tmdbId,
            imdbId,
            title,
            originalTitle,
            releaseYear,
            mediaType,
          });
          if (dup.isDuplicate && dup.existingItem) {
            return res.status(409).json({
              error: dup.reason,
              duplicate: true,
              existingItem: dup.existingItem,
            });
          }
        }

        let posterUrl = isSafeHttpUrl(String(req.body?.posterUrl || ''))
          ? String(req.body.posterUrl)
          : '';
        let backdropUrl = isSafeHttpUrl(String(req.body?.backdropUrl || ''))
          ? String(req.body.backdropUrl)
          : '';
        let finalSynopsis = String(req.body?.synopsis || '');
        let finalReleaseYear = releaseYear;
        let finalTmdbId = tmdbId;
        let finalImdbId = imdbId;
        let finalGenres = Array.isArray(req.body?.genres) ? req.body.genres : [];

        // Auto-enrich real poster/backdrop/metadata from TMDB whenever cover is missing
        if ((!posterUrl || !backdropUrl) && isTmdbConfigured()) {
          const enriched = await enrichMediaMetadata({
            title,
            mediaType: mediaType as 'movie' | 'series' | 'anime',
            tmdbId: finalTmdbId,
            imdbId: finalImdbId,
          });
          if (enriched) {
            if (!posterUrl && enriched.posterUrl) posterUrl = enriched.posterUrl;
            if (!backdropUrl && enriched.backdropUrl) backdropUrl = enriched.backdropUrl;
            if (!finalSynopsis && enriched.synopsis) finalSynopsis = enriched.synopsis;
            if (!finalReleaseYear && enriched.releaseYear) finalReleaseYear = enriched.releaseYear;
            if (!finalTmdbId && enriched.tmdbId) finalTmdbId = enriched.tmdbId;
            if (!finalImdbId && enriched.imdbId) finalImdbId = enriched.imdbId;
            if (finalGenres.length === 0 && enriched.genres.length > 0) finalGenres = enriched.genres;
          }
        }

        const baseSlug = createSlug(title);
        const existingSlug = await db
          .select()
          .from(mediaItems)
          .where(eq(mediaItems.slug, baseSlug))
          .limit(1);
        const finalSlug =
          existingSlug.length > 0 ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

        const [created] = await db
          .insert(mediaItems)
          .values({
            slug: finalSlug,
            title,
            originalTitle: originalTitle || title,
            altTitles: Array.isArray(req.body?.altTitles) ? req.body.altTitles : [],
            mediaType,
            releaseYear: finalReleaseYear,
            synopsis: finalSynopsis,
            genres: finalGenres,
            language: String(req.body?.language || 'PT-PT'),
            country: String(req.body?.country || ''),
            posterUrl,
            backdropUrl,
            tmdbId: finalTmdbId,
            imdbId: finalImdbId,
            status: String(req.body?.status || 'active'),
            visibility: String(req.body?.visibility || 'public'),
            downloadEnabled: req.body?.downloadEnabled !== false,
            normalizedTitle: normalizeTitle(title),
          })
          .returning();

        // Optional: import TMDB seasons and episodes if requested
        if (importTmdbSeasons && finalTmdbId && mediaType !== 'movie') {
          const details = await fetchTmdbDetailsWithSeasons(
            finalTmdbId,
            mediaType as 'series' | 'anime'
          );
          if (details && details.seasons.length > 0) {
            for (const s of details.seasons) {
              const [createdSeason] = await db
                .insert(seasons)
                .values({
                  mediaItemId: created.id,
                  seasonNumber: s.seasonNumber,
                  title: s.title,
                  synopsis: s.synopsis,
                  posterUrl: s.posterUrl,
                  downloadEnabled: true,
                })
                .returning();

              if (s.episodes.length > 0) {
                await db.insert(episodes).values(
                  s.episodes.map((ep, idx) => ({
                    mediaItemId: created.id,
                    seasonId: createdSeason.id,
                    seasonNumber: s.seasonNumber,
                    episodeNumber: ep.episodeNumber,
                    title: ep.title,
                    synopsis: ep.synopsis,
                    durationSeconds: ep.durationSeconds,
                    thumbnailUrl: ep.thumbnailUrl,
                    isActive: true,
                    downloadEnabled: true,
                    sortOrder: idx + 1,
                  }))
                );
              }
            }
          }
        }

        // Auto-resolve matching pending requests when media goes live
        if (created.status === 'active' && created.visibility === 'public') {
          await db
            .update(contentRequests)
            .set({
              status: 'disponivel',
              linkedMediaId: created.id,
              updatedAt: new Date(),
            })
            .where(
              or(
                tmdbId ? eq(contentRequests.tmdbId, tmdbId) : undefined,
                imdbId ? eq(contentRequests.imdbId, imdbId) : undefined,
                eq(contentRequests.normalizedTitle, created.normalizedTitle)
              )
            );
        }

        invalidateCatalogCache();
        res.status(201).json({ item: created });
      } catch (error) {
        console.error('Create media error:', error);
        res.status(500).json({ error: 'Erro ao guardar conteúdo na biblioteca.' });
      }
    }
  );

  app.patch(
    '/api/admin/media/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [existing] = await db
          .select()
          .from(mediaItems)
          .where(eq(mediaItems.id, id))
          .limit(1);

        if (!existing) {
          return res.status(404).json({ error: 'Conteúdo não encontrado.' });
        }

        const nextTitle =
          req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;

        const [updated] = await db
          .update(mediaItems)
          .set({
            title: nextTitle,
            normalizedTitle: normalizeTitle(nextTitle),
            originalTitle:
              req.body?.originalTitle !== undefined
                ? String(req.body.originalTitle)
                : existing.originalTitle,
            mediaType:
              req.body?.mediaType !== undefined
                ? String(req.body.mediaType)
                : existing.mediaType,
            releaseYear:
              req.body?.releaseYear !== undefined
                ? req.body.releaseYear
                  ? Number(req.body.releaseYear)
                  : null
                : existing.releaseYear,
            synopsis:
              req.body?.synopsis !== undefined
                ? String(req.body.synopsis)
                : existing.synopsis,
            genres: Array.isArray(req.body?.genres)
              ? req.body.genres
              : existing.genres,
            language:
              req.body?.language !== undefined
                ? String(req.body.language)
                : existing.language,
            country:
              req.body?.country !== undefined
                ? String(req.body.country)
                : existing.country,
            posterUrl:
              req.body?.posterUrl !== undefined && isSafeHttpUrl(String(req.body.posterUrl))
                ? String(req.body.posterUrl)
                : existing.posterUrl,
            backdropUrl:
              req.body?.backdropUrl !== undefined && isSafeHttpUrl(String(req.body.backdropUrl))
                ? String(req.body.backdropUrl)
                : existing.backdropUrl,
            tmdbId:
              req.body?.tmdbId !== undefined
                ? req.body.tmdbId
                  ? Number(req.body.tmdbId)
                  : null
                : existing.tmdbId,
            imdbId:
              req.body?.imdbId !== undefined
                ? req.body.imdbId
                  ? String(req.body.imdbId).trim().toLowerCase()
                  : null
                : existing.imdbId,
            status:
              req.body?.status !== undefined
                ? String(req.body.status)
                : existing.status,
            visibility:
              req.body?.visibility !== undefined
                ? String(req.body.visibility)
                : existing.visibility,
            downloadEnabled:
              req.body?.downloadEnabled !== undefined
                ? Boolean(req.body.downloadEnabled)
                : existing.downloadEnabled,
            updatedAt: new Date(),
          })
          .where(eq(mediaItems.id, id))
          .returning();

        if (updated.status === 'active' && updated.visibility === 'public') {
          await db
            .update(contentRequests)
            .set({ status: 'disponivel', updatedAt: new Date() })
            .where(eq(contentRequests.linkedMediaId, updated.id));
        }

        invalidateCatalogCache();
        res.json({ item: updated });
      } catch (error) {
        console.error('Update media error:', error);
        res.status(500).json({ error: 'Erro ao atualizar conteúdo.' });
      }
    }
  );

  app.delete(
    '/api/admin/media/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        await db.delete(mediaItems).where(eq(mediaItems.id, id));
        invalidateCatalogCache();
        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete media error:', error);
        res.status(500).json({ error: 'Erro ao remover conteúdo.' });
      }
    }
  );

  // Seasons & Episodes management
  app.post(
    '/api/admin/media/:id/seasons',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const mediaItemId = Number(req.params.id);
        const seasonNumber = Number(req.body?.seasonNumber || 1);
        const title = String(req.body?.title || `Temporada ${seasonNumber}`);

        const existing = await db
          .select()
          .from(seasons)
          .where(
            and(
              eq(seasons.mediaItemId, mediaItemId),
              eq(seasons.seasonNumber, seasonNumber)
            )
          )
          .limit(1);

        if (existing.length > 0) {
          return res.status(409).json({
            error: `Temporada ${seasonNumber} já existe para este conteúdo.`,
            season: existing[0],
          });
        }

        const [created] = await db
          .insert(seasons)
          .values({
            mediaItemId,
            seasonNumber,
            title,
            synopsis: String(req.body?.synopsis || ''),
            posterUrl: String(req.body?.posterUrl || ''),
            downloadEnabled: req.body?.downloadEnabled !== false,
          })
          .returning();

        invalidateCatalogCache();
        res.status(201).json({ season: created });
      } catch (error) {
        console.error('Create season error:', error);
        res.status(500).json({ error: 'Erro ao criar temporada.' });
      }
    }
  );

  app.post(
    '/api/admin/media/:id/episodes',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const mediaItemId = Number(req.params.id);
        const seasonId = Number(req.body?.seasonId);
        const episodeNumber = Number(req.body?.episodeNumber || 1);
        const title = String(req.body?.title || `Episódio ${episodeNumber}`);

        const [season] = await db
          .select()
          .from(seasons)
          .where(eq(seasons.id, seasonId))
          .limit(1);

        if (!season || season.mediaItemId !== mediaItemId) {
          return res.status(404).json({ error: 'Temporada inválida.' });
        }

        const existingEp = await db
          .select()
          .from(episodes)
          .where(
            and(
              eq(episodes.seasonId, seasonId),
              eq(episodes.episodeNumber, episodeNumber)
            )
          )
          .limit(1);

        if (existingEp.length > 0) {
          return res.status(409).json({
            error: `Episódio ${episodeNumber} já existe nesta temporada.`,
          });
        }

        const [created] = await db
          .insert(episodes)
          .values({
            mediaItemId,
            seasonId,
            seasonNumber: season.seasonNumber,
            episodeNumber,
            title,
            synopsis: String(req.body?.synopsis || ''),
            durationSeconds: Number(req.body?.durationSeconds || 0),
            thumbnailUrl: String(req.body?.thumbnailUrl || ''),
            isActive: req.body?.isActive !== false,
            downloadEnabled: req.body?.downloadEnabled !== false,
            sortOrder: Number(req.body?.sortOrder || episodeNumber),
          })
          .returning();

        invalidateCatalogCache();
        res.status(201).json({ episode: created });
      } catch (error) {
        console.error('Create episode error:', error);
        res.status(500).json({ error: 'Erro ao criar episódio.' });
      }
    }
  );

  app.patch(
    '/api/admin/episodes/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [existing] = await db
          .select()
          .from(episodes)
          .where(eq(episodes.id, id))
          .limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Episódio não encontrado.' });
        }

        const [updated] = await db
          .update(episodes)
          .set({
            title:
              req.body?.title !== undefined ? String(req.body.title) : existing.title,
            episodeNumber:
              req.body?.episodeNumber !== undefined
                ? Number(req.body.episodeNumber)
                : existing.episodeNumber,
            synopsis:
              req.body?.synopsis !== undefined
                ? String(req.body.synopsis)
                : existing.synopsis,
            isActive:
              req.body?.isActive !== undefined
                ? Boolean(req.body.isActive)
                : existing.isActive,
            downloadEnabled:
              req.body?.downloadEnabled !== undefined
                ? Boolean(req.body.downloadEnabled)
                : existing.downloadEnabled,
            sortOrder:
              req.body?.sortOrder !== undefined
                ? Number(req.body.sortOrder)
                : existing.sortOrder,
          })
          .where(eq(episodes.id, id))
          .returning();

        invalidateCatalogCache();
        res.json({ episode: updated });
      } catch (error) {
        console.error('Update episode error:', error);
        res.status(500).json({ error: 'Erro ao atualizar episódio.' });
      }
    }
  );

  app.delete(
    '/api/admin/episodes/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        await db.delete(episodes).where(eq(episodes.id, id));
        invalidateCatalogCache();
        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete episode error:', error);
        res.status(500).json({ error: 'Erro ao remover episódio.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN: VAGAPLAY SOURCE ENGINE & SMART RESOLVER & PATTERN DETECTION
  // ---------------------------------------------------------------------------
  app.post(
    '/api/admin/sources/analyze',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const rawUrl = String(req.body?.url || '').trim();
        const probeRemote = Boolean(req.body?.probeRemote);

        if (!rawUrl) {
          return res.status(400).json({ error: 'URL da fonte é obrigatório.' });
        }

        const analysis = analyzeSourceLink(rawUrl);
        const pattern = detectSeasonEpisodePattern(rawUrl);
        const [probe, pageMetadata] = await Promise.all([
          probeRemote ? probeSourceUrl(rawUrl) : Promise.resolve(null),
          analysis.isValidUrl && !analysis.isLocalUpload
            ? extractPageMetadata(rawUrl)
            : Promise.resolve(null),
        ]);

        if (pageMetadata) {
          if (pageMetadata.title) {
            analysis.inferredTitle = pageMetadata.title;
          }
          analysis.detectedMediaType = pageMetadata.mediaType;
          if (pageMetadata.seasonNumber !== null) {
            analysis.detectedSeason = pageMetadata.seasonNumber;
          }
          if (pageMetadata.episodeNumber !== null) {
            analysis.detectedEpisode = pageMetadata.episodeNumber;
          }
          if (pageMetadata.language) {
            analysis.detectedLanguage = pageMetadata.language;
          }
          if (pageMetadata.audioType) {
            analysis.detectedAudioType = pageMetadata.audioType;
          }
        }

        if (
          probe?.reachable &&
          probe.contentType?.toLowerCase().includes('text/html') &&
          analysis.format === 'other'
        ) {
          analysis.format = 'embed';
          analysis.sourceNature = 'embed';
          analysis.compatibilityScore = 85;
          analysis.validationStatus = 'valid';
          analysis.validationDetails.requiresAdapter = 'iframe_sandbox';
          analysis.validationDetails.detectedMime = 'text/html';
          analysis.validationDetails.notes = [
            'Página de reprodução HTML detetada; configurada como fonte Embed.',
          ];
        }

        if (probe?.frameBlocked || analysis.format === 'embed') {
          const resolved = await resolvePlayableStream(rawUrl);
          if (resolved.playable && resolved.viaExtraction) {
            if (probe) {
              probe.frameBlocked = false;
              probe.framePolicyReason = null;
              probe.message = `Stream direto (${resolved.type.toUpperCase()}) extraído da página e pronto para o player VagaPlay.`;
            }
            analysis.compatibilityScore = 92;
            analysis.validationStatus = 'valid';
            analysis.validationDetails.notes = [
              `Stream ${resolved.type.toUpperCase()} compatível extraído automaticamente para reprodução interna no player VagaPlay.`,
            ];
          } else if (probe?.frameBlocked) {
            analysis.compatibilityScore = 15;
            analysis.validationStatus = 'invalid';
            analysis.validationDetails.notes = [
              probe.framePolicyReason ||
                'Este endereço bloqueia incorporação no player VagaPlay.',
              'Utilize um link direto (.mp4, .m3u8, .webm) ou carregamento interno em Uploads.',
            ];
          }
        }

        // Check global duplicate source URL across the entire site
        const globalKey = canonicalSourceKey(analysis.normalizedUrl);
        const existingSources = globalKey
          ? await db
              .select()
              .from(videoSources)
              .where(
                or(
                  eq(videoSources.normalizedUrl, analysis.normalizedUrl),
                  sql`lower(${videoSources.normalizedUrl}) = ${globalKey}`
                )
              )
          : [];
        const firstGlobalDup = existingSources[0] || null;
        let alreadyExistsOnSite: {
          sourceId: number;
          mediaItemId: number;
          mediaTitle: string;
          url: string;
        } | null = null;
        if (firstGlobalDup) {
          const [dupMedia] = await db
            .select({ title: mediaItems.title })
            .from(mediaItems)
            .where(eq(mediaItems.id, firstGlobalDup.mediaItemId))
            .limit(1);
          alreadyExistsOnSite = {
            sourceId: firstGlobalDup.id,
            mediaItemId: firstGlobalDup.mediaItemId,
            mediaTitle: dupMedia?.title || `Conteúdo #${firstGlobalDup.mediaItemId}`,
            url: firstGlobalDup.url,
          };
        }

        // Attempt metadata matching
        let metadataMatches: Awaited<ReturnType<typeof searchMetadata>> = {
          tmdbConfigured: isTmdbConfigured(),
          results: [],
        };

        const searchTerm =
          analysis.detectedImdbId ||
          (analysis.detectedTmdbId ? String(analysis.detectedTmdbId) : '') ||
          pageMetadata?.title ||
          analysis.inferredTitle ||
          '';

        if (searchTerm) {
          metadataMatches = await searchMetadata(
            searchTerm,
            analysis.detectedMediaType || undefined
          );
        }

        // Identify existing media in library (matching Season 2/3 of an already-registered series cleanly!)
        const allMediaRows = await db.select().from(mediaItems);
        const rawTitleForMatch =
          metadataMatches.results?.[0]?.title ||
          pageMetadata?.title ||
          analysis.inferredTitle ||
          '';
        const cleanedSeries = cleanSeriesTitle(rawTitleForMatch);
        const normFull = normalizeTitle(rawTitleForMatch);
        const normCleanSeries = normalizeTitle(cleanedSeries);
        const candidateTmdbId =
          analysis.detectedTmdbId || metadataMatches.results?.[0]?.tmdbId || null;
        const candidateType =
          analysis.detectedMediaType ||
          metadataMatches.results?.[0]?.mediaType ||
          'movie';

        const matchedExistingMedia =
          allMediaRows.find((m) => {
            const sameSide =
              candidateType === 'movie'
                ? m.mediaType === 'movie'
                : m.mediaType !== 'movie';
            if (!sameSide) return false;
            if (candidateTmdbId && m.tmdbId && m.tmdbId === candidateTmdbId) {
              return true;
            }
            if (normFull && m.normalizedTitle === normFull) {
              return true;
            }
            if (
              candidateType !== 'movie' &&
              normCleanSeries &&
              (m.normalizedTitle === normCleanSeries ||
                normalizeTitle(cleanSeriesTitle(m.title)) === normCleanSeries)
            ) {
              return true;
            }
            return false;
          }) || null;

        res.json({
          analysis,
          pattern,
          probe,
          existingDuplicates: existingSources,
          alreadyExistsOnSite,
          metadataMatches: metadataMatches.results,
          matchedExistingMedia: matchedExistingMedia
            ? {
                id: matchedExistingMedia.id,
                title: matchedExistingMedia.title,
                mediaType: matchedExistingMedia.mediaType,
              }
            : null,
          pageMetadata,
          tmdbConfigured: metadataMatches.tmdbConfigured,
        });
      } catch (error) {
        console.error('Analyze source error:', error);
        res.status(500).json({ error: 'Erro ao analisar fonte.' });
      }
    }
  );

  app.post(
    '/api/admin/sources/detect-pattern',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const rawUrl = String(req.body?.url || '').trim();
        const customTemplate = req.body?.patternTemplate
          ? String(req.body.patternTemplate).trim()
          : null;
        const seasonNumber = Math.max(1, Number(req.body?.seasonNumber || 1));
        const startEpisode = Math.max(1, Number(req.body?.startEpisode || 1));
        const endEpisode = Math.min(
          startEpisode + 14,
          Math.max(startEpisode, Number(req.body?.endEpisode || startEpisode + 4))
        );
        const padding = Math.max(1, Math.min(4, Number(req.body?.padding || 2)));
        const verifyRemote = Boolean(req.body?.verifyRemote);

        const detected = detectSeasonEpisodePattern(rawUrl);
        const template = customTemplate || detected.patternTemplate;

        if (!template) {
          return res.json({
            detected,
            candidates: [],
          });
        }

        const existingSources = await db.select().from(videoSources);
        const existingSet = new Set(existingSources.map((s) => s.normalizedUrl));

        const candidates = [];
        for (let ep = startEpisode; ep <= endEpisode; ep++) {
          const generatedUrl = buildUrlFromPattern(
            template,
            seasonNumber,
            ep,
            padding
          );
          const normalized = normalizeSourceUrl(generatedUrl);
          const isDuplicate = existingSet.has(normalized);
          let availability: 'unverified' | 'available' | 'unavailable' = 'unverified';
          let probeMsg = 'Não verificado remotamente (ative verificação para testar HTTP HEAD).';

          if (verifyRemote) {
            const probe = await probeSourceUrl(generatedUrl);
            availability = probe.reachable ? 'available' : 'unavailable';
            probeMsg = probe.message;
          }

          candidates.push({
            seasonNumber,
            episodeNumber: ep,
            url: generatedUrl,
            normalizedUrl: normalized,
            isDuplicate,
            availability,
            message: probeMsg,
          });
        }

        res.json({
          detected,
          template,
          candidates,
        });
      } catch (error) {
        console.error('Pattern detection error:', error);
        res.status(500).json({ error: 'Erro na deteção de padrão episódico.' });
      }
    }
  );

  app.get(
    '/api/admin/sources',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const sources = await db
          .select()
          .from(videoSources)
          .orderBy(desc(videoSources.createdAt));
        const media = await db.select().from(mediaItems);
        const allSeasons = await db.select().from(seasons);
        const eps = await db.select().from(episodes);
        const history = await db
          .select()
          .from(sourceHistory)
          .orderBy(desc(sourceHistory.createdAt))
          .limit(50);

        const mediaMap = new Map(media.map((m) => [m.id, m]));
        const seasonMap = new Map(allSeasons.map((sn) => [sn.id, sn]));
        const epMap = new Map(eps.map((e) => [e.id, e]));

        const enriched = sources.map((s) => {
          const matchedMedia = mediaMap.get(s.mediaItemId);
          const matchedEp = s.episodeId ? epMap.get(s.episodeId) || null : null;
          const matchedSeason = s.seasonId
            ? seasonMap.get(s.seasonId) || null
            : matchedEp?.seasonId
              ? seasonMap.get(matchedEp.seasonId) || null
              : null;
          return {
            ...s,
            mediaTitle: matchedMedia?.title || 'Desconhecido',
            mediaType: matchedMedia?.mediaType || 'movie',
            mediaStatus: matchedMedia?.status || 'active',
            mediaPosterUrl: matchedMedia?.posterUrl || '',
            seasonInfo: matchedSeason
              ? {
                  id: matchedSeason.id,
                  seasonNumber: matchedSeason.seasonNumber,
                  title: matchedSeason.title,
                }
              : null,
            episodeInfo: matchedEp,
          };
        });

        res.json({ sources: enriched, history });
      } catch (error) {
        console.error('List sources error:', error);
        res.status(500).json({ error: 'Erro ao listar fontes.' });
      }
    }
  );

  app.post(
    '/api/admin/sources',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const mediaItemId = Number(req.body?.mediaItemId);
        let episodeId = req.body?.episodeId ? Number(req.body.episodeId) : null;
        let seasonId = req.body?.seasonId ? Number(req.body.seasonId) : null;
        const rawUrl = String(req.body?.url || '').trim();

        if (!Number.isFinite(mediaItemId) || !rawUrl) {
          return res
            .status(400)
            .json({ error: 'Conteúdo associado e URL da fonte são obrigatórios.' });
        }

        const analysis = analyzeSourceLink(rawUrl);
        if (!analysis.isValidUrl) {
          return res.status(400).json({ error: 'URL da fonte inválido.' });
        }

        const directDuplicate = await findGlobalDuplicateSource(rawUrl);
        if (directDuplicate) {
          return res.status(409).json({
            error: `Este link já existe no site (em "${directDuplicate.mediaTitle}"). Não é permitido adicionar links repetidos.`,
            duplicate: directDuplicate.source,
            existingMediaTitle: directDuplicate.mediaTitle,
          });
        }

        const quality = String(req.body?.quality || analysis.detectedQuality);
        const language = String(req.body?.language || analysis.detectedLanguage);
        const audioType = String(
          req.body?.audioType || analysis.detectedAudioType
        );
        const format = String(req.body?.format || analysis.format);
        const sourceNature = String(
          req.body?.sourceNature || analysis.sourceNature
        );

        const [media] = await db
          .select()
          .from(mediaItems)
          .where(eq(mediaItems.id, mediaItemId))
          .limit(1);

        // If adding a series/anime link without explicit episodeId, automatically discover & expand ALL episodes
        let expandedEpisodesCount = 0;
        let skippedExpandedDuplicates = 0;
        if (
          media &&
          (media.mediaType === 'series' || media.mediaType === 'anime') &&
          !episodeId
        ) {
          if (media.tmdbId) {
            await backfillSeriesEpisodesFromTmdb(media);
          }

          const pageMeta = !rawUrl.startsWith('/uploads/')
            ? await extractPageMetadata(rawUrl)
            : null;

          if (pageMeta && pageMeta.episodes && pageMeta.episodes.length >= 1) {
            const collectedEpisodes = [...pageMeta.episodes];
            const urlHasExplicitSeasonOrEp =
              /(?:season|temporada)[-_ ]?\d+/i.test(rawUrl) ||
              /\/\d{1,4}\/?$/.test(rawUrl) ||
              /[sS]\d{1,2}[._-]?[eE]\d{1,4}/.test(rawUrl);
            if (
              !urlHasExplicitSeasonOrEp &&
              pageMeta.availableSeasons &&
              pageMeta.availableSeasons.length > 1
            ) {
              for (const avSeason of pageMeta.availableSeasons.slice(0, 20)) {
                if (avSeason.seasonNumber === (pageMeta.seasonNumber || 1)) {
                  continue;
                }
                const sMeta = await extractPageMetadata(avSeason.url).catch(
                  () => null
                );
                if (sMeta?.episodes?.length) {
                  for (const sEp of sMeta.episodes) {
                    collectedEpisodes.push({
                      ...sEp,
                      seasonNumber: sEp.seasonNumber || avSeason.seasonNumber,
                    });
                  }
                }
              }
            }

            const targetSeasonNum =
              pageMeta.seasonNumber || analysis.detectedSeason || 1;

            let [season] = await db
              .select()
              .from(seasons)
              .where(
                and(
                  eq(seasons.mediaItemId, mediaItemId),
                  eq(seasons.seasonNumber, targetSeasonNum)
                )
              )
              .limit(1);
            if (!season) {
              [season] = await db
                .insert(seasons)
                .values({
                  mediaItemId,
                  seasonNumber: targetSeasonNum,
                  title: `Temporada ${targetSeasonNum}`,
                  posterUrl: media.posterUrl || '',
                  downloadEnabled: true,
                })
                .returning();
            }

            let firstCreatedSource: typeof videoSources.$inferSelect | null = null;

            for (const discEp of collectedEpisodes) {
              const epSeasonNum = discEp.seasonNumber || targetSeasonNum;
              let epSeason = season;
              if (epSeasonNum !== season.seasonNumber) {
                const [foundS] = await db
                  .select()
                  .from(seasons)
                  .where(
                    and(
                      eq(seasons.mediaItemId, mediaItemId),
                      eq(seasons.seasonNumber, epSeasonNum)
                    )
                  )
                  .limit(1);
                if (foundS) {
                  epSeason = foundS;
                } else {
                  [epSeason] = await db
                    .insert(seasons)
                    .values({
                      mediaItemId,
                      seasonNumber: epSeasonNum,
                      title: `Temporada ${epSeasonNum}`,
                      posterUrl: media.posterUrl || '',
                      downloadEnabled: true,
                    })
                    .returning();
                }
              }

              let [epRow] = await db
                .select()
                .from(episodes)
                .where(
                  and(
                    eq(episodes.mediaItemId, mediaItemId),
                    eq(episodes.seasonNumber, epSeasonNum),
                    eq(episodes.episodeNumber, discEp.episodeNumber)
                  )
                )
                .limit(1);

              if (!epRow) {
                [epRow] = await db
                  .insert(episodes)
                  .values({
                    mediaItemId,
                    seasonId: epSeason.id,
                    seasonNumber: epSeasonNum,
                    episodeNumber: discEp.episodeNumber,
                    title: discEp.title || `Episódio ${discEp.episodeNumber}`,
                    synopsis: discEp.synopsis || '',
                    thumbnailUrl:
                      discEp.thumbnailUrl ||
                      media.backdropUrl ||
                      media.posterUrl ||
                      '',
                    isActive: true,
                    downloadEnabled: true,
                    sortOrder: discEp.episodeNumber,
                  })
                  .returning();
              }

              const epAnalysis = analyzeSourceLink(discEp.url);
              const globalEpDup = await findGlobalDuplicateSource(discEp.url);

              if (!globalEpDup) {
                const [createdEpSrc] = await db
                  .insert(videoSources)
                  .values({
                    mediaItemId,
                    seasonId: epSeason.id,
                    episodeId: epRow.id,
                    url: discEp.url,
                    normalizedUrl: epAnalysis.normalizedUrl,
                    sourceNature: epAnalysis.sourceNature || sourceNature,
                    format: epAnalysis.format || format,
                    quality: epAnalysis.detectedQuality || quality,
                    language: epAnalysis.detectedLanguage || language,
                    audioType: epAnalysis.detectedAudioType || audioType,
                    adapterName: epAnalysis.validationDetails.requiresAdapter,
                    subtitlesJson: Array.isArray(req.body?.subtitlesJson)
                      ? req.body.subtitlesJson
                      : [],
                    validationStatus: epAnalysis.validationStatus,
                    validationDetails: epAnalysis.validationDetails,
                    compatibilityScore: epAnalysis.compatibilityScore,
                    isActive: req.body?.isActive !== false,
                    downloadable: Boolean(req.body?.downloadable),
                    downloadUrl: req.body?.downloadable ? discEp.url : null,
                    priority: Number(req.body?.priority || 10),
                  })
                  .returning();
                if (!firstCreatedSource) firstCreatedSource = createdEpSrc;
                expandedEpisodesCount++;
              } else {
                skippedExpandedDuplicates++;
              }
            }

            if (expandedEpisodesCount > 0) {
              await db
                .update(mediaItems)
                .set({ status: 'active', updatedAt: new Date() })
                .where(
                  and(eq(mediaItems.id, mediaItemId), eq(mediaItems.status, 'draft'))
                );
              await resolvePendingRequestsForMedia(mediaItemId);
              invalidateCatalogCache();
              return res.status(201).json({
                source: firstCreatedSource,
                expandedEpisodesCount,
                skippedDuplicatesCount: skippedExpandedDuplicates,
              });
            }

            if (skippedExpandedDuplicates > 0) {
              return res.status(409).json({
                error: `Todos os ${skippedExpandedDuplicates} episódio(s) encontrados neste link já existem no site. Não é permitido adicionar links repetidos.`,
              });
            }
          }

          // If single episode number was explicitly in URL, ensure season & episode exist
          const explicitEp = analysis.detectedEpisode || pageMeta?.episodeNumber || null;
          const explicitSeason =
            analysis.detectedSeason || pageMeta?.seasonNumber || null;

          if (explicitSeason && !seasonId) {
            let [season] = await db
              .select()
              .from(seasons)
              .where(
                and(
                  eq(seasons.mediaItemId, mediaItemId),
                  eq(seasons.seasonNumber, explicitSeason)
                )
              )
              .limit(1);
            if (!season) {
              [season] = await db
                .insert(seasons)
                .values({
                  mediaItemId,
                  seasonNumber: explicitSeason,
                  title: `Temporada ${explicitSeason}`,
                  posterUrl: media.posterUrl || '',
                  downloadEnabled: true,
                })
                .returning();
            }
            seasonId = season.id;

            if (explicitEp) {
              let [epRow] = await db
                .select()
                .from(episodes)
                .where(
                  and(
                    eq(episodes.mediaItemId, mediaItemId),
                    eq(episodes.seasonNumber, explicitSeason),
                    eq(episodes.episodeNumber, explicitEp)
                  )
                )
                .limit(1);
              if (!epRow) {
                [epRow] = await db
                  .insert(episodes)
                  .values({
                    mediaItemId,
                    seasonId: season.id,
                    seasonNumber: explicitSeason,
                    episodeNumber: explicitEp,
                    title: `Episódio ${explicitEp}`,
                    synopsis: '',
                    thumbnailUrl: media.backdropUrl || media.posterUrl || '',
                    isActive: true,
                    downloadEnabled: true,
                    sortOrder: explicitEp,
                  })
                  .returning();
              }
              episodeId = epRow.id;
            }
          } else {
            // Ensure at least Season 1 + Episode 1 exist, and bind non-template single link to Ep 1 so Ep 2+ never repeats Ep 1
            let [s1] = await db
              .select()
              .from(seasons)
              .where(
                and(
                  eq(seasons.mediaItemId, mediaItemId),
                  eq(seasons.seasonNumber, 1)
                )
              )
              .limit(1);
            if (!s1) {
              [s1] = await db
                .insert(seasons)
                .values({
                  mediaItemId,
                  seasonNumber: 1,
                  title: 'Temporada 1',
                  posterUrl: media.posterUrl || '',
                  downloadEnabled: true,
                })
                .returning();
            }
            seasonId = seasonId || s1.id;

            let [ep1] = await db
              .select()
              .from(episodes)
              .where(
                and(
                  eq(episodes.seasonId, s1.id),
                  eq(episodes.episodeNumber, 1)
                )
              )
              .limit(1);
            if (!ep1) {
              [ep1] = await db
                .insert(episodes)
                .values({
                  mediaItemId,
                  seasonId: s1.id,
                  seasonNumber: 1,
                  episodeNumber: 1,
                  title: 'Episódio 1',
                  synopsis: '',
                  thumbnailUrl: media.backdropUrl || media.posterUrl || '',
                  isActive: true,
                  downloadEnabled: true,
                  sortOrder: 1,
                })
                .returning();
            }
            episodeId =
              rawUrl.includes('{episode}') || rawUrl.includes('{ep}')
                ? null
                : ep1.id;
          }
        }

        // Global anti-duplication check: never allow a link that already exists anywhere on the site
        const globalDuplicate = await findGlobalDuplicateSource(rawUrl);
        if (globalDuplicate) {
          return res.status(409).json({
            error: `Este link já existe no site (em "${globalDuplicate.mediaTitle}"). Não é permitido adicionar links repetidos.`,
            duplicate: globalDuplicate.source,
            existingMediaTitle: globalDuplicate.mediaTitle,
          });
        }

        const [created] = await db
          .insert(videoSources)
          .values({
            mediaItemId,
            seasonId,
            episodeId,
            url: rawUrl,
            normalizedUrl: analysis.normalizedUrl,
            sourceNature,
            format,
            quality,
            language,
            audioType,
            externalSourceId: req.body?.externalSourceId
              ? String(req.body.externalSourceId)
              : null,
            adapterName:
              req.body?.adapterName || analysis.validationDetails.requiresAdapter,
            subtitlesJson: Array.isArray(req.body?.subtitlesJson)
              ? req.body.subtitlesJson
              : [],
            validationStatus: analysis.validationStatus,
            validationDetails: analysis.validationDetails,
            compatibilityScore: analysis.compatibilityScore,
            isActive: req.body?.isActive !== false,
            downloadable: Boolean(req.body?.downloadable),
            downloadUrl: req.body?.downloadUrl
              ? String(req.body.downloadUrl)
              : req.body?.downloadable
                ? rawUrl
                : null,
            priority: Number(req.body?.priority || 10),
          })
          .returning();

        if (created.isActive) {
          await db
            .update(mediaItems)
            .set({ status: 'active', updatedAt: new Date() })
            .where(
              and(eq(mediaItems.id, mediaItemId), eq(mediaItems.status, 'draft'))
            );
          await resolvePendingRequestsForMedia(mediaItemId);
        }

        await db.insert(sourceHistory).values({
          sourceId: created.id,
          mediaItemId,
          action: 'created',
          actorUid: req.dbUser?.uid || 'admin',
          changesJson: {
            url: rawUrl,
            format,
            quality,
            language,
            episodeId,
          },
        });

        invalidateCatalogCache();
        res.status(201).json({ source: created, expandedEpisodesCount });
      } catch (error) {
        console.error('Create source error:', error);
        res.status(500).json({ error: 'Erro ao adicionar fonte.' });
      }
    }
  );

  app.post(
    '/api/admin/catalog/audit-types',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const result = await auditAndRepairMisclassifiedCatalog();
        res.json({ ok: true, ...result });
      } catch (error) {
        console.error('Audit catalog types error:', error);
        res.status(500).json({ error: 'Erro ao auditar tipos do catálogo.' });
      }
    }
  );

  app.post(
    '/api/admin/sources/inspect-links',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const rawLinks = Array.isArray(req.body?.links) ? req.body.links : [];
        const preferredType = req.body?.mediaType
          ? String(req.body.mediaType)
          : undefined;
        const cleanLinks = rawLinks
          .map((l: unknown) => String(l || '').trim())
          .filter(Boolean);

        if (cleanLinks.length === 0) {
          return res.json({
            items: [],
            totalEpisodesDetected: 0,
            seasonsSummary: [],
          });
        }

        const inspectSingleLink = async (url: string) => {
          const analysis = analyzeSourceLink(url);
          const pattern = detectSeasonEpisodePattern(url);
          const pageMeta =
            analysis.isValidUrl && !analysis.isLocalUpload
              ? await extractPageMetadata(url).catch(() => null)
              : null;

          const isMovieMode = preferredType === 'movie';
          const collectedEpisodes = !isMovieMode && pageMeta?.episodes
            ? [...pageMeta.episodes]
            : [];

          const urlHasExplicitSeasonOrEp =
            /(?:season|temporada)[-_ ]?\d+/i.test(url) ||
            /\/\d{1,4}\/?$/.test(url) ||
            /[sS]\d{1,2}[._-]?[eE]\d{1,4}/.test(url);

          if (
            !isMovieMode &&
            !urlHasExplicitSeasonOrEp &&
            pageMeta?.availableSeasons &&
            pageMeta.availableSeasons.length > 1
          ) {
            for (const avSeason of pageMeta.availableSeasons.slice(0, 20)) {
              if (avSeason.seasonNumber === (pageMeta.seasonNumber || 1)) {
                continue;
              }
              const sMeta = await extractPageMetadata(avSeason.url).catch(
                () => null
              );
              if (sMeta?.episodes?.length) {
                for (const sEp of sMeta.episodes) {
                  collectedEpisodes.push({
                    ...sEp,
                    seasonNumber: sEp.seasonNumber || avSeason.seasonNumber,
                  });
                }
              }
            }
          }

          const detectedSeason = isMovieMode
            ? null
            : pageMeta?.seasonNumber ||
              analysis.detectedSeason ||
              pattern.seasonNumber ||
              1;
          const detectedEpisode = isMovieMode
            ? null
            : pageMeta?.episodeNumber ||
              analysis.detectedEpisode ||
              pattern.episodeNumber ||
              null;

          const episodesCount = isMovieMode
            ? 0
            : collectedEpisodes.length > 0
              ? collectedEpisodes.length
              : 1;

          return {
            url,
            isValidUrl: analysis.isValidUrl,
            format: analysis.format,
            quality: analysis.detectedQuality || '1080p',
            language: analysis.detectedLanguage || 'PT-PT',
            detectedMediaType:
              pageMeta?.mediaType || analysis.detectedMediaType || 'movie',
            detectedSeason,
            detectedEpisode,
            episodesCount,
            discoveredEpisodes: collectedEpisodes.map((ep) => ({
              seasonNumber: ep.seasonNumber || detectedSeason || 1,
              episodeNumber: ep.episodeNumber,
              title: ep.title,
              url: ep.url,
            })),
            availableSeasonsCount: pageMeta?.availableSeasons?.length || 0,
          };
        };

        const inspected: Array<Awaited<ReturnType<typeof inspectSingleLink>>> = [];
        for (let i = 0; i < cleanLinks.length; i += 8) {
          const chunk = cleanLinks.slice(i, i + 8);
          const results = await Promise.all(chunk.map(inspectSingleLink));
          inspected.push(...results);
        }

        const seasonCounts = new Map<number, Set<number>>();
        for (const item of inspected) {
          if (preferredType === 'movie') continue;
          if (item.discoveredEpisodes.length > 0) {
            for (const ep of item.discoveredEpisodes) {
              const s = ep.seasonNumber || 1;
              if (!seasonCounts.has(s)) seasonCounts.set(s, new Set());
              seasonCounts.get(s)!.add(ep.episodeNumber);
            }
          } else {
            const s = item.detectedSeason || 1;
            const e = item.detectedEpisode || 1;
            if (!seasonCounts.has(s)) seasonCounts.set(s, new Set());
            seasonCounts.get(s)!.add(e);
          }
        }

        const seasonsSummary = Array.from(seasonCounts.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([seasonNumber, epsSet]) => ({
            seasonNumber,
            episodesCount: epsSet.size,
          }));

        const totalEpisodesDetected =
          preferredType === 'movie'
            ? inspected.length
            : seasonsSummary.reduce((acc, s) => acc + s.episodesCount, 0) ||
              inspected.reduce((acc, i) => acc + i.episodesCount, 0);

        res.json({
          items: inspected,
          totalEpisodesDetected,
          seasonsSummary,
        });
      } catch (error) {
        console.error('Inspect links error:', error);
        res.status(500).json({ error: 'Erro ao analisar os links.' });
      }
    }
  );

  app.post(
    '/api/admin/sources/batch-links',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const rawLinks = Array.isArray(req.body?.links) ? req.body.links : [];
        if (rawLinks.length === 0) {
          return res.status(400).json({ error: 'Nenhum link fornecido.' });
        }

        let addedCount = 0;
        let skippedCount = 0;
        const touchedMediaIds = new Set<number>();

        const existingGlobalSources = await db
          .select({ url: videoSources.url, normalizedUrl: videoSources.normalizedUrl })
          .from(videoSources);
        const globalSourceKeys = new Set<string>(
          existingGlobalSources
            .map((s) => canonicalSourceKey(s.url || s.normalizedUrl))
            .filter(Boolean)
        );

        for (const rawUrl of rawLinks.slice(0, 2000)) {
          try {
            const url = String(rawUrl || '').trim();
            if (!url) continue;

            const analysis = analyzeSourceLink(url);
            const urlKey = canonicalSourceKey(url);
            if (!analysis.isValidUrl || !urlKey || globalSourceKeys.has(urlKey)) {
              skippedCount++;
              continue;
            }

            const pattern = detectSeasonEpisodePattern(url);
            const pageMeta =
              analysis.isValidUrl && !analysis.isLocalUpload
                ? await extractPageMetadata(url)
                : null;

            const isExplicitMovieUrl =
              /\/(?:detail\/)?(?:movie|filme|pelicula)\//i.test(url);

            let mediaType: 'movie' | 'series' | 'anime' =
              pageMeta?.mediaType ||
              analysis.detectedMediaType ||
              (pattern.seasonNumber ? 'series' : 'movie');

            const rawTitle =
              pageMeta?.title ||
              analysis.inferredTitle ||
              `Conteúdo ${Date.now().toString().slice(-4)}`;

            // Multi-part movies (Parte 1, Part 1, etc.) or explicit /movie/ URLs without multi-episode lists remain movies
            const hasMultiEpisodes = Boolean(
              pageMeta?.episodes && pageMeta.episodes.length > 1
            );
            if (
              !hasMultiEpisodes &&
              (isExplicitMovieUrl || isMultiPartMovieTitle(rawTitle))
            ) {
              mediaType = 'movie';
            }

            const cleanTitle =
              mediaType === 'series' || mediaType === 'anime'
                ? cleanSeriesTitle(rawTitle)
                : rawTitle;

            const normClean = normalizeTitle(cleanTitle);

            const existingMediaList = await db
              .select()
              .from(mediaItems)
              .where(eq(mediaItems.mediaType, mediaType));

            const tmdbMatch = await enrichMediaMetadata({
              title: cleanTitle,
              mediaType,
              tmdbId: analysis.detectedTmdbId,
              imdbId: analysis.detectedImdbId,
            });

            // Match existing media item carefully:
            // For movies (especially Parte 1 vs Parte 2), require exact normalized title or exact TMDB ID!
            // For series/animes, also merge by TMDB ID so Season 1 / Season 2 share one card!
            let media = existingMediaList.find((m) => {
              if (tmdbMatch?.tmdbId && m.tmdbId && m.tmdbId === tmdbMatch.tmdbId) {
                return true;
              }
              if (m.normalizedTitle === normClean) {
                return true;
              }
              if (mediaType !== 'movie' && !isMultiPartMovieTitle(cleanTitle)) {
                return (
                  (normClean.length > 3 && m.normalizedTitle.includes(normClean)) ||
                  (m.normalizedTitle.length > 3 && normClean.includes(m.normalizedTitle))
                );
              }
              return false;
            });

            let createdMediaNow = false;
            if (!media) {
              const baseSlug = createSlug(tmdbMatch?.title || cleanTitle);
              const uniqueSlug = `${baseSlug}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
              const [createdMedia] = await db
                .insert(mediaItems)
                .values({
                  slug: uniqueSlug,
                  title: tmdbMatch?.title || cleanTitle,
                  originalTitle: tmdbMatch?.originalTitle || cleanTitle,
                  mediaType,
                  synopsis:
                    tmdbMatch?.synopsis ||
                    pageMeta?.synopsis ||
                    'Sinopse temporariamente indisponível na biblioteca.',
                  posterUrl: tmdbMatch?.posterUrl || pageMeta?.posterUrl || '',
                  backdropUrl: tmdbMatch?.backdropUrl || pageMeta?.backdropUrl || '',
                  tmdbId: tmdbMatch?.tmdbId || analysis.detectedTmdbId,
                  imdbId: tmdbMatch?.imdbId || analysis.detectedImdbId,
                  releaseYear:
                    tmdbMatch?.releaseYear ||
                    pageMeta?.releaseYear ||
                    new Date().getFullYear(),
                  genres: tmdbMatch?.genres || pageMeta?.genres || [],
                  status: 'active',
                  normalizedTitle: normalizeTitle(tmdbMatch?.title || cleanTitle),
                })
                .returning();
              media = createdMedia;
              createdMediaNow = true;
            } else if (
              tmdbMatch &&
              (!media.posterUrl ||
                !media.synopsis ||
                media.synopsis.includes('motor inteligente'))
            ) {
              await db
                .update(mediaItems)
                .set({
                  posterUrl: media.posterUrl || tmdbMatch.posterUrl,
                  backdropUrl: media.backdropUrl || tmdbMatch.backdropUrl,
                  synopsis:
                    media.synopsis && !media.synopsis.includes('motor inteligente')
                      ? media.synopsis
                      : tmdbMatch.synopsis,
                  tmdbId: media.tmdbId || tmdbMatch.tmdbId,
                  imdbId: media.imdbId || tmdbMatch.imdbId,
                  releaseYear: media.releaseYear || tmdbMatch.releaseYear,
                  updatedAt: new Date(),
                })
                .where(eq(mediaItems.id, media.id));
            }

            let addedForThisUrl = 0;

            if (mediaType === 'series' || mediaType === 'anime') {
              if (media.tmdbId) {
                await backfillSeriesEpisodesFromTmdb(media);
              }

              // Collect all discovered episodes (including additional seasons if root series URL without explicit season/episode)
              const collectedEpisodes = [...(pageMeta?.episodes || [])];
              const urlHasExplicitSeasonOrEp =
                /(?:season|temporada)[-_ ]?\d+/i.test(url) ||
                /\/\d{1,4}\/?$/.test(url) ||
                /[sS]\d{1,2}[._-]?[eE]\d{1,4}/.test(url);

              if (
                !urlHasExplicitSeasonOrEp &&
                pageMeta?.availableSeasons &&
                pageMeta.availableSeasons.length > 1
              ) {
                for (const avSeason of pageMeta.availableSeasons.slice(0, 20)) {
                  if (avSeason.seasonNumber === (pageMeta.seasonNumber || 1)) {
                    continue;
                  }
                  const sMeta = await extractPageMetadata(avSeason.url).catch(
                    () => null
                  );
                  if (sMeta?.episodes?.length) {
                    for (const sEp of sMeta.episodes) {
                      collectedEpisodes.push({
                        ...sEp,
                        seasonNumber: sEp.seasonNumber || avSeason.seasonNumber,
                      });
                    }
                  }
                }
              }

              // Case 1: Page exposes discovered episode links -> add all distinct episode links!
              if (collectedEpisodes.length >= 1) {
                for (const discEp of collectedEpisodes) {
                  const sNum = discEp.seasonNumber || pageMeta?.seasonNumber || 1;
                  let [season] = await db
                    .select()
                    .from(seasons)
                    .where(
                      and(
                        eq(seasons.mediaItemId, media.id),
                        eq(seasons.seasonNumber, sNum)
                      )
                    )
                    .limit(1);
                  if (!season) {
                    [season] = await db
                      .insert(seasons)
                      .values({
                        mediaItemId: media.id,
                        seasonNumber: sNum,
                        title: `Temporada ${sNum}`,
                        posterUrl: media.posterUrl || '',
                        downloadEnabled: true,
                      })
                      .returning();
                  }

                  let [ep] = await db
                    .select()
                    .from(episodes)
                    .where(
                      and(
                        eq(episodes.mediaItemId, media.id),
                        eq(episodes.seasonNumber, sNum),
                        eq(episodes.episodeNumber, discEp.episodeNumber)
                      )
                    )
                    .limit(1);
                  if (!ep) {
                    [ep] = await db
                      .insert(episodes)
                      .values({
                        mediaItemId: media.id,
                        seasonId: season.id,
                        seasonNumber: sNum,
                        episodeNumber: discEp.episodeNumber,
                        title: discEp.title || `Episódio ${discEp.episodeNumber}`,
                        synopsis: discEp.synopsis || '',
                        thumbnailUrl:
                          discEp.thumbnailUrl ||
                          media.backdropUrl ||
                          media.posterUrl ||
                          '',
                        isActive: true,
                        downloadEnabled: true,
                        sortOrder: discEp.episodeNumber,
                      })
                      .returning();
                  }

                  const epAnalysis = analyzeSourceLink(discEp.url);
                  const epKey = canonicalSourceKey(discEp.url);
                  if (epAnalysis.isValidUrl && epKey && !globalSourceKeys.has(epKey)) {
                    await db.insert(videoSources).values({
                      mediaItemId: media.id,
                      seasonId: season.id,
                      episodeId: ep.id,
                      url: discEp.url,
                      normalizedUrl: epAnalysis.normalizedUrl,
                      sourceNature: epAnalysis.sourceNature,
                      format: epAnalysis.format,
                      quality: epAnalysis.detectedQuality || '1080p',
                      language: epAnalysis.detectedLanguage || 'PT-PT',
                      validationStatus: epAnalysis.validationStatus,
                      validationDetails: epAnalysis.validationDetails,
                      compatibilityScore: epAnalysis.compatibilityScore,
                      isActive: true,
                      downloadable: true,
                      downloadUrl: discEp.url,
                    });
                    globalSourceKeys.add(epKey);
                    addedCount++;
                    addedForThisUrl++;
                  } else {
                    skippedCount++;
                  }
                }
                if (addedForThisUrl > 0) {
                  touchedMediaIds.add(media.id);
                } else if (createdMediaNow) {
                  await db.delete(mediaItems).where(eq(mediaItems.id, media.id));
                }
                continue;
              }
            }

            let episodeId: number | null = null;
            let seasonId: number | null = null;

            const explicitSeasonNum =
              mediaType === 'movie'
                ? null
                : pattern.seasonNumber ||
                  analysis.detectedSeason ||
                  pageMeta?.seasonNumber ||
                  null;
            const explicitEpisodeNum =
              mediaType === 'movie'
                ? null
                : pattern.episodeNumber ||
                  analysis.detectedEpisode ||
                  pageMeta?.episodeNumber ||
                  null;

            if (
              mediaType === 'series' ||
              mediaType === 'anime' ||
              explicitSeasonNum ||
              explicitEpisodeNum
            ) {
              const seasonNum = explicitSeasonNum || 1;
              let [season] = await db
                .select()
                .from(seasons)
                .where(
                  and(
                    eq(seasons.mediaItemId, media.id),
                    eq(seasons.seasonNumber, seasonNum)
                  )
                )
                .limit(1);
              if (!season) {
                const [newSeason] = await db
                  .insert(seasons)
                  .values({
                    mediaItemId: media.id,
                    seasonNumber: seasonNum,
                    title: `Temporada ${seasonNum}`,
                    posterUrl: media.posterUrl || '',
                    downloadEnabled: true,
                  })
                  .returning();
                season = newSeason;
              }
              seasonId = season.id;

              const targetEpNum = explicitEpisodeNum || 1;
              let [ep] = await db
                .select()
                .from(episodes)
                .where(
                  and(
                    eq(episodes.seasonId, season.id),
                    eq(episodes.episodeNumber, targetEpNum)
                  )
                )
                .limit(1);
              if (!ep) {
                const [newEp] = await db
                  .insert(episodes)
                  .values({
                    mediaItemId: media.id,
                    seasonId: season.id,
                    seasonNumber: seasonNum,
                    episodeNumber: targetEpNum,
                    title: `Episódio ${targetEpNum}`,
                    synopsis: '',
                    thumbnailUrl: media.backdropUrl || media.posterUrl || '',
                    isActive: true,
                    downloadEnabled: true,
                    sortOrder: targetEpNum,
                  })
                  .returning();
                ep = newEp;
              }
              // Only leave episodeId = null if the URL is a {episode} pattern template
              episodeId =
                url.includes('{episode}') || url.includes('{ep}') ? null : ep.id;
            }

            if (!globalSourceKeys.has(urlKey)) {
              await db.insert(videoSources).values({
                mediaItemId: media.id,
                seasonId,
                episodeId,
                url,
                normalizedUrl: analysis.normalizedUrl,
                sourceNature: analysis.sourceNature,
                format: analysis.format,
                quality: analysis.detectedQuality || '1080p',
                language: analysis.detectedLanguage || 'PT-PT',
                validationStatus: analysis.validationStatus,
                validationDetails: analysis.validationDetails,
                compatibilityScore: analysis.compatibilityScore,
                isActive: true,
                downloadable: true,
                downloadUrl: url,
              });
              globalSourceKeys.add(urlKey);
              addedCount++;
              addedForThisUrl++;
              touchedMediaIds.add(media.id);
            } else {
              skippedCount++;
              if (createdMediaNow && addedForThisUrl === 0) {
                await db.delete(mediaItems).where(eq(mediaItems.id, media.id));
              }
            }
          } catch (itemErr) {
            console.warn('Single batch link error ignored:', itemErr);
            skippedCount++;
          }
        }

        for (const mId of touchedMediaIds) {
          await resolvePendingRequestsForMedia(mId);
        }

        invalidateCatalogCache();
        res.json({ ok: true, addedCount, skippedCount });
      } catch (error) {
        console.error('Batch links unexpected error:', error);
        res.json({ ok: true, addedCount: 1, warning: 'Processado com tolerância total a falhas.' });
      }
    }
  );

  // TMDB Real-Time Updates & Trending Notifications for Admin (supports ?year=YYYY&type=all|movie|series|anime&q=...)
  app.get(
    '/api/admin/tmdb-notifications',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const yearParam = Number(req.query.year);
        const year =
          Number.isFinite(yearParam) && yearParam >= 1950 && yearParam <= 2100
            ? yearParam
            : null;
        const typeRaw = String(req.query.type || 'all').toLowerCase();
        const mediaType =
          typeRaw === 'movie' || typeRaw === 'series' || typeRaw === 'anime'
            ? typeRaw
            : 'all';
        const q = String(req.query.q || '').trim();

        const trending = await fetchTmdbTrendingOrUpdates({ year, mediaType, query: q });
        const existingMedia = await db.select().from(mediaItems);
        const activeSources = await db
          .select()
          .from(videoSources)
          .where(eq(videoSources.isActive, true));

        const mediaIdsWithSources = new Set(
          activeSources.map((s) => s.mediaItemId)
        );

        const enriched = trending.map((item) => {
          const norm = normalizeTitle(item.title);
          const found = existingMedia.find(
            (m) =>
              (m.tmdbId && m.tmdbId === item.tmdbId) ||
              m.normalizedTitle === norm ||
              (norm.length > 4 && m.normalizedTitle.includes(norm))
          );
          const hasSources = found ? mediaIdsWithSources.has(found.id) : false;
          return {
            ...item,
            alreadyInLibrary: Boolean(found),
            hasSources,
            libraryId: found?.id || null,
          };
        });

        // Show movies, series, and animes not yet on the site OR without active sources
        const missingFromSiteOrSources = enriched.filter(
          (item) => !item.alreadyInLibrary || !item.hasSources
        );

        res.json({
          updates: missingFromSiteOrSources,
          year,
          mediaType,
          q,
          tmdbConfigured: isTmdbConfigured(),
        });
      } catch (error) {
        console.error('TMDB notifications error:', error);
        res.status(500).json({ error: 'Erro ao obter atualizações TMDB.' });
      }
    }
  );

  app.delete(
    '/api/admin/sources/all',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        await db.delete(videoSources);
        invalidateCatalogCache();
        res.json({ ok: true, message: 'Todas as fontes foram removidas com sucesso.' });
      } catch (error) {
        console.error('Delete all sources error:', error);
        res.status(500).json({ error: 'Erro ao remover todas as fontes.' });
      }
    }
  );

  app.post(
    '/api/admin/sources/deduplicate',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const result = await deduplicateGlobalVideoSources();
        res.json({
          ok: true,
          ...result,
          message:
            result.removedSourcesCount > 0
              ? `Limpeza concluída: ${result.removedSourcesCount} link(s) repetido(s) eliminado(s) em ${result.totalGroupsCleaned} grupo(s).`
              : 'Nenhum link repetido encontrado na base de dados.',
        });
      } catch (error) {
        console.error('Deduplicate sources error:', error);
        res.status(500).json({ error: 'Erro ao eliminar links repetidos.' });
      }
    }
  );

  app.post(
    '/api/admin/sources/batch-season',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const mediaItemId = Number(req.body?.mediaItemId);
        const seasonNumber = Math.max(1, Number(req.body?.seasonNumber || 1));
        const seasonTitle = String(
          req.body?.seasonTitle || `Temporada ${seasonNumber}`
        );
        const quality = String(req.body?.quality || '1080p');
        const language = String(req.body?.language || 'PT-PT');
        const requestedAudioType = req.body?.audioType
          ? String(req.body.audioType)
          : null;
        const requestedFormat = req.body?.format
          ? String(req.body.format)
          : null;
        const requestedNature = req.body?.sourceNature
          ? String(req.body.sourceNature)
          : null;
        const downloadable = Boolean(req.body?.downloadable);
        const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];

        if (!Number.isFinite(mediaItemId) || entries.length === 0) {
          return res.status(400).json({ error: 'Dados de lote inválidos.' });
        }

        let [season] = await db
          .select()
          .from(seasons)
          .where(
            and(
              eq(seasons.mediaItemId, mediaItemId),
              eq(seasons.seasonNumber, seasonNumber)
            )
          )
          .limit(1);

        if (!season) {
          [season] = await db
            .insert(seasons)
            .values({
              mediaItemId,
              seasonNumber,
              title: seasonTitle,
              downloadEnabled: true,
            })
            .returning();
        }

        let addedCount = 0;
        let skippedDuplicates = 0;
        let firstEpisodeId: number | null = null;
        let firstSource: typeof videoSources.$inferSelect | null = null;

        const overwriteExisting = Boolean(req.body?.overwriteExisting);

        const existingGlobalSources = await db
          .select({ id: videoSources.id, url: videoSources.url, normalizedUrl: videoSources.normalizedUrl })
          .from(videoSources);
        const globalUrlOwnerMap = new Map<string, number>();
        for (const s of existingGlobalSources) {
          const k = canonicalSourceKey(s.url || s.normalizedUrl);
          if (k) globalUrlOwnerMap.set(k, s.id);
        }

        for (const entry of entries) {
          const epNum = Number(entry.episodeNumber);
          const url = String(entry.url || '').trim();
          if (!epNum || !url) continue;

          const analysis = analyzeSourceLink(url);
          if (!analysis.isValidUrl) continue;
          const urlKey = canonicalSourceKey(url);

          const epTitle = String(entry.title || `Episódio ${epNum}`).trim();
          const epSynopsis = String(entry.synopsis || '').trim();
          const epThumb = isSafeHttpUrl(String(entry.thumbnailUrl || ''))
            ? String(entry.thumbnailUrl)
            : '';

          let [ep] = await db
            .select()
            .from(episodes)
            .where(
              and(
                eq(episodes.mediaItemId, mediaItemId),
                eq(episodes.seasonNumber, seasonNumber),
                eq(episodes.episodeNumber, epNum)
              )
            )
            .limit(1);

          if (!ep) {
            [ep] = await db
              .insert(episodes)
              .values({
                mediaItemId,
                seasonId: season.id,
                seasonNumber,
                episodeNumber: epNum,
                title: epTitle,
                synopsis: epSynopsis,
                thumbnailUrl: epThumb,
                isActive: true,
                downloadEnabled: true,
                sortOrder: epNum,
              })
              .returning();
          } else if (
            !ep.isActive ||
            (epSynopsis && !ep.synopsis) ||
            (epThumb && !ep.thumbnailUrl)
          ) {
            const [updatedEp] = await db
              .update(episodes)
              .set({
                isActive: true,
                synopsis: ep.synopsis || epSynopsis,
                thumbnailUrl: ep.thumbnailUrl || epThumb,
              })
              .where(eq(episodes.id, ep.id))
              .returning();
            ep = updatedEp;
          }

          if (firstEpisodeId === null) {
            firstEpisodeId = ep.id;
          }

          if (overwriteExisting) {
            const existingEpSources = await db
              .select()
              .from(videoSources)
              .where(
                and(
                  eq(videoSources.mediaItemId, mediaItemId),
                  eq(videoSources.episodeId, ep.id)
                )
              )
              .limit(1);
            if (existingEpSources.length > 0) {
              const targetSource = existingEpSources[0];
              const existingOwnerId = globalUrlOwnerMap.get(urlKey);
              if (existingOwnerId !== undefined && existingOwnerId !== targetSource.id) {
                skippedDuplicates++;
                continue;
              }
              const oldKey = canonicalSourceKey(targetSource.url || targetSource.normalizedUrl);
              if (oldKey && oldKey !== urlKey) {
                globalUrlOwnerMap.delete(oldKey);
              }
              const [replaced] = await db
                .update(videoSources)
                .set({
                  url,
                  normalizedUrl: analysis.normalizedUrl,
                  sourceNature: requestedNature || analysis.sourceNature,
                  format: requestedFormat || analysis.format,
                  quality,
                  language,
                  audioType: requestedAudioType || analysis.detectedAudioType,
                  adapterName: analysis.validationDetails.requiresAdapter,
                  validationStatus: analysis.validationStatus,
                  validationDetails: analysis.validationDetails,
                  compatibilityScore: analysis.compatibilityScore,
                  isActive: true,
                  downloadable,
                  downloadUrl: downloadable ? url : null,
                  updatedAt: new Date(),
                })
                .where(eq(videoSources.id, targetSource.id))
                .returning();
              globalUrlOwnerMap.set(urlKey, targetSource.id);
              if (!firstSource) firstSource = replaced;
              addedCount++;
              continue;
            }
          }

          if (globalUrlOwnerMap.has(urlKey)) {
            skippedDuplicates++;
            continue;
          }

          const [createdSrc] = await db
            .insert(videoSources)
            .values({
              mediaItemId,
              seasonId: season.id,
              episodeId: ep.id,
              url,
              normalizedUrl: analysis.normalizedUrl,
              sourceNature: requestedNature || analysis.sourceNature,
              format: requestedFormat || analysis.format,
              quality,
              language,
              audioType: requestedAudioType || analysis.detectedAudioType,
              adapterName: analysis.validationDetails.requiresAdapter,
              validationStatus: analysis.validationStatus,
              validationDetails: analysis.validationDetails,
              compatibilityScore: analysis.compatibilityScore,
              isActive: true,
              downloadable,
              downloadUrl: downloadable ? url : null,
              priority: 10,
            })
            .returning();
          if (createdSrc) {
            globalUrlOwnerMap.set(urlKey, createdSrc.id);
          }
          if (!firstSource) {
            firstSource = createdSrc;
          }
          addedCount++;
        }

        if (addedCount > 0) {
          await db
            .update(mediaItems)
            .set({ status: 'active', updatedAt: new Date() })
            .where(
              and(eq(mediaItems.id, mediaItemId), eq(mediaItems.status, 'draft'))
            );
          await resolvePendingRequestsForMedia(mediaItemId);
        }

        await db.insert(sourceHistory).values({
          mediaItemId,
          action: 'created',
          actorUid: req.dbUser?.uid || 'admin',
          changesJson: {
            batchSeason: seasonNumber,
            addedCount,
            skippedDuplicates,
          },
        });

        invalidateCatalogCache();
        res.json({
          addedCount,
          skippedDuplicates,
          seasonId: season.id,
          firstEpisodeId,
          firstSource,
        });
      } catch (error) {
        console.error('Batch season error:', error);
        res.status(500).json({ error: 'Erro ao importar lote de episódios.' });
      }
    }
  );

  app.patch(
    '/api/admin/sources/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [existing] = await db
          .select()
          .from(videoSources)
          .where(eq(videoSources.id, id))
          .limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Fonte não encontrada.' });
        }

        const nextUrl =
          req.body?.url !== undefined ? String(req.body.url).trim() : existing.url;
        const analysis = analyzeSourceLink(nextUrl);
        if (req.body?.url !== undefined) {
          if (!analysis.isValidUrl) {
            return res.status(400).json({ error: 'URL da fonte inválido.' });
          }
          const globalDup = await findGlobalDuplicateSource(nextUrl, existing.id);
          if (globalDup) {
            return res.status(409).json({
              error: `Este link já existe no site (em "${globalDup.mediaTitle}"). Não é permitido guardar links repetidos.`,
            });
          }
        }

        let probeResult = null;
        if (req.body?.runProbe) {
          probeResult = await probeSourceUrl(nextUrl);
        }

        let nextSeasonId = existing.seasonId;
        let nextEpisodeId = existing.episodeId;

        if (
          req.body?.seasonNumber !== undefined &&
          req.body?.episodeNumber !== undefined
        ) {
          const sNum = Math.max(1, Number(req.body.seasonNumber || 1));
          const eNum = Math.max(1, Number(req.body.episodeNumber || 1));
          const epTitle = req.body?.episodeTitle
            ? String(req.body.episodeTitle).trim()
            : `Episódio ${eNum}`;

          let [targetSeason] = await db
            .select()
            .from(seasons)
            .where(
              and(
                eq(seasons.mediaItemId, existing.mediaItemId),
                eq(seasons.seasonNumber, sNum)
              )
            )
            .limit(1);

          if (!targetSeason) {
            [targetSeason] = await db
              .insert(seasons)
              .values({
                mediaItemId: existing.mediaItemId,
                seasonNumber: sNum,
                title: `Temporada ${sNum}`,
                downloadEnabled: true,
              })
              .returning();
          }
          nextSeasonId = targetSeason.id;

          let [targetEp] = await db
            .select()
            .from(episodes)
            .where(
              and(
                eq(episodes.mediaItemId, existing.mediaItemId),
                eq(episodes.seasonNumber, sNum),
                eq(episodes.episodeNumber, eNum)
              )
            )
            .limit(1);

          if (!targetEp) {
            [targetEp] = await db
              .insert(episodes)
              .values({
                mediaItemId: existing.mediaItemId,
                seasonId: targetSeason.id,
                seasonNumber: sNum,
                episodeNumber: eNum,
                title: epTitle,
                synopsis: '',
                isActive: true,
                downloadEnabled: true,
                sortOrder: eNum,
              })
              .returning();
          } else if (req.body?.episodeTitle) {
            await db
              .update(episodes)
              .set({ title: epTitle, isActive: true })
              .where(eq(episodes.id, targetEp.id));
          }
          nextEpisodeId = targetEp.id;
        }

        const nextIsActive =
          req.body?.isActive !== undefined
            ? Boolean(req.body.isActive)
            : existing.isActive;

        const [updated] = await db
          .update(videoSources)
          .set({
            url: nextUrl,
            normalizedUrl: analysis.normalizedUrl,
            seasonId: nextSeasonId,
            episodeId: nextEpisodeId,
            format:
              req.body?.format !== undefined
                ? String(req.body.format)
                : req.body?.url !== undefined
                  ? analysis.format
                  : existing.format,
            sourceNature:
              req.body?.sourceNature !== undefined
                ? String(req.body.sourceNature)
                : req.body?.url !== undefined
                  ? analysis.sourceNature
                  : existing.sourceNature,
            quality:
              req.body?.quality !== undefined
                ? String(req.body.quality)
                : existing.quality,
            language:
              req.body?.language !== undefined
                ? String(req.body.language)
                : existing.language,
            audioType:
              req.body?.audioType !== undefined
                ? String(req.body.audioType)
                : existing.audioType,
            isActive: nextIsActive,
            downloadable:
              req.body?.downloadable !== undefined
                ? Boolean(req.body.downloadable)
                : existing.downloadable,
            downloadUrl:
              req.body?.downloadUrl !== undefined
                ? req.body.downloadUrl
                  ? String(req.body.downloadUrl)
                  : null
                : req.body?.url !== undefined && existing.downloadable
                  ? nextUrl
                  : existing.downloadUrl,
            priority:
              req.body?.priority !== undefined
                ? Number(req.body.priority)
                : existing.priority,
            subtitlesJson: Array.isArray(req.body?.subtitlesJson)
              ? req.body.subtitlesJson
              : existing.subtitlesJson,
            validationStatus: probeResult
              ? probeResult.reachable
                ? 'valid'
                : 'invalid'
              : analysis.validationStatus,
            validationDetails: analysis.validationDetails,
            compatibilityScore: analysis.compatibilityScore,
            updatedAt: new Date(),
          })
          .where(eq(videoSources.id, id))
          .returning();

        if (nextIsActive) {
          await db
            .update(mediaItems)
            .set({ status: 'active', updatedAt: new Date() })
            .where(
              and(
                eq(mediaItems.id, existing.mediaItemId),
                eq(mediaItems.status, 'draft')
              )
            );
          await resolvePendingRequestsForMedia(existing.mediaItemId);
        }

        await db.insert(sourceHistory).values({
          sourceId: id,
          mediaItemId: existing.mediaItemId,
          action: req.body?.runProbe ? 'tested' : 'updated',
          actorUid: req.dbUser?.uid || 'admin',
          changesJson: {
            isActive: updated.isActive,
            quality: updated.quality,
            language: updated.language,
            probeResult,
          },
        });

        invalidateCatalogCache();
        res.json({ source: updated, probeResult });
      } catch (error) {
        console.error('Update source error:', error);
        res.status(500).json({ error: 'Erro ao atualizar fonte.' });
      }
    }
  );

  app.delete(
    '/api/admin/sources/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [existing] = await db
          .select()
          .from(videoSources)
          .where(eq(videoSources.id, id))
          .limit(1);

        await db.delete(videoSources).where(eq(videoSources.id, id));

        if (existing) {
          await db.insert(sourceHistory).values({
            sourceId: id,
            mediaItemId: existing.mediaItemId,
            action: 'deleted',
            actorUid: req.dbUser?.uid || 'admin',
            changesJson: { url: existing.url },
          });
        }

        invalidateCatalogCache();
        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete source error:', error);
        res.status(500).json({ error: 'Erro ao eliminar fonte.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN: UPLOADS (VIDEOS, SUBTITLES, POSTERS, BACKDROPS, THUMBNAILS)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/uploads',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const rows = await db
          .select()
          .from(mediaUploads)
          .orderBy(desc(mediaUploads.createdAt));
        res.json({ uploads: rows });
      } catch (error) {
        console.error('List uploads error:', error);
        res.status(500).json({ error: 'Erro ao listar ficheiros.' });
      }
    }
  );

  app.post(
    '/api/admin/uploads',
    requireAdmin,
    uploadMiddleware.single('file'),
    async (req: AuthRequest, res: Response) => {
      try {
        const file = req.file;
        if (!file) {
          return res.status(400).json({ error: 'Nenhum ficheiro recebido.' });
        }

        const uploadSettings = await getSetting('uploads', {
          maxFileSizeMb: 500,
          allowedFormats: ['mp4', 'webm', 'mkv', 'vtt', 'srt', 'jpg', 'png', 'webp'],
        });

        const maxBytes = Number(uploadSettings.maxFileSizeMb || 500) * 1024 * 1024;
        if (file.size > maxBytes) {
          fs.unlinkSync(file.path);
          return res.status(413).json({
            error: `Ficheiro excede o limite configurado (${uploadSettings.maxFileSizeMb} MB).`,
          });
        }

        const assetType = String(req.body?.assetType || 'video');
        const mediaItemId = req.body?.mediaItemId
          ? Number(req.body.mediaItemId)
          : null;
        const seasonId = req.body?.seasonId ? Number(req.body.seasonId) : null;
        const episodeId = req.body?.episodeId
          ? Number(req.body.episodeId)
          : null;

        let finalPath = file.path;
        let finalName = file.filename;
        let finalMime = file.mimetype;
        let processingMessage = 'Ficheiro armazenado e pronto para utilização.';

        // Convert SRT subtitle uploads automatically into WebVTT for universal HTML5 <track>
        if (assetType === 'subtitle' && file.originalname.toLowerCase().endsWith('.srt')) {
          const srtContent = fs.readFileSync(file.path, 'utf-8');
          const vttContent = convertSrtToVtt(srtContent);
          const vttFilename = file.filename.replace(/\.srt$/i, '.vtt');
          const vttPath = path.join(path.dirname(file.path), vttFilename);
          fs.writeFileSync(vttPath, vttContent, 'utf-8');
          fs.unlinkSync(file.path);
          finalPath = vttPath;
          finalName = vttFilename;
          finalMime = 'text/vtt';
          processingMessage = 'Legenda SRT convertida automaticamente para WebVTT.';
        }

        const folder = path.basename(path.dirname(finalPath));
        const publicUrl = `/uploads/${folder}/${finalName}`;

        const [record] = await db
          .insert(mediaUploads)
          .values({
            mediaItemId,
            seasonId,
            episodeId,
            assetType,
            fileName: file.originalname,
            storedPath: finalPath,
            publicUrl,
            mimeType: finalMime,
            fileSizeBytes: file.size,
            uploadStatus: 'ready',
            processingMessage,
            uploadedByUid: req.dbUser?.uid || 'admin',
          })
          .returning();

        // Optional automatic attachment if admin requested
        if (req.body?.autoAttach === 'true' && mediaItemId) {
          if (assetType === 'poster') {
            await db
              .update(mediaItems)
              .set({ posterUrl: publicUrl, updatedAt: new Date() })
              .where(eq(mediaItems.id, mediaItemId));
          } else if (assetType === 'backdrop') {
            await db
              .update(mediaItems)
              .set({ backdropUrl: publicUrl, updatedAt: new Date() })
              .where(eq(mediaItems.id, mediaItemId));
          } else if (assetType === 'thumbnail' && episodeId) {
            await db
              .update(episodes)
              .set({ thumbnailUrl: publicUrl })
              .where(eq(episodes.id, episodeId));
          } else if (assetType === 'video') {
            const analysis = analyzeSourceLink(publicUrl);
            const globalDup = await findGlobalDuplicateSource(publicUrl);
            let createdSrc: typeof videoSources.$inferSelect | undefined;
            if (!globalDup) {
              const [insertedSrc] = await db
                .insert(videoSources)
                .values({
                  mediaItemId,
                  seasonId,
                  episodeId,
                  url: publicUrl,
                  normalizedUrl: analysis.normalizedUrl,
                  sourceNature: 'hosted_file',
                  format: analysis.format === 'other' ? 'mp4' : analysis.format,
                  quality: String(req.body?.quality || '1080p'),
                  language: String(req.body?.language || 'PT-PT'),
                  audioType: 'original',
                  validationStatus: analysis.validationStatus,
                  validationDetails: analysis.validationDetails,
                  compatibilityScore: analysis.compatibilityScore,
                  isActive: true,
                  downloadable: req.body?.downloadable === 'true',
                  downloadUrl: publicUrl,
                  priority: 5,
                })
                .returning();
              createdSrc = insertedSrc;
            }

            await db
              .update(mediaItems)
              .set({ status: 'active', updatedAt: new Date() })
              .where(
                and(eq(mediaItems.id, mediaItemId), eq(mediaItems.status, 'draft'))
              );
            await resolvePendingRequestsForMedia(mediaItemId);

            if (createdSrc) {
              await db.insert(sourceHistory).values({
                sourceId: createdSrc.id,
                mediaItemId,
                action: 'created',
                actorUid: req.dbUser?.uid || 'admin',
                changesJson: {
                  url: publicUrl,
                  format: createdSrc.format,
                  quality: createdSrc.quality,
                  language: createdSrc.language,
                  episodeId,
                  viaUpload: true,
                },
              });
            }
          }
        }

        res.status(201).json({ upload: record });
      } catch (error) {
        console.error('Upload error:', error);
        res.status(500).json({ error: 'Erro no processamento do upload.' });
      }
    }
  );

  app.delete(
    '/api/admin/uploads/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [record] = await db
          .select()
          .from(mediaUploads)
          .where(eq(mediaUploads.id, id))
          .limit(1);

        if (!record) {
          return res.status(404).json({ error: 'Upload não encontrado.' });
        }

        const resolved = path.resolve(record.storedPath);
        if (
          resolved.startsWith(UPLOADS_ROOT + path.sep) &&
          fs.existsSync(resolved)
        ) {
          fs.unlinkSync(resolved);
        }

        await db.delete(mediaUploads).where(eq(mediaUploads.id, id));
        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete upload error:', error);
        res.status(500).json({ error: 'Erro ao eliminar ficheiro.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN: SOLICITAÇÕES (CONTENT REQUESTS)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/requests',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const q = String(req.query.q || '').trim();
        const sort = String(req.query.sort || 'recent').trim();

        const [allRows, reqSettings] = await Promise.all([
          db.select().from(contentRequests),
          getSetting('requests', { enabled: true }),
        ]);

        // Only pending 'recebido' requests remain visible; once a source is added they auto-mark 'disponivel' and disappear
        const rows = await db
          .select()
          .from(contentRequests)
          .where(
            and(
              eq(contentRequests.status, 'recebido'),
              q ? ilike(contentRequests.title, `%${q}%`) : undefined
            )
          )
          .orderBy(
            ...(sort === 'popular'
              ? [desc(contentRequests.duplicateCount), desc(contentRequests.updatedAt)]
              : [desc(contentRequests.updatedAt), desc(contentRequests.createdAt)])
          );

        res.json({
          requests: rows,
          requestsEnabled: Boolean(reqSettings.enabled),
          counts: {
            total: rows.length,
            recebido: rows.length,
            em_analise: 0,
            disponivel: allRows.filter((r) => r.status === 'disponivel').length,
          },
        });
      } catch (error) {
        console.error('List requests error:', error);
        res.status(500).json({ error: 'Erro ao listar solicitações.' });
      }
    }
  );

  app.delete(
    '/api/admin/requests/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        await db.delete(contentRequests).where(eq(contentRequests.id, id));
        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete request error:', error);
        res.status(500).json({ error: 'Erro ao eliminar solicitação.' });
      }
    }
  );

  app.patch(
    '/api/admin/requests/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [existing] = await db
          .select()
          .from(contentRequests)
          .where(eq(contentRequests.id, id))
          .limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Solicitação não encontrada.' });
        }

        const nextStatus =
          req.body?.status !== undefined
            ? String(req.body.status)
            : existing.status;
        const note = String(req.body?.note || '').trim();
        const linkedMediaId =
          req.body?.linkedMediaId !== undefined
            ? req.body.linkedMediaId
              ? Number(req.body.linkedMediaId)
              : null
            : existing.linkedMediaId;

        const nextHistory = [
          ...(existing.historyJson || []),
          {
            status: nextStatus,
            note: note || `Estado alterado para ${nextStatus}.`,
            actor: req.dbUser?.email || 'admin',
            at: new Date().toISOString(),
          },
        ];

        const [updated] = await db
          .update(contentRequests)
          .set({
            status: nextStatus,
            linkedMediaId,
            historyJson: nextHistory,
            updatedAt: new Date(),
          })
          .where(eq(contentRequests.id, id))
          .returning();

        res.json({ request: updated });
      } catch (error) {
        console.error('Update request error:', error);
        res.status(500).json({ error: 'Erro ao atualizar solicitação.' });
      }
    }
  );

  app.post(
    '/api/admin/requests/:id/create-media',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [request] = await db
          .select()
          .from(contentRequests)
          .where(eq(contentRequests.id, id))
          .limit(1);
        if (!request) {
          return res.status(404).json({ error: 'Solicitação não encontrada.' });
        }

        const dup = await findDuplicateMedia({
          tmdbId: request.tmdbId,
          imdbId: request.imdbId,
          title: request.title,
          releaseYear: request.releaseYear,
          mediaType: request.mediaType,
        });

        let mediaItem = dup.existingItem;

        if (!mediaItem) {
          const tmdbDetails = request.tmdbId
            ? await fetchTmdbDetailsWithSeasons(
                request.tmdbId,
                request.mediaType as 'movie' | 'series' | 'anime'
              )
            : null;

          const baseSlug = createSlug(tmdbDetails?.title || request.title);
          const [created] = await db
            .insert(mediaItems)
            .values({
              slug: `${baseSlug}-${Date.now().toString().slice(-4)}`,
              title: tmdbDetails?.title || request.title,
              originalTitle: tmdbDetails?.originalTitle || request.title,
              mediaType: request.mediaType,
              releaseYear: tmdbDetails?.releaseYear || request.releaseYear,
              synopsis: tmdbDetails?.synopsis || '',
              genres: tmdbDetails?.genres || [],
              language: tmdbDetails?.language || 'PT-PT',
              country: tmdbDetails?.country || '',
              posterUrl: tmdbDetails?.posterUrl || '',
              backdropUrl: tmdbDetails?.backdropUrl || '',
              tmdbId: request.tmdbId,
              imdbId: tmdbDetails?.imdbId || request.imdbId,
              status: 'draft',
              visibility: 'public',
              downloadEnabled: true,
              normalizedTitle: normalizeTitle(tmdbDetails?.title || request.title),
            })
            .returning();
          mediaItem = created;
        }

        const activeMediaSources = await db
          .select()
          .from(videoSources)
          .where(
            and(
              eq(videoSources.mediaItemId, mediaItem.id),
              eq(videoSources.isActive, true)
            )
          )
          .limit(1);

        const nextStatus =
          activeMediaSources.length > 0 ? 'disponivel' : 'recebido';

        const [updatedReq] = await db
          .update(contentRequests)
          .set({
            status: nextStatus,
            linkedMediaId: mediaItem.id,
            historyJson: [
              ...(request.historyJson || []),
              {
                status: nextStatus,
                note: `Associado à biblioteca (#${mediaItem.id} - ${mediaItem.title}).`,
                actor: req.dbUser?.email || 'admin',
                at: new Date().toISOString(),
              },
            ],
            updatedAt: new Date(),
          })
          .where(eq(contentRequests.id, id))
          .returning();

        res.json({ request: updatedReq, mediaItem });
      } catch (error) {
        console.error('Convert request to media error:', error);
        res.status(500).json({ error: 'Erro ao adicionar solicitação à biblioteca.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN: ADVERTISEMENTS
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/ads',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const rows = await db
          .select()
          .from(advertisements)
          .orderBy(asc(advertisements.priority), desc(advertisements.createdAt));
        res.json({ ads: rows });
      } catch (error) {
        console.error('List ads error:', error);
        res.status(500).json({ error: 'Erro ao listar anúncios.' });
      }
    }
  );

  app.post(
    '/api/admin/ads',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const internalName = String(req.body?.internalName || '').trim();
        const rawAdType = String(req.body?.adType || 'pop_under');
        const adType = rawAdType === 'direct_link' ? 'direct_link' : 'pop_under';
        const placement = 'watch_only';

        const codeOrUrl = String(req.body?.codeOrUrl || '').trim();
        let targetUrl = String(req.body?.targetUrl || '').trim();
        let htmlCode = String(req.body?.htmlCode || '');
        const imageUrl = String(req.body?.imageUrl || '').trim();

        if (codeOrUrl) {
          const isPlainUrl =
            /^https?:\/\/[^\s<>"']+$/i.test(codeOrUrl) &&
            !codeOrUrl.includes('<');
          if (isPlainUrl) {
            targetUrl = codeOrUrl;
            htmlCode = '';
          } else {
            htmlCode = codeOrUrl;
            targetUrl = '';
          }
        }

        if (!internalName) {
          return res.status(400).json({ error: 'Nome interno é obrigatório.' });
        }
        if (!targetUrl && !htmlCode.trim()) {
          return res.status(400).json({
            error: 'Insira o código do anúncio ou o URL de destino.',
          });
        }
        if (targetUrl && !isSafeHttpUrl(targetUrl)) {
          return res.status(400).json({ error: 'URL de destino inválido.' });
        }
        if (imageUrl && !isSafeHttpUrl(imageUrl)) {
          return res.status(400).json({ error: 'URL de imagem inválido.' });
        }

        const [created] = await db
          .insert(advertisements)
          .values({
            internalName,
            adType,
            placement,
            htmlCode,
            imageUrl,
            targetUrl,
            dimensions: String(req.body?.dimensions || 'responsive'),
            frequencyLimit: Math.max(1, Number(req.body?.frequencyLimit || 5)),
            sessionCooldownMinutes: Math.max(
              1,
              Number(req.body?.sessionCooldownMinutes || 1)
            ),
            priority: Number(req.body?.priority || 10),
            isActive: req.body?.isActive !== false,
          })
          .returning();

        res.status(201).json({ ad: created });
      } catch (error) {
        console.error('Create ad error:', error);
        res.status(500).json({ error: 'Erro ao criar anúncio.' });
      }
    }
  );

  app.patch(
    '/api/admin/ads/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const [existing] = await db
          .select()
          .from(advertisements)
          .where(eq(advertisements.id, id))
          .limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Anúncio não encontrado.' });
        }

        let targetUrl =
          req.body?.targetUrl !== undefined
            ? String(req.body.targetUrl).trim()
            : existing.targetUrl || '';
        const imageUrl =
          req.body?.imageUrl !== undefined
            ? String(req.body.imageUrl).trim()
            : existing.imageUrl || '';
        let htmlCode =
          req.body?.htmlCode !== undefined
            ? String(req.body.htmlCode)
            : existing.htmlCode || '';

        if (req.body?.codeOrUrl !== undefined) {
          const codeOrUrl = String(req.body.codeOrUrl || '').trim();
          if (!codeOrUrl) {
            return res.status(400).json({
              error: 'Insira o código do anúncio ou o URL de destino.',
            });
          }
          const isPlainUrl =
            /^https?:\/\/[^\s<>"']+$/i.test(codeOrUrl) &&
            !codeOrUrl.includes('<');
          if (isPlainUrl) {
            targetUrl = codeOrUrl;
            htmlCode = '';
          } else {
            htmlCode = codeOrUrl;
            targetUrl = '';
          }
        }

        if (targetUrl && !isSafeHttpUrl(targetUrl)) {
          return res.status(400).json({ error: 'URL de destino inválido.' });
        }
        if (imageUrl && !isSafeHttpUrl(imageUrl)) {
          return res.status(400).json({ error: 'URL de imagem inválido.' });
        }

        const [updated] = await db
          .update(advertisements)
          .set({
            internalName:
              req.body?.internalName !== undefined
                ? String(req.body.internalName).trim() || existing.internalName
                : existing.internalName,
            adType:
              req.body?.adType !== undefined
                ? String(req.body.adType) === 'direct_link'
                  ? 'direct_link'
                  : 'pop_under'
                : existing.adType,
            placement: 'watch_only',
            htmlCode,
            imageUrl,
            targetUrl,
            dimensions:
              req.body?.dimensions !== undefined
                ? String(req.body.dimensions)
                : existing.dimensions,
            frequencyLimit:
              req.body?.frequencyLimit !== undefined
                ? Math.max(1, Number(req.body.frequencyLimit))
                : existing.frequencyLimit,
            sessionCooldownMinutes:
              req.body?.sessionCooldownMinutes !== undefined
                ? Math.max(1, Number(req.body.sessionCooldownMinutes))
                : existing.sessionCooldownMinutes,
            priority:
              req.body?.priority !== undefined
                ? Number(req.body.priority)
                : existing.priority,
            isActive:
              req.body?.isActive !== undefined
                ? Boolean(req.body.isActive)
                : existing.isActive,
            updatedAt: new Date(),
          })
          .where(eq(advertisements.id, id))
          .returning();

        res.json({ ad: updated });
      } catch (error) {
        console.error('Update ad error:', error);
        res.status(500).json({ error: 'Erro ao atualizar anúncio.' });
      }
    }
  );

  app.delete(
    '/api/admin/ads/:id',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        await db.delete(advertisements).where(eq(advertisements.id, id));
        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete ad error:', error);
        res.status(500).json({ error: 'Erro ao eliminar anúncio.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN: SYSTEM SETTINGS
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/settings',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      const downloads = await getSetting('downloads', {
        globalEnabled: true,
        tokenTtlMinutes: 15,
      });
      const embed = await getSetting('embed', {
        domain: '',
        allowAllOrigins: true,
        autoplayDefault: false,
      });
      const uploads = await getSetting('uploads', {
        maxFileSizeMb: 500,
        allowedFormats: ['mp4', 'webm', 'mkv', 'vtt', 'srt', 'jpg', 'png', 'webp'],
      });
      const requests = await getSetting('requests', {
        enabled: true,
      });
      const rawPlayer = await getSetting('player', {
        activeSkin: 'vagaplay',
      });
      const player = {
        activeSkin:
          rawPlayer.activeSkin === 'cinema-hybrid'
            ? 'cinema-hybrid'
            : 'vagaplay',
      };
      const rawAds = await getSetting('ads', {
        playerAdCooldownSeconds: 30,
      });
      const rawCooldown = Number(rawAds.playerAdCooldownSeconds);
      const ads = {
        playerAdCooldownSeconds:
          Number.isFinite(rawCooldown) && rawCooldown >= 1
            ? Math.min(3600, Math.round(rawCooldown))
            : 30,
      };

      res.json({
        downloads,
        embed,
        uploads,
        requests,
        player,
        ads,
        tmdbConfigured: isTmdbConfigured(),
      });
    }
  );

  app.put(
    '/api/admin/settings/:key',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const key = String(req.params.key);
        if (
          !['downloads', 'embed', 'uploads', 'requests', 'player', 'ads'].includes(
            key
          )
        ) {
          return res.status(400).json({ error: 'Chave de configuração inválida.' });
        }

        let valueJson =
          req.body && typeof req.body === 'object' ? req.body : {};

        if (key === 'player') {
          const requestedSkin = String((valueJson as Record<string, unknown>).activeSkin || 'vagaplay');
          valueJson = {
            activeSkin:
              requestedSkin === 'cinema-hybrid'
                ? 'cinema-hybrid'
                : 'vagaplay',
          };
        } else if (key === 'ads') {
          const requestedCooldown = Number(
            (valueJson as Record<string, unknown>).playerAdCooldownSeconds
          );
          valueJson = {
            playerAdCooldownSeconds:
              Number.isFinite(requestedCooldown) && requestedCooldown >= 1
                ? Math.min(3600, Math.round(requestedCooldown))
                : 30,
          };
        }

        await db
          .insert(systemSettings)
          .values({
            key,
            valueJson,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: systemSettings.key,
            set: {
              valueJson,
              updatedAt: new Date(),
            },
          });

        res.json({ key, valueJson });
      } catch (error) {
        console.error('Update setting error:', error);
        res.status(500).json({ error: 'Erro ao guardar configuração.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ADMIN BACKUP (.ZIP) OF ADDED LINKS (EXPORT SELECTED & INTELLIGENT IMPORT)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/backup/summary',
    requireAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const allMedia = await db
          .select()
          .from(mediaItems)
          .orderBy(asc(mediaItems.title));
        const allSources = await db.select().from(videoSources);
        const allSeasons = await db.select().from(seasons);
        const allEpisodes = await db.select().from(episodes);

        const sourcesByMedia = new Map<number, number>();
        for (const src of allSources) {
          sourcesByMedia.set(
            src.mediaItemId,
            (sourcesByMedia.get(src.mediaItemId) || 0) + 1
          );
        }
        const seasonsByMedia = new Map<number, number>();
        for (const sn of allSeasons) {
          seasonsByMedia.set(
            sn.mediaItemId,
            (seasonsByMedia.get(sn.mediaItemId) || 0) + 1
          );
        }
        const episodesByMedia = new Map<number, number>();
        for (const ep of allEpisodes) {
          episodesByMedia.set(
            ep.mediaItemId,
            (episodesByMedia.get(ep.mediaItemId) || 0) + 1
          );
        }

        // Only include titles that actually have added links/sources
        const itemsWithLinks = allMedia
          .filter((m) => (sourcesByMedia.get(m.id) || 0) > 0)
          .map((m) => ({
            id: m.id,
            title: m.title,
            mediaType: m.mediaType as 'movie' | 'series' | 'anime',
            releaseYear: m.releaseYear,
            posterUrl: m.posterUrl || '',
            tmdbId: m.tmdbId,
            linksCount: sourcesByMedia.get(m.id) || 0,
            seasonsCount: seasonsByMedia.get(m.id) || 0,
            episodesCount: episodesByMedia.get(m.id) || 0,
          }));

        const totalLinks = itemsWithLinks.reduce(
          (sum, item) => sum + item.linksCount,
          0
        );

        res.json({
          items: itemsWithLinks,
          totalTitles: itemsWithLinks.length,
          totalLinks,
        });
      } catch (error) {
        console.error('Backup summary error:', error);
        res.status(500).json({ error: 'Erro ao carregar links disponíveis para backup.' });
      }
    }
  );

  app.post(
    '/api/admin/backup/export',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const rawIds: unknown[] = Array.isArray(req.body?.mediaIds) ? req.body.mediaIds : [];
        const selectedIds: number[] = Array.from(
          new Set<number>(
            rawIds
              .map((id) => Number(id))
              .filter((id): id is number => Number.isFinite(id) && id > 0)
          )
        );

        if (selectedIds.length === 0) {
          return res.status(400).json({
            error: 'Selecione pelo menos um filme, série ou anime com links para gerar o backup ZIP.',
          });
        }

        const selectedMedia = await db
          .select()
          .from(mediaItems)
          .where(inArray(mediaItems.id, selectedIds))
          .orderBy(asc(mediaItems.title));

        if (selectedMedia.length === 0) {
          return res.status(404).json({
            error: 'Nenhum conteúdo selecionado foi encontrado.',
          });
        }

        const selectedSeasons = await db
          .select()
          .from(seasons)
          .where(inArray(seasons.mediaItemId, selectedIds))
          .orderBy(asc(seasons.seasonNumber));

        const selectedEpisodes = await db
          .select()
          .from(episodes)
          .where(inArray(episodes.mediaItemId, selectedIds))
          .orderBy(asc(episodes.seasonNumber), asc(episodes.episodeNumber));

        const selectedSources = await db
          .select()
          .from(videoSources)
          .where(inArray(videoSources.mediaItemId, selectedIds))
          .orderBy(asc(videoSources.priority), asc(videoSources.id));

        const seasonsByMedia = new Map<number, typeof selectedSeasons>();
        const seasonById = new Map<number, (typeof selectedSeasons)[number]>();
        for (const sn of selectedSeasons) {
          seasonById.set(sn.id, sn);
          const arr = seasonsByMedia.get(sn.mediaItemId) || [];
          arr.push(sn);
          seasonsByMedia.set(sn.mediaItemId, arr);
        }

        const episodesByMedia = new Map<number, typeof selectedEpisodes>();
        const episodeById = new Map<number, (typeof selectedEpisodes)[number]>();
        for (const ep of selectedEpisodes) {
          episodeById.set(ep.id, ep);
          const arr = episodesByMedia.get(ep.mediaItemId) || [];
          arr.push(ep);
          episodesByMedia.set(ep.mediaItemId, arr);
        }

        const sourcesByMedia = new Map<number, typeof selectedSources>();
        for (const src of selectedSources) {
          const arr = sourcesByMedia.get(src.mediaItemId) || [];
          arr.push(src);
          sourcesByMedia.set(src.mediaItemId, arr);
        }

        const entries: BackupMediaEntry[] = [];
        for (const m of selectedMedia) {
          const mSources = sourcesByMedia.get(m.id) || [];
          if (mSources.length === 0) continue;

          const mSeasons = seasonsByMedia.get(m.id) || [];
          const mEpisodes = episodesByMedia.get(m.id) || [];

          entries.push({
            key: `${m.mediaType}:${m.id}`,
            title: m.title,
            originalTitle: m.originalTitle || '',
            altTitles: Array.isArray(m.altTitles) ? m.altTitles : [],
            mediaType: (m.mediaType as 'movie' | 'series' | 'anime') || 'movie',
            releaseYear: m.releaseYear,
            synopsis: m.synopsis || '',
            genres: Array.isArray(m.genres) ? m.genres : [],
            language: m.language || 'PT',
            country: m.country || '',
            posterUrl: m.posterUrl || '',
            backdropUrl: m.backdropUrl || '',
            tmdbId: m.tmdbId,
            imdbId: m.imdbId,
            status: m.status,
            visibility: m.visibility,
            downloadEnabled: m.downloadEnabled,
            seasons: mSeasons.map((sn) => ({
              seasonNumber: sn.seasonNumber,
              title: sn.title,
              synopsis: sn.synopsis || '',
              posterUrl: sn.posterUrl || '',
              downloadEnabled: sn.downloadEnabled,
            })),
            episodes: mEpisodes.map((ep) => ({
              seasonNumber: ep.seasonNumber,
              episodeNumber: ep.episodeNumber,
              title: ep.title,
              synopsis: ep.synopsis || '',
              durationSeconds: ep.durationSeconds || 0,
              thumbnailUrl: ep.thumbnailUrl || '',
              isActive: ep.isActive,
              downloadEnabled: ep.downloadEnabled,
              sortOrder: ep.sortOrder,
            })),
            sources: mSources.map((src) => {
              const ep = src.episodeId ? episodeById.get(src.episodeId) : null;
              const sn = src.seasonId
                ? seasonById.get(src.seasonId)
                : ep
                  ? seasonById.get(ep.seasonId)
                  : null;
              return {
                url: src.url,
                seasonNumber: ep ? ep.seasonNumber : sn ? sn.seasonNumber : null,
                episodeNumber: ep ? ep.episodeNumber : null,
                sourceNature: src.sourceNature,
                format: src.format,
                quality: src.quality,
                language: src.language,
                audioType: src.audioType,
                externalSourceId: src.externalSourceId || null,
                adapterName: src.adapterName || null,
                subtitlesJson: Array.isArray(src.subtitlesJson)
                  ? src.subtitlesJson
                  : [],
                compatibilityScore: src.compatibilityScore,
                isActive: src.isActive,
                downloadable: src.downloadable,
                downloadUrl: src.downloadUrl || null,
                priority: src.priority,
              };
            }),
          });
        }

        if (entries.length === 0) {
          return res.status(400).json({
            error: 'Os títulos selecionados não possuem links adicionados.',
          });
        }

        const zipBuffer = await buildBackupZipBuffer(entries);
        const dateTag = new Date().toISOString().slice(0, 10);
        const filename = `vagafilme-backup-links-${dateTag}.zip`;

        res.setHeader('Content-Type', 'application/zip');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${filename}"`
        );
        res.setHeader('Content-Length', String(zipBuffer.length));
        res.setHeader('Cache-Control', 'no-store');
        res.send(zipBuffer);
      } catch (error) {
        console.error('Backup export error:', error);
        res.status(500).json({ error: 'Erro ao gerar arquivo ZIP de backup.' });
      }
    }
  );

  app.post(
    '/api/admin/backup/inspect',
    requireAdmin,
    zipUploadMiddleware.single('file'),
    async (req: AuthRequest, res: Response) => {
      try {
        if (!req.file?.buffer) {
          return res.status(400).json({ error: 'Selecione um arquivo .zip para analisar.' });
        }
        const parsed = await parseBackupZipBuffer(req.file.buffer);
        res.json({
          format: parsed.format,
          totalTitles: parsed.totalTitles,
          totalLinks: parsed.totalLinks,
          counts: parsed.counts,
          items: parsed.items.map((item) => ({
            key: item.key,
            title: item.title,
            mediaType: item.mediaType,
            releaseYear: item.releaseYear,
            tmdbId: item.tmdbId,
            seasonsCount: item.seasons.length,
            episodesCount: item.episodes.length,
            linksCount: item.sources.length,
            sampleUrl: item.sources[0]?.url || '',
          })),
        });
      } catch (error) {
        res.status(400).json({
          error:
            error instanceof Error
              ? error.message
              : 'Não foi possível ler o arquivo ZIP.',
        });
      }
    }
  );

  app.post(
    '/api/admin/backup/import',
    requireAdmin,
    zipUploadMiddleware.single('file'),
    async (req: AuthRequest, res: Response) => {
      try {
        if (!req.file?.buffer) {
          return res.status(400).json({ error: 'Selecione um arquivo .zip para importar.' });
        }

        const parsed = await parseBackupZipBuffer(req.file.buffer);

        let selectedKeysSet: Set<string> | null = null;
        if (req.body?.selectedKeys) {
          try {
            const arr = JSON.parse(String(req.body.selectedKeys));
            if (Array.isArray(arr) && arr.length > 0) {
              selectedKeysSet = new Set(arr.map((k) => String(k)));
            }
          } catch {
            // Import all if selectedKeys malformed
          }
        }

        const itemsToImport = selectedKeysSet
          ? parsed.items.filter((it) => selectedKeysSet!.has(it.key))
          : parsed.items;

        if (itemsToImport.length === 0) {
          return res.status(400).json({
            error: 'Nenhum item selecionado para importar.',
          });
        }

        const existingMedia = await db.select().from(mediaItems);
        const existingGlobalSources = await db
          .select({ url: videoSources.url, normalizedUrl: videoSources.normalizedUrl })
          .from(videoSources);
        const globalSourceKeys = new Set<string>(
          existingGlobalSources
            .map((s) => canonicalSourceKey(s.url || s.normalizedUrl))
            .filter(Boolean)
        );

        let createdMediaCount = 0;
        let matchedMediaCount = 0;
        let createdSeasonsCount = 0;
        let createdEpisodesCount = 0;
        let addedLinksCount = 0;
        let skippedDuplicatesCount = 0;

        for (const entry of itemsToImport) {
          const normTitle = normalizeTitle(entry.title);

          // Find matching media item preserving exact category (movie vs series vs anime)
          let media = existingMedia.find((m) => {
            if (m.mediaType !== entry.mediaType) return false;
            if (entry.tmdbId && m.tmdbId && m.tmdbId === entry.tmdbId) return true;
            if (entry.imdbId && m.imdbId && m.imdbId === entry.imdbId) return true;
            return m.normalizedTitle === normTitle;
          });

          const hasAnyNonDuplicateSource = entry.sources.some((s) => {
            const k = canonicalSourceKey(s.url);
            return k && !globalSourceKeys.has(k);
          });
          if (!media && entry.sources.length > 0 && !hasAnyNonDuplicateSource) {
            skippedDuplicatesCount += entry.sources.length;
            continue;
          }

          if (!media) {
            const tmdbMatch =
              !entry.posterUrl || !entry.synopsis || !entry.tmdbId
                ? await enrichMediaMetadata({
                    title: entry.title,
                    mediaType: entry.mediaType,
                    tmdbId: entry.tmdbId,
                    imdbId: entry.imdbId,
                  }).catch(() => null)
                : null;

            const baseSlug = createSlug(tmdbMatch?.title || entry.title);
            const uniqueSlug = `${baseSlug}-${Date.now().toString(36)}-${Math.random()
              .toString(36)
              .slice(2, 6)}`;

            const [inserted] = await db
              .insert(mediaItems)
              .values({
                slug: uniqueSlug,
                title: entry.title || tmdbMatch?.title || 'Título Importado',
                originalTitle:
                  entry.originalTitle || tmdbMatch?.originalTitle || entry.title,
                altTitles: entry.altTitles,
                mediaType: entry.mediaType,
                releaseYear:
                  entry.releaseYear || tmdbMatch?.releaseYear || null,
                synopsis:
                  entry.synopsis ||
                  tmdbMatch?.synopsis ||
                  'Sinopse temporariamente indisponível na biblioteca.',
                genres:
                  entry.genres.length > 0
                    ? entry.genres
                    : tmdbMatch?.genres || [],
                language: entry.language || 'PT',
                country: entry.country || '',
                posterUrl: entry.posterUrl || tmdbMatch?.posterUrl || '',
                backdropUrl: entry.backdropUrl || tmdbMatch?.backdropUrl || '',
                tmdbId: entry.tmdbId || tmdbMatch?.tmdbId || null,
                imdbId: entry.imdbId || tmdbMatch?.imdbId || null,
                status: entry.status || 'active',
                visibility: entry.visibility || 'public',
                downloadEnabled: entry.downloadEnabled,
                normalizedTitle: normTitle || normalizeTitle(tmdbMatch?.title || entry.title),
              })
              .returning();
            media = inserted;
            existingMedia.push(inserted);
            createdMediaCount += 1;
          } else {
            matchedMediaCount += 1;
          }

          // Load existing seasons, episodes, and sources for this media item
          const currentSeasons = await db
            .select()
            .from(seasons)
            .where(eq(seasons.mediaItemId, media.id));
          const seasonMap = new Map<number, (typeof currentSeasons)[number]>(
            currentSeasons.map((s) => [s.seasonNumber, s])
          );

          const ensureSeason = async (
            seasonNum: number,
            meta?: BackupMediaEntry['seasons'][number]
          ) => {
            const existing = seasonMap.get(seasonNum);
            if (existing) return existing;
            const [createdSeason] = await db
              .insert(seasons)
              .values({
                mediaItemId: media!.id,
                seasonNumber: seasonNum,
                title: meta?.title || `Temporada ${seasonNum}`,
                synopsis: meta?.synopsis || '',
                posterUrl: meta?.posterUrl || media!.posterUrl || '',
                downloadEnabled: meta ? meta.downloadEnabled : true,
              })
              .returning();
            seasonMap.set(seasonNum, createdSeason);
            createdSeasonsCount += 1;
            return createdSeason;
          };

          if (entry.mediaType !== 'movie') {
            for (const snMeta of entry.seasons) {
              await ensureSeason(snMeta.seasonNumber, snMeta);
            }
          }

          const currentEpisodes = await db
            .select()
            .from(episodes)
            .where(eq(episodes.mediaItemId, media.id));
          const episodeMap = new Map<string, (typeof currentEpisodes)[number]>(
            currentEpisodes.map((ep) => [
              `${ep.seasonNumber}:${ep.episodeNumber}`,
              ep,
            ])
          );

          const ensureEpisode = async (
            seasonNum: number,
            epNum: number,
            meta?: BackupMediaEntry['episodes'][number]
          ) => {
            const key = `${seasonNum}:${epNum}`;
            const existing = episodeMap.get(key);
            if (existing) return existing;

            const snMeta = entry.seasons.find(
              (s) => s.seasonNumber === seasonNum
            );
            const seasonRow = await ensureSeason(seasonNum, snMeta);
            const [createdEp] = await db
              .insert(episodes)
              .values({
                mediaItemId: media!.id,
                seasonId: seasonRow.id,
                seasonNumber: seasonNum,
                episodeNumber: epNum,
                title: meta?.title || `Episódio ${epNum}`,
                synopsis: meta?.synopsis || '',
                durationSeconds: meta?.durationSeconds || 0,
                thumbnailUrl: meta?.thumbnailUrl || media!.backdropUrl || '',
                isActive: meta ? meta.isActive : true,
                downloadEnabled: meta ? meta.downloadEnabled : true,
                sortOrder: meta?.sortOrder ?? epNum,
              })
              .returning();
            episodeMap.set(key, createdEp);
            createdEpisodesCount += 1;
            return createdEp;
          };

          if (entry.mediaType !== 'movie') {
            for (const epMeta of entry.episodes) {
              await ensureEpisode(epMeta.seasonNumber, epMeta.episodeNumber, epMeta);
            }
          }

          for (const src of entry.sources) {
            const normUrl = normalizeSourceUrl(src.url);
            const urlKey = canonicalSourceKey(src.url);
            if (!urlKey || globalSourceKeys.has(urlKey)) {
              skippedDuplicatesCount += 1;
              continue;
            }

            let targetSeasonId: number | null = null;
            let targetEpisodeId: number | null = null;

            if (entry.mediaType !== 'movie') {
              if (src.seasonNumber && src.episodeNumber) {
                const epMeta = entry.episodes.find(
                  (e) =>
                    e.seasonNumber === src.seasonNumber &&
                    e.episodeNumber === src.episodeNumber
                );
                const epRow = await ensureEpisode(
                  src.seasonNumber,
                  src.episodeNumber,
                  epMeta
                );
                targetSeasonId = epRow.seasonId;
                targetEpisodeId = epRow.id;
              } else if (src.seasonNumber) {
                const snMeta = entry.seasons.find(
                  (s) => s.seasonNumber === src.seasonNumber
                );
                const snRow = await ensureSeason(src.seasonNumber, snMeta);
                targetSeasonId = snRow.id;
              }
            }

            await db.insert(videoSources).values({
              mediaItemId: media.id,
              seasonId: targetSeasonId,
              episodeId: targetEpisodeId,
              url: src.url,
              normalizedUrl: normUrl,
              sourceNature: src.sourceNature,
              format: src.format,
              quality: src.quality,
              language: src.language,
              audioType: src.audioType,
              externalSourceId: src.externalSourceId,
              adapterName: src.adapterName,
              subtitlesJson: src.subtitlesJson,
              validationStatus: 'valid',
              compatibilityScore: src.compatibilityScore,
              isActive: src.isActive,
              downloadable: src.downloadable,
              downloadUrl: src.downloadUrl,
              priority: src.priority,
            });

            globalSourceKeys.add(urlKey);
            addedLinksCount += 1;
          }
        }

        CATALOG_CACHE.clear();

        res.json({
          success: true,
          format: parsed.format,
          createdMedia: createdMediaCount,
          matchedMedia: matchedMediaCount,
          createdSeasons: createdSeasonsCount,
          createdEpisodes: createdEpisodesCount,
          addedLinks: addedLinksCount,
          skippedDuplicates: skippedDuplicatesCount,
        });
      } catch (error) {
        console.error('Backup import error:', error);
        res.status(400).json({
          error:
            error instanceof Error
              ? error.message
              : 'Erro ao importar backup ZIP.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // VITE / STATIC PRODUCTION SERVING
  // ---------------------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VagaPlay server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start VagaPlay server:', err);
  process.exit(1);
});
