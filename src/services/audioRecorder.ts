/**
 * MediaRecorder in timeslice mode (SPEC §1 services/AudioRecorder). Every 5 s chunk is
 * written to IndexedDB as it arrives, so killing the tab loses at most the last few
 * seconds. Single-tap start/stop; no hold-to-talk (SPEC §3).
 *
 * Chunk saves are deliberately silent: nothing here touches an aria-live region
 * (SPEC §3 anti-spam rule).
 */
import { getDb, type UnmeasuredDB } from '../db/cache';
import { finalizeSession, TIMESLICE_MS } from './capture';
import { WakeLock } from './wakeLock';
import type { CapturePart } from '../db/cache';

export function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  // Chrome/Android: WebM Opus. Safari: MP4/AAC. Firefox: Ogg Opus.
  for (const m of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

export function recordingSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
}

export interface RecorderTarget {
  recipeId: string;
  vaultId: string;
  segmentIndex: number;
  label: string;
}

export class AudioRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private seq = 0;
  private pendingWrites: Promise<unknown>[] = [];
  private startedAt = 0;
  private readonly wake = new WakeLock();
  sessionId: string | null = null;
  /** Last chunk write failure (e.g. storage full). Surfaced by the UI, never thrown mid-recording. */
  storageError: string | null = null;

  constructor(private readonly db: UnmeasuredDB = getDb()) {}

  get recording(): boolean {
    return this.recorder?.state === 'recording';
  }

  get elapsedSec(): number {
    return this.startedAt ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  async start(target: RecorderTarget): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const mimeType = pickRecorderMimeType();
    const recorder = new MediaRecorder(this.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48_000 });
    const sessionId = crypto.randomUUID();
    const actualMime = recorder.mimeType || mimeType || 'audio/webm';
    await this.db.recording_sessions.put({
      sessionId,
      recipe_id: target.recipeId,
      vault_id: target.vaultId,
      segment_index: target.segmentIndex,
      mimeType: actualMime,
      started_at: Date.now(),
    });
    this.sessionId = sessionId;
    this.seq = 0;
    this.pendingWrites = [];
    this.storageError = null;
    recorder.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      const seq = this.seq++; // assigned synchronously so order is kept
      const write = ev.data
        .arrayBuffer()
        .then((buf) => this.db.recording_chunks.put({ sessionId, seq, mimeType: actualMime, data: new Uint8Array(buf), created_at: Date.now() }))
        .catch((e: unknown) => {
          this.storageError = e instanceof Error ? e.message : String(e);
        });
      this.pendingWrites.push(write);
    };
    this.recorder = recorder;
    recorder.start(TIMESLICE_MS);
    this.startedAt = performance.now();
    await this.wake.request();
  }

  /** Stops, waits for the final chunk to hit disk, then queues the recording for upload. */
  async stop(label: string): Promise<CapturePart> {
    const recorder = this.recorder;
    const sessionId = this.sessionId;
    if (!recorder || !sessionId) throw new Error('Not recording');
    const duration = this.elapsedSec;
    await new Promise<void>((resolve) => {
      recorder.addEventListener('stop', () => resolve(), { once: true });
      recorder.stop();
    });
    await Promise.all(this.pendingWrites);
    this.cleanup();
    return finalizeSession(sessionId, { source: 'recorded', durationSec: duration, label }, this.db);
  }

  /** Tear down without finalizing (component unmount). Chunks stay on disk for recovery. */
  abandon() {
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      /* ignore */
    }
    this.cleanup();
  }

  private cleanup() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
    this.sessionId = null;
    this.startedAt = 0;
    void this.wake.release();
  }
}
