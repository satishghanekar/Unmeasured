/**
 * "Download everything" (SPEC §6, Phase 4): an open, documented export built entirely in
 * the browser. One ZIP with `unmeasured-export.json` (every recipe: published revision,
 * working draft, provenance, allergens) and the original audio and scans. Media is
 * stored, not recompressed, and streamed into the ZIP one file at a time.
 */
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import type { VaultRepo } from '../data/repo';
import type { RecipeDetail, VaultSummary } from '../data/types';
import type { UiLang } from '../i18n';

export const EXPORT_FORMAT = 'unmeasured-open-export';
export const EXPORT_VERSION = 1;

const EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
};

export interface ExportProgress {
  phase: 'recipes' | 'media' | 'done';
  done: number;
  total: number;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  recipes: number;
  mediaFiles: number;
  missingMedia: string[];
}

export async function exportVault(repo: VaultRepo, vault: VaultSummary, onProgress: (p: ExportProgress) => void = () => {}): Promise<ExportResult> {
  const parts: Uint8Array[] = [];
  let finished!: () => void;
  let failed!: (e: unknown) => void;
  const end = new Promise<void>((res, rej) => {
    finished = res;
    failed = rej;
  });
  const zip = new Zip((err, chunk, final) => {
    if (err) return failed(err);
    parts.push(chunk);
    if (final) finished();
  });
  const addFile = (name: string, data: Uint8Array, compress: boolean) => {
    const f = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    zip.add(f);
    f.push(data, true);
  };

  const summaries = await repo.listRecipes(vault.id, vault.ui_language as UiLang);
  const members = await repo.listMembers(vault.id).catch(() => []);
  const details: RecipeDetail[] = [];
  for (const [i, s] of summaries.entries()) {
    onProgress({ phase: 'recipes', done: i, total: summaries.length });
    const d = await repo.getRecipe(s.id).catch(() => null);
    if (d) details.push(d);
  }

  const mediaList = details.flatMap((d) => d.media.map((m) => ({ recipe: d.id, m })));
  const missing: string[] = [];
  const recipes = details.map((d) => ({
    id: d.id,
    title: d.title,
    cook_name: d.cook_name,
    original_languages: d.original_languages,
    lifecycle_status: d.lifecycle_status,
    current_revision: d.current_revision,
    published_revision: d.published ? { revision_number: d.published.revision_number, recipe: d.published.snapshot, romanized: d.published.original_romanized } : null,
    working_draft: d.draft,
    media: d.media.map((m) => ({ ...m, file: `media/${d.id}/${m.id}.${EXT[m.mime_type.split(';')[0]!] ?? 'bin'}` })),
  }));
  const manifest = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: new Date().toISOString(),
    vault: { id: vault.id, name: vault.name },
    members: members.map((m) => ({ display_name: m.display_name, role: m.role })),
    notes: 'Each recipe field carries provenance {source, resolution}. Allergens are only what the family confirmed.',
    recipes,
  };
  addFile('unmeasured-export.json', strToU8(JSON.stringify(manifest, null, 2)), true);
  addFile('README.txt', strToU8(readme(vault.name)), true);

  for (const [i, { recipe, m }] of mediaList.entries()) {
    onProgress({ phase: 'media', done: i, total: mediaList.length });
    try {
      const blob = await repo.fetchMedia(m.id);
      addFile(`media/${recipe}/${m.id}.${EXT[m.mime_type.split(';')[0]!] ?? 'bin'}`, new Uint8Array(await blob.arrayBuffer()), false);
    } catch {
      missing.push(m.id);
    }
  }
  zip.end();
  await end;
  onProgress({ phase: 'done', done: mediaList.length, total: mediaList.length });
  const date = new Date().toISOString().slice(0, 10);
  const safe = vault.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'vault';
  return {
    blob: new Blob(parts as Uint8Array<ArrayBuffer>[], { type: 'application/zip' }),
    filename: `unmeasured-${safe}-${date}.zip`,
    recipes: details.length,
    mediaFiles: mediaList.length - missing.length,
    missingMedia: missing,
  };
}

function readme(name: string) {
  return [
    `Unmeasured export: ${name}`,
    '',
    'unmeasured-export.json  Every recipe in the vault, as JSON (format "unmeasured-open-export", version 1).',
    '                        published_revision.recipe is what the family published; working_draft is any',
    '                        unpublished draft. Every field has provenance: where it came from (spoken, ocr,',
    '                        inferred, clarified, manual, calibrated) and whether a person checked it.',
    'media/<recipe>/<id>.*   The original recordings and scanned pages, unchanged.',
    '',
    'This is your family\'s data. You can open the JSON in any text editor.',
  ].join('\n');
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
