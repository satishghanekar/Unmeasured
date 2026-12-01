/**
 * Crash-recovered chunk reassembly (SPEC §6, Phase 0 deliverable).
 *
 * The recorder calls MediaRecorder.start(timeslice) and persists each `dataavailable`
 * blob to the `recording_chunks` store as soon as it arrives. If the tab is killed
 * (iOS Safari does this aggressively), the chunks already on disk are reassembled here.
 *
 * MediaRecorder chunks are byte slices of one continuous stream, so the only valid
 * reassembly is "concatenate in sequence order, starting at seq 0, stopping at the first
 * gap". After concatenation the tail is trimmed to the last structurally complete unit
 * so every player (Safari's in particular) accepts the file.
 */
import { detectAudioFormat, type AudioContainer } from '../media/audioFormat';
import { EBML_ID, walkEbml } from '../media/ebml';
import { lastPlayableMp4Offset } from '../media/mp4';
import { readOggPages } from '../media/ogg';

export interface RecordingChunk {
  sessionId: string;
  seq: number;
  mimeType: string;
  data: Uint8Array;
}

export interface RecoveredRecording {
  sessionId: string;
  mimeType: string;
  container: AudioContainer;
  bytes: Uint8Array;
  /** Sequence numbers that made it into `bytes`. */
  usedSeqs: number[];
  /** Sequence numbers found on disk but unusable because an earlier chunk is missing. */
  orphanedSeqs: number[];
  /** Bytes removed from the tail to end on a complete unit. */
  trimmedBytes: number;
  warnings: string[];
}

export class ChunkRecoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChunkRecoveryError';
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Byte length of the longest prefix that ends on a complete WebM element. */
function lastCompleteWebmOffset(bytes: Uint8Array): { keep: number; blocks: number } {
  let keep = 0;
  let blocks = 0;
  for (const el of walkEbml(bytes)) {
    if (el.truncated) break;
    if (el.size !== null) {
      const end = el.dataStart + el.size;
      if (el.id === EBML_ID.SimpleBlock || el.id === EBML_ID.Block) blocks++;
      // Master elements we descend into are counted when their children complete.
      if (el.id !== EBML_ID.Cluster && el.id !== EBML_ID.Segment && el.id !== EBML_ID.BlockGroup) keep = Math.max(keep, end);
    } else {
      keep = Math.max(keep, el.dataStart);
    }
  }
  return { keep, blocks };
}

export function reassembleChunks(chunks: RecordingChunk[]): RecoveredRecording {
  if (chunks.length === 0) throw new ChunkRecoveryError('No chunks to recover');
  const sessionId = chunks[0]!.sessionId;
  if (chunks.some((c) => c.sessionId !== sessionId)) throw new ChunkRecoveryError('Chunks from more than one session');

  // Dedupe by seq: an outbox retry can write the same chunk twice.
  const bySeq = new Map<number, RecordingChunk>();
  for (const c of chunks) if (!bySeq.has(c.seq)) bySeq.set(c.seq, c);
  const seqs = [...bySeq.keys()].sort((a, b) => a - b);

  const warnings: string[] = [];
  if (seqs[0] !== 0) throw new ChunkRecoveryError(`Chunk 0 (container header) is missing; first chunk on disk is ${seqs[0]}`);

  const usedSeqs: number[] = [];
  for (const s of seqs) {
    if (s !== usedSeqs.length) break;
    usedSeqs.push(s);
  }
  const orphanedSeqs = seqs.slice(usedSeqs.length);
  if (orphanedSeqs.length) warnings.push(`Gap after chunk ${usedSeqs.length - 1}; dropped ${orphanedSeqs.length} later chunk(s)`);

  const joined = concat(usedSeqs.map((s) => bySeq.get(s)!.data));
  const format = detectAudioFormat(joined);
  const mimeType = bySeq.get(0)!.mimeType || format.mimeType;

  let keep = joined.length;
  switch (format.container) {
    case 'webm': {
      const r = lastCompleteWebmOffset(joined);
      if (r.blocks === 0) throw new ChunkRecoveryError('WebM recording has no complete audio blocks');
      keep = r.keep;
      break;
    }
    case 'mp4': {
      const r = lastPlayableMp4Offset(joined);
      if (r.keep === 0) throw new ChunkRecoveryError(`MP4 recording is not playable: ${r.reason}`);
      keep = r.keep;
      break;
    }
    case 'ogg': {
      const pages = readOggPages(joined);
      const last = pages[pages.length - 1];
      if (!last) throw new ChunkRecoveryError('Ogg recording has no complete pages');
      if (pages.some((p) => !p.crcOk)) warnings.push('Ogg page CRC mismatch');
      keep = last.offset + last.length;
      break;
    }
    default:
      throw new ChunkRecoveryError('Chunk 0 is not a recognised audio container');
  }

  return {
    sessionId,
    mimeType,
    container: format.container,
    bytes: keep === joined.length ? joined : joined.subarray(0, keep),
    usedSeqs,
    orphanedSeqs,
    trimmedBytes: joined.length - keep,
    warnings,
  };
}
