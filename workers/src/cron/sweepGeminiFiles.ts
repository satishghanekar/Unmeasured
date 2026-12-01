/**
 * Hourly orphan sweeper (SPEC §6.1). Deletes Gemini files this app uploaded that are
 * older than `maxAgeMs`. Only files whose displayName carries our prefix are touched, so
 * a shared API project is safe; still, use a dedicated Gemini project/key per env.
 */
import type { GeminiPort } from '../lib/gemini';
import { GEMINI_FILE_PREFIX } from '../spike/extractSpike';

export interface SweepResult {
  scanned: number;
  deleted: string[];
  failed: { name: string; error: string }[];
  keptYoung: number;
}

export async function sweepGeminiFiles(
  gemini: GeminiPort,
  { now = Date.now(), maxAgeMs = 60 * 60 * 1000, prefix = GEMINI_FILE_PREFIX } = {},
): Promise<SweepResult> {
  const result: SweepResult = { scanned: 0, deleted: [], failed: [], keptYoung: 0 };
  const doomed: string[] = [];
  // Collect first, delete after: deleting while paging can skip entries.
  for await (const f of gemini.list()) {
    result.scanned++;
    if (!f.displayName?.startsWith(prefix)) continue;
    const created = f.createTime ? Date.parse(f.createTime) : NaN;
    // Unknown age is treated as old: an orphan we cannot date is still an orphan.
    if (!Number.isNaN(created) && now - created < maxAgeMs) {
      result.keptYoung++;
      continue;
    }
    doomed.push(f.name);
  }
  for (const name of doomed) {
    try {
      await gemini.delete(name);
      result.deleted.push(name);
    } catch (e) {
      result.failed.push({ name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}
