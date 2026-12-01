import { describe, expect, it } from 'vitest';
import { sweepGeminiFiles } from '../../workers/src/cron/sweepGeminiFiles';
import type { GeminiFileInfo, GeminiPort } from '../../workers/src/lib/gemini';

function port(files: GeminiFileInfo[], failOn: string[] = []): GeminiPort & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    upload: async () => ({ name: '' }),
    get: async () => ({ name: '' }),
    delete: async (name) => {
      if (failOn.includes(name)) throw new Error('boom');
      deleted.push(name);
    },
    async *list() {
      yield* files;
    },
    generateFromFile: async () => ({ text: '', usage: {} }),
    generateFromFiles: async () => ({ text: '', usage: {} }),
  };
}

describe('sweepGeminiFiles', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const files: GeminiFileInfo[] = [
    { name: 'files/old', displayName: 'unmeasured:spike/a', createTime: '2026-12-01T10:30:00Z' },
    { name: 'files/young', displayName: 'unmeasured:spike/b', createTime: '2026-12-01T11:30:00Z' },
    { name: 'files/undated', displayName: 'unmeasured:spike/c' },
    { name: 'files/not-ours', displayName: 'someone-else', createTime: '2026-11-01T00:00:00Z' },
  ];

  it('deletes only our files older than an hour (and undated ones)', async () => {
    const p = port(files);
    const r = await sweepGeminiFiles(p, { now });
    expect(p.deleted).toEqual(['files/old', 'files/undated']);
    expect(r).toMatchObject({ scanned: 4, keptYoung: 1, failed: [] });
  });

  it('keeps going when one delete fails', async () => {
    const p = port(files, ['files/old']);
    const r = await sweepGeminiFiles(p, { now });
    expect(r.failed.map((f) => f.name)).toEqual(['files/old']);
    expect(r.deleted).toEqual(['files/undated']);
  });
});
