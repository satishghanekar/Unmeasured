/**
 * Translation and romanization of a published revision (SPEC §6, Phase 3 translate.ts).
 *
 * The model returns text keyed by the revision's own ids (ingredients, steps, sensory
 * cues), never by array position. Code then:
 *  - drops unknown ids and fills missing ones from the original, so nothing shifts;
 *  - runs the numeric guard on every field: if a number changed, the original text is
 *    kept for that field and the field is listed in `numeric_mismatches`.
 */
import { z } from 'zod';
import { sameNumbers } from '../../../src/lib/numericGuard';
import type { RecipeDraft } from '../../../src/schemas/draft';
import { TranslationPayloadSchema, type TranslationPayload } from '../../../src/schemas/recipe';

export const TRANSLATE_PROMPT_VERSION = 'translate-v1';
export const ROMANIZE_PROMPT_VERSION = 'romanize-v1';

export const LANGUAGE_LABEL: Record<string, string> = { en: 'English', mr: 'Marathi', hi: 'Hindi', te: 'Telugu', gu: 'Gujarati' };

export const translationJsonSchema = z.toJSONSchema(TranslationPayloadSchema, { target: 'draft-7' });

/** What the model sees: only text and ids. */
export function translationSource(d: RecipeDraft) {
  return {
    title: d.title,
    story_summary: d.story_summary,
    prep_ahead: d.prep_ahead,
    equipment: d.equipment,
    ingredients: d.ingredients.map((i) => ({ id: i.id, name: i.name_display, quantity_original: i.quantity_original, notes: i.notes })),
    steps: d.steps.map((s) => ({ id: s.id, instruction: s.instruction_display, sensory_cues: s.sensory_cues.map((c) => ({ id: c.id, text: c.text })) })),
  };
}

export function buildTranslatePrompt(d: RecipeDraft, targetLang: string): string {
  const lang = LANGUAGE_LABEL[targetLang] ?? targetLang;
  return [
    `Translate this family recipe into ${lang} for a family member who reads ${lang}.`,
    'Rules:',
    '1. Keep every id exactly as given. Return each ingredient, step and sensory cue by its id.',
    '2. Never change, convert, round or drop any number or quantity. Copy numbers exactly, in Western digits if the source uses them.',
    '3. Keep regional ingredient names recognisable: give the common name in the target language, not a botanical one.',
    '4. Keep the cook\'s voice: informal, warm, direct. Do not add steps, tips or safety advice.',
    '5. quantity_original_display is the quantity phrase in the target language (e.g. "2 cups"), or null if the source has none.',
    'Recipe JSON:',
    JSON.stringify(translationSource(d)),
  ].join('\n');
}

export interface GuardResult {
  payload: TranslationPayload & { numeric_mismatches: string[] };
}

/** ID-match and numeric-guard a model translation against its source revision. */
export function guardTranslation(source: RecipeDraft, t: TranslationPayload): GuardResult {
  const flags: string[] = [];
  const keep = (label: string, src: string | null, out: string | null | undefined): string | null => {
    if (out == null || out === '') return src;
    if (!sameNumbers(src, out)) {
      flags.push(label);
      return src;
    }
    return out;
  };
  const ingById = new Map(t.ingredients.map((i) => [i.id, i]));
  const stepById = new Map(t.steps.map((s) => [s.id, s]));
  const payload: GuardResult['payload'] = {
    title: keep('title', source.title, t.title) ?? source.title,
    story_summary: keep('story_summary', source.story_summary, t.story_summary),
    prep_ahead: source.prep_ahead.map((p, i) => keep(`prep_ahead.${i}`, p, t.prep_ahead[i]) ?? p),
    equipment: source.equipment.map((p, i) => keep(`equipment.${i}`, p, t.equipment[i]) ?? p),
    ingredients: source.ingredients.map((ing) => {
      const tr = ingById.get(ing.id);
      if (!tr) flags.push(`ingredients.${ing.id}.missing`);
      return {
        id: ing.id,
        name_translated: keep(`ingredients.${ing.id}.name`, ing.name_display, tr?.name_translated) ?? ing.name_display,
        quantity_original_display: keep(`ingredients.${ing.id}.quantity`, ing.quantity_original, tr?.quantity_original_display),
        notes_translated: keep(`ingredients.${ing.id}.notes`, ing.notes, tr?.notes_translated),
      };
    }),
    steps: source.steps.map((st) => {
      const tr = stepById.get(st.id);
      if (!tr) flags.push(`steps.${st.id}.missing`);
      const cueById = new Map((tr?.sensory_cues_translated ?? []).map((c) => [c.id, c.text]));
      return {
        id: st.id,
        instruction_translated: keep(`steps.${st.id}.instruction`, st.instruction_display, tr?.instruction_translated) ?? st.instruction_display,
        sensory_cues_translated: st.sensory_cues.map((c) => ({ id: c.id, text: keep(`cues.${c.id}`, c.text, cueById.get(c.id)) ?? c.text })),
      };
    }),
    numeric_mismatches: [],
  };
  payload.numeric_mismatches = flags;
  return { payload };
}

// ---------------------------------------------------------------------------
// Romanization (publish time, non-English originals): Latin-script reading aid.
// ---------------------------------------------------------------------------
export const RomanizedSchema = z.object({
  title: z.string(),
  ingredients: z.array(z.object({ id: z.string(), name: z.string(), quantity: z.string().nullable() })),
  steps: z.array(z.object({ id: z.string(), instruction: z.string() })),
});
export type Romanized = z.infer<typeof RomanizedSchema>;
export const romanizedJsonSchema = z.toJSONSchema(RomanizedSchema, { target: 'draft-7' });

export function buildRomanizePrompt(d: RecipeDraft): string {
  return [
    'Romanize (transliterate into Latin script, as a family would type it on WhatsApp) this recipe text. Do not translate.',
    'Keep every id. Copy every number exactly.',
    JSON.stringify({
      title: d.title,
      ingredients: d.ingredients.map((i) => ({ id: i.id, name: i.name_display, quantity: i.quantity_original })),
      steps: d.steps.map((s) => ({ id: s.id, instruction: s.instruction_display })),
    }),
  ].join('\n');
}

export function guardRomanized(source: RecipeDraft, r: Romanized): Romanized & { numeric_mismatches: string[] } {
  const flags: string[] = [];
  const ing = new Map(r.ingredients.map((i) => [i.id, i]));
  const steps = new Map(r.steps.map((s) => [s.id, s]));
  const pick = (label: string, src: string | null, out: string | null | undefined) => {
    if (out == null) return src;
    if (!sameNumbers(src, out)) {
      flags.push(label);
      return src;
    }
    return out;
  };
  return {
    title: pick('title', source.title, r.title) ?? source.title,
    ingredients: source.ingredients.map((i) => ({
      id: i.id,
      name: pick(`ingredients.${i.id}.name`, i.name_display, ing.get(i.id)?.name) ?? i.name_display,
      quantity: pick(`ingredients.${i.id}.quantity`, i.quantity_original, ing.get(i.id)?.quantity),
    })),
    steps: source.steps.map((s) => ({ id: s.id, instruction: pick(`steps.${s.id}`, s.instruction_display, steps.get(s.id)?.instruction) ?? s.instruction_display })),
    numeric_mismatches: flags,
  };
}

/** Rough cost estimate: ~1 token per 3 characters in and out, plus prompt overhead. */
export function estimateTextTokens(d: RecipeDraft): { input: number; output: number } {
  const chars = JSON.stringify(translationSource(d)).length;
  return { input: Math.ceil(chars / 3) + 600, output: Math.ceil(chars / 2) + 200 };
}
