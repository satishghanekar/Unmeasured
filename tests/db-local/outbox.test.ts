// @vitest-environment jsdom
/** Phase 2 DoD: offline retries create zero duplicates. */
import { beforeEach, describe, expect, it } from 'vitest';
import { UnmeasuredDB } from '../../src/db/cache';
import { enqueue, flushOutbox, PermanentSyncError, type SyncApi } from '../../src/db/outbox';
import { countPendingUploads } from '../../src/db/signOut';

let db: UnmeasuredDB;
let n = 0;
beforeEach(async () => {
  db = new UnmeasuredDB(`outbox-${++n}`);
  await db.open();
});

/** A "server" that dedupes by id, like the real RPCs, and can lose responses. */
function fakeServer() {
  const rows = { recipes: new Map<string, number>(), consents: new Map<string, number>(), media: new Map<string, number>(), jobs: new Map<string, number>() };
  const calls: string[] = [];
  let online = true;
  let loseFirstResponse = false; // apply on the server, then lose the reply (once per id)
  const lost = new Set<string>();
  const apply = (table: Map<string, number>, id: string, label: string) => {
    calls.push(label);
    if (!online) throw new Error('Failed to fetch');
    table.set(id, (table.get(id) ?? 0) + 1);
    if (loseFirstResponse && !lost.has(label)) {
      lost.add(label);
      throw new Error('network connection was lost');
    }
  };
  const api: SyncApi = {
    async createRecipe(p) {
      apply(rows.recipes, p.id, `recipe:${p.id}`);
    },
    async recordConsent(p) {
      apply(rows.consents, p.id, `consent:${p.id}`);
    },
    async uploadMedia(p) {
      if (!rows.recipes.has(p.recipe_id)) throw new Error('recipe missing on server');
      apply(rows.media, p.media_id, `media:${p.media_id}`);
    },
    async requestExtraction(p) {
      apply(rows.jobs, p.job_id, `job:${p.job_id}`);
    },
  };
  return {
    api,
    rows,
    calls,
    setOnline: (v: boolean) => (online = v),
    loseFirstResponses: () => (loseFirstResponse = true),
    distinct: (t: Map<string, number>) => t.size,
  };
}

async function queueCapture(recipeId: string, parts = 2) {
  await enqueue({ kind: 'recipe_create', payload: { id: recipeId, vault_id: 'v', title: '', cook_name: 'Aaji', original_languages: ['mr'], capture_mode: 'voice' } }, db);
  await enqueue({ kind: 'consent', payload: { id: `c-${recipeId}`, vault_id: 'v', recipe_id: recipeId, person_recorded: 'Aaji', consent_text_version: 'v1' } }, db);
  for (let i = 0; i < parts; i++) {
    await enqueue(
      {
        kind: 'media_upload',
        payload: { media_id: `m-${recipeId}-${i}`, vault_id: 'v', recipe_id: recipeId, media_type: 'audio_segment', segment_index: i, offset_sec: null, duration_sec: 30 },
        blob: new Blob([new Uint8Array(10)]),
      },
      db,
    );
  }
  await enqueue({ kind: 'extract_request', payload: { recipe_id: recipeId, job_id: `j-${recipeId}`, capture_mode: 'voice' } }, db);
}

describe('outbox', () => {
  it('captured fully offline, then flushed: everything arrives exactly once, in order', async () => {
    const s = fakeServer();
    s.setOnline(false);
    await queueCapture('r1');
    const offline = await flushOutbox(s.api, db);
    expect(offline.sent).toEqual([]);
    expect(await db.upload_outbox.count()).toBe(5);
    s.setOnline(true);
    const r = await flushOutbox(s.api, db);
    expect(r.sent).toHaveLength(5);
    expect(await db.upload_outbox.count()).toBe(0);
    expect(s.calls.slice(-5)).toEqual(['recipe:r1', 'consent:c-r1', 'media:m-r1-0', 'media:m-r1-1', 'job:j-r1']);
  });

  it('lost responses are retried without duplicating anything on the server', async () => {
    const s = fakeServer();
    await queueCapture('r2', 3);
    // Every call succeeds on the server, but the first reply for each item is lost.
    s.loseFirstResponses();
    for (let pass = 0; pass < 20 && (await db.upload_outbox.count()) > 0; pass++) await flushOutbox(s.api, db);
    expect(await db.upload_outbox.count()).toBe(0);
    // The server saw repeats (that's the point) but holds one row per id.
    expect([...s.rows.recipes.values(), ...s.rows.media.values(), ...s.rows.jobs.values()].every((v) => v === 2)).toBe(true);
    expect(s.distinct(s.rows.recipes)).toBe(1);
    expect(s.distinct(s.rows.consents)).toBe(1);
    expect(s.distinct(s.rows.media)).toBe(3);
    expect(s.distinct(s.rows.jobs)).toBe(1);
  });

  it('re-queuing the same item replaces it instead of adding a second copy', async () => {
    await queueCapture('r3', 1);
    await queueCapture('r3', 1);
    expect(await db.upload_outbox.count()).toBe(4);
  });

  it('a failure holds back later items for that recipe only', async () => {
    const s = fakeServer();
    await queueCapture('a', 1);
    await queueCapture('b', 1);
    const original = s.api.createRecipe;
    s.api.createRecipe = async (p) => {
      if (p.id === 'a') throw new Error('timeout');
      return original(p);
    };
    const r = await flushOutbox(s.api, db);
    expect(r.failed.map((f) => f.id)).toEqual(['recipe_create:a']);
    expect(r.sent).toEqual(['recipe_create:b', 'consent:c-b', 'media_upload:m-b-0', 'extract_request:j-b']);
    expect(r.waiting).toEqual(['consent:c-a', 'media_upload:m-a-0', 'extract_request:j-a']);
    expect(s.calls.some((c) => c.startsWith('media:m-a'))).toBe(false);
  });

  it('permanent refusals are kept (still blocking sign-out) but not retried', async () => {
    const s = fakeServer();
    await queueCapture('p', 1);
    s.api.uploadMedia = async () => {
      throw new PermanentSyncError('Only owners and contributors can upload');
    };
    await flushOutbox(s.api, db);
    const again = await flushOutbox(s.api, db);
    expect(again.waiting).toContain('media_upload:m-p-0');
    const dead = await db.upload_outbox.get('media_upload:m-p-0');
    expect(dead).toMatchObject({ dead: true, attempts: 1 });
    expect((await countPendingUploads(db)).total).toBe(2); // media + extract still on device
  });
});
