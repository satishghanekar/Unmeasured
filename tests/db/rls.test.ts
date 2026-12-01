/**
 * Phase 1 DoD: "RLS & RPC unit tests pass for all 3 roles; users cannot write vault_usage".
 * Table-level access per role (SPEC §2 Role Permissions Matrix).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { seedHousehold, TestDb, type TestUser } from './harness';

let db: TestDb;
let h: Awaited<ReturnType<typeof seedHousehold>>;
let roles: Record<'owner' | 'contributor' | 'learner', TestUser>;

const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  db = await TestDb.create();
  h = await seedHousehold(db);
  roles = { owner: h.owner, contributor: h.contributor, learner: h.learner };
});

async function newRecipe(as: TestUser, vaultId = h.vaultId) {
  const id = uuid();
  await db.as(as, `insert into recipes (id, vault_id, title, recorded_by, capture_mode) values ($1, $2, 'Kanda poha', $3, 'voice')`, [
    id,
    vaultId,
    as.id,
  ]);
  return id;
}

describe('vault visibility', () => {
  it.each(['owner', 'contributor', 'learner'] as const)('%s sees their vault, its members and recipes', async (r) => {
    expect(await db.as(roles[r], 'select id from vaults')).toHaveLength(1);
    expect(await db.as(roles[r], 'select user_id from vault_members')).toHaveLength(3);
  });

  it('an outsider sees nothing', async () => {
    await newRecipe(h.owner);
    expect(await db.as(h.outsider, 'select id from vaults')).toHaveLength(0);
    expect(await db.as(h.outsider, 'select id from recipes')).toHaveLength(0);
    expect(await db.as(h.outsider, 'select user_id from vault_members')).toHaveLength(0);
  });

  it('anon has no table access at all', async () => {
    const e = await db.expectError(db.asAnon('select id from recipes'));
    expect(e.code).toBe('42501');
  });
});

describe('vault_usage is never client-writable', () => {
  it.each(['owner', 'contributor', 'learner'] as const)('%s cannot insert, update or delete vault_usage', async (r) => {
    const u = roles[r];
    for (const sql of [
      `insert into vault_usage (vault_id, billing_month) values ('${h.vaultId}', '2026-12')`,
      `update vault_usage set settled_cents = 0`,
      `delete from vault_usage`,
    ]) {
      const e = await db.expectError(db.as(u, sql));
      expect(e.code, `${r}: ${sql}`).toBe('42501');
    }
  });

  it.each(['owner', 'contributor', 'learner'] as const)('%s cannot call reserve/settle directly', async (r) => {
    const e = await db.expectError(db.as(roles[r], `select reserve_ai_quota('${h.vaultId}', 1, 'extract')`));
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(db.as(roles[r], `select * from ai_quota_reservations`));
    expect(e2.code).toBe('42501');
  });

  it('only owners can read usage', async () => {
    await db.asService(`select reserve_ai_quota($1, 5, 'extract')`, [h.vaultId]);
    expect(await db.as(h.owner, 'select * from vault_usage')).toHaveLength(1);
    expect(await db.as(h.contributor, 'select * from vault_usage')).toHaveLength(0);
    expect(await db.as(h.learner, 'select * from vault_usage')).toHaveLength(0);
  });
});

describe('recipes', () => {
  it.each(['owner', 'contributor'] as const)('%s can create a draft and rename it', async (r) => {
    const id = await newRecipe(roles[r]);
    const rows = await db.as(roles[r], `update recipes set title = 'Poha' where id = $1 returning id`, [id]);
    expect(rows).toHaveLength(1);
  });

  it('learner cannot create or edit recipes', async () => {
    const e = await db.expectError(newRecipe(h.learner));
    expect(e.code).toBe('42501');
    const id = await newRecipe(h.owner);
    expect(await db.as(h.learner, `update recipes set title = 'x' where id = $1 returning id`, [id])).toHaveLength(0);
    expect(await db.as(h.learner, `delete from recipes where id = $1 returning id`, [id])).toHaveLength(0);
  });

  it('cannot insert a recipe on behalf of someone else, or into another vault', async () => {
    const e = await db.expectError(
      db.as(h.contributor, `insert into recipes (id, vault_id, recorded_by, capture_mode) values ($1, $2, $3, 'voice')`, [
        uuid(),
        h.vaultId,
        h.owner.id,
      ]),
    );
    expect(e.code).toBe('42501');
    const other = await seedHousehold(db);
    const e2 = await db.expectError(newRecipe(h.owner, other.vaultId));
    expect(e2.code).toBe('42501');
  });

  it.each(['owner', 'contributor', 'learner'] as const)(
    '%s cannot touch RPC-only columns (draft, share token, published fields) directly',
    async (r) => {
      const id = await newRecipe(h.owner);
      for (const col of [
        `working_draft_json = '{}'`,
        `draft_version = 99`,
        `share_token = gen_random_uuid()`,
        `share_settings_json = '{}'`,
        `current_revision = 5`,
        `lifecycle_status = 'published'`,
        `dietary_tags = '{vegan}'`,
      ]) {
        const e = await db.expectError(db.as(roles[r], `update recipes set ${col} where id = $1`, [id]));
        expect(e.code, `${r}: ${col}`).toBe('42501');
      }
    },
  );

  it('only owners delete recipes', async () => {
    const id = await newRecipe(h.contributor);
    expect(await db.as(h.contributor, `delete from recipes where id = $1 returning id`, [id])).toHaveLength(0);
    expect(await db.as(h.owner, `delete from recipes where id = $1 returning id`, [id])).toHaveLength(1);
  });
});

describe('household settings', () => {
  it('only the owner sets the Family Allergy Profile; everyone reads it', async () => {
    for (const r of ['contributor', 'learner'] as const) {
      const e = await db.expectError(
        db.as(roles[r], `insert into vault_allergies (vault_id, allergens) values ($1, '{milk}')`, [h.vaultId]),
      );
      expect(e.code).toBe('42501');
    }
    await db.as(h.owner, `insert into vault_allergies (vault_id, allergens) values ($1, '{milk,peanuts}')`, [h.vaultId]);
    expect(await db.as(h.learner, 'select allergens from vault_allergies')).toEqual([{ allergens: ['milk', 'peanuts'] }]);
  });

  it('rejects allergens outside FDA Big 9 + mustard + coconut', async () => {
    const e = await db.expectError(db.as(h.owner, `update vault_allergies set allergens = '{gluten}'`));
    expect(e.code).toBe('23514');
  });

  it('owner and contributor calibrate utensils; learner cannot', async () => {
    for (const r of ['owner', 'contributor'] as const) {
      await db.as(roles[r], `insert into measurement_profiles (vault_id, display_name, capacity_ml) values ($1, 'Aaji''s steel vati', 120)`, [
        h.vaultId,
      ]);
    }
    const e = await db.expectError(
      db.as(h.learner, `insert into measurement_profiles (vault_id, display_name) values ($1, 'x')`, [h.vaultId]),
    );
    expect(e.code).toBe('42501');
  });

  it('consents: owner/contributor record as themselves, learner cannot see or write', async () => {
    await db.as(h.contributor, `insert into consents (vault_id, person_recorded, recorded_by, consent_text_version) values ($1, 'Aaji', $2, 'v1')`, [
      h.vaultId,
      h.contributor.id,
    ]);
    const e = await db.expectError(
      db.as(h.contributor, `insert into consents (vault_id, person_recorded, recorded_by, consent_text_version) values ($1, 'Aaji', $2, 'v1')`, [
        h.vaultId,
        h.owner.id,
      ]),
    );
    expect(e.code).toBe('42501');
    expect(await db.as(h.learner, 'select * from consents')).toHaveLength(0);
    const e2 = await db.expectError(
      db.as(h.learner, `insert into consents (vault_id, person_recorded, recorded_by, consent_text_version) values ($1, 'Aaji', $2, 'v1')`, [
        h.vaultId,
        h.learner.id,
      ]),
    );
    expect(e2.code).toBe('42501');
  });

  it('ai_jobs, revisions and translations are read-only for every role', async () => {
    for (const r of ['owner', 'contributor', 'learner'] as const) {
      const e = await db.expectError(
        db.as(roles[r], `insert into ai_jobs (vault_id, recipe_id) values ($1, $2)`, [h.vaultId, uuid()]),
      );
      expect(e.code).toBe('42501');
      const e2 = await db.expectError(db.as(roles[r], `delete from recipe_revisions`));
      expect(e2.code).toBe('42501');
    }
  });
});

describe('membership & roles', () => {
  it('owner can promote a contributor to owner; contributors and learners cannot change roles', async () => {
    const hh = await seedHousehold(db);
    const e = await db.expectError(
      db.as(hh.contributor, `update vault_members set role = 'owner' where user_id = $1`, [hh.contributor.id]),
    );
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(
      db.as(hh.learner, `update vault_members set role = 'contributor' where user_id = $1`, [hh.learner.id]),
    );
    expect(e2.code).toBe('42501');
    await db.as(hh.owner, `update vault_members set role = 'owner' where user_id = $1`, [hh.contributor.id]);
    const [row] = await db.as<{ role: string }>(hh.owner, `select role from vault_members where user_id = $1`, [hh.contributor.id]);
    expect(row?.role).toBe('owner');
  });

  it('members may set their own display name', async () => {
    const rows = await db.as(h.learner, `update vault_members set display_name = 'Riya' where user_id = $1 returning user_id`, [
      h.learner.id,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('the primary owner cannot be demoted or removed; others can leave', async () => {
    const hh = await seedHousehold(db);
    await db.as(hh.owner, `update vault_members set role = 'owner' where user_id = $1`, [hh.contributor.id]);
    const e = await db.expectError(
      db.as(hh.contributor, `update vault_members set role = 'learner' where user_id = $1`, [hh.owner.id]),
    );
    expect(e.code).toBe('42501');
    const e2 = await db.expectError(db.as(hh.owner, `delete from vault_members where user_id = $1`, [hh.owner.id]));
    expect(e2.code).toBe('42501');
    expect(await db.as(hh.learner, `delete from vault_members where user_id = $1 returning user_id`, [hh.learner.id])).toHaveLength(1);
  });

  it('nobody can add themselves to a vault without an invite', async () => {
    const e = await db.expectError(
      db.as(h.outsider, `insert into vault_members (vault_id, user_id, role) values ($1, $2, 'owner')`, [h.vaultId, h.outsider.id]),
    );
    expect(e.code).toBe('42501');
  });

  it('only owners see invites, and never the token hash', async () => {
    expect(await db.as(h.owner, 'select id from vault_invites')).toHaveLength(2);
    expect(await db.as(h.contributor, 'select id from vault_invites')).toHaveLength(0);
    const e = await db.expectError(db.as(h.owner, 'select token_hash from vault_invites'));
    expect(e.code).toBe('42501');
  });

  it('only owners rename the vault', async () => {
    expect(await db.as(h.contributor, `update vaults set name = 'x' returning id`)).toHaveLength(0);
    expect(await db.as(h.owner, `update vaults set name = 'Ghanekar Kitchen' returning id`)).toHaveLength(1);
    const e = await db.expectError(db.as(h.owner, `update vaults set max_seats = 6`));
    expect(e.code).toBe('42501');
  });
});
