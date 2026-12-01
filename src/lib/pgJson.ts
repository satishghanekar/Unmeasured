/**
 * Postgres' canonical `jsonb::text`, so the client can compute the same field hash as
 * private.field_hash() (md5 of that text) for patch_draft_field, without a round trip.
 * jsonb sorts object keys by byte length, then bytewise, and prints ", " / ": ".
 */
import { md5 } from './md5';

const enc = new TextEncoder();

function compareKeys(a: string, b: string): number {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return ab.length - bb.length;
  for (let i = 0; i < ab.length; i++) if (ab[i] !== bb[i]) return ab[i]! - bb[i]!;
  return 0;
}

function str(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (c < 0x20) out += `\\u${c.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out + '"';
}

/** Postgres numeric never uses exponent notation: 1e-7 prints as 0.0000001. */
function plainNumber(n: number): string {
  const s = JSON.stringify(n);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, int, frac = '', expStr] = m;
  const digits = int! + frac;
  const exp = Number(expStr);
  const point = 1 + exp; // position of the decimal point within digits
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

export function pgJsonbText(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isFinite(v) ? plainNumber(v) : 'null';
  if (typeof v === 'string') return str(v);
  if (Array.isArray(v)) return `[${v.map(pgJsonbText).join(', ')}]`;
  const o = v as Record<string, unknown>;
  // Later duplicate keys win in jsonb; JS objects can't have duplicates anyway. Drop undefined like JSON does.
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort(compareKeys);
  return `{${keys.map((k) => `${str(k)}: ${pgJsonbText(o[k])}`).join(', ')}}`;
}

/** Same as private.field_hash(): md5(coalesce(value::text, 'null')). */
export function fieldHash(v: unknown): string {
  return md5(pgJsonbText(v === undefined ? null : v));
}
