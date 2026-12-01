/** The client's field hash must equal private.field_hash() in real Postgres, byte for byte. */
import { beforeAll, describe, expect, it } from 'vitest';
import { sampleDraft } from '../../src/demo/sampleDraft';
import { md5 } from '../../src/lib/md5';
import { fieldHash, pgJsonbText } from '../../src/lib/pgJson';
import { TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await TestDb.create();
});

const pg = async (json: unknown) =>
  (await db.admin<{ t: string; h: string }>(`select ($1::jsonb)::text as t, md5(coalesce(($1::jsonb)::text, 'null')) as h`, [JSON.stringify(json)]))[0]!;

describe('fieldHash matches Postgres', () => {
  it('md5 matches known vectors', () => {
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5('The quick brown fox jumps over the lazy dog')).toBe('9e107d9d372bb6826bd81d3542a419d6');
  });

  const cases: [string, unknown][] = [
    ['whole sample draft', sampleDraft()],
    ['steps.1.sensory_cues', sampleDraft().steps[1]!.sensory_cues],
    ['an ingredient', sampleDraft().ingredients[2]],
    ['clarifying questions', sampleDraft().clarifying_questions],
    ['awkward strings', { 'b': 'tab\there "quote" back\\slash\nnew', a: '\u0001ctrl', ab: 'ꯃ😀', 'é': 1.5, z: [true, false, null, -0.25, 1e-7, 1e21, -2.5e-9] }],
    ['key order by length', { zzz: 1, a: 2, bb: 3, B: 4 }],
  ];
  it.each(cases)('%s', async (_name, value) => {
    const { t, h } = await pg(value);
    expect(pgJsonbText(value)).toBe(t);
    expect(fieldHash(value)).toBe(h);
  });

  it('null / missing', async () => {
    expect(fieldHash(undefined)).toBe(md5('null'));
    expect(fieldHash(null)).toBe((await pg(null)).h);
  });
});
