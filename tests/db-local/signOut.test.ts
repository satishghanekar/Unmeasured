// @vitest-environment jsdom
/** Phase 1 DoD: sign-out blocks when the outbox is non-empty and wipes the cache when empty. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnmeasuredDB } from '../../src/db/cache';
import { countPendingUploads, safeSignOut } from '../../src/db/signOut';
import { getCachedMedia, saveRecipeForOffline } from '../../src/db/sync';

let db: UnmeasuredDB;
let n = 0;

beforeEach(async () => {
  db = new UnmeasuredDB(`test-${++n}`);
  await db.open();
  localStorage.clear();
});

async function seedCache() {
  await saveRecipeForOffline({ id: 'r1', vault_id: 'v1', data: { title: 'Poha' }, revision: 1 }, ['m1', 'm2'], async (id) => new Blob([id], { type: 'audio/ogg' }), db);
  localStorage.setItem('unmeasured:audio_speed', '1.25');
  localStorage.setItem('unmeasured:ui_lang', 'mr');
}

describe('safe sign-out', () => {
  it('wipes every cache and personal setting when nothing is pending', async () => {
    await seedCache();
    const signOut = vi.fn(async () => {});
    expect(await safeSignOut({ signOut, db })).toEqual({ status: 'signed_out' });
    expect(signOut).toHaveBeenCalledOnce();
    expect(await db.recipes.count()).toBe(0);
    expect(await db.media_cache.count()).toBe(0);
    expect(localStorage.getItem('unmeasured:audio_speed')).toBeNull();
    expect(localStorage.getItem('unmeasured:ui_lang')).toBe('mr'); // device-level, kept
  });

  it('blocks and keeps everything when recording chunks are unsynced', async () => {
    await seedCache();
    await db.recording_chunks.bulkPut([
      { sessionId: 's1', seq: 0, mimeType: 'audio/webm', data: new Uint8Array([1]), created_at: 1 },
      { sessionId: 's1', seq: 1, mimeType: 'audio/webm', data: new Uint8Array([2]), created_at: 2 },
    ]);
    const signOut = vi.fn(async () => {});
    const r = await safeSignOut({ signOut, db });
    expect(r).toEqual({ status: 'blocked', pending: { outbox: 0, recordingChunks: 2, recordings: 1, total: 2 } });
    expect(signOut).not.toHaveBeenCalled();
    expect(await db.recipes.count()).toBe(1);
    expect(await db.recording_chunks.count()).toBe(2);
  });

  it('blocks when the upload outbox is non-empty', async () => {
    await db.upload_outbox.put({ id: 'o1', kind: 'media_upload', vault_id: 'v1', recipe_id: 'r1', payload: {}, attempts: 0, created_at: 1 });
    const r = await safeSignOut({ signOut: async () => {}, db });
    expect(r.status).toBe('blocked');
    expect(await countPendingUploads(db)).toMatchObject({ outbox: 1, recordings: 1 });
  });

  it('discards unsynced items only when explicitly asked', async () => {
    await db.upload_outbox.put({ id: 'o1', kind: 'clarification_answer', vault_id: 'v1', recipe_id: 'r1', payload: {}, attempts: 0, created_at: 1 });
    const signOut = vi.fn(async () => {});
    expect(await safeSignOut({ signOut, db, discardUnsynced: true })).toEqual({ status: 'signed_out' });
    expect(await db.upload_outbox.count()).toBe(0);
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('still wipes the device if the network sign-out fails', async () => {
    await seedCache();
    await expect(safeSignOut({ signOut: async () => Promise.reject(new Error('offline')), db })).rejects.toThrow('offline');
    expect(await db.recipes.count()).toBe(0);
  });
});

describe('save for offline', () => {
  it('stores blobs keyed by media_id and skips ones already cached', async () => {
    const fetcher = vi.fn(async (id: string) => new Blob([id], { type: 'audio/ogg' }));
    await saveRecipeForOffline({ id: 'r1', vault_id: 'v1', data: {}, revision: 1 }, ['m1', 'm2', 'm1'], fetcher, db);
    const again = await saveRecipeForOffline({ id: 'r1', vault_id: 'v1', data: {}, revision: 1 }, ['m1', 'm2'], fetcher, db);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(again.alreadyCached).toEqual(['m1', 'm2']);
    // fake-indexeddb structured-clones Blobs without jsdom's methods; check identity fields.
    expect((await db.media_cache.get('m2'))).toMatchObject({ media_id: 'm2', recipe_id: 'r1', bytes: 2, mime_type: 'audio/ogg' });
    expect(await getCachedMedia('nope', db)).toBeNull();
    expect((await db.recipes.get('r1'))?.saved_for_offline).toBe(true);
  });

  it('does not mark a recipe offline-ready if any blob failed', async () => {
    const r = await saveRecipeForOffline({ id: 'r2', vault_id: 'v1', data: {}, revision: 1 }, ['ok', 'bad'], async (id) => {
      if (id === 'bad') throw new Error('403');
      return new Blob(['x']);
    }, db);
    expect(r.failed).toEqual([{ mediaId: 'bad', error: '403' }]);
    expect((await db.recipes.get('r2'))?.saved_for_offline).toBe(false);
  });
});
