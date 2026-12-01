/**
 * POST /api/recipes/:recipe_id/extract  { job_id, capture_mode? }  -> 202 { job_id, status }
 *
 * Idempotent on the client-generated job_id: the ai_jobs row and the Workflow instance
 * both use it as their id, so an outbox retry never starts a second extraction.
 */
import type { ApiContext } from '../api';
import { errorResponse } from '../lib/errors';
import { dbErrorResponse } from './invites';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkflowStarter {
  /** Starts instance `id`, or does nothing if it already exists. */
  start(id: string, params: { job_id: string; recipe_id: string; vault_id: string }): Promise<void>;
}

export function workflowStarter(binding: Workflow | undefined): WorkflowStarter {
  return {
    async start(id, params) {
      if (!binding) throw new Error('EXTRACT_WORKFLOW binding is not configured');
      try {
        await binding.create({ id, params });
      } catch (e) {
        // Duplicate instance id => already started by an earlier attempt.
        try {
          await binding.get(id);
          return;
        } catch {
          throw e;
        }
      }
    },
  };
}

export async function startExtraction(recipeId: string, req: Request, ctx: ApiContext & { workflows: WorkflowStarter }): Promise<Response> {
  let body: { job_id?: unknown; capture_mode?: unknown };
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const jobId = body.job_id;
  if (!UUID.test(recipeId) || typeof jobId !== 'string' || !UUID.test(jobId)) return errorResponse(400, 'VALIDATION_FAILED', 'recipe id and job_id must be uuids');
  let job: { job_id: string; vault_id: string; status: string; created: boolean };
  try {
    job = await ctx.db.rpc('enqueue_extraction', {
      p_job_id: jobId,
      p_user_id: ctx.user.id,
      p_recipe_id: recipeId,
      p_capture_mode: typeof body.capture_mode === 'string' ? body.capture_mode : null,
    });
  } catch (e) {
    return dbErrorResponse(e);
  }
  if (job.status === 'queued') {
    try {
      await ctx.workflows.start(jobId, { job_id: jobId, recipe_id: recipeId, vault_id: job.vault_id });
    } catch (e) {
      console.error('workflow start failed', e);
      // The job stays queued; the client's retry (same job_id) starts it.
      return errorResponse(503, 'UPSTREAM_FAILED', 'Could not start the write-up yet; it will retry');
    }
  }
  return Response.json({ job_id: job.job_id, status: job.status }, { status: 202 });
}
