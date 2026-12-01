/** Phase 4 DoD: a revoked share token returns 404 (audio route + RPC), audio only when opted in. */
import { beforeAll, describe, expect, it } from 'vitest';
import { sampleDraft } from '../../src/demo/sampleDraft';
import { handleApi, type ApiDeps, type ApiEnv } from '../../workers/src/api';
import { ALLERGENS_REVIEWED, seedHousehold, TestDb } from '../db/harness';
import { FakeR2, pgAdmin } from './pgAdmin';

let db: TestDb;
let h: Awaited<ReturnType<typeof seedHousehold>>;
const r2 = new FakeR2();
const env = (): ApiEnv => ({ MEDIA: r2 as unknown as R2Bucket, SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 's', APP_ORIGINS: 'https://app.test' });
const deps = (): ApiDeps => ({ jwks: () => { throw new Error('no auth expected'); }, db: () => pgAdmin(db), now: () => Date.now() });
const get = async (path: string) => {
  const res = await handleApi(new Request(`https://w.test${path}`), env(), deps());
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
};

beforeAll(async () => {
  db = await TestDb.create();
  h = await seedHousehold(db);
});

async function sharedRecipeWithAudio() {
  const id = crypto.randomUUID();
  const mediaId = crypto.randomUUID();
  await db.as(h.contributor, `insert into recipes (id, vault_id, title, recorded_by, capture_mode, working_draft_json) values ($1, $2, 'Modak', $3, 'voice', $4)`, [
    id, h.vaultId, h.contributor.id, JSON.stringify({ ...sampleDraft('Modak', { audio: mediaId }), ...ALLERGENS_REVIEWED }),
  ]);
  const key = `vaults/${h.vaultId}/recipes/${id}/${mediaId}.ogg`;
  await r2.put(key, new Uint8Array([79, 103, 103, 83]));
  await db.asService('select public.register_recipe_media($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [mediaId, h.contributor.id, h.vaultId, id, 'audio_segment', key, 'audio/ogg', 0, null, 30]);
  const [{ v }] = (await db.admin<{ v: number }>('select draft_version as v from recipes where id = $1', [id])) as [{ v: number }];
  await db.as(h.contributor, 'select publish_recipe($1, $2)', [id, v]);
  const [{ r }] = (await db.as<{ r: { share_token: string } }>(h.contributor, `select manage_share_link($1, 'create') as r`, [id])) as [{ r: { share_token: string } }];
  return { id, mediaId, token: r.share_token };
}

describe('GET /api/share/:token/media/:id', () => {
  it('serves audio only when include_audio is on, and 404s once revoked', async () => {
    const { id, mediaId, token } = await sharedRecipeWithAudio();
    expect((await get(`/api/share/${token}/media/${mediaId}`)).status).toBe(404); // audio is off by default

    await db.as(h.owner, `select manage_share_link($1, 'update_settings', '{"include_audio": true}')`, [id]);
    const ok = await get(`/api/share/${token}/media/${mediaId}`);
    expect(ok.status).toBe(200);
    expect([...ok.bytes]).toEqual([79, 103, 103, 83]);
    expect((await get(`/api/share/${token}/media/${crypto.randomUUID()}`)).status).toBe(404); // not this recipe's

    await db.as(h.owner, `select manage_share_link($1, 'revoke')`, [id]);
    expect((await get(`/api/share/${token}/media/${mediaId}`)).status).toBe(404);
    expect(await db.asAnon('select read_public_share($1) as s', [token])).toEqual([{ s: null }]);
  });

  it('rejects junk tokens the same way', async () => {
    expect((await get(`/api/share/not-a-token/media/${crypto.randomUUID()}`)).status).toBe(404);
  });
});
