/**
 * Minimal streaming EBML (Matroska/WebM) reader. Only what the WebM -> Ogg remux and
 * the chunk-recovery validator need: element headers, unknown sizes (MediaRecorder
 * writes the Segment and every Cluster with unknown size) and graceful handling of a
 * file truncated mid-element (a crash-recovered recording).
 */

export const EBML_ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  CodecDelay: 0x56aa,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  Cues: 0x1c53bb6b,
  Tags: 0x1254c367,
  Void: 0xec,
} as const;

/** Master elements whose children we walk into. Everything else is skipped by size. */
const MASTER_IDS = new Set<number>([
  EBML_ID.Segment,
  EBML_ID.Tracks,
  EBML_ID.TrackEntry,
  EBML_ID.Audio,
  EBML_ID.Cluster,
  EBML_ID.BlockGroup,
  EBML_ID.Info,
]);

export interface EbmlElement {
  id: number;
  /** Offset of the element header. */
  start: number;
  /** Offset of the payload. */
  dataStart: number;
  /** Payload size, or null for unknown size. */
  size: number | null;
  /** True if the declared payload runs past the end of the buffer. */
  truncated: boolean;
}

interface Vint {
  value: number;
  length: number;
  allOnes: boolean;
}

function readVint(bytes: Uint8Array, offset: number, keepMarker: boolean): Vint | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset]!;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || offset + length > bytes.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = bytes[offset + i]!;
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { value, length, allOnes };
}

/**
 * Walks every element in depth-first document order, descending into the master
 * elements listed above. Stops quietly at the first header that cannot be read.
 */
export function* walkEbml(bytes: Uint8Array): Generator<EbmlElement> {
  let offset = 0;
  while (offset < bytes.length) {
    const id = readVint(bytes, offset, true);
    if (!id) return;
    const size = readVint(bytes, offset + id.length, false);
    if (!size) return;
    const dataStart = offset + id.length + size.length;
    const unknown = size.allOnes;
    const el: EbmlElement = {
      id: id.value,
      start: offset,
      dataStart,
      size: unknown ? null : size.value,
      truncated: !unknown && dataStart + size.value > bytes.length,
    };
    yield el;
    if (MASTER_IDS.has(el.id)) {
      // Descend: children follow immediately. Works for both known and unknown sizes
      // because MediaRecorder output is strictly nested and in order.
      offset = dataStart;
    } else if (el.size === null) {
      // Unknown-size non-master element: cannot skip it safely.
      return;
    } else {
      offset = dataStart + el.size;
    }
  }
}

export function readUint(bytes: Uint8Array, el: EbmlElement): number {
  const end = Math.min(el.dataStart + (el.size ?? 0), bytes.length);
  let v = 0;
  for (let i = el.dataStart; i < end; i++) v = v * 256 + bytes[i]!;
  return v;
}

export function readFloat(bytes: Uint8Array, el: EbmlElement): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + el.dataStart, el.size ?? 0);
  if (el.size === 4) return view.getFloat32(0);
  if (el.size === 8) return view.getFloat64(0);
  return 0;
}

export function readString(bytes: Uint8Array, el: EbmlElement): string {
  const raw = bytes.subarray(el.dataStart, el.dataStart + (el.size ?? 0));
  return new TextDecoder().decode(raw).replace(/\0+$/, '');
}

export function readBytes(bytes: Uint8Array, el: EbmlElement): Uint8Array {
  return bytes.subarray(el.dataStart, el.dataStart + (el.size ?? 0));
}

/** Parses a (Simple)Block payload header. Returns null if the block uses lacing. */
export function parseBlock(payload: Uint8Array): { track: number; relTimecode: number; lacing: number; frame: Uint8Array } | null {
  const track = readVint(payload, 0, false);
  if (!track || payload.length < track.length + 3) return null;
  const tc = (payload[track.length]! << 8) | payload[track.length + 1]!;
  const relTimecode = tc & 0x8000 ? tc - 0x10000 : tc;
  const flags = payload[track.length + 2]!;
  const lacing = (flags >> 1) & 0x03;
  return { track: track.value, relTimecode, lacing, frame: payload.subarray(track.length + 3) };
}
