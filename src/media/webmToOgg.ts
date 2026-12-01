/**
 * Pure-JS WebM (Opus) -> Ogg Opus remux. No re-encoding: the Opus packets from the
 * WebM SimpleBlocks are re-wrapped into Ogg pages with RFC 7845 headers.
 *
 * This is the Phase 0 fallback for when Gemini rejects audio/webm. It runs inside the
 * Worker (no ffmpeg, no WASM) and tolerates crash-truncated input: whatever whole
 * blocks exist are kept.
 */
import { EBML_ID, parseBlock, readBytes, readFloat, readString, readUint, walkEbml } from './ebml';
import { OggWriter } from './ogg';

export class RemuxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RemuxError';
  }
}

interface OpusTrack {
  number: number;
  codecPrivate: Uint8Array | null;
  codecDelayNs: number;
  sampleRate: number;
  channels: number;
}

export interface RemuxResult {
  ogg: Uint8Array;
  packets: number;
  /** Duration in seconds derived from Opus TOC bytes (48 kHz granule clock). */
  durationSec: number;
}

/** Samples per frame at 48 kHz for each of the 32 Opus TOC configurations. */
function opusFrameSamples(config: number): number {
  if (config < 12) return [480, 960, 1920, 2880][config & 3]!; // SILK 10/20/40/60 ms
  if (config < 16) return [480, 960][config & 1]!; // Hybrid 10/20 ms
  return [120, 240, 480, 960][config & 3]!; // CELT 2.5/5/10/20 ms
}

export function opusPacketSamples(packet: Uint8Array): number {
  if (packet.length === 0) return 0;
  const toc = packet[0]!;
  const perFrame = opusFrameSamples(toc >> 3);
  const code = toc & 0x03;
  let frames: number;
  if (code === 0) frames = 1;
  else if (code === 3) frames = packet.length > 1 ? packet[1]! & 0x3f : 0;
  else frames = 2;
  return perFrame * frames;
}

function buildOpusHead(track: OpusTrack): Uint8Array {
  // Use the encoder's own OpusHead when MediaRecorder supplied one (Chrome does).
  if (track.codecPrivate && track.codecPrivate.length >= 19 && new TextDecoder().decode(track.codecPrivate.subarray(0, 8)) === 'OpusHead') {
    return track.codecPrivate;
  }
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set(new TextEncoder().encode('OpusHead'), 0);
  head[8] = 1; // version
  head[9] = track.channels;
  view.setUint16(10, Math.round((track.codecDelayNs * 48000) / 1e9), true); // pre-skip
  view.setUint32(12, track.sampleRate, true);
  view.setInt16(16, 0, true); // output gain
  head[18] = 0; // channel mapping family 0 (mono/stereo)
  if (track.channels > 2) throw new RemuxError('Multichannel Opus without CodecPrivate is not supported');
  return head;
}

function buildOpusTags(): Uint8Array {
  const vendor = new TextEncoder().encode('unmeasured-remux');
  const tags = new Uint8Array(8 + 4 + vendor.length + 4);
  const view = new DataView(tags.buffer);
  tags.set(new TextEncoder().encode('OpusTags'), 0);
  view.setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  view.setUint32(12 + vendor.length, 0, true); // zero user comments
  return tags;
}

export function remuxWebmToOgg(webm: Uint8Array, serial = 0x554d5244 /* "UMRD" */): RemuxResult {
  const tracks: OpusTrack[] = [];
  let current: OpusTrack | null = null;
  let codecId = '';
  const opusTrackNumbers = new Set<number>();
  const packets: Uint8Array[] = [];

  for (const el of walkEbml(webm)) {
    // Never read past the buffer; a truncated trailing element is simply dropped.
    if (el.truncated) break;
    switch (el.id) {
      case EBML_ID.TrackEntry:
        if (current && codecId === 'A_OPUS') {
          tracks.push(current);
          opusTrackNumbers.add(current.number);
        }
        current = { number: 0, codecPrivate: null, codecDelayNs: 0, sampleRate: 48000, channels: 1 };
        codecId = '';
        break;
      case EBML_ID.TrackNumber:
        if (current) current.number = readUint(webm, el);
        break;
      case EBML_ID.CodecID:
        codecId = readString(webm, el);
        break;
      case EBML_ID.CodecPrivate:
        if (current) current.codecPrivate = readBytes(webm, el).slice();
        break;
      case EBML_ID.CodecDelay:
        if (current) current.codecDelayNs = readUint(webm, el);
        break;
      case EBML_ID.SamplingFrequency:
        if (current) current.sampleRate = Math.round(readFloat(webm, el)) || 48000;
        break;
      case EBML_ID.Channels:
        if (current) current.channels = readUint(webm, el);
        break;
      case EBML_ID.Cluster:
        // First cluster closes the Tracks section.
        if (current && codecId === 'A_OPUS') {
          tracks.push(current);
          opusTrackNumbers.add(current.number);
        }
        current = null;
        break;
      case EBML_ID.SimpleBlock:
      case EBML_ID.Block: {
        const block = parseBlock(readBytes(webm, el));
        if (!block || !opusTrackNumbers.has(block.track)) break;
        if (block.lacing !== 0) throw new RemuxError('Laced WebM blocks are not supported (MediaRecorder does not produce them)');
        packets.push(block.frame.slice());
        break;
      }
    }
  }
  if (current && codecId === 'A_OPUS') tracks.push(current);

  const track = tracks[0];
  if (!track) throw new RemuxError('No Opus audio track found in WebM');
  if (packets.length === 0) throw new RemuxError('WebM contains no Opus packets');

  const writer = new OggWriter(serial);
  const head = buildOpusHead(track);
  writer.writeHeaderPacket(head);
  writer.writeHeaderPacket(buildOpusTags());

  let granule = 0n;
  for (const p of packets) {
    granule += BigInt(opusPacketSamples(p));
    writer.addPacket({ data: p, granule });
  }
  const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true);
  return {
    ogg: writer.finish(),
    packets: packets.length,
    durationSec: Math.max(0, Number(granule) - preSkip) / 48000,
  };
}
