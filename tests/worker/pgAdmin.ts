/** Test doubles shared by Worker tests: a PostgREST-shaped client over PGlite, and an in-memory R2. */
import { SupabaseAdminError, type SupabaseAdmin } from '../../workers/src/lib/supabaseAdmin';
import { DbError, type TestDb } from '../db/harness';

export function pgAdmin(db: TestDb, opts: { failRpc?: (fn: string) => boolean } = {}): SupabaseAdmin {
  const wrap = async <T>(p: Promise<T>) => {
    try {
      return await p;
    } catch (e) {
      if (e instanceof DbError) throw new SupabaseAdminError({ status: 400, code: e.code ?? '', message: e.message });
      throw e;
    }
  };
  return {
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      if (opts.failRpc?.(fn)) throw new SupabaseAdminError({ status: 503, code: '', message: `injected failure in ${fn}` });
      const keys = Object.keys(args);
      const vals = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
      const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
      const rows = await wrap(db.asService<{ r: T }>(sql, vals));
      return rows[0]!.r;
    },
    async select<T>(table: string, query: string) {
      const params = new URLSearchParams(query);
      const cols = params.get('select') ?? '*';
      const where: string[] = [];
      const vals: string[] = [];
      let order = '';
      for (const [k, v] of params) {
        if (k === 'select') continue;
        if (k === 'order') {
          order =
            ' order by ' +
            v
              .split(',')
              .map((part) => {
                const [col, dir, nulls] = part.split('.');
                const n = nulls === 'nullslast' ? ' nulls last' : nulls === 'nullsfirst' ? ' nulls first' : '';
                return `${col} ${dir ?? 'asc'}${n}`;
              })
              .join(', ');
          continue;
        }
        vals.push(v.replace(/^eq\./, ''));
        where.push(`${k} = $${vals.length}`);
      }
      const whereSql = where.length ? ` where ${where.join(' and ')}` : '';
      return wrap(db.asService<T>(`select ${cols} from public.${table}${whereSql}${order}`, vals));
    },
  };
}

export class FakeR2 {
  objects = new Map<string, { data: Uint8Array; contentType?: string }>();
  puts: string[] = [];
  async put(key: string, data: Uint8Array | ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) {
    this.puts.push(key);
    this.objects.set(key, { data: new Uint8Array(data as ArrayBuffer), contentType: opts?.httpMetadata?.contentType });
    return {};
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) return null;
    return {
      size: o.data.length,
      httpEtag: '"e"',
      body: new Blob([o.data as Uint8Array<ArrayBuffer>]).stream(),
      arrayBuffer: async () => o.data.slice().buffer,
      writeHttpMetadata() {},
    };
  }
}
