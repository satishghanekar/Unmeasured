/**
 * Durable extraction Workflow (SPEC §6.1): R2 -> Gemini -> Postgres RPC -> cleanup.
 *
 *   load      job -> processing; list the recipe's media
 *   reserve   reserve_ai_quota BEFORE any Gemini call (QUOTA_EXCEEDED fails the job cleanly)
 *   gemini    upload files, one generate call, validate; files.delete() in finally;
 *             own retry loop so tokens burnt by failed attempts are still counted
 *   commit    buildDraft (server ids, media mapping, resolution 'pending') ->
 *             workflow_commit_extraction (bumps draft_version, job -> succeeded)
 *   settle    settle_ai_quota with actual usage, on success AND failure
 *
 * The logic lives in runExtractionJob() with an injectable step runner, so it is unit
 * tested without the Workflows runtime; extractRecipeWorkflow.ts is the thin binding.
 */
import { detectAudioFormat, geminiMimeCandidates } from '../../../src/media/audioFormat';
import { remuxWebmToOgg } from '../../../src/media/webmToOgg';
import { GeminiExtractionOutputSchema, geminiExtractionJsonSchema, type GeminiExtractionOutput } from '../../../src/schemas/recipe';
import { buildDraft } from '../lib/draft';
import { buildProductionPrompt, PRODUCTION_PROMPT_VERSION } from '../lib/extractPrompt';
import { errorMessage, errorStatus, type GeminiPort } from '../lib/gemini';
import { costCents, estimateExtractionCents, type Pricing } from '../lib/pricing';
import { SupabaseAdminError, type SupabaseAdmin } from '../lib/supabaseAdmin';
import { GEMINI_FILE_PREFIX } from '../spike/extractSpike';

export interface ExtractParams {
  job_id: string;
  recipe_id: string;
  vault_id: string;
}

export interface StepRunner {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

export interface ExtractDeps {
  db: SupabaseAdmin;
  media: Pick<R2Bucket, 'get'>;
  gemini: GeminiPort;
  model: string;
  pricing: Pricing;
  instanceId?: string;
  maxAttempts?: number;
  processingTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  uuid?: () => string;
}

interface MediaRow {
  id: string;
  media_type: 'audio_segment' | 'audio_clarification' | 'photo_cooking' | 'scan_ocr_page';
  r2_key: string;
  mime_type: string;
  segment_index: number | null;
  duration_sec: number | null;
}

interface Usage {
  input: number;
  output: number;
}

export type ExtractOutcome =
  | { status: 'succeeded'; draft_version: number; usage: Usage; cents: number }
  | { status: 'failed'; error: string; usage: Usage; cents: number };

type GeminiStepResult =
  | { ok: true; output: GeminiExtractionOutput; usage: Usage; attempts: number; model_version?: string }
  | { ok: false; error: string; usage: Usage; attempts: number };

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// File preparation with format fallback (Phase 0 findings: WebM may need an Ogg remux,
// Safari audio/mp4 may need to be sent as video/mp4).
// ---------------------------------------------------------------------------
export type Variant = 'primary' | 'fallback';

export function detectImageMime(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  const ascii = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (ascii(4, 4) === 'ftyp' && /^(heic|heix|mif1|msf1|heis|hevc)$/.test(ascii(8, 4))) return 'image/heic';
  return null;
}

export function prepareFile(bytes: Uint8Array, isAudio: boolean, variant: Variant): { bytes: Uint8Array; mimeType: string; hasFallback: boolean } {
  if (!isAudio) {
    const mime = detectImageMime(bytes);
    if (!mime) throw new FatalError('Unrecognised image format');
    return { bytes, mimeType: mime, hasFallback: false };
  }
  const fmt = detectAudioFormat(bytes);
  const candidates = geminiMimeCandidates(fmt.container);
  if (candidates.length === 0) throw new FatalError(`Unrecognised audio container`);
  if (fmt.container === 'webm') {
    if (variant === 'fallback') return { bytes: remuxWebmToOgg(bytes).ogg, mimeType: 'audio/ogg', hasFallback: true };
    return { bytes, mimeType: candidates[0]!, hasFallback: true };
  }
  const mime = variant === 'fallback' && candidates[1] ? candidates[1] : candidates[0]!;
  return { bytes, mimeType: mime, hasFallback: candidates.length > 1 };
}

class FatalError extends Error {}
class StageError extends Error {
  constructor(
    readonly stage: 'upload' | 'processing' | 'generate' | 'validate',
    readonly cause: unknown,
  ) {
    super(errorMessage(cause));
  }
}

export function classify(e: StageError): 'format' | 'transient' | 'fatal' {
  if (e.stage === 'validate') return 'transient'; // the model may do better on a second try
  const status = errorStatus(e.cause);
  if (status === 429 || status === 408 || (status !== undefined && status >= 500)) return 'transient';
  if (e.stage === 'processing') return 'format';
  if (status === 400 || status === 415 || /mime|unsupported|not supported|invalid argument|unable to process/i.test(e.message)) return 'format';
  if (status === undefined) return 'transient'; // network-level failure
  return 'fatal';
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------
export async function runExtractionJob(p: ExtractParams, step: StepRunner, deps: ExtractDeps): Promise<ExtractOutcome> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const maxAttempts = deps.maxAttempts ?? 3;

  const loaded = await step.do('load', async () => {
    await deps.db.rpc('update_ai_job', { p_job_id: p.job_id, p_status: 'processing', p_workflow_instance_id: deps.instanceId ?? null });
    const media = await deps.db.select<MediaRow>(
      'recipe_media',
      `select=id,media_type,r2_key,mime_type,segment_index,duration_sec&recipe_id=eq.${p.recipe_id}&order=segment_index.asc.nullslast,created_at.asc`,
    );
    const [recipe] = await deps.db.select<{ original_languages: string[]; cook_name: string | null }>(
      'recipes',
      `select=original_languages,cook_name&id=eq.${p.recipe_id}`,
    );
    return {
      audio: media.filter((m) => m.media_type === 'audio_segment'),
      images: media.filter((m) => m.media_type === 'scan_ocr_page' || m.media_type === 'photo_cooking'),
      languages: recipe?.original_languages ?? [],
      cookName: recipe?.cook_name ?? null,
    };
  });

  const zero: Usage = { input: 0, output: 0 };
  const fail = async (error: string, usage: Usage, cents: number): Promise<ExtractOutcome> => {
    await step.do('mark failed', () => deps.db.rpc('update_ai_job', { p_job_id: p.job_id, p_status: 'failed', p_error_message: error, p_token_usage: usage }));
    return { status: 'failed', error, usage, cents };
  };

  if (loaded.audio.length + loaded.images.length === 0) return fail('Nothing to write up: no recording or scan was uploaded', zero, 0);

  const reservation = await step.do('reserve', async () => {
    const audioSec = loaded.audio.reduce((s, m) => s + (Number(m.duration_sec) || 600), 0); // unknown length: assume 10 min
    const est = estimateExtractionCents(audioSec, loaded.images.length, deps.pricing);
    try {
      const id = await deps.db.rpc<string>('reserve_ai_quota', { p_vault_id: p.vault_id, p_estimated_cents: est, p_kind: 'extract' });
      return { id, error: null as string | null };
    } catch (e) {
      if (e instanceof SupabaseAdminError && e.err.code === 'PT429') return { id: null, error: e.err.message };
      throw e;
    }
  });
  if (!reservation.id) return fail(reservation.error ?? 'QUOTA_EXCEEDED', zero, 0);

  let gem: GeminiStepResult | null = null;
  try {
    gem = await step.do('gemini', () => callGemini(p, loaded, deps, sleep, now, maxAttempts));
    if (gem.ok) {
      const output = gem.output;
      const draftVersion = await step.do('commit', async () => {
        const draft = buildDraft(output, { audio: loaded.audio.map((m) => m.id), images: loaded.images.map((m) => m.id) }, deps.uuid);
        return deps.db.rpc<number>('workflow_commit_extraction', {
          p_job_id: p.job_id,
          p_recipe_id: p.recipe_id,
          p_draft_json: draft,
          p_model_id: gem && gem.ok ? (gem.model_version ?? deps.model) : deps.model,
          p_prompt_version: PRODUCTION_PROMPT_VERSION,
        });
      });
      const cents = costCents(gem.usage, deps.pricing);
      await step.do('record usage', () => deps.db.rpc('update_ai_job', { p_job_id: p.job_id, p_status: 'succeeded', p_token_usage: gem!.usage }));
      return { status: 'succeeded', draft_version: draftVersion, usage: gem.usage, cents };
    }
    return await fail(gem.error, gem.usage, costCents(gem.usage, deps.pricing));
  } finally {
    // Settle on every path: success, model failure, or a crash in commit (SPEC principle 3).
    const usage = gem?.usage ?? zero;
    await step.do('settle', () =>
      deps.db.rpc('settle_ai_quota', {
        p_vault_id: p.vault_id,
        p_reservation_id: reservation.id,
        p_actual_tokens: usage,
        p_actual_cents: costCents(usage, deps.pricing),
      }),
    );
  }
}

async function callGemini(
  p: ExtractParams,
  loaded: { audio: MediaRow[]; images: MediaRow[]; languages: string[]; cookName: string | null },
  deps: ExtractDeps,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
  maxAttempts: number,
): Promise<GeminiStepResult> {
  const usage: Usage = { input: 0, output: 0 };
  const rows = [...loaded.audio.map((m) => ({ m, audio: true })), ...loaded.images.map((m) => ({ m, audio: false }))];
  const raw: Uint8Array[] = [];
  for (const { m } of rows) {
    const obj = await deps.media.get(m.r2_key);
    if (!obj) return { ok: false, error: `Missing uploaded file ${m.id}`, usage, attempts: 0 };
    raw.push(new Uint8Array(await obj.arrayBuffer()));
  }
  const prompt = buildProductionPrompt({ audioCount: loaded.audio.length, imageCount: loaded.images.length, languages: loaded.languages, cookName: loaded.cookName });

  let variant: Variant = 'primary';
  let attempts = 0;
  let lastError = 'Unknown error';
  while (attempts < maxAttempts) {
    attempts++;
    const uploaded: string[] = [];
    try {
      let prepared;
      try {
        prepared = rows.map((r, i) => prepareFile(raw[i]!, r.audio, variant));
      } catch (e) {
        return { ok: false, error: errorMessage(e), usage, attempts };
      }
      const files: { fileUri: string; mimeType: string }[] = [];
      for (let i = 0; i < prepared.length; i++) {
        const f = prepared[i]!;
        let file;
        try {
          file = await deps.gemini.upload(new Blob([f.bytes as Uint8Array<ArrayBuffer>], { type: f.mimeType }), f.mimeType, `${GEMINI_FILE_PREFIX}job:${p.job_id}:${rows[i]!.m.id}`);
        } catch (e) {
          throw new StageError('upload', e);
        }
        uploaded.push(file.name);
        const deadline = now() + (deps.processingTimeoutMs ?? 120_000);
        while (file.state === 'PROCESSING') {
          if (now() > deadline) throw new StageError('processing', Object.assign(new Error('Timed out waiting for Gemini to process a file'), { status: 504 }));
          await sleep(1000);
          file = await deps.gemini.get(file.name);
        }
        if (file.state === 'FAILED') throw new StageError('processing', new Error(file.error ?? 'Gemini could not process a file'));
        files.push({ fileUri: file.uri ?? '', mimeType: file.mimeType ?? f.mimeType });
      }

      let gen;
      try {
        gen = await deps.gemini.generateFromFiles({ model: deps.model, files, prompt, responseJsonSchema: geminiExtractionJsonSchema });
      } catch (e) {
        throw new StageError('generate', e);
      }
      usage.input += gen.usage.promptTokens ?? 0;
      usage.output += gen.usage.outputTokens ?? 0;
      let parsed: unknown;
      try {
        parsed = JSON.parse(gen.text);
      } catch (e) {
        throw new StageError('validate', e);
      }
      const valid = GeminiExtractionOutputSchema.safeParse(parsed);
      if (!valid.success) throw new StageError('validate', new Error(`Model output did not match the schema: ${valid.error.message.slice(0, 200)}`));
      return { ok: true, output: valid.data, usage, attempts, model_version: gen.modelVersion };
    } catch (e) {
      if (!(e instanceof StageError)) throw e;
      lastError = `${e.stage}: ${e.message}`.slice(0, 500);
      const kind = classify(e);
      if (kind === 'format' && variant === 'primary' && rows.some((r, i) => prepareFile(raw[i]!, r.audio, 'primary').hasFallback)) {
        variant = 'fallback';
        attempts--; // a format switch isn't a retry of the same thing
        continue;
      }
      if (kind !== 'transient' || attempts >= maxAttempts) break;
      await deps.db.rpc('update_ai_job', { p_job_id: p.job_id, p_status: 'retrying', p_attempt_count: attempts });
      await sleep(Math.min(30_000, 2000 * 2 ** (attempts - 1)));
    } finally {
      for (const name of uploaded) {
        try {
          await deps.gemini.delete(name);
        } catch {
          /* the hourly sweeper removes it */
        }
      }
    }
  }
  return { ok: false, error: lastError, usage, attempts };
}

