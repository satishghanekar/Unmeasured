/**
 * "Save for Offline" prefetch (SPEC §6.2): stores every media blob of a recipe in
 * Dexie keyed by media_id. The outbox flusher arrives with Capture (Phase 2).
 */
import { getDb, type CachedRecipe, type UnmeasuredDB } from './cache';

export type MediaFetcher = (mediaId: string) => Promise<Blob>;

export interface PrefetchResult {
  stored: string[];
  alreadyCached: string[];
  failed: { mediaId: string; error: string }[];
}

export async function saveRecipeForOffline(
  recipe: Omit<CachedRecipe, 'cached_at' | 'saved_for_offline'>,
  mediaIds: string[],
  fetchMedia: MediaFetcher,
  db: UnmeasuredDB = getDb(),
): Promise<PrefetchResult> {
  const result: PrefetchResult = { stored: [], alreadyCached: [], failed: [] };
  for (const mediaId of new Set(mediaIds)) {
    if (await db.media_cache.get(mediaId)) {
      result.alreadyCached.push(mediaId);
      continue;
    }
    try {
      const blob = await fetchMedia(mediaId);
      await db.media_cache.put({ media_id: mediaId, recipe_id: recipe.id, mime_type: blob.type, blob, bytes: blob.size, cached_at: Date.now() });
      result.stored.push(mediaId);
    } catch (e) {
      result.failed.push({ mediaId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  // Only mark the recipe offline-ready if every blob is on the device.
  await db.recipes.put({ ...recipe, saved_for_offline: result.failed.length === 0, cached_at: Date.now() });
  return result;
}

export async function getCachedMedia(mediaId: string, db: UnmeasuredDB = getDb()): Promise<Blob | null> {
  return (await db.media_cache.get(mediaId))?.blob ?? null;
}

export async function offlineRecipeIds(db: UnmeasuredDB = getDb()): Promise<Set<string>> {
  const rows = await db.recipes.filter((r) => r.saved_for_offline).primaryKeys();
  return new Set(rows);
}
