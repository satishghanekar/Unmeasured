/**
 * Scores predictions against the golden set and exits non-zero if the gate fails.
 *   npm run golden:score -- <predictions-dir> [--gate] [--examples]
 *     --gate      also require the complete 10-recipe set (use for model/prompt changes)
 *     --examples  score the shipped format example instead of the real set
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPredictions, loadTruths } from '../lib/io';
import { GOLDEN_LANGUAGES, RECIPES_PER_LANGUAGE } from '../lib/schema';
import { scoreSet, THRESHOLDS, type SetScore } from '../lib/scoring';

export function formatReport(s: SetScore): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`.padStart(6);
  const lines = [
    'recipe                         ingredients        cues',
    ...s.recipes.map((r) => `${r.id.padEnd(30)} ${pct(r.ingredientRecall)} (${r.ingredients.matched}/${r.ingredients.total})   ${pct(r.cueFidelity)} (${r.cues.matched}/${r.cues.total})`),
    '',
    ...Object.entries(s.byLanguage).map(([l, v]) => `${('language ' + l).padEnd(30)} ${pct(v.ingredientRecall)}            ${pct(v.cueFidelity)}`),
    `${'OVERALL'.padEnd(30)} ${pct(s.ingredientRecall)} (gate ${THRESHOLDS.ingredientRecall * 100}%)  ${pct(s.cueFidelity)} (gate ${THRESHOLDS.cueFidelity * 100}%)`,
  ];
  for (const r of s.recipes) {
    if (r.ingredients.missed.length) lines.push(`  ${r.id} missed ingredients: ${r.ingredients.missed.join(', ')}`);
    for (const c of r.cues.missed) lines.push(`  ${r.id} missed cue ${c.id}: "${c.quote}"`);
    if (r.ingredients.extraPredicted.length) lines.push(`  ${r.id} unlabelled predicted ingredients (check for hallucination): ${r.ingredients.extraPredicted.join(', ')}`);
  }
  lines.push('', s.pass ? 'GATE: PASS' : `GATE: FAIL\n  - ${s.failures.join('\n  - ')}`);
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) {
    console.error('usage: npm run golden:score -- <predictions-dir> [--gate] [--examples]');
    process.exit(2);
  }
  const examples = args.includes('--examples');
  const truths = loadTruths({ includeExamples: examples })
    .map((t) => t.truth)
    .filter((t) => (examples ? t.example : !t.example));
  const result = scoreSet(truths, loadPredictions(dir), {
    requireComplete: args.includes('--gate'),
    expectedPerLanguage: RECIPES_PER_LANGUAGE,
    languages: GOLDEN_LANGUAGES,
  });
  console.log(formatReport(result));
  writeFileSync(join(dir, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  process.exit(result.pass ? 0 : 1);
}
