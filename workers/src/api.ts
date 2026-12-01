/**
 * Phase 1 /api router: JWKS-verified Supabase sessions, CORS for the app origin,
 * Turnstile on invites, membership-checked media. Phase 0 /spike/* routes stay in
 * index.ts until that branch closes.
 */
import type { JWTVerifyGetKey } from 'jose';
import { AuthError, bearerToken, remoteJwks, verifySupabaseJwt, type AuthedUser } from './lib/auth';
import { errorResponse } from './lib/errors';
import { createSupabaseAdmin, type SupabaseAdmin } from './lib/supabaseAdmin';
import { verifyTurnstile, type TurnstileResult } from './lib/turnstile';
import { acceptInvite, createInvite } from './routes/invites';
import { getMedia } from './routes/media';
import { startExtraction, workflowStarter, type WorkflowStarter } from './routes/extract';
import { putMedia } from './routes/upload';
import { getSharedMedia } from './routes/shareMedia';
import { romanizeRevision, translateRecipe, type AiContext } from './routes/translate';
import { createGeminiPort } from './lib/gemini';
import { pricingFromEnv } from './lib/pricing';

export interface ApiEnv {
  MEDIA: R2Bucket;
  SUPABASE_URL?: string;
  SUPABASE_JWKS_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Comma-separated origins allowed to call /api (the PWA). First one builds invite links. */
  APP_ORIGINS?: string;
  EXTRACT_WORKFLOW?: Workflow;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_INPUT_CENTS_PER_MTOK?: string;
  GEMINI_OUTPUT_CENTS_PER_MTOK?: string;
}

export interface ApiDeps {
  jwks: (env: ApiEnv) => JWTVerifyGetKey;
  db: (env: ApiEnv) => SupabaseAdmin;
  turnstileFetch?: typeof fetch;
  now: () => number;
  workflows?: (env: ApiEnv) => WorkflowStarter;
  /** Gemini for synchronous text calls (translate, romanize). Null when not configured. */
  ai?: (env: ApiEnv) => AiContext | null;
}

export const defaultApiDeps: ApiDeps = {
  jwks: (env) => remoteJwks(env.SUPABASE_JWKS_URL || `${env.SUPABASE_URL!.replace(/\/$/, '')}/auth/v1/.well-known/jwks.json`),
  db: (env) => createSupabaseAdmin(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!),
  now: () => Date.now(),
};

export interface ApiContext {
  user: AuthedUser;
  db: SupabaseAdmin;
  media: R2Bucket;
  appOrigin: string;
  now: () => number;
  turnstile: (token: string | undefined, action: string) => Promise<TurnstileResult>;
}

function allowedOrigins(env: ApiEnv): string[] {
  return (env.APP_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
}

function withCors(res: Response, origin: string | null, env: ApiEnv): Response {
  if (!origin || !allowedOrigins(env).includes(origin)) return res;
  const r = new Response(res.body, res);
  r.headers.set('access-control-allow-origin', origin);
  r.headers.set('vary', 'origin');
  r.headers.set('access-control-expose-headers', 'content-range, etag');
  return r;
}

export async function handleApi(req: Request, env: ApiEnv, deps: ApiDeps = defaultApiDeps): Promise<Response> {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') {
    if (!origin || !allowedOrigins(env).includes(origin)) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, range, x-vault-id, x-recipe-id, x-media-type, x-segment-index, x-offset-sec, x-duration-sec',
        'access-control-max-age': '86400',
        vary: 'origin',
      },
    });
  }
  return withCors(await route(req, env, deps), origin, env);
}

async function route(req: Request, env: ApiEnv, deps: ApiDeps): Promise<Response> {
  const missing = (['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'APP_ORIGINS'] as const).filter((k) => !env[k]);
  if (missing.length) return errorResponse(500, 'CONFIG_MISSING', `Worker is missing config: ${missing.join(', ')}`);

  // Public share audio: no session; the share token itself is the capability.
  const shared = /^\/api\/share\/([^/]+)\/media\/([^/]+)$/.exec(new URL(req.url).pathname);
  if (req.method === 'GET' && shared) return getSharedMedia(decodeURIComponent(shared[1]!), decodeURIComponent(shared[2]!), deps.db(env), env.MEDIA);

  const token = bearerToken(req);
  if (!token) return errorResponse(401, 'UNAUTHORIZED', 'Sign in first');
  let user: AuthedUser;
  try {
    user = await verifySupabaseJwt(token, deps.jwks(env), env.SUPABASE_URL!);
  } catch (e) {
    if (e instanceof AuthError) return errorResponse(401, 'UNAUTHORIZED', e.message);
    throw e;
  }

  const ctx: ApiContext = {
    user,
    db: deps.db(env),
    media: env.MEDIA,
    appOrigin: allowedOrigins(env)[0]!,
    now: deps.now,
    turnstile: (t, action) =>
      verifyTurnstile(t, env.TURNSTILE_SECRET_KEY, {
        remoteIp: req.headers.get('cf-connecting-ip'),
        expectedAction: action,
        fetchImpl: deps.turnstileFetch,
      }),
  };

  const path = new URL(req.url).pathname;
  if (req.method === 'POST' && path === '/api/invites') return createInvite(req, ctx);
  if (req.method === 'POST' && path === '/api/invites/accept') return acceptInvite(req, ctx);
  const media = /^\/api\/media\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && media) return getMedia(decodeURIComponent(media[1]!), req, ctx);
  if (req.method === 'PUT' && media) return putMedia(decodeURIComponent(media[1]!), req, ctx);
  const extract = /^\/api\/recipes\/([^/]+)\/extract$/.exec(path);
  if (req.method === 'POST' && extract) {
    return startExtraction(decodeURIComponent(extract[1]!), req, { ...ctx, workflows: (deps.workflows ?? ((e) => workflowStarter(e.EXTRACT_WORKFLOW)))(env) });
  }
  const text = /^\/api\/recipes\/([^/]+)\/(translate|romanize)$/.exec(path);
  if (req.method === 'POST' && text) {
    const ai = (deps.ai ?? defaultAi)(env);
    const id = decodeURIComponent(text[1]!);
    return text[2] === 'translate' ? translateRecipe(id, req, { ...ctx, ai }) : romanizeRevision(id, req, { ...ctx, ai });
  }
  return errorResponse(404, 'NOT_FOUND', 'Not found');
}

function defaultAi(env: ApiEnv): AiContext | null {
  if (!env.GEMINI_API_KEY || !env.GEMINI_MODEL) return null;
  return { gemini: createGeminiPort(env.GEMINI_API_KEY), model: env.GEMINI_MODEL, pricing: pricingFromEnv(env) };
}
