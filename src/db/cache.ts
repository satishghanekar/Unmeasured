/**
 * Dexie offline store (SPEC §1, §6.2). Two jobs only:
 *  1. Read cache: recipes and media blobs, keyed by stable ids (media_id), never by
 *     expiring signed URLs, so "Save for Offline" keeps working in Airplane Mode.
 *  2. Outbox: unsynced uploads and in-progress recording chunks. These are the ONLY
 *     copy of family audio until they upload, which is why sign-out is guarded.
 *
 * Supabase + R2 remain the source of truth. Anything here may be wiped on sign-out.
 */
import Dexie, { type Table } from 'dexie';
import type { RecordingChunk } from '../services/chunkRecovery';

export interface CachedRecipe {
  id: string;
  vault_id: string;
  /** Row from `recipes` plus the published revision snapshot, as fetched. */
  data: unknown;
  revision: number;
  saved_for_offline: boolean;
  cached_at: number;
}

export interface CachedMedia {
  media_id: string;
  recipe_id: string | null;
  mime_type: string;
  blob: Blob;
  bytes: number;
  cached_at: number;
}

export type OutboxKind = 'media_upload' | 'clarification_answer' | 'draft_save';

export interface OutboxItem {
  /** Idempotency key: the server dedupes retries on it (client-generated UUID). */
  id: string;
  kind: OutboxKind;
  vault_id: string;
  recipe_id: string | null;
  payload: unknown;
  blob?: Blob;
  attempts: number;
  last_error?: string;
  created_at: number;
}

/** Persisted MediaRecorder chunk; same shape chunkRecovery.ts reassembles. */
export interface StoredRecordingChunk extends RecordingChunk {
  created_at: number;
}

export class UnmeasuredDB extends Dexie {
  recipes!: Table<CachedRecipe, string>;
  media_cache!: Table<CachedMedia, string>;
  upload_outbox!: Table<OutboxItem, string>;
  recording_chunks!: Table<StoredRecordingChunk, [string, number]>;

  constructor(name = 'unmeasured') {
    super(name);
    this.version(1).stores({
      recipes: 'id, vault_id, saved_for_offline, cached_at',
      media_cache: 'media_id, recipe_id, cached_at',
      upload_outbox: 'id, kind, created_at',
      recording_chunks: '[sessionId+seq], sessionId, created_at',
    });
  }
}

let instance: UnmeasuredDB | null = null;
export function getDb(): UnmeasuredDB {
  instance ??= new UnmeasuredDB();
  return instance;
}

/** For tests: use a fresh, isolated database. */
export function setDbForTesting(db: UnmeasuredDB | null) {
  instance = db;
}
