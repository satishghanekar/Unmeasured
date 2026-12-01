import { describe, expect, it } from 'vitest';
import { lastPlayableMp4Offset, readTopLevelBoxes } from '../../src/media/mp4';
import { ChunkRecoveryError, reassembleChunks, type RecordingChunk } from '../../src/services/chunkRecovery';
import { chromeChunks, concat, ffmpegDecode, fixture, hasFfmpeg, slice } from '../helpers';

const toChunks = (parts: Uint8Array[], mimeType: string, seqs = parts.map((_, i) => i)): RecordingChunk[] =>
  parts.map((data, i) => ({ sessionId: 's1', seq: seqs[i]!, mimeType, data }));

describe('reassembleChunks: Chrome WebM', () => {
  const parts = chromeChunks();
  const mime = 'audio/webm;codecs=opus';

  it('rebuilds a clean recording byte-for-byte', () => {
    const r = reassembleChunks(toChunks(parts, mime));
    expect(r.container).toBe('webm');
    expect(r.usedSeqs).toEqual([0, 1, 2, 3]);
    expect(r.bytes).toEqual(concat(parts));
    expect(r.trimmedBytes).toBe(0);
  });

  it.skipIf(!hasFfmpeg)('recovers the first chunks after the tab is killed and the file decodes', () => {
    const r = reassembleChunks(toChunks(parts.slice(0, 2), mime).reverse()); // arrives out of order
    expect(r.usedSeqs).toEqual([0, 1]);
    const d = ffmpegDecode(r.bytes, 'webm');
    expect(d.ok).toBe(true);
  });

  it('stops at a gap and reports the orphaned chunks', () => {
    const r = reassembleChunks(toChunks([parts[0]!, parts[1]!, parts[3]!], mime, [0, 1, 3]));
    expect(r.usedSeqs).toEqual([0, 1]);
    expect(r.orphanedSeqs).toEqual([3]);
    expect(r.warnings[0]).toMatch(/Gap after chunk 1/);
  });

  it('ignores duplicate writes of the same chunk', () => {
    const r = reassembleChunks(toChunks([parts[0]!, parts[0]!, parts[1]!], mime, [0, 0, 1]));
    expect(r.usedSeqs).toEqual([0, 1]);
    // Chrome's chunk boundaries fall mid-element, so the tail is trimmed by a few bytes.
    const joined = concat(parts.slice(0, 2));
    expect(r.bytes).toEqual(joined.subarray(0, r.bytes.length));
    expect(r.trimmedBytes).toBeLessThan(200);
  });

  it('cannot recover without chunk 0', () => {
    expect(() => reassembleChunks(toChunks(parts.slice(1), mime, [1, 2, 3]))).toThrow(ChunkRecoveryError);
  });

  it.skipIf(!hasFfmpeg)('trims a half-written final chunk to the last whole block', () => {
    const partial = parts[1]!.subarray(0, 5000);
    const r = reassembleChunks(toChunks([parts[0]!, partial], mime));
    expect(r.trimmedBytes).toBeGreaterThan(0);
    const d = ffmpegDecode(r.bytes, 'webm');
    expect(d.stderr).toBe('');
  });
});

describe('reassembleChunks: Safari-style fragmented MP4', () => {
  const mp4 = fixture('safari-like-fmp4.m4a');
  const mime = 'audio/mp4';

  it('has the init segment and several fragments', () => {
    const types = readTopLevelBoxes(mp4).map((b) => b.type);
    expect(types.slice(0, 2)).toEqual(['ftyp', 'moov']);
    expect(types.filter((t) => t === 'moof').length).toBeGreaterThan(2);
  });

  it.skipIf(!hasFfmpeg)('drops a trailing incomplete fragment so the file plays', () => {
    const blobs = slice(mp4, 3000); // MediaRecorder blobs ignore box boundaries
    const kept = blobs.slice(0, blobs.length - 2); // tab killed before the last two
    const r = reassembleChunks(toChunks(kept, mime));
    expect(r.container).toBe('mp4');
    expect(r.trimmedBytes).toBeGreaterThan(0);
    const d = ffmpegDecode(r.bytes, 'm4a');
    expect(d.ok).toBe(true);
    expect(d.durationSec).toBeGreaterThan(1);
    expect(d.durationSec).toBeLessThan(3.1);
  });

  it('refuses a recording whose moov never got written', () => {
    expect(lastPlayableMp4Offset(mp4.subarray(0, 40)).keep).toBe(0);
    expect(() => reassembleChunks(toChunks([mp4.subarray(0, 40)], mime))).toThrow(/not playable/);
  });
});

describe('reassembleChunks: Ogg', () => {
  it.skipIf(!hasFfmpeg)('trims to the last whole page', () => {
    const ogg = fixture('whatsapp-like.ogg');
    const r = reassembleChunks(toChunks(slice(ogg.subarray(0, ogg.length - 500), 1024), 'audio/ogg'));
    expect(r.container).toBe('ogg');
    expect(r.warnings).toEqual([]);
    expect(ffmpegDecode(r.bytes, 'ogg').ok).toBe(true);
  });
});
