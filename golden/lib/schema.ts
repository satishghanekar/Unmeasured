/**
 * Golden-set ground truth format. One `truth.json` per recipe under golden/recipes/<id>/.
 * See golden/README.md for how to label a recording.
 */
import { z } from 'zod';

export const GOLDEN_LANGUAGES = ['en', 'mr', 'hi', 'te', 'gu'] as const;
export const RECIPES_PER_LANGUAGE = 2;

const Aliases = z.array(z.string().min(1)).min(1);

export const GoldenIngredientSchema = z.object({
  /** Stable slug, unique within the recipe. */
  id: z.string().regex(/^[a-z0-9_-]+$/),
  /**
   * Every acceptable way the model might name it: as spoken, native script, English,
   * common transliterations. A prediction matches if its name contains any alias as
   * whole words (after normalisation).
   */
  names: Aliases,
  /** The cook's own words for the quantity, for reference only (not scored yet). */
  quantity_spoken: z.string().nullable().default(null),
});

export const SensoryTypeSchema = z.enum(['visual', 'aroma', 'sound', 'texture', 'taste']);

export const GoldenCueSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/),
  /** Which moment of the recipe this belongs to, for humans reading the report. */
  step_hint: z.string(),
  /** Accepted cue types. List two when the cue is genuinely ambiguous (e.g. visual + texture). */
  types: z.array(SensoryTypeSchema).min(1),
  /**
   * The cue's meaning as concept groups. A predicted cue matches when, for EVERY group,
   * its text contains at least one alias (substring match, so inflected Indic words work).
   * Example: "until the mustard seeds splutter" -> [["mustard","mohari","मोहरी"], ["splutter","crackle","pop","तडतड"]]
   */
  concepts: z.array(Aliases).min(1),
  /** The cook's words, verbatim, for reviewers. */
  quote: z.string(),
});

export const GoldenRecipeSchema = z.object({
  id: z.string().regex(/^(en|mr|hi|te|gu|example)-[a-z0-9-]+$/),
  language: z.enum(GOLDEN_LANGUAGES),
  /** Example recipes ship with the repo to demo the format and are never part of the gate. */
  example: z.boolean().default(false),
  title: z.string(),
  audio: z.object({
    /** File name inside golden/recipes/<id>/ (git-ignored) or null if not recorded yet. */
    file: z.string().nullable(),
    source: z.enum(['chrome_webm', 'safari_mp4', 'whatsapp_ogg', 'other']),
    duration_sec: z.number().positive().nullable(),
    /** Private R2 copy, e.g. golden/<id>/audio.ogg, so the set survives laptops. */
    r2_key: z.string().nullable().default(null),
  }),
  consent: z.object({
    /** The cook agreed to this recording being used to test the AI. */
    obtained: z.boolean(),
    note: z.string().default(''),
  }),
  ingredients: z.array(GoldenIngredientSchema).min(1),
  sensory_cues: z.array(GoldenCueSchema),
  labelled_by: z.string(),
  labelled_at: z.string(),
});

export type GoldenRecipe = z.infer<typeof GoldenRecipeSchema>;
export type GoldenIngredient = z.infer<typeof GoldenIngredientSchema>;
export type GoldenCue = z.infer<typeof GoldenCueSchema>;
