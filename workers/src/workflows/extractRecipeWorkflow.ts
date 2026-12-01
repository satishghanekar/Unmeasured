/** Cloudflare Workflows binding for the extraction job (logic: extractRecipe.ts). */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { createGeminiPort } from '../lib/gemini';
import { pricingFromEnv } from '../lib/pricing';
import { createSupabaseAdmin } from '../lib/supabaseAdmin';
import { runExtractionJob, type ExtractOutcome, type ExtractParams, type StepRunner } from './extractRecipe';

export interface WorkflowEnv {
  MEDIA: R2Bucket;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;
  GEMINI_INPUT_CENTS_PER_MTOK?: string;
  GEMINI_OUTPUT_CENTS_PER_MTOK?: string;
}

export class ExtractRecipeWorkflow extends WorkflowEntrypoint<WorkflowEnv, ExtractParams> {
  async run(event: WorkflowEvent<ExtractParams>, step: WorkflowStep): Promise<ExtractOutcome> {
    const env = this.env;
    const runner: StepRunner = {
      // Durable steps: each result is persisted; a Worker restart resumes after the last one.
      do: (name, fn) => step.do(name, { retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' }, timeout: '15 minutes' }, fn as never) as never,
    };
    return runExtractionJob(event.payload, runner, {
      db: createSupabaseAdmin(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY),
      media: env.MEDIA,
      gemini: createGeminiPort(env.GEMINI_API_KEY),
      model: env.GEMINI_MODEL,
      pricing: pricingFromEnv(env),
      instanceId: event.instanceId,
    });
  }
}
