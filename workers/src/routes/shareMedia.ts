/**
 * GET /api/share/:token/media/:media_id — anonymous audio for a public share link (Phase 4).
 * Only works while the link is live AND its owner turned on include_audio (default off),
 * and only for audio that belongs to that recipe. A revoked link returns 404, the same
 * as an unknown one.
 */
import type { SupabaseAdmin } from '../lib/supabaseAdmin';
import { errorResponse } from '../lib/errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getSharedMedia(token: string, mediaId: string, db: SupabaseAdmin, media: R2Bucket): Promise<Response> {
  const notFound = () => errorResponse(404, 'NOT_FOUND', 'Not found');
  if (!UUID.test(token) || !UUID.test(mediaId)) return notFound();
  let share: { audio_media_ids?: string[] } | null;
  try {
    share = await db.rpc<{ audio_media_ids?: string[] } | null>('read_public_share', { p_share_token: token });
  } catch {
    return notFound();
  }
  if (!share?.audio_media_ids?.includes(mediaId)) return notFound();
  const [row] = await db.select<{ r2_key: string; mime_type: string }>('recipe_media', `select=r2_key,mime_type&id=eq.${mediaId}`);
  if (!row) return notFound();
  const obj = await media.get(row.r2_key);
  if (!obj) return notFound();
  return new Response((obj as R2ObjectBody).body, {
    headers: { 'content-type': row.mime_type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
  });
}
