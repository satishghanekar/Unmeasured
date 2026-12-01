/**
 * Phase 3: /api/recipes/:id/translate and /romanize against the real migrations.
 * DoD: the numeric-preservation guard catches mutated quantities.
 */
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { sampleDraft } from '../../src/demo/sampleDraft';
import { numberTokens, sameNumbers } from '../../src/lib/numericGuard';
import type { TranslationPayload } from '../../src/schemas/recipe';
import { handleApi, type ApiDeps, type ApiEnv } from '../../workers/src/api';
import type { GeminiPort } from '../../workers/src/lib/gemini';
import { guardTranslation, translationSource } from '../../workers/src/lib/translate';
import { ALLERGENS_REVIEWED, seedHousehold, TestDb } from '../db/harness';
import { FakeR2, pgAdmin } from './pgAdmin';

const SUPABASE_URL = 'https://proj.supabase.co';
let db: TestDb;
let h: Awaited<ReturnType<typeof seedHousehold>>;
let key: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

/** Gemini stand-in: answers with whatever `reply` builds from the prompt's recipe JSON. */
function textGemini(reply: (src: ReturnType<typeof translationSource>) => unknown, usage = { promptTokens: 1200, outputTokens: 900 }) {
  const calls: string[] = [];
  const port = {
    calls,
    async generateFromFiles({ prompt }: { prompt: string }) {
      calls.push(prompt);
      const src = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      return { text: JSON.stringify(reply(src)), usage };
    },
  } as unknown as GeminiPort & { calls: string[] };
  return port;
}

let gemini: ReturnType<typeof textGemini> | null = null;
const env = (): ApiEnv => ({ MEDIA: new FakeR2() as unknown as R2Bucket, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 's', APP_ORIGINS: 'https://app.test' });
const deps = (): ApiDeps => ({
  jwks: () => jwks,
  db: () => pgAdmin(db),
  now: () => Date.now(),
  ai: () => (gemini ? { gemini, model: 'gemini-test', pricing: { inputCentsPerMTok: 100, outputCentsPerMTok: 400 } } : null),
});

async function jwt(sub: string) {
  return new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setSubject(sub).setIssuer(`${SUPABASE_URL}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('1h').sign(key);
}
async function post(path: string, sub: string, body: unknown) {
  const res = await handleApi(new Request(`https://w.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${await jwt(sub)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env(), deps());
  return { status: res.status, json: (await res.json()) as any };
}

async function publishedRecipe() {
  const id = crypto.randomUUID();
  await db.as(h.contributor, `insert into recipes (id, vault_id, title, recorded_by, capture_mode, working_draft_json) values ($1, $2, 'Modak', $3, 'voice', $4)`, [
    id,
    h.vaultId,
    h.contributor.id,
    JSON.stringify({ ...sampleDraft(), ...ALLERGENS_REVIEWED }),
  ]);
  const [{ v }] = (await db.admin<{ v: number }>('select draft_version as v from recipes where id = $1', [id])) as [{ v: number }];
  await db.as(h.contributor, 'select publish_recipe($1, $2)', [id, v]);
  return id;
}

/** An honest English translation of the sample, keyed by id. */
const honest = (src: ReturnType<typeof translationSource>): TranslationPayload => ({
  title: 'Steamed modak',
  story_summary: 'Aaji makes these every Ganesh Chaturthi.',
  prep_ahead: ['Grate the coconut the night before'],
  equipment: ['steamer', 'kadhai'],
  ingredients: src.ingredients.map((i) => ({ id: i.id, name_translated: `EN ${i.name}`, quantity_original_display: i.quantity_original, notes_translated: i.notes })),
  steps: [...src.steps].reverse().map((s) => ({ id: s.id, instruction_translated: `EN ${s.instruction}`, sensory_cues_translated: s.sensory_cues.map((c) => ({ id: c.id, text: `EN ${c.text}` })) })),
});

beforeAll(async () => {
  db = await TestDb.create();
  h = await seedHousehold(db);
  const kp = await generateKeyPair('ES256', { extractable: true });
  key = kp.privateKey as CryptoKey;
  jwks = createLocalJWKSet({ keys: [{ ...((await exportJWK(kp.publicKey)) as JWK), kid: 'k1', alg: 'ES256' }] });
});

describe('numeric guard', () => {
  it('reads numbers in every script we support', () => {
    expect(numberTokens('2½ वाट्या')).toEqual(['1/2', '2']);
    expect(numberTokens('२ वाट्या, १.५ चमचा')).toEqual(['1.5', '2']);
    expect(numberTokens('૨ કપ')).toEqual(['2']);
    expect(numberTokens('౩ కప్పులు')).toEqual(['3']);
    expect(sameNumbers('मोदक वळून 12 मिनिटं वाफवा.', 'Steam the modak for 12 minutes.')).toBe(true);
    expect(sameNumbers('मोदक वळून 12 मिनिटं वाफवा.', 'Steam the modak for 15 minutes.')).toBe(false);
    expect(sameNumbers('2 वाट्या', 'two cups')).toBe(false); // spelled-out numbers are a change too
  });

  it('keeps the original text for any field whose numbers changed, and flags it', () => {
    const d = sampleDraft();
    const t = honest(translationSource(d));
    t.ingredients[0]!.quantity_original_display = '3 cups'; // was 2 वाट्या
    t.steps.find((s) => s.id === 'step-3')!.instruction_translated = 'Shape and steam for 15 minutes.'; // was 12
    const { payload } = guardTranslation(d, t);
    expect(payload.ingredients[0]!.quantity_original_display).toBe('2 वाट्या');
    expect(payload.steps[2]!.instruction_translated).toBe('मोदक वळून 12 मिनिटं वाफवा.');
    expect(payload.numeric_mismatches).toEqual(['ingredients.ing-rice.quantity', 'steps.step-3.instruction']);
  });

  it('matches by id, never by position', () => {
    const d = sampleDraft();
    const { payload } = guardTranslation(d, honest(translationSource(d))); // model returned steps reversed
    expect(payload.steps.map((s) => s.id)).toEqual(['step-1', 'step-2', 'step-3']);
    expect(payload.steps[0]!.instruction_translated).toBe(`EN ${d.steps[0]!.instruction_display}`);
    expect(payload.steps[0]!.sensory_cues_translated).toEqual([{ id: 'cue-1', text: `EN ${d.steps[0]!.sensory_cues[0]!.text}` }]);
  });
});

describe('POST /api/recipes/:id/translate', () => {
  it('lets a learner translate, stores it once, and settles the quota', async () => {
    const id = await publishedRecipe();
    gemini = textGemini(honest);
    const r = await post(`/api/recipes/${id}/translate`, h.learner.id, { target_lang: 'en' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ target_lang: 'en', source_revision_number: 1, payload: { title: 'Steamed modak', numeric_mismatches: [] } });
    expect(gemini.calls).toHaveLength(1);

    const again = await post(`/api/recipes/${id}/translate`, h.owner.id, { target_lang: 'en' });
    expect(again.json.payload.title).toBe('Steamed modak');
    expect(gemini.calls).toHaveLength(1); // served from the table, no second spend

    const [res] = await db.admin<{ kind: string; settled: boolean }>(
      `select kind, settled_at is not null as settled from ai_quota_reservations where vault_id = $1 and kind = 'translate'`,
      [h.vaultId],
    );
    expect(res).toEqual({ kind: 'translate', settled: true });
  });

  it('settles even when the model never returns valid output', async () => {
    const id = await publishedRecipe();
    gemini = textGemini(() => ({ nope: true }));
    const before = await db.admin<{ n: number }>(`select count(*)::int as n from ai_quota_reservations where kind = 'translate' and settled_at is null`);
    const r = await post(`/api/recipes/${id}/translate`, h.contributor.id, { target_lang: 'hi' });
    expect(r.status).toBe(502);
    expect(gemini.calls).toHaveLength(2);
    expect(await db.admin(`select count(*)::int as n from ai_quota_reservations where kind = 'translate' and settled_at is null`)).toEqual(before);
    expect(await db.admin('select 1 from recipe_translations where recipe_id = $1', [id])).toEqual([]);
  });

  it('hides recipes from outsiders and refuses drafts', async () => {
    const id = await publishedRecipe();
    gemini = textGemini(honest);
    expect((await post(`/api/recipes/${id}/translate`, h.outsider.id, { target_lang: 'en' })).status).toBe(404);
    const draft = crypto.randomUUID();
    await db.as(h.contributor, `insert into recipes (id, vault_id, title, recorded_by, capture_mode) values ($1, $2, 'x', $3, 'voice')`, [draft, h.vaultId, h.contributor.id]);
    expect((await post(`/api/recipes/${draft}/translate`, h.learner.id, { target_lang: 'en' })).status).toBe(400);
    expect((await post(`/api/recipes/${id}/translate`, h.learner.id, { target_lang: 'fr' })).status).toBe(400);
  });
});

describe('POST /api/recipes/:id/romanize', () => {
  it('stores a guarded romanization once; learners cannot trigger it', async () => {
    const id = await publishedRecipe();
    gemini = textGemini(() => ({
      title: 'Ukadiche modak',
      ingredients: sampleDraft().ingredients.map((i) => ({ id: i.id, name: 'x', quantity: i.id === 'ing-rice' ? '3 vatya' : i.quantity_original })),
      steps: sampleDraft().steps.map((s) => ({ id: s.id, instruction: s.id === 'step-3' ? 'Modak valun 12 minita vafava.' : 'y' })),
    }));
    expect((await post(`/api/recipes/${id}/romanize`, h.learner.id, { revision_number: 1 })).status).toBe(403);
    const r = await post(`/api/recipes/${id}/romanize`, h.contributor.id, { revision_number: 1 });
    expect(r.json).toEqual({ stored: true });
    const [{ j }] = (await db.admin<{ j: any }>('select original_romanized_json as j from recipe_revisions where recipe_id = $1', [id])) as [{ j: any }];
    expect(j.title).toBe('Ukadiche modak');
    expect(j.ingredients[0].quantity).toBe('2 वाट्या'); // 2 -> 3 was caught
    expect(j.numeric_mismatches).toEqual(['ingredients.ing-rice.quantity']);
    expect((await post(`/api/recipes/${id}/romanize`, h.contributor.id, { revision_number: 1 })).json).toMatchObject({ stored: false, reason: 'already_done' });
  });
});
