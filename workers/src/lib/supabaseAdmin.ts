/**
 * Minimal PostgREST client using the service-role key. Used ONLY to call the
 * service-role SECURITY DEFINER RPCs and for membership lookups (SPEC §7). Kept as
 * a small port so tests can fake it and so the full supabase-js isn't bundled.
 */
export interface PostgrestError {
  status: number;
  code: string; // SQLSTATE
  message: string;
}

export class SupabaseAdminError extends Error {
  constructor(readonly err: PostgrestError) {
    super(err.message);
  }
}

export interface SupabaseAdmin {
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  select<T>(table: string, query: string): Promise<T[]>;
}

export function createSupabaseAdmin(url: string, serviceKey: string, fetchImpl: typeof fetch = fetch): SupabaseAdmin {
  const base = `${url.replace(/\/$/, '')}/rest/v1`;
  const headers = { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, 'content-type': 'application/json' };
  async function parse<T>(res: Response): Promise<T> {
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    if (!res.ok) throw new SupabaseAdminError({ status: res.status, code: body?.code ?? '', message: body?.message ?? res.statusText });
    return body as T;
  }
  return {
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      return parse<T>(await fetchImpl(`${base}/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) }));
    },
    async select<T>(table: string, query: string) {
      return parse<T[]>(await fetchImpl(`${base}/${table}?${query}`, { headers }));
    },
  };
}

/** Role of `userId` in `vaultId`, or null if not a member. */
export async function memberRole(db: SupabaseAdmin, vaultId: string, userId: string): Promise<string | null> {
  const rows = await db.select<{ role: string }>(
    'vault_members',
    `select=role&vault_id=eq.${encodeURIComponent(vaultId)}&user_id=eq.${encodeURIComponent(userId)}`,
  );
  return rows[0]?.role ?? null;
}
