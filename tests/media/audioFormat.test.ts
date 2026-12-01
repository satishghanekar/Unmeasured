import { describe, expect, it } from 'vitest';
import { detectAudioFormat, geminiMimeCandidates } from '../../src/media/audioFormat';
import { chromeChunks, fixture } from '../helpers';

describe('detectAudioFormat', () => {
  it('recognises the three capture sources from bytes alone', () => {
    expect(detectAudioFormat(chromeChunks()[0]!).container).toBe('webm');
    expect(detectAudioFormat(fixture('safari-like-fmp4.m4a')).container).toBe('mp4');
    expect(detectAudioFormat(fixture('whatsapp-like.ogg')).container).toBe('ogg');
  });

  it('does not trust a non-header chunk', () => {
    expect(detectAudioFormat(chromeChunks()[2]!).container).toBe('unknown');
    expect(detectAudioFormat(new Uint8Array()).container).toBe('unknown');
  });

  it('tries audio/mp4 then video/mp4 for Safari recordings', () => {
    expect(geminiMimeCandidates('mp4')).toEqual(['audio/mp4', 'video/mp4']);
    expect(geminiMimeCandidates('unknown')).toEqual([]);
  });
});
