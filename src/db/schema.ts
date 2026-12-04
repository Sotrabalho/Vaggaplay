import { relations } from 'drizzle-orm';
import {
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export interface SubtitleTrack {
  label: string;
  lang: string;
  url: string;
}

export interface ValidationDetails {
  compatibleBrowsers: string[];
  requiresAdapter: string | null;
  detectedMime: string | null;
  protocol: string;
  hasCorsRisk: boolean;
  notes: string[];
}

export interface RequestHistoryEntry {
  status: string;
  note: string;
  actor: string;
  at: string;
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').default(''),
  role: text('role').notNull().default('user'), // 'admin' | 'user'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const mediaItems = pgTable('media_items', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  title: text('title').notNull(),
  originalTitle: text('original_title').default(''),
  altTitles: jsonb('alt_titles').$type<string[]>().default([]).notNull(),
  mediaType: text('media_type').notNull().default('movie'), // 'movie' | 'series' | 'anime'
  releaseYear: integer('release_year'),
  synopsis: text('synopsis').default(''),
  genres: jsonb('genres').$type<string[]>().default([]).notNull(),
  language: text('language').default('PT'),
  country: text('country').default(''),
  posterUrl: text('poster_url').default(''),
  backdropUrl: text('backdrop_url').default(''),
  tmdbId: integer('tmdb_id'),
  imdbId: text('imdb_id'),
  status: text('status').notNull().default('active'), // 'active' | 'draft' | 'archived'
  visibility: text('visibility').notNull().default('public'), // 'public' | 'private' | 'unlisted'
  downloadEnabled: boolean('download_enabled').notNull().default(true),
  normalizedTitle: text('normalized_title').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const seasons = pgTable('seasons', {
  id: serial('id').primaryKey(),
  mediaItemId: integer('media_item_id')
    .references(() => mediaItems.id, { onDelete: 'cascade' })
    .notNull(),
  seasonNumber: integer('season_number').notNull(),
  title: text('title').notNull(),
  synopsis: text('synopsis').default(''),
  posterUrl: text('poster_url').default(''),
  downloadEnabled: boolean('download_enabled').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const episodes = pgTable('episodes', {
  id: serial('id').primaryKey(),
  mediaItemId: integer('media_item_id')
    .references(() => mediaItems.id, { onDelete: 'cascade' })
    .notNull(),
  seasonId: integer('season_id')
    .references(() => seasons.id, { onDelete: 'cascade' })
    .notNull(),
  seasonNumber: integer('season_number').notNull(),
  episodeNumber: integer('episode_number').notNull(),
  title: text('title').notNull(),
  synopsis: text('synopsis').default(''),
  durationSeconds: integer('duration_seconds').default(0),
  thumbnailUrl: text('thumbnail_url').default(''),
  isActive: boolean('is_active').notNull().default(true),
  downloadEnabled: boolean('download_enabled').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const videoSources = pgTable('video_sources', {
  id: serial('id').primaryKey(),
  mediaItemId: integer('media_item_id')
    .references(() => mediaItems.id, { onDelete: 'cascade' })
    .notNull(),
  seasonId: integer('season_id').references(() => seasons.id, {
    onDelete: 'set null',
  }),
  episodeId: integer('episode_id').references(() => episodes.id, {
    onDelete: 'cascade',
  }),
  url: text('url').notNull(),
  normalizedUrl: text('normalized_url').notNull(),
  sourceNature: text('source_nature').notNull().default('direct_video'), // 'direct_video' | 'playlist_hls' | 'playlist_dash' | 'hosted_file' | 'embed' | 'adapter'
  format: text('format').notNull().default('mp4'), // 'mp4' | 'webm' | 'mkv' | 'm3u8' | 'mpd' | 'embed' | 'other'
  quality: text('quality').notNull().default('1080p'),
  language: text('language').notNull().default('PT-PT'),
  audioType: text('audio_type').notNull().default('original'), // 'dubbed' | 'subtitled' | 'original'
  externalSourceId: text('external_source_id'),
  adapterName: text('adapter_name'),
  subtitlesJson: jsonb('subtitles_json').$type<SubtitleTrack[]>().default([]).notNull(),
  validationStatus: text('validation_status').notNull().default('valid'), // 'valid' | 'warning' | 'invalid' | 'pending'
  validationDetails: jsonb('validation_details').$type<ValidationDetails>(),
  compatibilityScore: integer('compatibility_score').notNull().default(100),
  isActive: boolean('is_active').notNull().default(true),
  downloadable: boolean('downloadable').notNull().default(false),
  downloadUrl: text('download_url'),
  priority: integer('priority').notNull().default(10),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const sourceHistory = pgTable('source_history', {
  id: serial('id').primaryKey(),
  sourceId: integer('source_id'),
  mediaItemId: integer('media_item_id'),
  action: text('action').notNull(), // 'created' | 'updated' | 'tested' | 'toggled' | 'deleted'
  actorUid: text('actor_uid').notNull(),
  changesJson: jsonb('changes_json').$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const mediaUploads = pgTable('media_uploads', {
  id: serial('id').primaryKey(),
  mediaItemId: integer('media_item_id').references(() => mediaItems.id, {
    onDelete: 'set null',
  }),
  seasonId: integer('season_id'),
  episodeId: integer('episode_id'),
  assetType: text('asset_type').notNull(), // 'video' | 'subtitle' | 'poster' | 'backdrop' | 'thumbnail'
  fileName: text('file_name').notNull(),
  storedPath: text('stored_path').notNull(),
  publicUrl: text('public_url').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull(),
  uploadStatus: text('upload_status').notNull().default('ready'), // 'uploading' | 'processing' | 'ready' | 'failed' | 'cancelled'
  processingMessage: text('processing_message').default(''),
  uploadedByUid: text('uploaded_by_uid').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const downloadTokens = pgTable('download_tokens', {
  id: serial('id').primaryKey(),
  token: text('token').notNull().unique(),
  mediaItemId: integer('media_item_id')
    .references(() => mediaItems.id, { onDelete: 'cascade' })
    .notNull(),
  episodeId: integer('episode_id'),
  sourceId: integer('source_id')
    .references(() => videoSources.id, { onDelete: 'cascade' })
    .notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  downloadsCount: integer('downloads_count').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const contentRequests = pgTable('content_requests', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  normalizedTitle: text('normalized_title').notNull(),
  mediaType: text('media_type').notNull().default('movie'),
  releaseYear: integer('release_year'),
  tmdbId: integer('tmdb_id'),
  imdbId: text('imdb_id'),
  seasonNumber: integer('season_number'),
  episodeNumber: integer('episode_number'),
  message: text('message').default(''),
  requesterEmail: text('requester_email').default(''),
  requesterUid: text('requester_uid').default(''),
  status: text('status').notNull().default('recebido'), // 'recebido' | 'em_analise' | 'aprovado' | 'em_preparacao' | 'disponivel' | 'nao_aprovado'
  linkedMediaId: integer('linked_media_id').references(() => mediaItems.id, {
    onDelete: 'set null',
  }),
  duplicateCount: integer('duplicate_count').notNull().default(1),
  historyJson: jsonb('history_json').$type<RequestHistoryEntry[]>().default([]).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const advertisements = pgTable('advertisements', {
  id: serial('id').primaryKey(),
  internalName: text('internal_name').notNull(),
  adType: text('ad_type').notNull(), // 'pop_under' | 'direct_link' | 'banner_mobile' | 'banner_desktop'
  placement: text('placement').notNull().default('global'), // 'global' | 'watch_only'
  htmlCode: text('html_code').default(''),
  imageUrl: text('image_url').default(''),
  targetUrl: text('target_url').default(''),
  dimensions: text('dimensions').default('728x90'),
  frequencyLimit: integer('frequency_limit').notNull().default(1),
  sessionCooldownMinutes: integer('session_cooldown_minutes').notNull().default(30),
  priority: integer('priority').notNull().default(10),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  valueJson: jsonb('value_json').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Estatísticas reais e anónimas de visitas (sem dados pessoais)
export const pageViews = pgTable('page_views', {
  day: date('day').primaryKey(),
  totalViews: integer('total_views').notNull().default(0),
  uniqueVisitors: integer('unique_visitors').notNull().default(0),
});

export const visitorDays = pgTable('visitor_days', {
  key: text('key').primaryKey(),
  visitorId: text('visitor_id').notNull(),
  day: date('day').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const mediaItemsRelations = relations(mediaItems, ({ many }) => ({
  seasons: many(seasons),
  episodes: many(episodes),
  sources: many(videoSources),
}));

export const seasonsRelations = relations(seasons, ({ one, many }) => ({
  mediaItem: one(mediaItems, {
    fields: [seasons.mediaItemId],
    references: [mediaItems.id],
  }),
  episodes: many(episodes),
}));

export const episodesRelations = relations(episodes, ({ one, many }) => ({
  mediaItem: one(mediaItems, {
    fields: [episodes.mediaItemId],
    references: [mediaItems.id],
  }),
  season: one(seasons, {
    fields: [episodes.seasonId],
    references: [seasons.id],
  }),
  sources: many(videoSources),
}));

export const videoSourcesRelations = relations(videoSources, ({ one }) => ({
  mediaItem: one(mediaItems, {
    fields: [videoSources.mediaItemId],
    references: [mediaItems.id],
  }),
  episode: one(episodes, {
    fields: [videoSources.episodeId],
    references: [episodes.id],
  }),
}));
