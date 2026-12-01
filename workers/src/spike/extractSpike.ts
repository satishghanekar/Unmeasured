/**
 * Phase 0 spike pipeline: audio bytes -> Gemini Files API -> structured extraction.
 *
 * For each container it tries the MIME candidates in order. If Gemini refuses WebM, the
 * recording is remuxed to Ogg Opus in-process and retried. Every uploaded Gemini file is
 * deleted in a `finally`, whatever happened; the hourly sweeper catches anything a crash
 * leaves behind. Each attempt is recorded so the spike report shows exactly which
 * formats Gemini accepted.
 */
import { detectAudioFormat, geminiMimeCandidates, type DetectedFormat } from '../../../src/media/audioFormat';
import { remuxWebmToOgg } from '../../../src/media/webmToOgg';
import { GeminiExtractionOutputSchema, geminiExtractionJsonSchema, type GeminiExtractionOutput } from '../../../src/schemas/recipe';
import { EXTRACTION_PROMPT, PROMPT_VERSION } from '../lib/extractPrompt';
import { errorMessage, errorStatus, type GeminiPort, type GenerateResult } from '../lib/gemini';

export const GEMINI_FILE_PREFIX = 'unmeasured:';

export type AttemptStage = 'upload' | 'processing' | 'generate' | 'validate';

export interface Attempt {
  mimeType: string;
  remuxed: boolean;
  outcome: 'ok' | 'rejected' | 'invalid_output';
  stage?: AttemptStage;
  message?: string;
  geminiFile?: string;
  geminiFileDeleted: boolean;
  ms: number;
}

export interface SpikeResult {
  detected: DetectedFormat;
  attempts: Attempt[];
  model: string;
  promptVersion: string;
  output?: GeminiExtractionOutput;
  usage?: GenerateResult['usage'];
  modelVersion?: string;
  remux?: { packets: number; durationSec: number; bytes: number };
}

export interface SpikeOptions {
  gemini: GeminiPort;
  model: string;
  /** Label used in the Gemini file displayName, e.g. the R2 key. */
  label: string;
  /** Skip straight to the Ogg remux (lets us test the fallback even if WebM is accepted). */
  forceRemux?: boolean;
  /** How long to wait for a file to leave PROCESSING. */
  processingTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

class StageError extends Error {
  constructor(
    readonly stage: AttemptStage,
    readonly cause: unknown,
  ) {
    super(errorMessage(cause));
  }
}

/**
 * Whether a failure means "Gemini will not accept this format" (try the next format)
 * as opposed to a transient or account problem (stop and surface it).
 */
export function isFormatRejection(err: StageError): boolean {
  if (err.stage === 'validate') return false;
  const status = errorStatus(err.cause);
  if (status === 429 || (status !== undefined && status >= 500)) return false;
  if (err.stage === 'processing') return true; // file went to FAILED state
  if (status === 400 || status === 415) return true;
  return /mime|unsupported|not supported|invalid argument|unable to process|could not process/i.test(err.message);
}

export class SpikeError extends Error {
  constructor(
    message: string,
    readonly result: SpikeResult,
    readonly status = 502,
  ) {
    super(message);
    this.name = 'SpikeError';
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function attemptOnce(bytes: Uint8Array, mimeType: string, remuxed: boolean, opts: SpikeOptions, result: SpikeResult): Promise<boolean> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const started = now();
  const attempt: Attempt = { mimeType, remuxed, outcome: 'rejected', geminiFileDeleted: false, ms: 0 };
  result.attempts.push(attempt);

  let fileName: string | undefined;
  try {
    let file;
    try {
      const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType });
      file = await opts.gemini.upload(blob, mimeType, `${GEMINI_FILE_PREFIX}${opts.label}`);
    } catch (e) {
      throw new StageError('upload', e);
    }
    fileName = file.name;
    attempt.geminiFile = fileName;

    const deadline = now() + (opts.processingTimeoutMs ?? 120_000);
    while (file.state === 'PROCESSING') {
      if (now() > deadline) throw new StageError('processing', Object.assign(new Error('Timed out waiting for file to become ACTIVE'), { status: 504 }));
      await sleep(1000);
      file = await opts.gemini.get(fileName);
    }
    if (file.state === 'FAILED') throw new StageError('processing', new Error(file.error ?? 'Gemini marked the file FAILED'));

    let gen: GenerateResult;
    try {
      gen = await opts.gemini.generateFromFile({
        model: opts.model,
        fileUri: file.uri ?? '',
        mimeType: file.mimeType ?? mimeType,
        prompt: EXTRACTION_PROMPT,
        responseJsonSchema: geminiExtractionJsonSchema,
      });
    } catch (e) {
      throw new StageError('generate', e);
    }
    result.usage = gen.usage;
    result.modelVersion = gen.modelVersion;

    let parsed: unknown;
    try {
      parsed = JSON.parse(gen.text);
    } catch (e) {
      throw new StageError('validate', e);
    }
    const valid = GeminiExtractionOutputSchema.safeParse(parsed);
    if (!valid.success) throw new StageError('validate', new Error(valid.error.message));
    result.output = valid.data;
    attempt.outcome = 'ok';
    return true;
  } catch (e) {
    if (!(e instanceof StageError)) throw e;
    attempt.stage = e.stage;
    attempt.message = e.message.slice(0, 500);
    if (e.stage === 'validate') {
      attempt.outcome = 'invalid_output';
      throw new SpikeError(`Gemini output failed schema validation: ${attempt.message}`, result, 422);
    }
    if (!isFormatRejection(e)) {
      throw new SpikeError(`Gemini ${e.stage} failed: ${attempt.message}`, result, errorStatus(e.cause) ?? 502);
    }
    return false;
  } finally {
    attempt.ms = now() - started;
    if (fileName) {
      try {
        await opts.gemini.delete(fileName);
        attempt.geminiFileDeleted = true;
      } catch {
        // Left for the hourly sweeper; attempt.geminiFileDeleted stays false so the
        // spike report shows it.
      }
    }
  }
}

export async function runExtractionSpike(bytes: Uint8Array, opts: SpikeOptions): Promise<SpikeResult> {
  const detected = detectAudioFormat(bytes);
  const result: SpikeResult = { detected, attempts: [], model: opts.model, promptVersion: PROMPT_VERSION };
  if (detected.container === 'unknown') throw new SpikeError('Unrecognised audio container', result, 415);

  if (!opts.forceRemux) {
    for (const mime of geminiMimeCandidates(detected.container)) {
      if (await attemptOnce(bytes, mime, false, opts, result)) return result;
    }
  }

  if (detected.container === 'webm') {
    const remux = remuxWebmToOgg(bytes);
    result.remux = { packets: remux.packets, durationSec: remux.durationSec, bytes: remux.ogg.length };
    if (await attemptOnce(remux.ogg, 'audio/ogg', true, opts, result)) return result;
  }

  throw new SpikeError(`Gemini rejected every format tried for ${detected.container}`, result, 415);
}
