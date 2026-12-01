/**
 * Idempotent upload outbox (SPEC §1 db/sync.ts, Phase 2 DoD "offline retries create
 * zero duplicates").
 *
 * Every item carries ids generated on the device before the first attempt (recipe id,
 * consent id, media id, job id). The server treats a repeat of the same id as "already
 * done", so a retry after a lost response is harmless. Items are flushed in the order
 * they were queued; if one fails, later items for the SAME recipe wait (a media upload
 * must never run before its recipe exists), while other recipes carry on.
 */
import { getDb, type OutboxItem, type OutboxKind, type UnmeasuredDB } from './cache';

export interface RecipeCreatePayload {
  id: string;
  vault_id: string;
  title: string;
  cook_name: string | null;
  original_languages: string[];
  capture_mode: 'voice' | 'ocr' | 'voice_plus_ocr' | 'import';
}
export interface ConsentPayload {
  id: string;
  vault_id: string;
  recipe_id: string;
  person_recorded: string;
  consent_text_version: string;
}
export interface MediaUploadPayload {
  media_id: string;
  vault_id: string;
  recipe_id: string;
  media_type: 'audio_segment' | 'scan_ocr_page';
  segment_index: number;
  offset_sec: number | null;
  duration_sec: number | null;
}
export interface ExtractRequestPayload {
  recipe_id: string;
  job_id: string;
  capture_mode: RecipeCreatePayload['capture_mode'];
}

/** What the flusher needs from the network. Every call must be idempotent by id. */
export interface SyncApi {
  createRecipe(p: RecipeCreatePayload): Promise<void>;
  recordConsent(p: ConsentPayload): Promise<void>;
  uploadMedia(p: MediaUploadPayload, blob: Blob): Promise<void>;
  requestExtraction(p: ExtractRequestPayload): Promise<void>;
}

/** Thrown by a SyncApi for refusals that retrying will not fix (403, 404, 415...). */
export class PermanentSyncError extends Error {}

let lastStamp = 0;
function stamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

type Enqueue =
  | { kind: 'recipe_create'; payload: RecipeCreatePayload }
  | { kind: 'consent'; payload: ConsentPayload }
  | { kind: 'media_upload'; payload: MediaUploadPayload; blob: Blob }
  | { kind: 'extract_request'; payload: ExtractRequestPayload };

export function outboxItem(e: Enqueue): OutboxItem {
  const p = e.payload as { id?: string; media_id?: string; job_id?: string; vault_id?: string; recipe_id?: string };
  const id = `${e.kind}:${p.media_id ?? p.job_id ?? p.id}`;
  return {
    id,
    kind: e.kind as OutboxKind,
    vault_id: p.vault_id ?? '',
    recipe_id: e.kind === 'recipe_create' ? (p.id ?? null) : (p.recipe_id ?? null),
    payload: e.payload,
    blob: 'blob' in e ? e.blob : undefined,
    attempts: 0,
    created_at: stamp(),
  };
}

export async function enqueue(e: Enqueue, db: UnmeasuredDB = getDb()): Promise<OutboxItem> {
  const item = outboxItem(e);
  // put, not add: re-queuing the same id (e.g. after recovery) replaces rather than duplicates.
  await db.upload_outbox.put(item);
  notify('enqueued');
  return item;
}

// ---------------------------------------------------------------------------
// Flushing
// ---------------------------------------------------------------------------
export interface FlushResult {
  sent: string[];
  failed: { id: string; error: string; permanent: boolean }[];
  waiting: string[];
}

let inFlight: Promise<FlushResult> | null = null;
let rerun = false;

/**
 * Single-flight: concurrent callers share one pass. A call that arrives mid-pass
 * schedules exactly one more pass, so items queued meanwhile aren't left waiting.
 */
export function flushOutbox(api: SyncApi, db: UnmeasuredDB = getDb()): Promise<FlushResult> {
  if (inFlight) {
    rerun = true;
    return inFlight;
  }
  inFlight = (async () => {
    let r: FlushResult;
    do {
      rerun = false;
      r = await runFlush(api, db);
    } while (rerun);
    return r;
  })().finally(() => {
    inFlight = null;
    notify();
  });
  return inFlight;
}

async function send(api: SyncApi, item: OutboxItem): Promise<void> {
  switch (item.kind) {
    case 'recipe_create':
      return api.createRecipe(item.payload as RecipeCreatePayload);
    case 'consent':
      return api.recordConsent(item.payload as ConsentPayload);
    case 'media_upload':
      if (!item.blob) throw new PermanentSyncError('Upload has no file attached');
      return api.uploadMedia(item.payload as MediaUploadPayload, item.blob);
    case 'extract_request':
      return api.requestExtraction(item.payload as ExtractRequestPayload);
    default:
      throw new PermanentSyncError(`No sender for ${item.kind} yet`);
  }
}

async function runFlush(api: SyncApi, db: UnmeasuredDB): Promise<FlushResult> {
  const result: FlushResult = { sent: [], failed: [], waiting: [] };
  const blockedRecipes = new Set<string>();
  const items = await db.upload_outbox.orderBy('created_at').toArray();
  for (const item of items) {
    const key = item.recipe_id ?? item.id;
    if (item.dead || blockedRecipes.has(key)) {
      blockedRecipes.add(key);
      result.waiting.push(item.id);
      continue;
    }
    try {
      await send(api, item);
      await db.upload_outbox.delete(item.id);
      result.sent.push(item.id);
    } catch (e) {
      const permanent = e instanceof PermanentSyncError;
      const error = e instanceof Error ? e.message : String(e);
      await db.upload_outbox.update(item.id, { attempts: item.attempts + 1, last_error: error.slice(0, 300), dead: permanent || undefined });
      result.failed.push({ id: item.id, error, permanent });
      blockedRecipes.add(key);
    }
  }
  return result;
}

/** Remove everything queued for one recipe (user chose to discard it). */
export async function discardRecipeOutbox(recipeId: string, db: UnmeasuredDB = getDb()) {
  await db.upload_outbox.filter((i) => i.recipe_id === recipeId).delete();
  notify();
}

// ---------------------------------------------------------------------------
// Tiny change feed so the UI can show "2 uploads waiting" without polling.
// ---------------------------------------------------------------------------
type OutboxEvent = 'enqueued' | 'changed';
const listeners = new Set<(e: OutboxEvent) => void>();
export function onOutboxChange(fn: (e: OutboxEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(e: OutboxEvent = 'changed') {
  listeners.forEach((fn) => fn(e));
}

/**
 * Keeps the outbox draining: on start, when the device comes back online, every 30 s
 * while anything is queued, and right after something is enqueued.
 */
export function startOutboxWorker(api: SyncApi, db: UnmeasuredDB = getDb()): () => void {
  let stopped = false;
  const kick = () => {
    if (stopped || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    void flushOutbox(api, db).catch(() => {});
  };
  // Only new work triggers an immediate flush; failures wait for the timer or 'online'.
  const unsub = onOutboxChange((e) => {
    if (e === 'enqueued') queueMicrotask(kick);
  });
  window.addEventListener('online', kick);
  const timer = setInterval(async () => {
    if ((await db.upload_outbox.filter((i) => !i.dead).count()) > 0) kick();
  }, 30_000);
  kick();
  return () => {
    stopped = true;
    unsub();
    window.removeEventListener('online', kick);
    clearInterval(timer);
  };
}

/** For writers that put outbox rows inside their own Dexie transaction. */
export function notifyEnqueued() {
  notify('enqueued');
}
