/**
 * POST /api/recipes/:id/translate { target_lang }  -> 200 StoredTranslation
 *   Any member, learners included (SPEC §2). Returns the stored translation if one exists
 *   for the current revision (no spend); otherwise reserve -> Gemini -> guard -> store -> settle.
 * POST /api/recipes/:id/romanize { revision_number } -> 200 { stored }
 *   Owner/contributor, right after publish, for non-English originals. Best effort.
 */
import type { ApiContext } from '../api';
import { errorResponse } from '../lib/errors';
import type { GeminiPort } from '../lib/gemini';
import { costCents, type Pricing } from '../lib/pricing';
import { memberRole } from '../lib/supabaseAdmin';
import {
  buildRomanizePrompt,
  buildTranslatePrompt,
  estimateTextTokens,
  guardRomanized,
  guardTranslation,
  RomanizedSchema,
  romanizedJsonSchema,
  translationJsonSchema,
} from '../lib/translate';
import { TranslationPayloadSchema } from '../../../src/schemas/recipe';
import type { RecipeDraft } from '../../../src/schemas/draft';
import { dbErrorResponse } from './invites';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANGS = new Set(['en', 'mr', 'hi', 'te', 'gu']);

export interface AiContext {
  gemini: GeminiPort;
  model: string;
  pricing: Pricing;
}

type Ctx = ApiContext & { ai: AiContext | null };

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function loadRecipe(ctx: Ctx, recipeId: string) {
  const [r] = await ctx.db.select<{ vault_id: string; current_revision: number; original_languages: string[] }>(
    'recipes',
    `select=vault_id,current_revision,original_languages&id=eq.${recipeId}`,
  );
  return r ?? null;
}

async function loadRevision(ctx: Ctx, recipeId: string, rev: number) {
  const [row] = await ctx.db.select<{ snapshot_json: RecipeDraft; original_romanized_json: unknown }>(
    'recipe_revisions',
    `select=snapshot_json,original_romanized_json&recipe_id=eq.${recipeId}&revision_number=eq.${rev}`,
  );
  return row ?? null;
}

/** Reserve, run, settle on every path (SPEC principle 3). */
async function withQuota<T>(ctx: Ctx, vaultId: string, kind: 'translate' | 'romanize', estimate: { input: number; output: number }, run: (u: { input: number; output: number }) => Promise<T>): Promise<T> {
  const ai = ctx.ai!;
  const reservation = await ctx.db.rpc<string>('reserve_ai_quota', { p_vault_id: vaultId, p_estimated_cents: costCents(estimate, ai.pricing), p_kind: kind });
  const usage = { input: 0, output: 0 };
  try {
    return await run(usage);
  } finally {
    await ctx.db
      .rpc('settle_ai_quota', { p_vault_id: vaultId, p_reservation_id: reservation, p_actual_tokens: usage, p_actual_cents: costCents(usage, ai.pricing) })
      .catch((e: unknown) => console.error('settle failed', e));
  }
}

async function generate(ctx: Ctx, prompt: string, schema: unknown, usage: { input: number; output: number }): Promise<unknown> {
  const ai = ctx.ai!;
  const res = await ai.gemini.generateFromFiles({ model: ai.model, files: [], prompt, responseJsonSchema: schema });
  usage.input += res.usage.promptTokens ?? 0;
  usage.output += res.usage.outputTokens ?? 0;
  return JSON.parse(res.text);
}

export async function translateRecipe(recipeId: string, req: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(req);
  const lang = body.target_lang;
  if (!UUID.test(recipeId) || typeof lang !== 'string' || !LANGS.has(lang)) return errorResponse(400, 'VALIDATION_FAILED', 'recipe id and target_lang (en|mr|hi|te|gu) required');
  try {
    const recipe = await loadRecipe(ctx, recipeId);
    if (!recipe || !(await memberRole(ctx.db, recipe.vault_id, ctx.user.id))) return errorResponse(404, 'NOT_FOUND', 'Not found');
    if (recipe.current_revision < 1) return errorResponse(400, 'VALIDATION_FAILED', 'Publish the recipe before translating it');
    const rev = recipe.current_revision;

    const [existing] = await ctx.db.select<{ free_text_payload: unknown }>(
      'recipe_translations',
      `select=free_text_payload&recipe_id=eq.${recipeId}&target_lang=eq.${lang}&source_revision_number=eq.${rev}`,
    );
    if (existing) return Response.json({ target_lang: lang, source_revision_number: rev, payload: existing.free_text_payload });

    if (!ctx.ai) return errorResponse(500, 'CONFIG_MISSING', 'Worker is missing GEMINI_API_KEY / GEMINI_MODEL');
    const snap = await loadRevision(ctx, recipeId, rev);
    if (!snap) return errorResponse(404, 'NOT_FOUND', 'Revision not found');

    const payload = await withQuota(ctx, recipe.vault_id, 'translate', estimateTextTokens(snap.snapshot_json), async (usage) => {
      let lastError = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await generate(ctx, buildTranslatePrompt(snap.snapshot_json, lang), translationJsonSchema, usage).catch((e: unknown) => {
          lastError = e instanceof Error ? e.message : String(e);
          return null;
        });
        const parsed = TranslationPayloadSchema.safeParse(raw);
        if (parsed.success) return guardTranslation(snap.snapshot_json, parsed.data).payload;
        if (raw !== null) lastError = 'Model output did not match the translation schema';
      }
      throw new Error(lastError || 'Translation failed');
    });
    const stored = await ctx.db.rpc('store_recipe_translation', {
      p_recipe_id: recipeId,
      p_target_lang: lang,
      p_source_revision_number: rev,
      p_payload: payload,
      p_model_id: ctx.ai.model,
    });
    return Response.json({ target_lang: lang, source_revision_number: rev, payload: stored });
  } catch (e) {
    if (e instanceof Error && !('err' in e)) {
      console.error('translate failed', e);
      return errorResponse(502, 'UPSTREAM_FAILED', 'Translation failed; try again');
    }
    return dbErrorResponse(e);
  }
}

export async function romanizeRevision(recipeId: string, req: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(req);
  const rev = body.revision_number;
  if (!UUID.test(recipeId) || typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) return errorResponse(400, 'VALIDATION_FAILED', 'recipe id and revision_number required');
  try {
    const recipe = await loadRecipe(ctx, recipeId);
    const role = recipe ? await memberRole(ctx.db, recipe.vault_id, ctx.user.id) : null;
    if (!recipe || !role) return errorResponse(404, 'NOT_FOUND', 'Not found');
    if (role === 'learner') return errorResponse(403, 'FORBIDDEN', 'Only owners and contributors publish');
    const snap = await loadRevision(ctx, recipeId, rev);
    if (!snap) return errorResponse(404, 'NOT_FOUND', 'Revision not found');
    const primary = snap.snapshot_json.original_languages?.[0] ?? recipe.original_languages[0] ?? 'en';
    if (primary === 'en' || snap.original_romanized_json) return Response.json({ stored: false, reason: primary === 'en' ? 'english' : 'already_done' });
    if (!ctx.ai) return errorResponse(500, 'CONFIG_MISSING', 'Worker is missing GEMINI_API_KEY / GEMINI_MODEL');

    const romanized = await withQuota(ctx, recipe.vault_id, 'romanize', estimateTextTokens(snap.snapshot_json), async (usage) => {
      const parsed = RomanizedSchema.safeParse(await generate(ctx, buildRomanizePrompt(snap.snapshot_json), romanizedJsonSchema, usage));
      if (!parsed.success) throw new Error('Model output did not match the romanization schema');
      return guardRomanized(snap.snapshot_json, parsed.data);
    });
    const stored = await ctx.db.rpc<boolean>('store_revision_romanization', { p_recipe_id: recipeId, p_revision_number: rev, p_payload: romanized });
    return Response.json({ stored });
  } catch (e) {
    if (e instanceof Error && !('err' in e)) {
      console.error('romanize failed', e);
      return errorResponse(502, 'UPSTREAM_FAILED', 'Romanization failed');
    }
    return dbErrorResponse(e);
  }
}
