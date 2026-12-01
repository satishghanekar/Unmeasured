/** Real SyncApi: Supabase for rows (RLS-checked), the Worker for files and extraction. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError, apiFetch } from '../lib/api';
import { config } from '../lib/config';
import { PermanentSyncError, type SyncApi } from '../db/outbox';

const DUPLICATE = '23505'; // unique_violation: this id already made it on an earlier attempt
const PERMANENT_HTTP = new Set([400, 401, 403, 404, 409, 413, 415, 422]);

function check(error: { code?: string; message: string } | null) {
  if (!error || error.code === DUPLICATE) return;
  if (error.code === '42501' || error.code?.startsWith('22') || error.code?.startsWith('23')) throw new PermanentSyncError(error.message);
  throw new Error(error.message);
}

export function createSyncApi(sb: SupabaseClient): SyncApi {
  const uid = async () => (await sb.auth.getSession()).data.session?.user.id ?? null;
  return {
    async createRecipe(p) {
      const { error } = await sb.from('recipes').insert({ ...p, recorded_by: await uid() });
      check(error);
    },
    async recordConsent(p) {
      const { error } = await sb.from('consents').insert({ ...p, recorded_by: await uid() });
      check(error);
    },
    async uploadMedia(p, blob) {
      const token = (await sb.auth.getSession()).data.session?.access_token;
      const headers: Record<string, string> = {
        'content-type': blob.type || 'application/octet-stream',
        'x-vault-id': p.vault_id,
        'x-recipe-id': p.recipe_id,
        'x-media-type': p.media_type,
        'x-segment-index': String(p.segment_index),
      };
      if (p.offset_sec != null) headers['x-offset-sec'] = String(p.offset_sec);
      if (p.duration_sec != null) headers['x-duration-sec'] = String(Math.round(p.duration_sec * 10) / 10);
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(`${config.workerApiUrl}/api/media/${p.media_id}`, { method: 'PUT', headers, body: blob });
      if (res.ok) return;
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      const msg = body?.error?.message ?? `Upload failed (${res.status})`;
      if (PERMANENT_HTTP.has(res.status) && res.status !== 401) throw new PermanentSyncError(msg);
      throw new Error(msg); // 401 (token refresh), 408, 429, 5xx: retry later
    },
    async requestExtraction(p) {
      try {
        await apiFetch(`/api/recipes/${p.recipe_id}/extract`, { method: 'POST', body: JSON.stringify({ job_id: p.job_id, capture_mode: p.capture_mode }) });
      } catch (e) {
        if (e instanceof ApiError && PERMANENT_HTTP.has(e.status) && e.status !== 401) throw new PermanentSyncError(e.message);
        throw e;
      }
    },
  };
}
