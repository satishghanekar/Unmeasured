/**
 * Golden-set scoring (SPEC §8 Phase 0 Definition of Done):
 *   - ingredient recall      >= 90%  (labelled ingredients the model found)
 *   - sensory-cue fidelity   >= 85%  (labelled cues the model kept, with the right type and meaning)
 *
 * Both are micro-averaged over every labelled item in the set, so a recipe with 20
 * ingredients weighs more than one with 5. Per-recipe and per-language numbers are
 * reported too. Matching is one-to-one: a single predicted item can satisfy only one
 * labelled item.
 */
import type { GeminiExtractionOutput } from '../../src/schemas/recipe';
import type { GoldenCue, GoldenIngredient, GoldenRecipe } from './schema';

export const THRESHOLDS = { ingredientRecall: 0.9, cueFidelity: 0.85 } as const;

/** NFKC, lower-case, punctuation to spaces, collapsed whitespace. Keeps Indic vowel signs. */
export function normalize(s: string): string {
  return s
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True if `alias` appears in `text` as a run of whole words. */
function containsWords(text: string, alias: string): boolean {
  const a = normalize(alias);
  if (!a) return false;
  return ` ${text} `.includes(` ${a} `);
}

function containsSubstring(text: string, alias: string): boolean {
  const a = normalize(alias);
  return a !== '' && text.includes(a);
}

/**
 * Greedy one-to-one assignment, most constrained truth item first. Good enough for
 * recipe-sized lists and deterministic, which matters for a regression gate.
 */
function assign<T>(truth: T[], predicted: number, matches: (t: T, p: number) => boolean): Map<number, number> {
  const candidates = truth.map((t) => {
    const ps: number[] = [];
    for (let p = 0; p < predicted; p++) if (matches(t, p)) ps.push(p);
    return ps;
  });
  const order = truth.map((_, i) => i).sort((a, b) => candidates[a]!.length - candidates[b]!.length || a - b);
  const used = new Set<number>();
  const out = new Map<number, number>();
  for (const ti of order) {
    const p = candidates[ti]!.find((c) => !used.has(c));
    if (p !== undefined) {
      used.add(p);
      out.set(ti, p);
    }
  }
  return out;
}

export interface RecipeScore {
  id: string;
  language: string;
  ingredients: { total: number; matched: number; missed: string[]; extraPredicted: string[] };
  cues: { total: number; matched: number; missed: { id: string; quote: string }[] };
  ingredientRecall: number;
  cueFidelity: number;
}

export function scoreRecipe(truth: GoldenRecipe, prediction: GeminiExtractionOutput): RecipeScore {
  const predIngredients = prediction.ingredients.map((i) => [normalize(i.name_original), normalize(i.name_display)]);
  const ingMatch = assign<GoldenIngredient>(truth.ingredients, predIngredients.length, (t, p) =>
    t.names.some((alias) => predIngredients[p]!.some((name) => containsWords(name, alias))),
  );

  const predCues = prediction.steps.flatMap((s) => s.sensory_cues.map((c) => ({ type: c.type, text: normalize(c.text) })));
  const cueMatch = assign<GoldenCue>(truth.sensory_cues, predCues.length, (t, p) => {
    const c = predCues[p]!;
    return t.types.includes(c.type) && t.concepts.every((group) => group.some((alias) => containsSubstring(c.text, alias)));
  });

  const usedPred = new Set(ingMatch.values());
  const ingredientRecall = truth.ingredients.length ? ingMatch.size / truth.ingredients.length : 1;
  const cueFidelity = truth.sensory_cues.length ? cueMatch.size / truth.sensory_cues.length : 1;
  return {
    id: truth.id,
    language: truth.language,
    ingredients: {
      total: truth.ingredients.length,
      matched: ingMatch.size,
      missed: truth.ingredients.filter((_, i) => !ingMatch.has(i)).map((t) => t.id),
      extraPredicted: prediction.ingredients.filter((_, i) => !usedPred.has(i)).map((i) => i.name_original),
    },
    cues: {
      total: truth.sensory_cues.length,
      matched: cueMatch.size,
      missed: truth.sensory_cues.filter((_, i) => !cueMatch.has(i)).map((c) => ({ id: c.id, quote: c.quote })),
    },
    ingredientRecall,
    cueFidelity,
  };
}

export interface SetScore {
  recipes: RecipeScore[];
  missingPredictions: string[];
  byLanguage: Record<string, { ingredientRecall: number; cueFidelity: number; recipes: number }>;
  ingredientRecall: number;
  cueFidelity: number;
  pass: boolean;
  failures: string[];
}

function ratio(matched: number, total: number): number {
  return total === 0 ? 1 : matched / total;
}

export interface ScoreSetOptions {
  /** Require the full 10-recipe set (2 per language). Off while the set is being built. */
  requireComplete?: boolean;
  expectedPerLanguage?: number;
  languages?: readonly string[];
}

export function scoreSet(
  truths: GoldenRecipe[],
  predictions: Map<string, GeminiExtractionOutput>,
  opts: ScoreSetOptions = {},
): SetScore {
  const scored: RecipeScore[] = [];
  const missingPredictions: string[] = [];
  for (const t of truths) {
    const p = predictions.get(t.id);
    if (p) scored.push(scoreRecipe(t, p));
    else missingPredictions.push(t.id);
  }

  const sum = (rs: RecipeScore[]) => ({
    ingM: rs.reduce((n, r) => n + r.ingredients.matched, 0),
    ingT: rs.reduce((n, r) => n + r.ingredients.total, 0),
    cueM: rs.reduce((n, r) => n + r.cues.matched, 0),
    cueT: rs.reduce((n, r) => n + r.cues.total, 0),
  });

  const byLanguage: SetScore['byLanguage'] = {};
  for (const lang of [...new Set(scored.map((r) => r.language))].sort()) {
    const rs = scored.filter((r) => r.language === lang);
    const s = sum(rs);
    byLanguage[lang] = { ingredientRecall: ratio(s.ingM, s.ingT), cueFidelity: ratio(s.cueM, s.cueT), recipes: rs.length };
  }

  const total = sum(scored);
  const ingredientRecall = ratio(total.ingM, total.ingT);
  const cueFidelity = ratio(total.cueM, total.cueT);

  const failures: string[] = [];
  if (scored.length === 0) failures.push('No recipes were scored');
  if (missingPredictions.length) failures.push(`Missing predictions for: ${missingPredictions.join(', ')}`);
  if (ingredientRecall < THRESHOLDS.ingredientRecall) {
    failures.push(`Ingredient recall ${(ingredientRecall * 100).toFixed(1)}% < ${THRESHOLDS.ingredientRecall * 100}%`);
  }
  if (cueFidelity < THRESHOLDS.cueFidelity) {
    failures.push(`Sensory-cue fidelity ${(cueFidelity * 100).toFixed(1)}% < ${THRESHOLDS.cueFidelity * 100}%`);
  }
  if (opts.requireComplete) {
    const per = opts.expectedPerLanguage ?? 2;
    for (const lang of opts.languages ?? []) {
      const n = truths.filter((t) => t.language === lang).length;
      if (n < per) failures.push(`Golden set has ${n}/${per} ${lang} recipes`);
    }
  }

  return { recipes: scored, missingPredictions, byLanguage, ingredientRecall, cueFidelity, pass: failures.length === 0, failures };
}
