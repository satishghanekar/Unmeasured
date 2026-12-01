/**
 * GET /api/media/:media_id — signed-in media fetch (SPEC §6.2). The Worker, not R2,
 * enforces vault membership: look up the media row with the service key, check the
 * caller is a member of its vault, then stream from R2. Clients cache the blob in
 * Dexie keyed by media_id, so URLs never need to be signed or to expire.
 */
import type { ApiContext } from '../api';
import { errorResponse } from '../lib/errors';
import { memberRole } from '../lib/supabaseAdmin';
import { dbErrorResponse } from './invites';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getMedia(mediaId: string, req: Request, ctx: ApiContext): Promise<Response> {
  if (!UUID.test(mediaId)) return errorResponse(404, 'NOT_FOUND', 'Not found');
  let row: { vault_id: string; r2_key: string; mime_type: string } | undefined;
  try {
    [row] = await ctx.db.select('recipe_media', `select=vault_id,r2_key,mime_type&id=eq.${mediaId}`);
    // Same 404 for "doesn't exist" and "not yours": don't leak which media ids exist.
    if (!row || !(await memberRole(ctx.db, row.vault_id, ctx.user.id))) return errorResponse(404, 'NOT_FOUND', 'Not found');
  } catch (e) {
    return dbErrorResponse(e);
  }
  const range = req.headers.get('range');
  const obj = await ctx.media.get(row.r2_key, range ? { range: req.headers } : undefined);
  if (!obj) return errorResponse(404, 'NOT_FOUND', 'Not found');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('content-type', row.mime_type);
  headers.set('etag', obj.httpEtag);
  headers.set('cache-control', 'private, max-age=31536000, immutable'); // media ids are immutable
  headers.set('accept-ranges', 'bytes');
  if (range && 'range' in obj && obj.range) {
    const r = obj.range as { offset?: number; length?: number };
    const start = r.offset ?? 0;
    const end = start + (r.length ?? obj.size - start) - 1;
    headers.set('content-range', `bytes ${start}-${end}/${obj.size}`);
    return new Response((obj as R2ObjectBody).body, { status: 206, headers });
  }
  return new Response((obj as R2ObjectBody).body, { headers });
}
