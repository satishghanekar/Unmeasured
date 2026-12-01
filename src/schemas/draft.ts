/**
 * The working-draft shape stored in recipes.working_draft_json (and, once published,
 * recipe_revisions.snapshot_json). Built by the server from the lean Gemini output
 * (workers/src/lib/draft.ts). Every AI-produced field carries provenance and always
 * starts `resolution: 'pending'`: the model can never mark its own work verified.
 */
import type { z } from 'zod';
import type { ProvenanceSchema } from './recipe';

export type Provenance = z.infer<typeof ProvenanceSchema>;
export type ProvenanceSource = Provenance['source'];

export const DRAFT_SCHEMA_VERSION = '1';

export interface DraftIngredient {
  id: string;
  name_original: string;
  name_display: string;
  quantity_original: string | null;
  unit_standard: string | null;
  quantity_standard_value: number | null;
  notes: string | null;
  source_media_id: string | null;
  provenance: {
    name: Provenance;
    quantity_original: Provenance;
    unit: Provenance;
    quantity_standard: Provenance;
  };
}

export interface DraftSensoryCue {
  id: string;
  type: 'visual' | 'aroma' | 'sound' | 'texture' | 'taste';
  text: string;
  provenance: Provenance;
}

export interface DraftStep {
  id: string;
  step_number: number;
  instruction_original: string;
  instruction_display: string;
  duration_sec: number | null;
  sensory_cues: DraftSensoryCue[];
  audio_media_id: string | null;
  audio_start_sec: number | null;
  audio_end_sec: number | null;
  photo_media_ids: string[];
  provenance: { instruction: Provenance; duration: Provenance | null };
}

export interface DraftClarifyingQuestion {
  id: string;
  priority: number;
  target_path: string;
  gap_type: 'missing_sensory_cue' | 'uncalibrated_utensil' | 'ambiguous_timing_or_heat';
  question: string;
  suggested_options: string[];
}

export interface RecipeDraft {
  schema_version: string;
  title: string;
  original_languages: string[];
  story_summary: string | null;
  servings_display: string | null;
  prep_ahead: string[];
  equipment: string[];
  dietary_tags: string[];
  ingredients: DraftIngredient[];
  steps: DraftStep[];
  clarifying_questions: DraftClarifyingQuestion[];
  additional_gaps: string[];
  /** Draft-scoped allergen state. Never inferred: always starts pending (SPEC principle 5). */
  allergen_review_status: 'pending' | 'confirmed';
  confirmed_allergens: string[];
}
