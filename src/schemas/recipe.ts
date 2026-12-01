// Shared recipe contracts. Copied verbatim from docs/SPEC.md §5; keep the two in sync.
import { z } from 'zod';

// App-side provenance (server ALWAYS forces resolution: 'pending' on AI output)
export const ProvenanceSchema = z.object({
  source: z.enum(['spoken', 'ocr', 'clarified', 'manual', 'inferred', 'calibrated']),
  resolution: z.enum(['pending', 'verified', 'accepted_unknown']),
});

// 1. LEAN GEMINI OUTPUT SCHEMA (No resolution, no UUIDs, no app state)
const ModelSourceEnum = z.enum(['spoken', 'ocr', 'inferred']);

export const GeminiExtractionOutputSchema = z.object({
  title: z.string(),
  original_languages: z.array(z.string()), // Index 0 is primary display language
  story_summary: z.string().nullable(),
  servings_display: z.string().nullable(),
  prep_ahead: z.array(z.string()),
  equipment: z.array(z.string()),
  ingredients: z.array(z.object({
    name_original: z.string(),
    name_display: z.string(), // Always in original_languages[0]
    name_source: ModelSourceEnum,
    quantity_original: z.string().nullable(),
    quantity_original_source: ModelSourceEnum,
    unit_standard: z.string().nullable(),
    unit_source: ModelSourceEnum,
    quantity_standard_value: z.number().nullable(), // Server sets source: 'inferred', resolution: 'pending'
    source_media_index: z.number().int().nonnegative().nullable(),
    notes: z.string().nullable(),
  })),
  steps: z.array(z.object({
    step_number: z.number().int().positive(),
    instruction_original: z.string(),
    instruction_display: z.string(), // Always in original_languages[0]
    instruction_source: ModelSourceEnum,
    duration_sec: z.number().int().positive().nullable(),
    duration_source: ModelSourceEnum.nullable(),
    sensory_cues: z.array(z.object({
      type: z.enum(['visual', 'aroma', 'sound', 'texture', 'taste']),
      text: z.string(),
      source: ModelSourceEnum,
    })),
    audio_media_index: z.number().int().nonnegative().nullable(),
    audio_start_sec: z.number().nonnegative().nullable(),
    audio_end_sec: z.number().nonnegative().nullable(),
    photo_media_indices: z.array(z.number().int().nonnegative()),
  })),
  clarifying_questions: z.array(z.object({
    priority: z.number().int().min(1).max(3),
    target_path: z.string(),
    gap_type: z.enum(['missing_sensory_cue', 'uncalibrated_utensil', 'ambiguous_timing_or_heat']),
    question: z.string(),
    suggested_options: z.array(z.string()), // Server truncates to max 4
  })), // Server truncates to top 3 by priority; overflow moved to additional_gaps
  additional_gaps: z.array(z.string()),
});

// 2. TRANSLATION PAYLOAD (ID-matched cues, numeric-preservation checked in code)
export const TranslationPayloadSchema = z.object({
  title: z.string(),
  story_summary: z.string().nullable(),
  prep_ahead: z.array(z.string()),
  equipment: z.array(z.string()),
  ingredients: z.array(z.object({
    id: z.string(),
    name_translated: z.string(),
    quantity_original_display: z.string().nullable(), // Code verifies numeric tokens match source; flags mismatch
    notes_translated: z.string().nullable(),
  })),
  steps: z.array(z.object({
    id: z.string(),
    instruction_translated: z.string(),
    sensory_cues_translated: z.array(z.object({
      id: z.string(), // Matched by ID, never array position
      text: z.string(),
    })),
  })),
});

export type GeminiExtractionOutput = z.infer<typeof GeminiExtractionOutputSchema>;

/**
 * JSON Schema handed to Gemini as `responseJsonSchema` so the model emits the lean
 * extraction shape directly. Zod still re-validates the response server-side.
 */
export const geminiExtractionJsonSchema = z.toJSONSchema(GeminiExtractionOutputSchema, {
  target: 'draft-7',
});
export type TranslationPayload = z.infer<typeof TranslationPayloadSchema>;
