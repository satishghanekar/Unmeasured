/**
 * Runs every golden recording through the same pipeline the Worker uses
 * (Gemini Files API upload -> extract -> delete), saves predictions, then scores them.
 *
 *   GEMINI_API_KEY=... GEMINI_MODEL=... npm run golden:run [-- --gate] [-- --only mr-01-varan]
 *
 * Predictions land in golden/predictions/<model>__<prompt_version>/ (git-ignored: they
 * contain family recipes). This is the mandatory regression gate whenever GEMINI_MODEL
 * or PROMPT_VERSION changes (SPEC §8).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGeminiPort } from '../../workers/src/lib/gemini';
import { PROMPT_VERSION } from '../../workers/src/lib/extractPrompt';
import { runExtractionSpike, SpikeError } from '../../workers/src/spike/extractSpike';
import { GOLDEN_DIR, loadPredictions, loadTruths } from '../lib/io';
import { GOLDEN_LANGUAGES, RECIPES_PER_LANGUAGE } from '../lib/schema';
import { scoreSet } from '../lib/scoring';
import { formatReport } from './score';

const apiKey = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_MODEL;
if (!apiKey || !model) {
  console.error('Set GEMINI_API_KEY and GEMINI_MODEL (see .env.example).');
  process.exit(2);
}
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;

const gemini = createGeminiPort(apiKey);
const outDir = join(GOLDEN_DIR, 'predictions', `${model}__${PROMPT_VERSION}`.replace(/[^a-zA-Z0-9._-]/g, '_'));
mkdirSync(outDir, { recursive: true });

const truths = loadTruths().filter((t) => !only || t.truth.id === only);
let undeleted = 0;
for (const { dir, truth } of truths) {
  if (!truth.audio.file) {
    console.log(`skip ${truth.id}: no audio yet`);
    continue;
  }
  const bytes = new Uint8Array(readFileSync(join(dir, truth.audio.file)));
  process.stdout.write(`${truth.id} (${truth.audio.source}, ${(bytes.length / 1e6).toFixed(1)} MB)… `);
  try {
    const result = await runExtractionSpike(bytes, { gemini, model, label: `golden/${truth.id}` });
    undeleted += result.attempts.filter((a) => a.geminiFile && !a.geminiFileDeleted).length;
    writeFileSync(join(outDir, `${truth.id}.json`), JSON.stringify({ recipe_id: truth.id, ...result }, null, 2) + '\n');
    const ok = result.attempts.at(-1)!;
    console.log(`ok via ${ok.mimeType}${ok.remuxed ? ' (remuxed)' : ''} in ${(ok.ms / 1000).toFixed(1)} s`);
  } catch (e) {
    if (e instanceof SpikeError) {
      undeleted += e.result.attempts.filter((a) => a.geminiFile && !a.geminiFileDeleted).length;
      console.log(`FAILED: ${e.message}`);
      writeFileSync(join(outDir, `${truth.id}.error.json`), JSON.stringify({ recipe_id: truth.id, error: e.message, ...e.result }, null, 2) + '\n');
    } else throw e;
  }
}

const result = scoreSet(
  truths.map((t) => t.truth),
  loadPredictions(outDir),
  { requireComplete: args.includes('--gate'), expectedPerLanguage: RECIPES_PER_LANGUAGE, languages: GOLDEN_LANGUAGES },
);
console.log('\n' + formatReport(result));
if (undeleted) console.log(`\nWARNING: ${undeleted} Gemini file(s) could not be deleted; the hourly sweeper will remove them.`);
writeFileSync(join(outDir, 'report.json'), JSON.stringify(result, null, 2) + '\n');
process.exit(result.pass ? 0 : 1);
