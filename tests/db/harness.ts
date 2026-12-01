/**
 * In-process Postgres (PGlite) with a Supabase-shaped auth shim and our migrations
 * applied. Each `as*` call runs in its own transaction under the given role and JWT
 * claims, exactly like PostgREST does per request.
 */
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../supabase/', import.meta.url).href);

export interface TestUser {
  id: string;
  email: string;
}

type Who = { kind: 'user'; user: TestUser } | { kind: 'anon' } | { kind: 'service' } | { kind: 'admin' };

export class DbError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

export class TestDb {
  private n = 0;
  private constructor(readonly pg: PGlite) {}

  static async create(): Promise<TestDb> {
    const pg = new PGlite();
    await pg.exec(readFileSync(`${ROOT}tests/supabase_shim.sql`, 'utf8'));
    const migrations = readdirSync(`${ROOT}migrations`).filter((f) => f.endsWith('.sql')).sort();
    for (const m of migrations) await pg.exec(readFileSync(`${ROOT}migrations/${m}`, 'utf8'));
    return new TestDb(pg);
  }

  async createUser(label: string): Promise<TestUser> {
    const id = `00000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`;
    const email = `${label}@example.test`;
    await this.pg.query('insert into auth.users (id, email) values ($1, $2)', [id, email]);
    return { id, email };
  }

  private async run<T>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
    try {
      return await this.pg.transaction(async (tx: Transaction) => {
        if (who.kind !== 'admin') {
          const role = who.kind === 'user' ? 'authenticated' : who.kind === 'anon' ? 'anon' : 'service_role';
          const claims = who.kind === 'user' ? { sub: who.user.id, role } : { role };
          await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
          await tx.exec(`set local role ${role}`);
        }
        const res = await tx.query<T>(sql, params);
        return res.rows;
      });
    } catch (e) {
      const err = e as { message?: string; code?: string };
      throw new DbError(err.message ?? String(e), err.code);
    }
  }

  as<T = Record<string, unknown>>(user: TestUser, sql: string, params?: unknown[]) {
    return this.run<T>({ kind: 'user', user }, sql, params);
  }
  asAnon<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
    return this.run<T>({ kind: 'anon' }, sql, params);
  }
  asService<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
    return this.run<T>({ kind: 'service' }, sql, params);
  }
  admin<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
    return this.run<T>({ kind: 'admin' }, sql, params);
  }

  /** Runs and returns the thrown DbError (fails the test if nothing was thrown). */
  async expectError(p: Promise<unknown>): Promise<DbError> {
    try {
      await p;
    } catch (e) {
      if (e instanceof DbError) return e;
      throw e;
    }
    throw new Error('expected the query to fail, but it succeeded');
  }
}

let tokenN = 0;
export function fakeTokenHash(): string {
  return (++tokenN).toString(16).padStart(64, '0');
}

/** A vault with one member of each role plus an outsider. */
export async function seedHousehold(db: TestDb) {
  const owner = await db.createUser(`owner${tokenN}`);
  const contributor = await db.createUser(`contrib${tokenN}`);
  const learner = await db.createUser(`learner${tokenN}`);
  const outsider = await db.createUser(`outsider${tokenN}`);
  const [{ id: vaultId }] = (await db.as<{ id: string }>(owner, `select public.create_vault('Aaji''s Kitchen', 'mr') as id`)) as [
    { id: string },
  ];
  for (const [user, role] of [
    [contributor, 'contributor'],
    [learner, 'learner'],
  ] as const) {
    const hash = fakeTokenHash();
    await db.asService('select public.create_vault_invite($1, $2, $3, $4)', [vaultId, owner.id, role, hash]);
    await db.asService('select public.accept_vault_invite($1, $2)', [hash, user.id]);
  }
  return { owner, contributor, learner, outsider, vaultId };
}

export const ALLERGENS_REVIEWED = { allergen_review_status: 'confirmed', confirmed_allergens: ['milk'] };
