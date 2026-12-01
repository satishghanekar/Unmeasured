// @vitest-environment jsdom
/**
 * Phase 2 DoD: killing the tab mid-recording recovers all prior chunks.
 * Uses real Chromium MediaRecorder chunks (tests/fixtures/chrome-webm, from Phase 0).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { UnmeasuredDB, type CaptureDraft } from '../../src/db/cache';
import { addScanPage, captureModeFor, discardSession, findInterrupted, finalizeSession, importAudioFile, MAX_SCAN_PAGES, submitDraft } from '../../src/services/capture';
import { reassembleChunks } from '../../src/services/chunkRecovery';
import { chromeChunks, fixture } from '../helpers';

let db: UnmeasuredDB;
let n = 0;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

beforeEach(async () => {
  db = new UnmeasuredDB(`capture-${++n}`);
  await db.open();
});

function draft(over: Partial<CaptureDraft> = {}): CaptureDraft {
  return { recipe_id: 'r1', vault_id: 'v1', mode: 'keeper', cook_name: 'Aaji', title: '', languages: ['mr'], consent_id: 'c1', parts: [], status: 'collecting', created_at: 1, ...over };
}

/** What AudioRecorder leaves on disk if the tab dies after N chunks. */
async function simulateKilledTab(sessionId: string, chunks: Uint8Array[]) {
  await db.recording_sessions.put({ sessionId, recipe_id: 'r1', vault_id: 'v1', segment_index: 0, mimeType: 'audio/webm;codecs=opus', started_at: 1 });
  await db.recording_chunks.bulkPut(chunks.map((data, seq) => ({ sessionId, seq, mimeType: 'audio/webm;codecs=opus', data, created_at: seq })));
}

describe('crash recovery', () => {
  it('finds a killed recording and recovers every chunk into one upload', async () => {
    await db.capture_drafts.put(draft());
    const chunks = chromeChunks();
    await simulateKilledTab('s1', chunks);

    const found = await findInterrupted(null, db);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ chunks: chunks.length, approxSec: chunks.length * 5 });

    const part = await finalizeSession('s1', { source: 'recovered', label: 'Recovered' }, db);
    const expected = reassembleChunks(chunks.map((data, seq) => ({ sessionId: 's1', seq, mimeType: 'audio/webm', data })));
    expect(expected.usedSeqs).toEqual(chunks.map((_, i) => i)); // ALL prior chunks used
    expect(part.bytes).toBe(expected.bytes.length);

    const [item] = await db.upload_outbox.toArray();
    expect(item).toMatchObject({ kind: 'media_upload', recipe_id: 'r1', payload: { media_type: 'audio_segment', segment_index: 0 } });
    expect(item!.blob).toBeTruthy(); // fake-indexeddb clones Blobs without size under jsdom; part.bytes checked above
    expect(await db.recording_chunks.count()).toBe(0);
    expect(await db.recording_sessions.count()).toBe(0);
    expect((await db.capture_drafts.get('r1'))!.parts).toEqual([part]);
  });

  it('a session still being recorded in this tab is not reported as interrupted', async () => {
    await simulateKilledTab('live', chromeChunks().slice(0, 1));
    expect(await findInterrupted('live', db)).toEqual([]);
  });

  it('sessions that never produced audio are cleaned up silently', async () => {
    await db.recording_sessions.put({ sessionId: 'empty', recipe_id: 'r1', vault_id: 'v1', segment_index: 0, mimeType: 'audio/webm', started_at: 1 });
    expect(await findInterrupted(null, db)).toEqual([]);
    expect(await db.recording_sessions.count()).toBe(0);
  });

  it('refuses to finalize without chunk 0 and leaves the data for the user to decide', async () => {
    await simulateKilledTab('broken', chromeChunks());
    await db.recording_chunks.delete(['broken', 0]);
    await expect(finalizeSession('broken', { source: 'recovered', label: 'x' }, db)).rejects.toThrow(/Chunk 0/);
    expect(await db.recording_chunks.count()).toBe(chromeChunks().length - 1);
    await discardSession('broken', db);
    expect(await db.recording_chunks.count()).toBe(0);
  });

  it('a second recording becomes segment 1', async () => {
    await db.capture_drafts.put(draft());
    await simulateKilledTab('a', chromeChunks());
    await finalizeSession('a', { source: 'recorded', label: 'Part 1' }, db);
    await simulateKilledTab('b', chromeChunks());
    await finalizeSession('b', { source: 'recorded', label: 'Part 2' }, db);
    const items = await db.upload_outbox.orderBy('created_at').toArray();
    expect(items.map((i) => (i.payload as { segment_index: number }).segment_index)).toEqual([0, 1]);
  });
});

describe('imports, scans and submit', () => {
  it('imports WhatsApp-style Ogg voice notes and rejects non-audio files', async () => {
    const d = draft();
    await db.capture_drafts.put(d);
    const ok = await importAudioFile(d, new File([fixture('whatsapp-like.ogg') as Uint8Array<ArrayBuffer>], 'PTT-20261201-WA0003.opus'), db);
    expect(ok).toMatchObject({ kind: 'audio_segment', source: 'imported', label: 'PTT-20261201-WA0003.opus' });
    expect(await importAudioFile(d, new File(['hello'], 'notes.txt'), db)).toBeNull();
    expect(await db.upload_outbox.count()).toBe(1);
  });

  it(`caps scans at ${MAX_SCAN_PAGES} pages`, async () => {
    const d = draft();
    await db.capture_drafts.put(d);
    for (let i = 0; i < MAX_SCAN_PAGES; i++) expect(await addScanPage(d, new Blob([JPEG]), `Page ${i + 1}`, db)).not.toBeNull();
    expect(await addScanPage(d, new Blob([JPEG]), 'Page 6', db)).toBeNull();
    const pages = (await db.upload_outbox.toArray()).map((i) => (i.payload as { segment_index: number; media_type: string }));
    expect(pages.every((p) => p.media_type === 'scan_ocr_page')).toBe(true);
    expect(pages.map((p) => p.segment_index).sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('derives capture_mode and queues the write-up after every upload', async () => {
    expect(captureModeFor([])).toBe('voice');
    expect(captureModeFor([{ kind: 'audio_segment', source: 'imported' } as never])).toBe('import');
    expect(captureModeFor([{ kind: 'audio_segment', source: 'recorded' } as never, { kind: 'scan_ocr_page', source: 'scanned' } as never])).toBe('voice_plus_ocr');
    expect(captureModeFor([{ kind: 'scan_ocr_page', source: 'scanned' } as never])).toBe('ocr');

    const d = draft();
    await db.capture_drafts.put(d);
    await addScanPage(d, new Blob([JPEG]), 'Page 1', db);
    await submitDraft((await db.capture_drafts.get('r1'))!, db);
    const items = await db.upload_outbox.orderBy('created_at').toArray();
    expect(items.map((i) => i.kind)).toEqual(['media_upload', 'extract_request']);
    expect(items[1]!.payload).toMatchObject({ capture_mode: 'ocr' });
    expect((await db.capture_drafts.get('r1'))!.status).toBe('submitted');
  });
});
