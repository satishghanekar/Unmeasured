/**
 * Phase 2 DoD (server half): failed Gemini calls still settle token spend; the server
 * forces resolution 'pending' on all AI output; Gemini files are always deleted.
 * Runs the real job logic against the real migrations (PGlite) and a fake Gemini.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildDraft, forcePending } from '../../workers/src/lib/draft';
import { buildProductionPrompt } from '../../workers/src/lib/extractPrompt';
import { DEFAULT_PRICING } from '../../workers/src/lib/pricing';
import { runExtractionJob, type ExtractDeps, type StepRunner } from '../../workers/src/workflows/extractRecipe';
import { seedHousehold, TestDb } from '../db/harness';
import { chromeChunks, concat, fixture } from '../helpers';
import { examplePrediction, FakeGemini } from './fakes';
import { FakeR2, pgAdmin } from './pgAdmin';

let db: TestDb;
let h: Awaited<ReturnType<typeof seedHousehold>>;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);

beforeAll(async () => {
  db = await TestDb.create();
  h = await seedHousehold(db);
});

/** Records step names; runs each step once (no durability needed in tests). */
function steps() {
  const names: string[] = [];
  const runner: StepRunner = {
    async do(name, fn) {
      names.push(name);
      return fn();
    },
  };
  return { names, runner };
}

async function seedRecipe(media: { kind: 'audio_segment' | 'scan_ocr_page'; bytes: Uint8Array; duration?: number }[], r2: FakeR2) {
  const recipeId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  await db.as(h.owner, `insert into recipes (id, vault_id, recorded_by, capture_mode, cook_name, original_languages) values ($1, $2, $3, 'voice', 'Aaji', '{mr}')`, [
    recipeId,
    h.vaultId,
    h.owner.id,
  ]);
  const ids: string[] = [];
  for (const [i, m] of media.entries()) {
    const id = crypto.randomUUID();
    const key = `vaults/${h.vaultId}/recipes/${recipeId}/${id}`;
    await r2.put(key, m.bytes);
    await db.admin(
      `insert into recipe_media (id, vault_id, recipe_id, media_type, r2_key, mime_type, segment_index, duration_sec) values ($1, $2, $3, $4, $5, 'x', $6, $7)`,
      [id, h.vaultId, recipeId, m.kind, key, i, m.duration ?? 30],
    );
    ids.push(id);
  }
  await db.asService(`select enqueue_extraction($1, $2, $3)`, [jobId, h.owner.id, recipeId]);
  return { recipeId, jobId, mediaIds: ids, params: { job_id: jobId, recipe_id: recipeId, vault_id: h.vaultId } };
}

function deps(gemini: FakeGemini, r2: FakeR2, extra: Partial<ExtractDeps> = {}): ExtractDeps {
  return { db: pgAdmin(db), media: r2 as unknown as R2Bucket, gemini, model: 'gemini-test', pricing: DEFAULT_PRICING, sleep: async () => {}, ...extra };
}

const job = async (id: string) => (await db.admin<Record<string, any>>('select * from ai_jobs where id = $1', [id]))[0]!;
const reservation = async (jobVault: string) =>
  (await db.admin<Record<string, any>>('select * from ai_quota_reservations where vault_id = $1 order by created_at desc limit 1', [jobVault]))[0]!;

describe('extraction job', () => {
  it('succeeds: one Gemini call over every file, draft committed with server ids and pending provenance, quota settled, files deleted', async () => {
    const r2 = new FakeR2();
    const s = await seedRecipe(
      [
        { kind: 'audio_segment', bytes: fixture('whatsapp-like.ogg') },
        { kind: 'audio_segment', bytes: fixture('whatsapp-like.ogg') },
        { kind: 'scan_ocr_page', bytes: JPEG },
      ],
      r2,
    );
    const gemini = new FakeGemini({ accepts: ['audio/ogg', 'image/jpeg'] });
    const st = steps();
    const out = await runExtractionJob(s.params, st.runner, deps(gemini, r2));

    expect(out.status).toBe('succeeded');
    expect(st.names).toEqual(['load', 'reserve', 'gemini', 'commit', 'record usage', 'settle']);
    expect(gemini.generateCalls).toHaveLength(1);
    expect(gemini.generateCalls[0]!.mimeTypes).toEqual(['audio/ogg', 'audio/ogg', 'image/jpeg']);
    expect(gemini.generateCalls[0]!.prompt).toMatch(/first 2 attached file\(s\) are audio/);
    expect(gemini.files.size).toBe(0); // every upload deleted
    expect(gemini.deleted).toHaveLength(3);

    const [r] = await db.as<Record<string, any>>(h.learner, 'select working_draft_json, draft_version from recipes where id = $1', [s.recipeId]);
    const d = r!.working_draft_json;
    expect(d.allergen_review_status).toBe('pending');
    expect(d.confirmed_allergens).toEqual([]);
    expect(d._provenance_meta).toEqual({ model_id: 'fake', prompt_version: 'extract-v1' });
    const resolutions = JSON.stringify(d).match(/"resolution":"(\w+)"/g) ?? [];
    expect(resolutions.length).toBeGreaterThan(5);
    expect(new Set(resolutions)).toEqual(new Set(['"resolution":"pending"']));
    expect(d.ingredients[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(d.ingredients.every((i: any) => i.provenance.quantity_standard.source === 'inferred')).toBe(true);
    expect(d.steps.flatMap((st: any) => st.sensory_cues).every((c: any) => /^[0-9a-f-]{36}$/.test(c.id))).toBe(true);
    expect(d.clarifying_questions.length).toBeLessThanOrEqual(3);

    expect(await job(s.jobId)).toMatchObject({ status: 'succeeded', token_usage_json: { input: 100, output: 50 } });
    const res = await reservation(h.vaultId);
    expect(res.settled_at).not.toBeNull();
    expect(Number(res.input_tokens)).toBe(100);
  });

  it('falls back to an Ogg remux when Gemini refuses WebM', async () => {
    const r2 = new FakeR2();
    const s = await seedRecipe([{ kind: 'audio_segment', bytes: concat(chromeChunks()) }], r2);
    const gemini = new FakeGemini({ accepts: ['audio/ogg'], rejectAt: 'upload' });
    const out = await runExtractionJob(s.params, steps().runner, deps(gemini, r2));
    expect(out.status).toBe('succeeded');
    expect(gemini.uploads.map((u) => u.mimeType)).toEqual(['audio/webm', 'audio/ogg']);
    expect(gemini.files.size).toBe(0);
  });

  it('settles the tokens burnt by failed attempts (invalid model output every time)', async () => {
    const r2 = new FakeR2();
    const s = await seedRecipe([{ kind: 'audio_segment', bytes: fixture('whatsapp-like.ogg') }], r2);
    const gemini = new FakeGemini({ accepts: ['audio/ogg'], output: '{"not": "a recipe"}' });
    const before = (await db.admin<{ reserved: number }>(`select reserved_cents as reserved from vault_usage where vault_id = $1`, [h.vaultId]))[0]?.reserved ?? 0;
    const out = await runExtractionJob(s.params, steps().runner, deps(gemini, r2));
    expect(out).toMatchObject({ status: 'failed', usage: { input: 300, output: 150 } });
    expect(gemini.generateCalls).toHaveLength(3);
    expect(gemini.files.size).toBe(0);
    const res = await reservation(h.vaultId);
    expect(res).toMatchObject({ actual_cents: 1 });
    expect(Number(res.input_tokens)).toBe(300);
    expect(Number(res.output_tokens)).toBe(150);
    const after = (await db.admin<{ reserved: number }>(`select reserved_cents as reserved from vault_usage where vault_id = $1`, [h.vaultId]))[0]!.reserved;
    expect(after).toBe(before); // reservation released
    expect(await job(s.jobId)).toMatchObject({ status: 'failed' });
    expect((await job(s.jobId)).error_message).toMatch(/validate/);
  });

  it('retries transient errors, marks the job retrying, then fails and still settles', async () => {
    const r2 = new FakeR2();
    const s = await seedRecipe([{ kind: 'audio_segment', bytes: fixture('whatsapp-like.ogg') }], r2);
    const gemini = new FakeGemini({ accepts: ['audio/ogg'], generateError: Object.assign(new Error('overloaded'), { status: 503 }) });
    const out = await runExtractionJob(s.params, steps().runner, deps(gemini, r2));
    expect(out.status).toBe('failed');
    expect(gemini.generateCalls).toHaveLength(3);
    expect((await job(s.jobId)).attempt_count).toBe(2);
    expect((await reservation(h.vaultId)).settled_at).not.toBeNull();
  });

  it('never calls Gemini when the vault is over quota', async () => {
    const hh = await seedHousehold(db);
    const saved = h;
    h = hh;
    try {
      for (let i = 0; i < 30; i++) await db.asService(`select reserve_ai_quota($1, 0, 'extract')`, [hh.vaultId]);
      const r2 = new FakeR2();
      const s = await seedRecipe([{ kind: 'audio_segment', bytes: fixture('whatsapp-like.ogg') }], r2);
      const gemini = new FakeGemini({ accepts: ['audio/ogg'] });
      const out = await runExtractionJob(s.params, steps().runner, deps(gemini, r2));
      expect(out).toMatchObject({ status: 'failed' });
      expect(gemini.uploads).toHaveLength(0);
      expect((await job(s.jobId)).error_message).toMatch(/QUOTA_EXCEEDED/);
    } finally {
      h = saved;
    }
  });

  it('settles even if committing the draft crashes', async () => {
    const r2 = new FakeR2();
    const s = await seedRecipe([{ kind: 'audio_segment', bytes: fixture('whatsapp-like.ogg') }], r2);
    const gemini = new FakeGemini({ accepts: ['audio/ogg'] });
    const st = steps();
    await expect(
      runExtractionJob(s.params, st.runner, deps(gemini, r2, { db: pgAdmin(db, { failRpc: (fn) => fn === 'workflow_commit_extraction' }) })),
    ).rejects.toThrow(/injected/);
    expect(st.names.at(-1)).toBe('settle');
    expect(Number((await reservation(h.vaultId)).input_tokens)).toBe(100);
  });
});

describe('buildDraft', () => {
  const out = {
    ...examplePrediction,
    clarifying_questions: [1, 3, 2, 1, 2].map((p, i) => ({
      priority: p,
      target_path: `steps.${i}.sensory_cues`,
      gap_type: 'missing_sensory_cue' as const,
      question: `Q${i}`,
      suggested_options: ['a', 'b', 'c', 'd', 'e', 'f'],
    })),
  };
  let n = 0;
  const d = buildDraft(out, { audio: ['A0', 'A1'], images: ['I0'] }, () => `id-${++n}`);

  it('keeps the top 3 questions by priority with at most 4 options; overflow becomes additional_gaps', () => {
    expect(d.clarifying_questions.map((q) => q.question)).toEqual(['Q0', 'Q3', 'Q2']);
    expect(d.clarifying_questions.every((q) => q.suggested_options.length === 4)).toBe(true);
    expect(d.additional_gaps).toEqual([...examplePrediction.additional_gaps, 'Q4', 'Q1']);
  });

  it('never infers diets or allergens', () => {
    expect(d.dietary_tags).toEqual([]);
    expect(d.allergen_review_status).toBe('pending');
    expect(d.confirmed_allergens).toEqual([]);
  });

  it('maps media indexes to real media ids', () => {
    const withAudio = d.steps.find((s) => s.audio_media_id);
    if (withAudio) expect(['A0', 'A1']).toContain(withAudio.audio_media_id);
  });

  it('forcePending rewrites any resolution, however deep', () => {
    expect(forcePending({ a: [{ resolution: 'verified', b: { resolution: 'accepted_unknown' } }] })).toEqual({
      a: [{ resolution: 'pending', b: { resolution: 'pending' } }],
    });
  });

  it('the production prompt drops the single-recording rule and explains file order', () => {
    const p = buildProductionPrompt({ audioCount: 0, imageCount: 2, languages: ['gu'], cookName: 'Ba' });
    expect(p).not.toMatch(/audio_media_index is 0 for this single recording/);
    expect(p).toMatch(/There is no audio/);
    expect(p).toMatch(/The 2 attached image/);
  });
});
