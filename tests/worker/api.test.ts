/**
 * /api/* end to end: real JWT signatures (local JWKS), real migrations (PGlite behind a
 * PostgREST-shaped adapter), a faked Turnstile siteverify.
 */
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { handleApi, type ApiDeps, type ApiEnv } from '../../workers/src/api';
import { sha256Hex } from '../../workers/src/routes/invites';
import { fixture } from '../helpers';
import { seedHousehold, TestDb } from '../db/harness';
import { FakeR2, pgAdmin } from './pgAdmin';

const SUPABASE_URL = 'https://proj.supabase.co';
const APP = 'https://app.unmeasured.test';
let db: TestDb;
let h: Awaited<ReturnType<typeof seedHousehold>>;
let privateKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;
let otherKey: CryptoKey;

let turnstileCalls: { response: string; secret: string }[] = [];
const turnstileFetch = (async (_url: string, init: RequestInit) => {
  const form = init.body as FormData;
  const response = String(form.get('response'));
  turnstileCalls.push({ response, secret: String(form.get('secret')) });
  return Response.json(response === 'good' ? { success: true } : { success: false, 'error-codes': ['invalid-input-response'] });
}) as unknown as typeof fetch;

const r2 = new FakeR2();
const env = (): ApiEnv => ({
  MEDIA: r2 as unknown as R2Bucket,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  TURNSTILE_SECRET_KEY: 'ts-secret',
  APP_ORIGINS: `${APP}, http://localhost:5173`,
});
const workflowStarts: string[] = [];
const deps = (): ApiDeps => ({
  jwks: () => jwks,
  db: () => pgAdmin(db),
  turnstileFetch,
  now: () => Date.now(),
  workflows: () => ({
    // Same contract as the real binding: a second start with the same id is a no-op.
    async start(id) {
      if (!workflowStarts.includes(id)) workflowStarts.push(id);
    },
  }),
});

async function jwt(sub: string, opts: { key?: CryptoKey; exp?: string; iss?: string; aud?: string; role?: string } = {}) {
  return new SignJWT({ role: opts.role ?? 'authenticated', email: `${sub.slice(-4)}@x.test` })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(opts.iss ?? `${SUPABASE_URL}/auth/v1`)
    .setAudience(opts.aud ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(opts.key ?? privateKey);
}

async function call(method: string, path: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const req = new Request(`https://worker.test${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handleApi(req, env(), deps());
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

beforeAll(async () => {
  db = await TestDb.create();
  h = await seedHousehold(db);
  const kp = await generateKeyPair('ES256', { extractable: true });
  privateKey = kp.privateKey as CryptoKey;
  const pub = (await exportJWK(kp.publicKey)) as JWK;
  jwks = createLocalJWKSet({ keys: [{ ...pub, kid: 'k1', alg: 'ES256' }] });
  otherKey = (await generateKeyPair('ES256')).privateKey as CryptoKey;
});

describe('JWKS session verification', () => {
  it('rejects missing, forged, expired, wrong-issuer and non-user tokens', async () => {
    expect((await call('POST', '/api/invites', null, {})).status).toBe(401);
    for (const tok of [
      await jwt(h.owner.id, { key: otherKey }),
      await jwt(h.owner.id, { exp: '-5m' }),
      await jwt(h.owner.id, { iss: 'https://evil.supabase.co/auth/v1' }),
      await jwt(h.owner.id, { aud: 'something-else' }),
      await jwt(h.owner.id, { role: 'anon' }),
      'not.a.jwt',
    ]) {
      const r = await call('POST', '/api/invites', tok, {});
      expect(r.status).toBe(401);
      expect(r.json.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('fails closed when the Worker is not configured', async () => {
    const req = new Request('https://worker.test/api/invites', { method: 'POST' });
    const res = await handleApi(req, { MEDIA: r2 as unknown as R2Bucket }, deps());
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('CONFIG_MISSING');
  });
});

describe('invites with Turnstile', () => {
  it('owner + passing Turnstile -> link; raw token is never stored, only its hash', async () => {
    turnstileCalls = [];
    const r = await call('POST', '/api/invites', await jwt(h.owner.id), { vault_id: h.vaultId, role: 'learner', turnstile_token: 'good' });
    expect(r.status).toBe(201);
    expect(r.json.url).toMatch(new RegExp(`^${APP}/invite/[A-Za-z0-9_-]{43}$`));
    expect(turnstileCalls).toEqual([{ response: 'good', secret: 'ts-secret' }]);
    const raw = r.json.url.split('/').pop();
    const rows = await db.admin<{ token_hash: string }>('select token_hash from vault_invites where token_hash = $1', [await sha256Hex(raw)]);
    expect(rows).toHaveLength(1);
    expect(await db.admin('select 1 from vault_invites where token_hash = $1', [raw])).toHaveLength(0);
  });

  it('a failed Turnstile check blocks the invite before touching the database', async () => {
    const before = (await db.admin<{ n: number }>('select count(*)::int as n from vault_invites'))[0]!.n;
    const r = await call('POST', '/api/invites', await jwt(h.owner.id), { vault_id: h.vaultId, role: 'learner', turnstile_token: 'bot' });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('CAPTCHA_FAILED');
    const r2 = await call('POST', '/api/invites', await jwt(h.owner.id), { vault_id: h.vaultId, role: 'learner' });
    expect(r2.json.error.code).toBe('CAPTCHA_FAILED');
    expect((await db.admin<{ n: number }>('select count(*)::int as n from vault_invites'))[0]!.n).toBe(before);
  });

  it.each(['contributor', 'learner'] as const)('%s cannot create invites even with a valid captcha', async (role) => {
    const r = await call('POST', '/api/invites', await jwt(h[role].id), { vault_id: h.vaultId, role: 'learner', turnstile_token: 'good' });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('FORBIDDEN');
  });

  it('cannot invite someone as owner', async () => {
    const r = await call('POST', '/api/invites', await jwt(h.owner.id), { vault_id: h.vaultId, role: 'owner', turnstile_token: 'good' });
    expect(r.status).toBe(400);
  });

  it('accepting: needs Turnstile, joins once with the invited role, then the link is dead', async () => {
    const created = await call('POST', '/api/invites', await jwt(h.owner.id), { vault_id: h.vaultId, role: 'contributor', turnstile_token: 'good' });
    const token = created.json.url.split('/').pop();
    const newbie = await db.createUser('newbie');
    expect((await call('POST', '/api/invites/accept', await jwt(newbie.id), { token, turnstile_token: 'bot' })).status).toBe(403);
    const ok = await call('POST', '/api/invites/accept', await jwt(newbie.id), { token, turnstile_token: 'good' });
    expect(ok).toMatchObject({ status: 200, json: { vault_id: h.vaultId, role: 'contributor' } });
    const thief = await db.createUser('thief');
    const again = await call('POST', '/api/invites/accept', await jwt(thief.id), { token, turnstile_token: 'good' });
    expect(again.status).toBe(404);
  });

  it('seat limit comes back as 409 CONFLICT with a reason', async () => {
    const hh = await seedHousehold(db);
    const tok = await jwt(hh.owner.id);
    for (let i = 0; i < 3; i++) expect((await call('POST', '/api/invites', tok, { vault_id: hh.vaultId, role: 'learner', turnstile_token: 'good' })).status).toBe(201);
    const full = await call('POST', '/api/invites', tok, { vault_id: hh.vaultId, role: 'learner', turnstile_token: 'good' });
    expect(full.status).toBe(409);
    expect(full.json.error.details.reason).toBe('SEATS_FULL');
  });
});

describe('GET /api/media/:id (Worker-enforced membership)', () => {
  it('streams to members of any role and 404s for everyone else', async () => {
    const mediaId = crypto.randomUUID();
    const key = `vaults/${h.vaultId}/media/${mediaId}.ogg`;
    await r2.put(key, new Uint8Array([79, 103, 103, 83]));
    await db.admin(`insert into recipe_media (id, vault_id, media_type, r2_key, mime_type) values ($1, $2, 'audio_segment', $3, 'audio/ogg')`, [mediaId, h.vaultId, key]);
    for (const u of [h.owner, h.contributor, h.learner]) {
      const r = await call('GET', `/api/media/${mediaId}`, await jwt(u.id));
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('audio/ogg');
      expect(r.json).toBe('OggS');
    }
    expect((await call('GET', `/api/media/${mediaId}`, await jwt(h.outsider.id))).status).toBe(404);
    expect((await call('GET', `/api/media/${crypto.randomUUID()}`, await jwt(h.owner.id))).status).toBe(404);
    expect((await call('GET', `/api/media/../../etc`, await jwt(h.owner.id))).status).toBe(404);
  });
});

describe('CORS', () => {
  it('allows only configured app origins', async () => {
    const pre = await handleApi(new Request('https://worker.test/api/invites', { method: 'OPTIONS', headers: { origin: APP } }), env(), deps());
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(APP);
    const bad = await handleApi(new Request('https://worker.test/api/invites', { method: 'OPTIONS', headers: { origin: 'https://evil.test' } }), env(), deps());
    expect(bad.status).toBe(403);
    const r = await call('POST', '/api/invites', null, {}, { origin: 'https://evil.test' });
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('PUT /api/media/:id (idempotent upload)', () => {
  async function newRecipe() {
    const id = crypto.randomUUID();
    await db.as(h.contributor, `insert into recipes (id, vault_id, recorded_by, capture_mode) values ($1, $2, $3, 'voice')`, [id, h.vaultId, h.contributor.id]);
    return id;
  }
  async function put(token: string, mediaId: string, recipeId: string, body: Uint8Array, mediaType = 'audio_segment', extra: Record<string, string> = {}) {
    const req = new Request(`https://worker.test/api/media/${mediaId}`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/octet-stream',
        'x-vault-id': h.vaultId,
        'x-recipe-id': recipeId,
        'x-media-type': mediaType,
        ...extra,
      },
      body: body as Uint8Array<ArrayBuffer>,
    });
    const res = await handleApi(req, env(), deps());
    return { status: res.status, json: (await res.json()) as any };
  }

  it('a retried upload (lost response) creates exactly one row and one R2 object', async () => {
    const recipeId = await newRecipe();
    const mediaId = crypto.randomUUID();
    const ogg = fixture('whatsapp-like.ogg');
    const tok = await jwt(h.contributor.id);
    const first = await put(tok, mediaId, recipeId, ogg, 'audio_segment', { 'x-segment-index': '0', 'x-duration-sec': '12.5' });
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ id: mediaId, created: true, mime_type: 'audio/ogg' });
    const again = await put(tok, mediaId, recipeId, ogg, 'audio_segment', { 'x-segment-index': '0', 'x-duration-sec': '12.5' });
    expect(again.status).toBe(200);
    expect(again.json.created).toBe(false);
    expect(await db.admin('select id from recipe_media where id = $1', [mediaId])).toHaveLength(1);
    expect(new Set(r2.puts.filter((k) => k.includes(mediaId))).size).toBe(1);
    expect(first.json.r2_key).toBe(`vaults/${h.vaultId}/recipes/${recipeId}/${mediaId}.ogg`);
  });

  it('trusts bytes over Content-Type and accepts scan pages', async () => {
    const recipeId = await newRecipe();
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
    const ok = await put(await jwt(h.owner.id), crypto.randomUUID(), recipeId, jpeg, 'scan_ocr_page');
    expect(ok.json.mime_type).toBe('image/jpeg');
    const bad = await put(await jwt(h.owner.id), crypto.randomUUID(), recipeId, new TextEncoder().encode('<html>'), 'audio_segment');
    expect(bad.status).toBe(415);
  });

  it('learners and outsiders cannot upload; recipe must be in the vault', async () => {
    const recipeId = await newRecipe();
    const ogg = fixture('whatsapp-like.ogg');
    expect((await put(await jwt(h.learner.id), crypto.randomUUID(), recipeId, ogg)).status).toBe(403);
    expect((await put(await jwt(h.outsider.id), crypto.randomUUID(), recipeId, ogg)).status).toBe(403);
    expect((await put(await jwt(h.owner.id), crypto.randomUUID(), crypto.randomUUID(), ogg)).status).toBe(404);
  });
});

describe('POST /api/recipes/:id/extract (idempotent start)', () => {
  async function recipeWithAudio() {
    const id = crypto.randomUUID();
    await db.as(h.owner, `insert into recipes (id, vault_id, recorded_by, capture_mode) values ($1, $2, $3, 'voice')`, [id, h.vaultId, h.owner.id]);
    await db.admin(`insert into recipe_media (id, vault_id, recipe_id, media_type, r2_key, mime_type) values (gen_random_uuid(), $1, $2, 'audio_segment', $3, 'audio/ogg')`, [
      h.vaultId,
      id,
      `k/${id}`,
    ]);
    return id;
  }
  const start = async (user: { id: string }, recipeId: string, jobId: string) => call('POST', `/api/recipes/${recipeId}/extract`, await jwt(user.id), { job_id: jobId });

  it('the same job id twice -> one ai_jobs row, one Workflow instance', async () => {
    const recipeId = await recipeWithAudio();
    const jobId = crypto.randomUUID();
    const a = await start(h.contributor, recipeId, jobId);
    const b = await start(h.contributor, recipeId, jobId);
    expect(a).toMatchObject({ status: 202, json: { job_id: jobId, status: 'queued' } });
    expect(b.status).toBe(202);
    expect(await db.admin('select id from ai_jobs where recipe_id = $1', [recipeId])).toHaveLength(1);
    expect(workflowStarts.filter((x) => x === jobId)).toHaveLength(1);
  });

  it('refuses a second concurrent write-up, learners, and recipes with nothing uploaded', async () => {
    const recipeId = await recipeWithAudio();
    await start(h.owner, recipeId, crypto.randomUUID());
    expect((await start(h.owner, recipeId, crypto.randomUUID())).status).toBe(409);
    expect((await start(h.learner, await recipeWithAudio(), crypto.randomUUID())).status).toBe(403);
    const empty = crypto.randomUUID();
    await db.as(h.owner, `insert into recipes (id, vault_id, recorded_by, capture_mode) values ($1, $2, $3, 'voice')`, [empty, h.vaultId, h.owner.id]);
    expect((await start(h.owner, empty, crypto.randomUUID())).status).toBe(400);
  });
});
