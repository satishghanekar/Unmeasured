/** The 8 SECURITY DEFINER RPCs (SPEC §4) plus invite plumbing, exercised per role. */
import { beforeAll, describe, expect, it } from 'vitest';
import { ALLERGENS_REVIEWED, fakeTokenHash, seedHousehold, TestDb, type TestUser } from './harness';

let db: TestDb;
let h: Awaited<ReturnType<typeof seedHousehold>>;

beforeAll(async () => {
  db = await TestDb.create();
  h = await seedHousehold(db);
});

const one = async <T>(p: Promise<T[]>) => (await p)[0] as T;

async function draftRecipe(as: TestUser = h.contributor, draft: object = {}) {
  const id = crypto.randomUUID();
  await db.as(as, `insert into recipes (id, vault_id, title, recorded_by, capture_mode, working_draft_json) values ($1, $2, 'Poha', $3, 'voice', $4)`, [
    id,
    h.vaultId,
    as.id,
    JSON.stringify({ title: 'Kanda poha', ingredients: [{ name_display: 'poha', quantity_original: '2 vati' }], steps: [], ...draft }),
  ]);
  return id;
}

const version = async (id: string) =>
  (await one(db.admin<{ draft_version: number }>('select draft_version from recipes where id = $1', [id]))).draft_version;

async function saveDraft(as: TestUser, id: string, expected: number, draft: object) {
  return (await one(db.as<{ r: Record<string, unknown> }>(as, 'select save_draft($1, $2, $3) as r', [id, expected, JSON.stringify(draft)]))).r;
}

async function publish(as: TestUser, id: string) {
  return (await one(db.as<{ r: Record<string, unknown> }>(as, 'select publish_recipe($1, $2) as r', [id, await version(id)]))).r;
}

describe('RPC 3 save_draft', () => {
  it('compare-and-swaps on draft_version and returns the server draft on conflict', async () => {
    const id = await draftRecipe();
    expect(await saveDraft(h.contributor, id, 1, { title: 'A' })).toEqual({ ok: true, draft_version: 2 });
    const conflict = await saveDraft(h.owner, id, 1, { title: 'B' });
    expect(conflict).toMatchObject({ ok: false, code: 'CONFLICT_DRAFT_VERSION', draft_version: 2, working_draft_json: { title: 'A' } });
  });

  it('learners and outsiders are refused', async () => {
    const id = await draftRecipe();
    for (const u of [h.learner, h.outsider]) {
      const e = await db.expectError(saveDraft(u, id, 1, {}));
      expect(e.code).toBe('42501');
    }
  });

  it('clients cannot forge model provenance', async () => {
    const id = await draftRecipe();
    await db.asService(`insert into ai_jobs (id, vault_id, recipe_id) values ($1, $2, $3)`, [id, h.vaultId, id]);
    await db.asService('select workflow_commit_extraction($1, $1, $2, $3, $4)', [id, '{"title":"x"}', 'gemini-test', 'p1']);
    await saveDraft(h.contributor, id, await version(id), { title: 'y', _provenance_meta: { model_id: 'forged' } });
    const [row] = await db.admin<{ m: string }>(`select working_draft_json #>> '{_provenance_meta,model_id}' as m from recipes where id = $1`, [id]);
    expect(row?.m).toBe('gemini-test');
  });
});

describe('RPC 2 workflow_commit_extraction', () => {
  it('is service-role only and bumps draft_version monotonically (never resets)', async () => {
    const id = await draftRecipe();
    await db.asService(`insert into ai_jobs (id, vault_id, recipe_id) values ($1, $2, $3)`, [id, h.vaultId, id]);
    const e = await db.expectError(db.as(h.owner, 'select workflow_commit_extraction($1, $1, $2, $3, $4)', [id, '{}', 'm', 'p']));
    expect(e.code).toBe('42501');
    const v1 = await version(id);
    await db.asService('select workflow_commit_extraction($1, $1, $2, $3, $4)', [id, '{"title":"first"}', 'm', 'p']);
    await db.asService('select workflow_commit_extraction($1, $1, $2, $3, $4)', [id, '{"title":"re-extract"}', 'm', 'p']);
    expect(await version(id)).toBe(v1 + 2);
    const [job] = await db.as<{ status: string }>(h.learner, 'select status from ai_jobs where id = $1', [id]);
    expect(job?.status).toBe('succeeded');
  });
});

describe('RPC 4 patch_draft_field', () => {
  it('conflicts only when the targeted field changed', async () => {
    const id = await draftRecipe();
    const hashOf = async (path: string) =>
      (await one(db.as<{ h: string }>(h.contributor, 'select draft_field_hash($1, $2) as h', [id, path]))).h;
    const qtyHash = await hashOf('ingredients.0.quantity_original');

    // Someone edits an unrelated field meanwhile.
    const cur = (await one(db.admin<{ d: object }>('select working_draft_json as d from recipes where id = $1', [id]))).d;
    await saveDraft(h.owner, id, await version(id), { ...cur, title: 'Kanda poha (Aaji)' });

    const ok = await one(
      db.as<{ r: Record<string, unknown> }>(h.contributor, 'select patch_draft_field($1, $2, $3, $4) as r', [
        id,
        'ingredients.0.quantity_original',
        qtyHash,
        '"2 steel vati (≈240 ml)"',
      ]),
    );
    expect(ok.r).toMatchObject({ ok: true });

    // A second answer queued against the old hash now conflicts on that field.
    const stale = await one(
      db.as<{ r: Record<string, unknown> }>(h.contributor, 'select patch_draft_field($1, $2, $3, $4) as r', [
        id,
        'ingredients.0.quantity_original',
        qtyHash,
        '"3 vati"',
      ]),
    );
    expect(stale.r).toMatchObject({ ok: false, code: 'CONFLICT_DRAFT_VERSION', current_value: '2 steel vati (≈240 ml)' });
  });

  it('rejects bad paths and learners', async () => {
    const id = await draftRecipe();
    const e = await db.expectError(db.as(h.owner, `select patch_draft_field($1, 'a..b', 'x', '1')`, [id]));
    expect(e.code).toBe('22023');
    const e2 = await db.expectError(db.as(h.owner, `select patch_draft_field($1, '_provenance_meta.model_id', 'x', '1')`, [id]));
    expect(e2.code).toBe('22023');
    const e3 = await db.expectError(db.as(h.learner, `select patch_draft_field($1, 'title', 'x', '1')`, [id]));
    expect(e3.code).toBe('42501');
  });
});

describe('RPC 5 publish_recipe', () => {
  it('refuses to publish until a human has reviewed allergens', async () => {
    const id = await draftRecipe();
    const e = await db.expectError(publish(h.contributor, id));
    expect(e.code).toBe('22023');
    expect(e.message).toMatch(/allergen/);
  });

  it('atomically snapshots the draft into a revision and refreshes denormalized columns', async () => {
    const id = await draftRecipe(h.contributor, {
      ...ALLERGENS_REVIEWED,
      prep_ahead: ['Soak poha 5 min'],
      equipment: ['kadhai'],
      servings_display: '4 people',
      dietary_tags: ['vegetarian'],
      _provenance_meta: { model_id: 'm1', prompt_version: 'p1' },
    });
    const v = await version(id);
    expect(await publish(h.contributor, id)).toEqual({ ok: true, revision_number: 1, draft_version: v + 1 });
    const [r] = await db.as<Record<string, unknown>>(h.learner, 'select * from recipes where id = $1', [id]);
    expect(r).toMatchObject({
      lifecycle_status: 'published',
      current_revision: 1,
      working_draft_json: null,
      prep_ahead: ['Soak poha 5 min'],
      equipment: ['kadhai'],
      servings_display: '4 people',
      dietary_tags: ['vegetarian'],
      title: 'Kanda poha',
    });
    const [rev] = await db.as<Record<string, any>>(h.learner, 'select * from recipe_revisions where recipe_id = $1', [id]);
    expect(rev?.model_id).toBe('m1');
    expect(rev?.snapshot_json.confirmed_allergens).toEqual(['milk']);
    expect(rev?.snapshot_json._provenance_meta).toBeUndefined();
  });

  it('editing a new draft does not alter the published allergen snapshot', async () => {
    const id = await draftRecipe(h.owner, ALLERGENS_REVIEWED);
    await publish(h.owner, id);
    await saveDraft(h.owner, id, await version(id), { title: 'Kanda poha v2', allergen_review_status: 'pending', confirmed_allergens: [] });
    const [rev] = await db.as<Record<string, any>>(h.learner, 'select snapshot_json from recipe_revisions where recipe_id = $1', [id]);
    expect(rev?.snapshot_json.confirmed_allergens).toEqual(['milk']);
  });

  it('returns a conflict for a stale draft_version and refuses learners', async () => {
    const id = await draftRecipe(h.owner, ALLERGENS_REVIEWED);
    const stale = await one(db.as<{ r: object }>(h.owner, 'select publish_recipe($1, 0) as r', [id]));
    expect(stale.r).toMatchObject({ ok: false, code: 'CONFLICT_DRAFT_VERSION' });
    const e = await db.expectError(publish(h.learner, id));
    expect(e.code).toBe('42501');
  });
});

describe('RPC 6 manage_share_link + RPC 7 read_public_share', () => {
  async function publishedWithStory() {
    const id = await draftRecipe(h.owner, {
      ...ALLERGENS_REVIEWED,
      story_summary: 'Aaji learnt this in Pune in 1962',
      steps: [{ id: 's1', instruction_display: 'Temper mustard seeds', audio_media_id: 'a1', audio_start_sec: 3, audio_end_sec: 9 }],
    });
    await publish(h.owner, id);
    return id;
  }

  it('learners cannot create or revoke links', async () => {
    const id = await publishedWithStory();
    const e = await db.expectError(db.as(h.learner, `select manage_share_link($1, 'create')`, [id]));
    expect(e.code).toBe('42501');
  });

  it('cannot share an unpublished draft', async () => {
    const id = await draftRecipe();
    const e = await db.expectError(db.as(h.contributor, `select manage_share_link($1, 'create')`, [id]));
    expect(e.code).toBe('22023');
  });

  it('anonymous readers get a sanitized revision honoring the share settings; revoke kills it', async () => {
    const id = await publishedWithStory();
    const { r } = await one(db.as<{ r: { share_token: string } }>(h.contributor, `select manage_share_link($1, 'create') as r`, [id]));
    const token = r.share_token;

    const read = async () => (await one(db.asAnon<{ s: Record<string, any> | null }>('select read_public_share($1) as s', [token]))).s;
    const s = (await read())!;
    expect(s.title).toBe('Kanda poha');
    expect(s.story_summary).toBeUndefined(); // include_story defaults false
    expect(s.confirmed_allergens).toEqual(['milk']); // include_allergens defaults true
    expect(s.steps[0]).toEqual({ id: 's1', instruction_display: 'Temper mustard seeds' }); // audio stripped
    expect(s.audio_media_ids).toBeUndefined();

    await db.as(h.contributor, `select manage_share_link($1, 'update_settings', '{"include_story": true, "include_allergens": false}')`, [id]);
    const s2 = (await read())!;
    expect(s2.story_summary).toBe('Aaji learnt this in Pune in 1962');
    expect(s2.confirmed_allergens).toBeUndefined();

    await db.as(h.owner, `select manage_share_link($1, 'revoke')`, [id]);
    expect(await read()).toBeNull();
  });

  it('rejects unknown share settings', async () => {
    const id = await publishedWithStory();
    const e = await db.expectError(db.as(h.owner, `select manage_share_link($1, 'update_settings', '{"include_secrets": true}')`, [id]));
    expect(e.code).toBe('22023');
  });

  it('anon can call nothing else', async () => {
    const e = await db.expectError(db.asAnon(`select save_draft(gen_random_uuid(), 1, '{}')`));
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(db.asAnon(`select create_vault('x')`));
    expect(e2.code).toBe('42501');
  });
});

describe('RPC 1 reserve_ai_quota / settle_ai_quota', () => {
  it('enforces 30 extractions per vault per month, and settle is idempotent', async () => {
    const hh = await seedHousehold(db);
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      ids.push((await one(db.asService<{ id: string }>(`select reserve_ai_quota($1, 1, 'extract') as id`, [hh.vaultId]))).id);
    }
    const e = await db.expectError(db.asService(`select reserve_ai_quota($1, 1, 'extract')`, [hh.vaultId]));
    expect(e.code).toBe('PT429');
    expect(e.message).toMatch(/^QUOTA_EXCEEDED/);
    // Translations have their own bucket.
    await db.asService(`select reserve_ai_quota($1, 1, 'translate')`, [hh.vaultId]);

    await db.asService(`select settle_ai_quota($1, $2, '{"input": 1000, "output": 200}', 2)`, [hh.vaultId, ids[0]]);
    await db.asService(`select settle_ai_quota($1, $2, '{"input": 1000, "output": 200}', 2)`, [hh.vaultId, ids[0]]);
    const [u] = await db.as<Record<string, number>>(hh.owner, 'select * from vault_usage');
    expect(u).toMatchObject({ ai_calls_count: 31, reserved_cents: 30, settled_cents: 2, input_tokens: 1000, output_tokens: 200 });
  });

  it('enforces the per-vault spend ceiling', async () => {
    const hh = await seedHousehold(db);
    await db.asService(`select reserve_ai_quota($1, 250, 'clarify')`, [hh.vaultId]);
    const e = await db.expectError(db.asService(`select reserve_ai_quota($1, 51, 'clarify')`, [hh.vaultId]));
    expect(e.code).toBe('PT429');
  });

  it('enforces the global $150 ceiling across vaults', async () => {
    const fresh = await TestDb.create();
    const vaults = [];
    for (let i = 0; i < 51; i++) vaults.push((await seedHousehold(fresh)).vaultId);
    for (const v of vaults.slice(0, 50)) await fresh.asService(`select reserve_ai_quota($1, 300, 'romanize')`, [v]);
    const e = await fresh.expectError(fresh.asService(`select reserve_ai_quota($1, 1, 'romanize')`, [vaults[50]]));
    expect(e.message).toMatch(/global/);
  });
});

describe('invites', () => {
  it('caps a vault at 6 seats counting outstanding invites', async () => {
    const hh = await seedHousehold(db); // 3 members
    for (let i = 0; i < 3; i++) {
      await db.asService(`select create_vault_invite($1, $2, 'learner', $3)`, [hh.vaultId, hh.owner.id, fakeTokenHash()]);
    }
    const e = await db.expectError(db.asService(`select create_vault_invite($1, $2, 'learner', $3)`, [hh.vaultId, hh.owner.id, fakeTokenHash()]));
    expect(e.message).toMatch(/^SEATS_FULL/);
  });

  it('only owners can invite, invites cannot grant owner, and expired or revoked invites fail', async () => {
    const hh = await seedHousehold(db);
    const e = await db.expectError(db.asService(`select create_vault_invite($1, $2, 'learner', $3)`, [hh.vaultId, hh.contributor.id, fakeTokenHash()]));
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(db.asService(`select create_vault_invite($1, $2, 'owner', $3)`, [hh.vaultId, hh.owner.id, fakeTokenHash()]));
    expect(e2.code).toBe('22023');

    const hash = fakeTokenHash();
    const invId = (await one(db.asService<{ id: string }>(`select create_vault_invite($1, $2, 'learner', $3) as id`, [hh.vaultId, hh.owner.id, hash]))).id;
    await db.admin(`update vault_invites set expires_at = now() - interval '1 minute' where id = $1`, [invId]);
    const newbie = await db.createUser('newbie');
    const e3 = await db.expectError(db.asService('select accept_vault_invite($1, $2)', [hash, newbie.id]));
    expect(e3.code).toBe('PT404');

    const hash2 = fakeTokenHash();
    await db.asService(`select create_vault_invite($1, $2, 'learner', $3)`, [hh.vaultId, hh.owner.id, hash2]);
    await db.as(hh.owner, `update vault_invites set revoked_at = now() where revoked_at is null and used_at is null`);
    const e4 = await db.expectError(db.asService('select accept_vault_invite($1, $2)', [hash2, newbie.id]));
    expect(e4.code).toBe('PT404');
  });

  it('users cannot call the invite functions directly (Turnstile is enforced in the Worker)', async () => {
    const e = await db.expectError(db.as(h.owner, `select create_vault_invite($1, $2, 'learner', $3)`, [h.vaultId, h.owner.id, fakeTokenHash()]));
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(db.as(h.outsider, `select accept_vault_invite($1, $2)`, [fakeTokenHash(), h.outsider.id]));
    expect(e2.code).toBe('42501');
  });

  it('an invite can only be used once', async () => {
    const hh = await seedHousehold(db);
    const hash = fakeTokenHash();
    await db.asService(`select create_vault_invite($1, $2, 'contributor', $3)`, [hh.vaultId, hh.owner.id, hash]);
    const a = await db.createUser('a');
    const b = await db.createUser('b');
    await db.asService('select accept_vault_invite($1, $2)', [hash, a.id]);
    const again = await one(db.asService<{ r: object }>('select accept_vault_invite($1, $2) as r', [hash, a.id]));
    expect(again.r).toMatchObject({ already_member: true });
    const e = await db.expectError(db.asService('select accept_vault_invite($1, $2)', [hash, b.id]));
    expect(e.code).toBe('PT404');
  });
});

describe('RPC 8 transfer_vault_ownership / request_account_deletion', () => {
  it('owner of a shared vault cannot delete their account until they transfer or confirm deletion', async () => {
    const hh = await seedHousehold(db);
    const blocked = await one(db.as<{ r: Record<string, any> }>(hh.owner, 'select request_account_deletion() as r'));
    expect(blocked.r).toMatchObject({ ok: false, code: 'OWNERSHIP_TRANSFER_REQUIRED' });
    expect(blocked.r.vaults[0].members).toBe(3);

    const e = await db.expectError(db.as(hh.contributor, 'select transfer_vault_ownership($1, $2)', [hh.vaultId, hh.contributor.id]));
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(db.as(hh.owner, 'select transfer_vault_ownership($1, $2)', [hh.vaultId, h.outsider.id]));
    expect(e2.code).toBe('22023');

    await db.as(hh.owner, 'select transfer_vault_ownership($1, $2)', [hh.vaultId, hh.contributor.id]);
    const [v] = await db.as<{ owner_id: string }>(hh.contributor, 'select owner_id from vaults where id = $1', [hh.vaultId]);
    expect(v?.owner_id).toBe(hh.contributor.id);

    const ok = await one(db.as<{ r: Record<string, any> }>(hh.owner, 'select request_account_deletion() as r'));
    expect(ok.r.ok).toBe(true);
    // The old owner can now be demoted by the new owner.
    await db.as(hh.contributor, `update vault_members set role = 'learner' where user_id = $1`, [hh.owner.id]);
  });

  it('explicit confirmation schedules vault deletion with a 14-day grace period', async () => {
    const hh = await seedHousehold(db);
    const r = await one(db.as<{ r: Record<string, any> }>(hh.owner, 'select request_account_deletion(true) as r'));
    expect(r.r.ok).toBe(true);
    const [v] = await db.admin<{ days: number }>(
      `select round(extract(epoch from deletion_scheduled_at - now()) / 86400) as days from vaults where id = $1`,
      [hh.vaultId],
    );
    expect(Number(v?.days)).toBe(14);
    // Scheduled vaults stop accepting AI work and invites.
    const e = await db.expectError(db.asService(`select reserve_ai_quota($1, 1)`, [hh.vaultId]));
    expect(e.code).toBe('PT404');
  });
});

describe('create_vault', () => {
  it('makes the caller the owner member', async () => {
    const u = await db.createUser('solo');
    const { id } = await one(db.as<{ id: string }>(u, `select create_vault('Solo') as id`));
    expect(await db.as(u, 'select role from vault_members where vault_id = $1', [id])).toEqual([{ role: 'owner' }]);
  });
});
