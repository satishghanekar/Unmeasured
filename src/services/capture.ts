/**
 * Capture-side persistence: recording sessions, crash recovery and turning finished
 * audio/scans into outbox uploads. Everything here survives a killed tab, because
 * every 5 s chunk is in IndexedDB before the next one starts (Phase 2 DoD).
 */
import { detectAudioFormat } from '../media/audioFormat';
import { getDb, type CaptureDraft, type CapturePart, type RecordingSession, type UnmeasuredDB } from '../db/cache';
import { enqueue, notifyEnqueued, outboxItem } from '../db/outbox';
import { ChunkRecoveryError, reassembleChunks } from './chunkRecovery';

/** MediaRecorder timeslice. SPEC: 5–10 s chunks. */
export const TIMESLICE_MS = 5000;
export const MAX_SCAN_PAGES = 5;

export async function activeDraft(vaultId: string, db: UnmeasuredDB = getDb()): Promise<CaptureDraft | undefined> {
  const drafts = await db.capture_drafts.where('vault_id').equals(vaultId).toArray();
  return drafts.filter((d) => d.status === 'collecting').sort((a, b) => b.created_at - a.created_at)[0];
}

export async function saveDraft(d: CaptureDraft, db: UnmeasuredDB = getDb()) {
  await db.capture_drafts.put(d);
}

const nextSegmentIndex = (d: CaptureDraft) => d.parts.filter((p) => p.kind === 'audio_segment').length;

/**
 * Finalizes a recording session: reassemble its chunks, queue the upload, add the part
 * to the capture draft and delete the chunks, all in one transaction (so a crash
 * mid-way can't lose the audio or queue it twice).
 */
export async function finalizeSession(
  sessionId: string,
  opts: { source: CapturePart['source']; durationSec?: number | null; label: string },
  db: UnmeasuredDB = getDb(),
): Promise<CapturePart> {
  const session = await db.recording_sessions.get(sessionId);
  if (!session) throw new ChunkRecoveryError('Recording session not found');
  const chunks = await db.recording_chunks.where('sessionId').equals(sessionId).toArray();
  const rec = reassembleChunks(chunks);
  const blob = new Blob([rec.bytes as Uint8Array<ArrayBuffer>], { type: rec.mimeType.split(';')[0] });
  const duration = opts.durationSec ?? rec.usedSeqs.length * (TIMESLICE_MS / 1000);
  const mediaId = crypto.randomUUID();

  const part = await db.transaction('rw', [db.upload_outbox, db.recording_chunks, db.recording_sessions, db.capture_drafts], async () => {
    const draft = await db.capture_drafts.get(session.recipe_id);
    const part: CapturePart = { media_id: mediaId, kind: 'audio_segment', source: opts.source, label: opts.label, duration_sec: duration, bytes: blob.size };
    const segment = draft ? nextSegmentIndex(draft) : session.segment_index;
    await db.upload_outbox.put(
      outboxItem({
        kind: 'media_upload',
        payload: { media_id: mediaId, vault_id: session.vault_id, recipe_id: session.recipe_id, media_type: 'audio_segment', segment_index: segment, offset_sec: null, duration_sec: duration },
        blob,
      }),
    );
    if (draft) await db.capture_drafts.put({ ...draft, parts: [...draft.parts, part] });
    await db.recording_chunks.where('sessionId').equals(sessionId).delete();
    await db.recording_sessions.delete(sessionId);
    return part;
  });
  notifyEnqueued();
  return part;
}

export interface InterruptedRecording {
  session: RecordingSession;
  chunks: number;
  approxSec: number;
}

/** Sessions with chunks on disk that no live recorder owns: the tab was killed mid-recording. */
export async function findInterrupted(liveSessionId: string | null, db: UnmeasuredDB = getDb()): Promise<InterruptedRecording[]> {
  const sessions = await db.recording_sessions.toArray();
  const out: InterruptedRecording[] = [];
  for (const s of sessions) {
    if (s.sessionId === liveSessionId) continue;
    const chunks = await db.recording_chunks.where('sessionId').equals(s.sessionId).count();
    if (chunks === 0) {
      await db.recording_sessions.delete(s.sessionId); // started but never produced audio
      continue;
    }
    out.push({ session: s, chunks, approxSec: chunks * (TIMESLICE_MS / 1000) });
  }
  return out;
}

export async function discardSession(sessionId: string, db: UnmeasuredDB = getDb()) {
  await db.transaction('rw', [db.recording_chunks, db.recording_sessions], async () => {
    await db.recording_chunks.where('sessionId').equals(sessionId).delete();
    await db.recording_sessions.delete(sessionId);
  });
}

/** WhatsApp voice notes and other audio files. Returns null for files that aren't audio we can read. */
export async function importAudioFile(draft: CaptureDraft, file: File, db: UnmeasuredDB = getDb()): Promise<CapturePart | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fmt = detectAudioFormat(bytes);
  if (fmt.container === 'unknown') return null;
  return addPart(draft, { kind: 'audio_segment', source: 'imported', label: file.name, duration_sec: null, blob: new Blob([bytes], { type: fmt.mimeType }) }, db);
}

export async function addScanPage(draft: CaptureDraft, file: Blob, label: string, db: UnmeasuredDB = getDb()): Promise<CapturePart | null> {
  const fresh = (await db.capture_drafts.get(draft.recipe_id)) ?? draft;
  if (fresh.parts.filter((p) => p.kind === 'scan_ocr_page').length >= MAX_SCAN_PAGES) return null;
  return addPart(draft, { kind: 'scan_ocr_page', source: 'scanned', label, duration_sec: null, blob: file }, db);
}

async function addPart(
  draft: CaptureDraft,
  p: { kind: CapturePart['kind']; source: CapturePart['source']; label: string; duration_sec: number | null; blob: Blob },
  db: UnmeasuredDB,
): Promise<CapturePart> {
  const mediaId = crypto.randomUUID();
  const part: CapturePart = { media_id: mediaId, kind: p.kind, source: p.source, label: p.label, duration_sec: p.duration_sec, bytes: p.blob.size };
  await db.transaction('rw', [db.upload_outbox, db.capture_drafts], async () => {
    const fresh = (await db.capture_drafts.get(draft.recipe_id)) ?? draft;
    const index = p.kind === 'audio_segment' ? nextSegmentIndex(fresh) : fresh.parts.filter((x) => x.kind === 'scan_ocr_page').length;
    await db.upload_outbox.put(
      outboxItem({
        kind: 'media_upload',
        payload: { media_id: mediaId, vault_id: draft.vault_id, recipe_id: draft.recipe_id, media_type: p.kind, segment_index: index, offset_sec: null, duration_sec: p.duration_sec },
        blob: p.blob,
      }),
    );
    await db.capture_drafts.put({ ...fresh, parts: [...fresh.parts, part] });
  });
  notifyEnqueued();
  return part;
}

export function captureModeFor(parts: CapturePart[]): 'voice' | 'ocr' | 'voice_plus_ocr' | 'import' {
  const audio = parts.filter((p) => p.kind === 'audio_segment');
  const scans = parts.some((p) => p.kind === 'scan_ocr_page');
  if (audio.length && scans) return 'voice_plus_ocr';
  if (scans) return 'ocr';
  return audio.length > 0 && audio.every((p) => p.source === 'imported') ? 'import' : 'voice';
}

/** "Write up this recipe": queue the extraction and close the capture. */
export async function submitDraft(draft: CaptureDraft, db: UnmeasuredDB = getDb()): Promise<string> {
  const jobId = crypto.randomUUID();
  await db.capture_drafts.put({ ...draft, status: 'submitted' });
  await enqueue({ kind: 'extract_request', payload: { recipe_id: draft.recipe_id, job_id: jobId, capture_mode: captureModeFor(draft.parts) } }, db);
  return jobId;
}

/** Consent wording versions; bump when the on-screen text changes (stored on each consent row). */
export const CONSENT_VERSIONS = { keeper: 'keeper-consent-v1', self: 'self-ai-disclosure-v1' } as const;

export interface StartCaptureInput {
  vaultId: string;
  mode: CaptureDraft['mode'];
  cookName: string;
  title: string;
  languages: string[];
}

/**
 * After consent: mint the recipe and consent ids on the device and queue both, so the
 * cook can start talking straight away, even offline.
 */
export async function startCapture(i: StartCaptureInput, db: UnmeasuredDB = getDb()): Promise<CaptureDraft> {
  const draft: CaptureDraft = {
    recipe_id: crypto.randomUUID(),
    vault_id: i.vaultId,
    mode: i.mode,
    cook_name: i.cookName.trim(),
    title: i.title.trim(),
    languages: i.languages,
    consent_id: crypto.randomUUID(),
    parts: [],
    status: 'collecting',
    created_at: Date.now(),
  };
  await db.transaction('rw', [db.upload_outbox, db.capture_drafts], async () => {
    await db.upload_outbox.put(
      outboxItem({
        kind: 'recipe_create',
        payload: {
          id: draft.recipe_id,
          vault_id: draft.vault_id,
          title: draft.title,
          cook_name: draft.cook_name || null,
          original_languages: draft.languages,
          capture_mode: 'voice', // corrected when the write-up starts
        },
      }),
    );
    await db.upload_outbox.put(
      outboxItem({
        kind: 'consent',
        payload: {
          id: draft.consent_id,
          vault_id: draft.vault_id,
          recipe_id: draft.recipe_id,
          person_recorded: draft.cook_name,
          consent_text_version: CONSENT_VERSIONS[draft.mode],
        },
      }),
    );
    await db.capture_drafts.put(draft);
  });
  notifyEnqueued();
  return draft;
}

/**
 * "Start over": drop everything for this capture that hasn't left the device. Anything
 * already uploaded stays in the vault as an empty draft the family can delete later.
 */
export async function discardCapture(recipeId: string, db: UnmeasuredDB = getDb()) {
  await db.transaction('rw', [db.upload_outbox, db.capture_drafts, db.recording_sessions, db.recording_chunks], async () => {
    await db.upload_outbox.filter((i) => i.recipe_id === recipeId).delete();
    const sessions = await db.recording_sessions.where('recipe_id').equals(recipeId).primaryKeys();
    for (const s of sessions) await db.recording_chunks.where('sessionId').equals(s).delete();
    await db.recording_sessions.where('recipe_id').equals(recipeId).delete();
    await db.capture_drafts.delete(recipeId);
  });
  notifyEnqueued();
}
