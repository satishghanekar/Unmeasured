/**
 * Phase 0 recorder test page. Bundled by `npm run spike:build` into workers/public.
 *
 * Records with MediaRecorder in timeslice mode, writes every chunk to IndexedDB the
 * moment it arrives, and on the next page load offers to recover any session that never
 * reached "stopped" (i.e. the tab was killed). Recovered audio can be played locally and
 * sent through the Worker -> R2 -> Gemini pipeline.
 */
import { reassembleChunks, type RecordingChunk } from '../src/services/chunkRecovery';

const DB_NAME = 'unmeasured-spike';
/** Our buffers are never shared; narrows the type for fetch/Blob. */
const ab = (u: Uint8Array) => u as Uint8Array<ArrayBuffer>;
const params = new URLSearchParams(location.search);
const TIMESLICE_MS = Number(params.get('slice') ?? 5000); // SPEC: 5–10 s chunks

interface SessionRow {
  sessionId: string;
  mimeType: string;
  startedAt: number;
  status: 'recording' | 'stopped';
  chunkCount: number;
}

// ---------- IndexedDB ----------
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      const chunks = db.createObjectStore('recording_chunks', { keyPath: ['sessionId', 'seq'] });
      chunks.createIndex('bySession', 'sessionId');
      db.createObjectStore('sessions', { keyPath: 'sessionId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// ---------- UI helpers ----------
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const log = (msg: string, data?: unknown) => {
  const out = $('log');
  out.textContent = `${new Date().toLocaleTimeString()} ${msg}${data === undefined ? '' : '\n' + JSON.stringify(data, null, 2)}\n\n` + out.textContent;
};

const tokenInput = $<HTMLInputElement>('token');
try {
  tokenInput.value = localStorage.getItem('unmeasured:spike_token') ?? '';
} catch {
  /* storage blocked */
}
tokenInput.addEventListener('change', () => {
  try {
    localStorage.setItem('unmeasured:spike_token', tokenInput.value);
  } catch {
    /* ignore */
  }
});
const auth = () => ({ authorization: `Bearer ${tokenInput.value}` });

// ---------- Recording ----------
let db: IDBDatabase;
let recorder: MediaRecorder | null = null;
let wakeLock: { release(): Promise<void> } | null = null;

function pickMimeType(): string {
  for (const m of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

async function start() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } });
  const mimeType = pickMimeType();
  recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const session: SessionRow = {
    sessionId: crypto.randomUUID(),
    mimeType: recorder.mimeType || mimeType,
    startedAt: Date.now(),
    status: 'recording',
    chunkCount: 0,
  };
  await tx(db, ['sessions'], 'readwrite', (t) => t.objectStore('sessions').put(session));
  let seq = 0;
  // Writes are chained so chunks land in order even if IndexedDB is slow.
  let writes = Promise.resolve();
  recorder.ondataavailable = (e) => {
    if (e.data.size === 0) return;
    const mySeq = seq++;
    writes = writes.then(async () => {
      const data = new Uint8Array(await e.data.arrayBuffer());
      session.chunkCount = mySeq + 1;
      await tx(db, ['recording_chunks', 'sessions'], 'readwrite', (t) => {
        t.objectStore('recording_chunks').put({ sessionId: session.sessionId, seq: mySeq, mimeType: session.mimeType, data, savedAt: Date.now() });
        t.objectStore('sessions').put(session);
      });
      // Deliberately silent: no aria-live on routine chunk saves (SPEC §3).
      $('chunks').textContent = `${session.chunkCount} chunk(s) saved`;
    });
  };
  recorder.onstop = async () => {
    await writes;
    stream.getTracks().forEach((t) => t.stop());
    session.status = 'stopped';
    await tx(db, ['sessions'], 'readwrite', (t) => t.objectStore('sessions').put(session));
    await wakeLock?.release().catch(() => {});
    wakeLock = null;
    log(`Stopped ${session.sessionId} (${session.mimeType}, ${session.chunkCount} chunks)`);
    await renderSessions();
  };
  recorder.start(TIMESLICE_MS);
  try {
    wakeLock = await (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null;
  } catch {
    /* wake lock is best effort */
  }
  log(`Recording ${session.sessionId} as ${session.mimeType}, ${TIMESLICE_MS} ms chunks`);
}

const toggle = $<HTMLButtonElement>('toggle');
toggle.addEventListener('click', async () => {
  if (recorder && recorder.state === 'recording') {
    recorder.stop();
    toggle.textContent = 'Start recording';
    toggle.setAttribute('aria-pressed', 'false');
  } else {
    try {
      await start();
      toggle.textContent = 'Stop recording';
      toggle.setAttribute('aria-pressed', 'true');
    } catch (e) {
      log(`Could not start: ${e}`);
    }
  }
});

// ---------- Recovery / upload ----------
async function loadChunks(sessionId: string): Promise<RecordingChunk[]> {
  const rows = (await tx(db, ['recording_chunks'], 'readonly', (t) => t.objectStore('recording_chunks').index('bySession').getAll(sessionId))) as RecordingChunk[];
  return rows ?? [];
}

async function uploadAndExtract(bytes: Uint8Array, mimeType: string, source: string, forceRemux: boolean) {
  log(`Uploading ${bytes.length} bytes (${mimeType})…`);
  const up = await fetch(`/spike/upload?source=${encodeURIComponent(source)}`, {
    method: 'POST',
    headers: { ...auth(), 'content-type': mimeType || 'application/octet-stream' },
    body: ab(bytes),
  });
  const upJson = await up.json();
  log(`Upload ${up.status}`, upJson);
  if (!up.ok) return;
  const player = $<HTMLAudioElement>('player');
  player.src = `/spike/media/${encodeURIComponent(upJson.key)}?token=${encodeURIComponent(tokenInput.value)}`;
  log('Extracting with Gemini (can take a minute)…');
  const ex = await fetch('/spike/extract', {
    method: 'POST',
    headers: { ...auth(), 'content-type': 'application/json' },
    body: JSON.stringify({ key: upJson.key, forceRemux }),
  });
  log(`Extract ${ex.status}`, await ex.json());
}

async function renderSessions() {
  const list = $('sessions');
  list.innerHTML = '';
  const sessions = ((await tx(db, ['sessions'], 'readonly', (t) => t.objectStore('sessions').getAll())) as SessionRow[]) ?? [];
  if (sessions.length === 0) list.textContent = 'No saved recordings.';
  for (const s of sessions.sort((a, b) => b.startedAt - a.startedAt)) {
    const li = document.createElement('li');
    const crashed = s.status === 'recording' && recorder?.state !== 'recording';
    li.innerHTML = `<strong>${new Date(s.startedAt).toLocaleString()}</strong> · ${s.mimeType} · ${s.chunkCount} chunk(s) · ${crashed ? '<em>interrupted (recoverable)</em>' : s.status}<br>`;
    const button = (label: string, fn: () => Promise<void>) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', () => fn().catch((e) => log(`${label} failed: ${e}`)));
      li.append(b, ' ');
    };
    const recover = async () => {
      const r = reassembleChunks(await loadChunks(s.sessionId));
      log(`Recovered ${s.sessionId}`, { container: r.container, bytes: r.bytes.length, usedSeqs: r.usedSeqs, orphanedSeqs: r.orphanedSeqs, trimmedBytes: r.trimmedBytes, warnings: r.warnings });
      return r;
    };
    button('Recover & play', async () => {
      const r = await recover();
      const player = $<HTMLAudioElement>('player');
      player.src = URL.createObjectURL(new Blob([ab(r.bytes)], { type: r.mimeType }));
      await player.play().catch(() => {});
    });
    button('Download', async () => {
      const r = await recover();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([ab(r.bytes)], { type: r.mimeType }));
      a.download = `recovered-${s.sessionId}.${r.container === 'mp4' ? 'm4a' : r.container}`;
      a.click();
    });
    button('Upload & extract', async () => {
      const r = await recover();
      await uploadAndExtract(r.bytes, r.mimeType, `recorder:${crashed ? 'recovered' : 'clean'}`, false);
    });
    if (s.mimeType.includes('webm')) {
      button('…forcing Ogg remux', async () => {
        const r = await recover();
        await uploadAndExtract(r.bytes, r.mimeType, 'recorder:remux', true);
      });
    }
    button('Delete', async () => {
      await tx(db, ['recording_chunks', 'sessions'], 'readwrite', (t) => {
        t.objectStore('recording_chunks').delete(IDBKeyRange.bound([s.sessionId, 0], [s.sessionId, Number.MAX_SAFE_INTEGER]));
        t.objectStore('sessions').delete(s.sessionId);
      });
      await renderSessions();
    });
    list.append(li);
  }
}

$<HTMLInputElement>('import').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  await uploadAndExtract(new Uint8Array(await file.arrayBuffer()), file.type, `import:${file.name}`, false).catch((err) => log(`Import failed: ${err}`));
});

$('caps').textContent = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
  .map((m) => `${m}: ${typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m) ? 'yes' : 'no'}`)
  .join(' · ');

openDb().then(async (d) => {
  db = d;
  await renderSessions();
});
