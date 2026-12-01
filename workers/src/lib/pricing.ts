/**
 * Token -> cents for quota reserve/settle. Prices come from config so they can track
 * Google's price page without a deploy (set GEMINI_*_CENTS_PER_MTOK in wrangler.toml).
 * Defaults are deliberately on the high side so the spend ceiling errs safe.
 */
export interface Pricing {
  inputCentsPerMTok: number;
  outputCentsPerMTok: number;
}

export const DEFAULT_PRICING: Pricing = { inputCentsPerMTok: 100, outputCentsPerMTok: 400 };

export function pricingFromEnv(env: { GEMINI_INPUT_CENTS_PER_MTOK?: string; GEMINI_OUTPUT_CENTS_PER_MTOK?: string }): Pricing {
  const n = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    inputCentsPerMTok: n(env.GEMINI_INPUT_CENTS_PER_MTOK, DEFAULT_PRICING.inputCentsPerMTok),
    outputCentsPerMTok: n(env.GEMINI_OUTPUT_CENTS_PER_MTOK, DEFAULT_PRICING.outputCentsPerMTok),
  };
}

export function costCents(usage: { input: number; output: number }, p: Pricing): number {
  const cents = (usage.input * p.inputCentsPerMTok + usage.output * p.outputCentsPerMTok) / 1_000_000;
  return Math.ceil(cents);
}

/** Gemini bills audio at ~32 tokens/second and an image page at ~260-1300 tokens. */
export function estimateExtractionCents(audioSec: number, imagePages: number, p: Pricing): number {
  const input = Math.ceil(audioSec * 32) + imagePages * 1300 + 2_000; // + prompt
  const output = 8_000;
  return Math.max(1, costCents({ input, output }, p));
}
