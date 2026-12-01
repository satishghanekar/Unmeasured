/**
 * Safe sign-out for shared kitchen iPads (SPEC principle 1, §6.2).
 *
 * Signing out wipes every local cache so the next person on the device sees nothing
 * of ours. But the outbox and recording chunks may hold the ONLY copy of a
 * grandmother's voice, so we refuse to wipe while they are non-empty unless the user
 * explicitly chooses to discard them.
 *
 * The check and the wipe run in one Dexie transaction, so a chunk saved between
 * "check" and "wipe" can't be silently destroyed.
 */
import { getDb, type UnmeasuredDB } from './cache';

export interface PendingUploads {
  outbox: number;
  recordingChunks: number;
  /** Distinct recordings, for user-facing copy ("2 recordings"). */
  recordings: number;
  total: number;
}

export type SignOutResult = { status: 'blocked'; pending: PendingUploads } | { status: 'signed_out' };

/** localStorage keys that survive sign-out (device-level, not personal). */
const KEEP_LOCAL_KEYS = new Set(['unmeasured:ui_lang']);

export async function countPendingUploads(db: UnmeasuredDB = getDb()): Promise<PendingUploads> {
  return db.transaction('r', db.upload_outbox, db.recording_chunks, () => countIn(db));
}

async function countIn(db: UnmeasuredDB): Promise<PendingUploads> {
  const outbox = await db.upload_outbox.count();
  const recordingChunks = await db.recording_chunks.count();
  const sessions = (await db.recording_chunks.orderBy('sessionId').uniqueKeys()).length;
  const outboxMedia = await db.upload_outbox.where('kind').equals('media_upload').count();
  return { outbox, recordingChunks, recordings: sessions + outboxMedia, total: outbox + recordingChunks };
}

function clearLocalStorage() {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return;
    const doomed: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith('unmeasured:') && !KEEP_LOCAL_KEYS.has(k)) doomed.push(k);
    }
    doomed.forEach((k) => ls.removeItem(k));
  } catch {
    /* storage disabled */
  }
}

export interface SafeSignOutOptions {
  /** The auth provider's sign-out (Supabase `auth.signOut()` or demo). */
  signOut: () => Promise<void>;
  /** Only true after the user explicitly confirmed losing unsynced recordings. */
  discardUnsynced?: boolean;
  db?: UnmeasuredDB;
}

export async function safeSignOut({ signOut, discardUnsynced = false, db = getDb() }: SafeSignOutOptions): Promise<SignOutResult> {
  const tables = [db.recipes, db.media_cache, db.upload_outbox, db.recording_chunks];
  const blocked = await db.transaction('rw', tables, async () => {
    const pending = await countIn(db);
    if (pending.total > 0 && !discardUnsynced) return pending;
    // Wipe BEFORE ending the session: if sign-out then fails (offline), nothing of
    // ours is left behind for the next person on this device.
    await Promise.all(tables.map((t) => t.clear()));
    return null;
  });
  if (blocked) return { status: 'blocked', pending: blocked };
  clearLocalStorage();
  await signOut();
  return { status: 'signed_out' };
}
