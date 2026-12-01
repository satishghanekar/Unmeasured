import { describe, expect, it } from 'vitest';
import { readOggPages } from '../../src/media/ogg';
import { opusPacketSamples, RemuxError, remuxWebmToOgg } from '../../src/media/webmToOgg';
import { chromeChunks, concat, ffmpegDecode, hasFfmpeg } from '../helpers';

const webm = concat(chromeChunks());

describe('remuxWebmToOgg (real Chrome MediaRecorder output)', () => {
  const r = remuxWebmToOgg(webm);

  it('produces well-formed Ogg pages', () => {
    const pages = readOggPages(r.ogg);
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.every((p) => p.crcOk)).toBe(true);
    expect(pages[0]!.flags & 0x02).toBe(0x02); // BOS
    expect(pages.at(-1)!.flags & 0x04).toBe(0x04); // EOS
    expect(pages.reduce((n, p) => n + p.length, 0)).toBe(r.ogg.length);
    // granule positions never go backwards
    const granules = pages.map((p) => p.granule).filter((g) => g >= 0n);
    expect([...granules].sort((a, b) => (a < b ? -1 : 1))).toEqual(granules);
  });

  it('keeps the whole duration', () => {
    expect(r.durationSec).toBeGreaterThan(3.5);
    expect(r.durationSec).toBeLessThan(4.5);
  });

  it.skipIf(!hasFfmpeg)('decodes cleanly with ffmpeg', () => {
    const d = ffmpegDecode(r.ogg, 'ogg');
    expect(d.stderr).toBe('');
    expect(d.ok).toBe(true);
    expect(Math.abs(d.durationSec - r.durationSec)).toBeLessThan(0.05);
  });

  it.skipIf(!hasFfmpeg)('remuxes a crash-truncated WebM up to the last whole block', () => {
    const cut = webm.subarray(0, Math.floor(webm.length * 0.6) + 7); // mid-block
    const t = remuxWebmToOgg(cut);
    expect(t.durationSec).toBeGreaterThan(1.5);
    expect(t.durationSec).toBeLessThan(r.durationSec);
    expect(ffmpegDecode(t.ogg, 'ogg').ok).toBe(true);
  });

  it('rejects input with no Opus track', () => {
    expect(() => remuxWebmToOgg(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80]))).toThrow(RemuxError);
  });
});

describe('opusPacketSamples', () => {
  it('reads frame size and count from the TOC byte', () => {
    expect(opusPacketSamples(new Uint8Array([(31 << 3) | 0]))).toBe(960); // CELT 20 ms, 1 frame
    expect(opusPacketSamples(new Uint8Array([(31 << 3) | 1]))).toBe(1920); // 2 frames
    expect(opusPacketSamples(new Uint8Array([(3 << 3) | 3, 3]))).toBe(2880 * 3); // SILK 60 ms x3
    expect(opusPacketSamples(new Uint8Array([(16 << 3) | 0]))).toBe(120); // CELT 2.5 ms
  });
});
