import { describe, expect, it } from 'vitest';
import { runExtractionSpike, SpikeError } from '../../workers/src/spike/extractSpike';
import { chromeChunks, concat, fixture } from '../helpers';
import { FakeGemini } from './fakes';

const webm = concat(chromeChunks());
const noSleep = async () => {};

async function spike(bytes: Uint8Array, gemini: FakeGemini, extra = {}) {
  return runExtractionSpike(bytes, { gemini, model: 'test-model', label: 'spike/x', sleep: noSleep, ...extra });
}

describe('runExtractionSpike', () => {
  it('uses WebM directly when Gemini accepts it, then deletes the file', async () => {
    const g = new FakeGemini({ accepts: ['audio/webm'], processingPolls: 2 });
    const r = await spike(webm, g);
    expect(r.attempts.map((a) => [a.mimeType, a.outcome])).toEqual([['audio/webm', 'ok']]);
    expect(r.output?.ingredients.length).toBeGreaterThan(5);
    expect(g.files.size).toBe(0);
    expect(r.attempts[0]!.geminiFileDeleted).toBe(true);
    expect(g.uploads[0]!.displayName).toBe('unmeasured:spike/x');
  });

  for (const stage of ['upload', 'processing', 'generate'] as const) {
    it(`falls back to an Ogg remux when WebM is rejected at ${stage}`, async () => {
      const g = new FakeGemini({ accepts: ['audio/ogg'], rejectAt: stage });
      const r = await spike(webm, g);
      expect(r.attempts.map((a) => [a.mimeType, a.remuxed, a.outcome])).toEqual([
        ['audio/webm', false, 'rejected'],
        ['audio/ogg', true, 'ok'],
      ]);
      expect(r.attempts[0]!.stage).toBe(stage);
      expect(r.remux!.durationSec).toBeGreaterThan(3.5);
      expect(g.files.size).toBe(0); // every uploaded file deleted, including the rejected one
    });
  }

  it('can force the remux path', async () => {
    const g = new FakeGemini({ accepts: ['audio/webm', 'audio/ogg'] });
    const r = await spike(webm, g, { forceRemux: true });
    expect(r.attempts.map((a) => a.mimeType)).toEqual(['audio/ogg']);
  });

  it('tries video/mp4 when audio/mp4 is refused', async () => {
    const g = new FakeGemini({ accepts: ['video/mp4'] });
    const r = await spike(fixture('safari-like-fmp4.m4a'), g);
    expect(r.attempts.map((a) => [a.mimeType, a.outcome])).toEqual([
      ['audio/mp4', 'rejected'],
      ['video/mp4', 'ok'],
    ]);
  });

  it('accepts WhatsApp Ogg directly', async () => {
    const g = new FakeGemini({ accepts: ['audio/ogg'] });
    const r = await spike(fixture('whatsapp-like.ogg'), g);
    expect(r.attempts.map((a) => a.mimeType)).toEqual(['audio/ogg']);
  });

  it('does not treat quota errors as format rejections, and still deletes', async () => {
    const g = new FakeGemini({ accepts: ['audio/webm'], generateError: Object.assign(new Error('Resource exhausted'), { status: 429 }) });
    const err = await spike(webm, g).catch((e) => e);
    expect(err).toBeInstanceOf(SpikeError);
    expect(err.status).toBe(429);
    expect(err.result.attempts).toHaveLength(1);
    expect(g.files.size).toBe(0);
  });

  it('reports schema-invalid model output as 422 and deletes the file', async () => {
    const g = new FakeGemini({ accepts: ['audio/webm'], output: { title: 'only a title' } });
    const err = await spike(webm, g).catch((e) => e);
    expect(err.status).toBe(422);
    expect(err.result.attempts[0].outcome).toBe('invalid_output');
    expect(g.files.size).toBe(0);
  });

  it('records a failed delete so the sweeper can catch it', async () => {
    const g = new FakeGemini({ accepts: ['audio/webm'], deleteFails: true });
    const r = await spike(webm, g);
    expect(r.attempts[0]!.geminiFileDeleted).toBe(false);
  });

  it('gives up with 415 when every format is rejected', async () => {
    const g = new FakeGemini({ accepts: [] });
    const err = await spike(webm, g).catch((e) => e);
    expect(err.status).toBe(415);
    expect(err.result.attempts).toHaveLength(2);
  });
});
