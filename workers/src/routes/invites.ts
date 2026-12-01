/**
 * POST /api/invites          { vault_id, role, turnstile_token } -> { url, expires_at }
 * POST /api/invites/accept   { token, turnstile_token }          -> { vault_id, role }
 *
 * Both need a valid Supabase JWT AND a passing Turnstile check. The raw invite token
 * exists only in the returned URL; Postgres stores its sha256. The DB functions are
 * service-role only, so this route is the only way in, and Turnstile can't be skipped.
 */
import type { ApiContext } from '../api';
import { errorResponse } from '../lib/errors';
import { SupabaseAdminError } from '../lib/supabaseAdmin';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
export const INVITE_TTL_HOURS = 72;

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Maps SECURITY DEFINER errors (SQLSTATE + "CODE: message") onto the SPEC §7 envelope. */
export function dbErrorResponse(e: unknown): Response {
  if (!(e instanceof SupabaseAdminError)) throw e;
  const { code, message } = e.err;
  const reason = /^([A-Z_]+):/.exec(message)?.[1];
  const human = message.replace(/^[A-Z_]+:\s*/, '');
  switch (code) {
    case '42501':
      return errorResponse(403, 'FORBIDDEN', human);
    case 'PT404':
      return errorResponse(404, 'NOT_FOUND', human);
    case 'PT409':
      return errorResponse(409, 'CONFLICT', human, { reason });
    case 'PT429':
      return errorResponse(429, 'QUOTA_EXCEEDED', human);
    case '22023':
      return errorResponse(400, 'VALIDATION_FAILED', human);
    default:
      console.error('db error', code, message);
      return errorResponse(502, 'UPSTREAM_FAILED', 'Database error');
  }
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function createInvite(req: Request, ctx: ApiContext): Promise<Response> {
  const body = await readJson(req);
  const vaultId = body?.vault_id;
  const role = body?.role;
  if (typeof vaultId !== 'string' || !UUID.test(vaultId)) return errorResponse(400, 'VALIDATION_FAILED', 'vault_id must be a uuid');
  if (role !== 'contributor' && role !== 'learner') return errorResponse(400, 'VALIDATION_FAILED', 'role must be contributor or learner');

  const captcha = await ctx.turnstile(body?.turnstile_token as string | undefined, 'invite_create');
  if (!captcha.success) return errorResponse(403, 'CAPTCHA_FAILED', 'Human check failed, please try again', { errors: captcha.errorCodes });

  const token = randomToken();
  try {
    await ctx.db.rpc('create_vault_invite', {
      p_vault_id: vaultId,
      p_created_by: ctx.user.id, // from the verified JWT, never from the body
      p_role: role,
      p_token_hash: await sha256Hex(token),
      p_ttl_hours: INVITE_TTL_HOURS,
    });
  } catch (e) {
    return dbErrorResponse(e);
  }
  const expires = new Date(ctx.now() + INVITE_TTL_HOURS * 3600_000).toISOString();
  return Response.json({ url: `${ctx.appOrigin}/invite/${token}`, expires_at: expires }, { status: 201 });
}

export async function acceptInvite(req: Request, ctx: ApiContext): Promise<Response> {
  const body = await readJson(req);
  const token = body?.token;
  if (typeof token !== 'string' || !TOKEN.test(token)) return errorResponse(404, 'NOT_FOUND', 'Invite is invalid or expired');

  const captcha = await ctx.turnstile(body?.turnstile_token as string | undefined, 'invite_accept');
  if (!captcha.success) return errorResponse(403, 'CAPTCHA_FAILED', 'Human check failed, please try again', { errors: captcha.errorCodes });

  try {
    const r = await ctx.db.rpc<{ vault_id: string; role: string }>('accept_vault_invite', {
      p_token_hash: await sha256Hex(token),
      p_user_id: ctx.user.id,
    });
    return Response.json({ vault_id: r.vault_id, role: r.role });
  } catch (e) {
    return dbErrorResponse(e);
  }
}
