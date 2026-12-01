/**
 * Extraction prompt for the Phase 0 spike and golden-set gate.
 *
 * Bump PROMPT_VERSION on any wording change: the golden set (golden/) is a mandatory
 * regression gate whenever GEMINI_MODEL or PROMPT_VERSION changes (SPEC §8).
 */
export const PROMPT_VERSION = 'extract-v0-spike';

export const EXTRACTION_PROMPT = `You are transcribing a home cook's spoken recipe for a family archive.
The recording may be in English, Marathi, Hindi, Telugu or Gujarati, and speakers often mix languages.

Return JSON matching the provided schema. Rules:
1. Capture EVERY ingredient the cook mentions, including tempering spices, garnishes, oil/ghee, salt and water.
   Keep name_original exactly as spoken (in its original script). name_display is in original_languages[0].
2. Never invent quantities. If the cook says "a little", "a fistful" or "as needed", put that phrase in
   quantity_original and leave quantity_standard_value null. Only fill quantity_standard_value when a number
   and a unit were actually spoken, and mark its source "inferred".
3. Sensory cues are the heart of this archive. For every step, record each cue the cook uses to judge doneness or
   readiness: what it looks like (visual), smells like (aroma), sounds like (sound), feels like (texture) or
   tastes like (taste). Quote the cook's own words as closely as possible. Do not add cues the cook did not say.
4. Use source "spoken" for anything said aloud and "inferred" for anything you deduced. Never use "ocr" for audio.
5. Durations: only fill duration_sec when a time was spoken; otherwise null.
6. audio_media_index is 0 for this single recording. Fill audio_start_sec/audio_end_sec with the step's
   approximate position in the recording when you can, else null.
7. clarifying_questions: at most 3, highest priority first, targeting missing sensory cues, uncalibrated
   utensils ("one katori", "one vati") or ambiguous heat/timing. target_path uses dotted paths such as
   "steps.2.sensory_cues" or "ingredients.4.quantity_original".
8. Never state or guess whether the dish is free of any allergen.`;

/**
 * Production prompt (Phase 2): the spike prompt plus how the attached files are ordered,
 * so media indexes in the output map back to recipe_media rows. Changing this or
 * PRODUCTION_PROMPT_VERSION requires a golden-set run (golden/README.md).
 */
export const PRODUCTION_PROMPT_VERSION = 'extract-v1';

export function buildProductionPrompt(ctx: { audioCount: number; imageCount: number; languages: string[]; cookName: string | null }): string {
  const parts: string[] = [];
  if (ctx.audioCount > 0) {
    parts.push(
      `The first ${ctx.audioCount} attached file(s) are audio recordings of ONE recipe, in order (audio_media_index 0 to ${ctx.audioCount - 1}). ` +
        'Later recordings continue or correct earlier ones. Timestamps are relative to the start of each recording.',
    );
  }
  if (ctx.imageCount > 0) {
    parts.push(
      `${ctx.audioCount > 0 ? 'The remaining' : 'The'} ${ctx.imageCount} attached image(s) are photographed pages or cooking photos, in order ` +
        `(photo index 0 to ${ctx.imageCount - 1}). Text read from a page uses source "ocr".`,
    );
  }
  if (ctx.audioCount === 0) parts.push('There is no audio: set every audio_media_index, audio_start_sec and audio_end_sec to null.');
  parts.push(
    `source_media_index counts audio files first, then images (0 to ${ctx.audioCount + ctx.imageCount - 1}), or null.`,
  );
  if (ctx.languages.length) parts.push(`The family says the cook speaks: ${ctx.languages.join(', ')}.`);
  if (ctx.cookName) parts.push(`The cook is ${ctx.cookName}.`);
  return `${EXTRACTION_PROMPT.replace(/\n6\. audio_media_index is 0 for this single recording\.[^\n]*\n[^\n]*\n/, '\n6. Fill audio_start_sec/audio_end_sec with the step\'s approximate position within its recording when you can, else null.\n')}

Attached files:
${parts.map((p) => `- ${p}`).join('\n')}`;
}
