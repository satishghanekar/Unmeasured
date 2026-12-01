/**
 * Loads a recipe from the network, falling back to the copy saved on this device.
 * "Save for Offline" stores the whole RecipeDetail plus every audio blob keyed by
 * media_id, so Cook Mode works in Airplane Mode (Phase 4 DoD).
 */
import * as React from 'react';
import { useSession } from '../auth/session';
import type { RecipeDetail } from '../data/types';
import { getDb } from '../db/cache';
import { getCachedMedia, saveRecipeForOffline, type PrefetchResult } from '../db/sync';

export async function cachedDetail(id: string): Promise<RecipeDetail | null> {
  try {
    const row = await getDb().recipes.get(id);
    return row?.saved_for_offline ? (row.data as RecipeDetail) : null;
  } catch {
    return null;
  }
}

/** Every audio clip Cook Mode might play for the published revision. */
export function audioIdsFor(d: RecipeDetail): string[] {
  const ids = new Set<string>();
  for (const s of d.published?.snapshot.steps ?? []) if (s.audio_media_id) ids.add(s.audio_media_id);
  for (const m of d.media) if (m.media_type === 'audio_segment') ids.add(m.id);
  return [...ids];
}

export function useRecipe(id: string) {
  const { repo } = useSession();
  const [detail, setDetail] = React.useState<RecipeDetail | null | undefined>(undefined);
  const [fromCache, setFromCache] = React.useState(false);
  const [offlineSaved, setOfflineSaved] = React.useState(false);

  const load = React.useCallback(async () => {
    const cached = await cachedDetail(id);
    setOfflineSaved(!!cached);
    try {
      const d = await repo.getRecipe(id);
      setDetail(d ?? cached);
      setFromCache(!d && !!cached);
    } catch {
      setDetail(cached);
      setFromCache(!!cached);
    }
  }, [repo, id]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const saveOffline = React.useCallback(async (): Promise<PrefetchResult | null> => {
    if (!detail?.published) return null;
    const r = await saveRecipeForOffline({ id: detail.id, vault_id: detail.vault_id, data: detail, revision: detail.published.revision_number }, audioIdsFor(detail), (m) => repo.fetchMedia(m));
    setOfflineSaved(r.failed.length === 0);
    return r;
  }, [detail, repo]);

  const removeOffline = React.useCallback(async () => {
    const db = getDb();
    await db.transaction('rw', [db.recipes, db.media_cache], async () => {
      await db.media_cache.where('recipe_id').equals(id).delete();
      await db.recipes.delete(id);
    });
    setOfflineSaved(false);
  }, [id]);

  /** Cached blob first (works offline), then the network. */
  const audio = React.useCallback(async (mediaId: string) => (await getCachedMedia(mediaId)) ?? repo.fetchMedia(mediaId), [repo]);

  return { detail, fromCache, offlineSaved, saveOffline, removeOffline, audio, reload: load };
}
