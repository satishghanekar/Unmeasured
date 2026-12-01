/**
 * PUT /api/media/:media_id — idempotent media upload (SPEC §1 routes/upload.ts).
 *
 * Headers: x-vault-id, x-recipe-id, x-media-type, optional x-segment-index,
 * x-offset-sec, x-duration-sec. Body: the raw file.
 *
 * The media id is generated on the device before the first attempt, and the R2 key is
 * derived from it, so a retry after a lost response overwrites the same object and
 * register_recipe_media returns the existing row: zero duplicates (Phase 2 DoD).
 * The format is sniffed from the bytes; the client's Content-Type is not trusted.
 */
import type { ApiContext } from '../api';
import { detectAudioFormat } from '../../../src/media/audioFormat';
import { errorResponse } from '../lib/errors';
import { memberRole } from '../lib/supabaseAdmin';
import { detectImageMime } from '../workflows/extractRecipe';
import { dbErrorResponse } from './invites';

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIO_TYPES = new Set(['audio_segment', 'audio_clarification']);
const IMAGE_TYPES = new Set(['photo_cooking', 'scan_ocr_page']);
const IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };

function num(h: string | null): number | null {
  if (h == null || h === '') return null;
  const n = Number(h);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

export async function putMedia(mediaId: string, req: Request, ctx: ApiContext): Promise<Response> {
  const vaultId = req.headers.get('x-vault-id') ?? '';
  const recipeId = req.headers.get('x-recipe-id') ?? '';
  const mediaType = req.headers.get('x-media-type') ?? '';
  const segmentIndex = num(req.headers.get('x-segment-index'));
  const offsetSec = num(req.headers.get('x-offset-sec'));
  const durationSec = num(req.headers.get('x-duration-sec'));
  if (![mediaId, vaultId, recipeId].every((x) => UUID.test(x))) return errorResponse(400, 'VALIDATION_FAILED', 'media id, x-vault-id and x-recipe-id must be uuids');
  if (!AUDIO_TYPES.has(mediaType) && !IMAGE_TYPES.has(mediaType)) return errorResponse(400, 'VALIDATION_FAILED', 'unknown x-media-type');
  if ([segmentIndex, offsetSec, durationSec].some((n) => Number.isNaN(n))) return errorResponse(400, 'VALIDATION_FAILED', 'numeric headers must be >= 0');
  if (Number(req.headers.get('content-length') ?? '0') > MAX_UPLOAD_BYTES) return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'File is over 100 MB');

  // Cheap role check before reading 100 MB; the RPC checks again.
  try {
    const role = await memberRole(ctx.db, vaultId, ctx.user.id);
    if (role !== 'owner' && role !== 'contributor') return errorResponse(403, 'FORBIDDEN', 'Only owners and contributors can upload');
  } catch (e) {
    return dbErrorResponse(e);
  }

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length === 0) return errorResponse(400, 'VALIDATION_FAILED', 'Empty body');
  if (bytes.length > MAX_UPLOAD_BYTES) return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'File is over 100 MB');

  let mime: string;
  let ext: string;
  if (AUDIO_TYPES.has(mediaType)) {
    const f = detectAudioFormat(bytes);
    if (f.container === 'unknown') return errorResponse(415, 'UNSUPPORTED_MEDIA', 'Not a WebM, MP4/M4A, Ogg/Opus, WAV or MP3 recording');
    mime = f.mimeType;
    ext = f.ext;
  } else {
    const m = detectImageMime(bytes);
    if (!m) return errorResponse(415, 'UNSUPPORTED_MEDIA', 'Not a JPEG, PNG, WebP or HEIC image');
    mime = m;
    ext = IMAGE_EXT[m]!;
  }

  const key = `vaults/${vaultId}/recipes/${recipeId}/${mediaId}.${ext}`;
  await ctx.media.put(key, bytes, { httpMetadata: { contentType: mime }, customMetadata: { uploaded_by: ctx.user.id } });
  try {
    const r = await ctx.db.rpc<{ id: string; r2_key: string; created: boolean }>('register_recipe_media', {
      p_id: mediaId,
      p_user_id: ctx.user.id,
      p_vault_id: vaultId,
      p_recipe_id: recipeId,
      p_media_type: mediaType,
      p_r2_key: key,
      p_mime_type: mime,
      p_segment_index: segmentIndex,
      p_offset_sec: offsetSec,
      p_duration_sec: durationSec,
    });
    return Response.json({ ...r, mime_type: mime, bytes: bytes.length }, { status: r.created ? 201 : 200 });
  } catch (e) {
    return dbErrorResponse(e);
  }
}
