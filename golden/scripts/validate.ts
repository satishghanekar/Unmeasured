/**
 * Checks every golden/recipes/<id>/truth.json against the schema and reports how far
 * the set is from the required 10 recipes (2 per language, all three capture sources).
 *   npm run golden:validate
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadTruths } from '../lib/io';
import { GOLDEN_LANGUAGES, RECIPES_PER_LANGUAGE } from '../lib/schema';

const truths = loadTruths();
const problems: string[] = [];
for (const { dir, truth } of truths) {
  if (!truth.consent.obtained) problems.push(`${truth.id}: consent.obtained is false`);
  if (!truth.audio.file) problems.push(`${truth.id}: no audio.file yet`);
  else if (!existsSync(join(dir, truth.audio.file))) problems.push(`${truth.id}: audio file ${truth.audio.file} not found locally (fetch it from R2 ${truth.audio.r2_key ?? '?'})`);
  if (truth.sensory_cues.length === 0) problems.push(`${truth.id}: no sensory cues labelled`);
}

console.log(`Golden set: ${truths.length}/${GOLDEN_LANGUAGES.length * RECIPES_PER_LANGUAGE} recipes labelled`);
for (const lang of GOLDEN_LANGUAGES) {
  const n = truths.filter((t) => t.truth.language === lang).length;
  console.log(`  ${lang}: ${n}/${RECIPES_PER_LANGUAGE}${n >= RECIPES_PER_LANGUAGE ? '' : '  <- needs recordings'}`);
}
const sources = new Set(truths.map((t) => t.truth.audio.source));
for (const s of ['chrome_webm', 'safari_mp4', 'whatsapp_ogg']) if (!sources.has(s as never)) problems.push(`No recipe recorded via ${s} yet`);
const totals = truths.reduce((a, t) => ({ ing: a.ing + t.truth.ingredients.length, cues: a.cues + t.truth.sensory_cues.length }), { ing: 0, cues: 0 });
console.log(`  ${totals.ing} labelled ingredients, ${totals.cues} labelled sensory cues`);
if (problems.length) {
  console.log('\nTo do:');
  for (const p of problems) console.log(`  - ${p}`);
}
