import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GeminiExtractionOutputSchema, type GeminiExtractionOutput } from '../../src/schemas/recipe';
import { GoldenRecipeSchema, type GoldenRecipe } from './schema';

export const GOLDEN_DIR = new URL('..', import.meta.url).pathname;
export const RECIPES_DIR = join(GOLDEN_DIR, 'recipes');

export interface LoadedTruth {
  dir: string;
  truth: GoldenRecipe;
}

export function loadTruths({ includeExamples = false, recipesDir = RECIPES_DIR } = {}): LoadedTruth[] {
  if (!existsSync(recipesDir)) return [];
  const out: LoadedTruth[] = [];
  for (const id of readdirSync(recipesDir).sort()) {
    const file = join(recipesDir, id, 'truth.json');
    if (!existsSync(file)) continue;
    const parsed = GoldenRecipeSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) throw new Error(`${file}: ${parsed.error.message}`);
    if (parsed.data.id !== id) throw new Error(`${file}: id "${parsed.data.id}" must match its folder name "${id}"`);
    if (parsed.data.example && !includeExamples) continue;
    out.push({ dir: join(recipesDir, id), truth: parsed.data });
  }
  return out;
}

/** A prediction file is either the raw model output or a run record `{ output, ... }`. */
export function loadPredictions(dir: string): Map<string, GeminiExtractionOutput> {
  const map = new Map<string, GeminiExtractionOutput>();
  if (!existsSync(dir)) return map;
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'report.json' && !f.endsWith('.error.json'))) {
    const raw = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const parsed = GeminiExtractionOutputSchema.safeParse(raw.output ?? raw);
    if (!parsed.success) throw new Error(`${f}: not a valid GeminiExtractionOutput: ${parsed.error.message}`);
    map.set(raw.recipe_id ?? f.replace(/\.json$/, ''), parsed.data);
  }
  return map;
}
