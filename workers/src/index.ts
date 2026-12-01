/**
 * Phase 0 spike Worker. Routes (all under /spike, all need `Authorization: Bearer
 * $SPIKE_TOKEN`; media GET also accepts ?token= so an <audio> tag can play it):
 *
 *   POST /spike/upload            raw audio body -> R2. Returns { key, container, ... }
 *   POST /spike/extract           { key, forceRemux? } -> Gemini extraction + attempt log
 *   GET  /spike/media/<key>       streams the R2 object back (playback check)
 *   GET  /spike/gemini-files      lists our files still on Gemini (should be empty)
 *   POST /spike/sweep             runs the orphan sweeper now
 *
 * The recorder test page (workers/public) is served as static assets at /.
 *
 * Phase 1 adds /api/* (api.ts): Supabase JWKS verification, Turnstile on invites,
 * membership-checked media. /spike/* stays until Phase 0 closes.
 */
import { handleApi, type ApiEnv } from './api';
export { ExtractRecipeWorkflow } from './workflows/extractRecipeWorkflow';
import { detectAudioFormat } from '../../src/media/audioFormat';
import { sweepGeminiFiles } from './cron/sweepGeminiFiles';
import { errorResponse } from './lib/errors';
import { createGeminiPort, type GeminiPort } from './lib/gemini';
import { GEMINI_FILE_PREFIX, runExtractionSpike, SpikeError } from './spike/extractSpike';

export interface Env extends ApiEnv {
  MEDIA: R2Bucket;
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;
  SPIKE_TOKEN: string;
}

/** Workers cap request bodies at 100 MB on Free/Pro plans. */
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export interface Deps {
  gemini: (env: Env) => GeminiPort;
  uuid: () => string;
}

const defaultDeps: Deps = {
  gemini: (env) => createGeminiPort(env.GEMINI_API_KEY),
  uuid: () => crypto.randomUUID(),
};

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

function authorized(req: Request, url: URL, env: Env, allowQueryToken: boolean): boolean {
  if (!env.SPIKE_TOKEN) return false;
  const header = req.headers.get('authorization') ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const token = bearer || (allowQueryToken ? url.searchParams.get('token') ?? '' : '');
  return token !== '' && timingSafeEqual(token, env.SPIKE_TOKEN);
}

function requireConfig(env: Env): Response | null {
  const missing = (['GEMINI_API_KEY', 'GEMINI_MODEL'] as const).filter((k) => !env[k]);
  if (missing.length) return errorResponse(500, 'VALIDATION_FAILED', `Worker is missing config: ${missing.join(', ')}`);
  return null;
}

export async function handleRequest(req: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path.startsWith('/api/')) return handleApi(req, env);
  if (!path.startsWith('/spike/')) return errorResponse(404, 'NOT_FOUND', 'Not found');

  const isMediaGet = req.method === 'GET' && path.startsWith('/spike/media/');
  if (!authorized(req, url, env, isMediaGet)) return errorResponse(401, 'UNAUTHORIZED', 'Missing or wrong spike token');

  if (req.method === 'POST' && path === '/spike/upload') {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > MAX_UPLOAD_BYTES) return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Recording exceeds 100 MB');
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length === 0) return errorResponse(400, 'VALIDATION_FAILED', 'Empty body');
    if (bytes.length > MAX_UPLOAD_BYTES) return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Recording exceeds 100 MB');
    const detected = detectAudioFormat(bytes);
    if (detected.container === 'unknown') {
      return errorResponse(415, 'UNSUPPORTED_MEDIA', 'Body is not WebM, MP4, Ogg, WAV or MP3 audio', {
        clientContentType: req.headers.get('content-type'),
      });
    }
    const key = `spike/${deps.uuid()}.${detected.ext}`;
    const clientMime = req.headers.get('content-type') ?? '';
    await env.MEDIA.put(key, bytes, {
      httpMetadata: { contentType: detected.mimeType },
      customMetadata: { container: detected.container, clientMime, source: url.searchParams.get('source') ?? '' },
    });
    return Response.json({ key, container: detected.container, mimeType: detected.mimeType, clientMime, bytes: bytes.length }, { status: 201 });
  }

  if (req.method === 'POST' && path === '/spike/extract') {
    const cfg = requireConfig(env);
    if (cfg) return cfg;
    let body: { key?: unknown; forceRemux?: unknown };
    try {
      body = await req.json();
    } catch {
      return errorResponse(400, 'VALIDATION_FAILED', 'Body must be JSON: { key, forceRemux? }');
    }
    if (typeof body.key !== 'string' || !body.key.startsWith('spike/')) return errorResponse(400, 'VALIDATION_FAILED', 'key must be an R2 key under spike/');
    const obj = await env.MEDIA.get(body.key);
    if (!obj) return errorResponse(404, 'NOT_FOUND', `No R2 object ${body.key}`);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    try {
      const result = await runExtractionSpike(bytes, {
        gemini: deps.gemini(env),
        model: env.GEMINI_MODEL,
        label: body.key,
        forceRemux: body.forceRemux === true,
      });
      return Response.json(result);
    } catch (e) {
      if (e instanceof SpikeError) {
        const code = e.status === 415 ? 'UNSUPPORTED_MEDIA' : e.status === 422 ? 'VALIDATION_FAILED' : 'UPSTREAM_FAILED';
        return errorResponse(e.status, code, e.message, { spike: e.result });
      }
      throw e;
    }
  }

  if (isMediaGet) {
    const key = decodeURIComponent(path.slice('/spike/media/'.length));
    const obj = await env.MEDIA.get(key);
    if (!obj) return errorResponse(404, 'NOT_FOUND', `No R2 object ${key}`);
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    headers.set('cache-control', 'private, no-store');
    return new Response(obj.body, { headers });
  }

  if (req.method === 'GET' && path === '/spike/gemini-files') {
    const cfg = requireConfig(env);
    if (cfg) return cfg;
    const files = [];
    for await (const f of deps.gemini(env).list()) if (f.displayName?.startsWith(GEMINI_FILE_PREFIX)) files.push(f);
    return Response.json({ count: files.length, files });
  }

  if (req.method === 'POST' && path === '/spike/sweep') {
    const cfg = requireConfig(env);
    if (cfg) return cfg;
    return Response.json(await sweepGeminiFiles(deps.gemini(env)));
  }

  return errorResponse(404, 'NOT_FOUND', 'Not found');
}

export default {
  async fetch(req, env): Promise<Response> {
    try {
      return await handleRequest(req, env);
    } catch (e) {
      console.error('unhandled', e);
      return errorResponse(500, 'UPSTREAM_FAILED', 'Internal error');
    }
  },
  async scheduled(_controller, env, ctx): Promise<void> {
    if (!env.GEMINI_API_KEY) return;
    ctx.waitUntil(
      sweepGeminiFiles(createGeminiPort(env.GEMINI_API_KEY)).then((r) =>
        console.log(JSON.stringify({ event: 'gemini_sweep', scanned: r.scanned, deleted: r.deleted.length, failed: r.failed.length })),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
