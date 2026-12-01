/**
 * Lean Gemini output -> app draft (SPEC §6.1, principle 4):
 *  - assigns server UUIDs to ingredients, steps, sensory cues and questions
 *  - maps the model's media indexes onto real recipe_media ids
 *  - forces resolution 'pending' on every AI field (and re-forces it with a deep walk)
 *  - quantity_standard_value is always source 'inferred'
 *  - keeps the top 3 clarifying questions by priority, max 4 options each; the rest
 *    become additional_gaps
 *  - allergens start pending/empty: never inferred
 */
import type { GeminiExtractionOutput } from '../../../src/schemas/recipe';
import { DRAFT_SCHEMA_VERSION, type Provenance, type RecipeDraft } from '../../../src/schemas/draft';

export const MAX_QUESTIONS = 3;
export const MAX_OPTIONS = 4;

export interface DraftMedia {
  /** recipe_media ids of the audio segments, in the order they were sent to Gemini. */
  audio: string[];
  /** recipe_media ids of photos / scan pages, in the order they were sent. */
  images: string[];
}

const pending = (source: Provenance['source']): Provenance => ({ source, resolution: 'pending' });

/** Deep walk: any `resolution` key anywhere becomes 'pending'. Belt and braces. */
export function forcePending<T>(value: T): T {
  if (Array.isArray(value)) return value.map(forcePending) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === 'resolution' ? 'pending' : forcePending(v);
    return out as T;
  }
  return value;
}

const at = (ids: string[], i: number | null | undefined) => (i == null ? null : (ids[i] ?? null));

export function buildDraft(out: GeminiExtractionOutput, media: DraftMedia, uuid: () => string = () => crypto.randomUUID()): RecipeDraft {
  const questions = [...out.clarifying_questions].sort((a, b) => a.priority - b.priority);
  const kept = questions.slice(0, MAX_QUESTIONS);
  const overflow = questions.slice(MAX_QUESTIONS).map((q) => q.question);

  const draft: RecipeDraft = {
    schema_version: DRAFT_SCHEMA_VERSION,
    title: out.title.trim(),
    original_languages: out.original_languages,
    story_summary: out.story_summary,
    servings_display: out.servings_display,
    prep_ahead: out.prep_ahead,
    equipment: out.equipment,
    dietary_tags: [], // a person adds these; the model does not classify diets or allergens
    ingredients: out.ingredients.map((ing) => ({
      id: uuid(),
      name_original: ing.name_original,
      name_display: ing.name_display,
      quantity_original: ing.quantity_original,
      unit_standard: ing.unit_standard,
      quantity_standard_value: ing.quantity_standard_value,
      notes: ing.notes,
      source_media_id: at([...media.audio, ...media.images], ing.source_media_index),
      provenance: {
        name: pending(ing.name_source),
        quantity_original: pending(ing.quantity_original_source),
        unit: pending(ing.unit_source),
        quantity_standard: pending('inferred'),
      },
    })),
    steps: out.steps.map((st) => ({
      id: uuid(),
      step_number: st.step_number,
      instruction_original: st.instruction_original,
      instruction_display: st.instruction_display,
      duration_sec: st.duration_sec,
      sensory_cues: st.sensory_cues.map((c) => ({ id: uuid(), type: c.type, text: c.text, provenance: pending(c.source) })),
      audio_media_id: at(media.audio, st.audio_media_index),
      audio_start_sec: st.audio_start_sec,
      audio_end_sec: st.audio_end_sec,
      photo_media_ids: st.photo_media_indices.map((i) => media.images[i]).filter((x): x is string => !!x),
      provenance: {
        instruction: pending(st.instruction_source),
        duration: st.duration_sec == null ? null : pending(st.duration_source ?? 'inferred'),
      },
    })),
    clarifying_questions: kept.map((q) => ({
      id: uuid(),
      priority: q.priority,
      target_path: q.target_path,
      gap_type: q.gap_type,
      question: q.question,
      suggested_options: q.suggested_options.slice(0, MAX_OPTIONS),
    })),
    additional_gaps: [...out.additional_gaps, ...overflow],
    allergen_review_status: 'pending',
    confirmed_allergens: [],
  };
  return forcePending(draft);
}
