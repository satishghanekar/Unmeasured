// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';
import { getDb, type CaptureDraft } from '../../src/db/cache';
import { setDemoRole } from '../../src/demo/demoRepo';
import i18n, { initI18n } from '../../src/i18n';
import { chromeChunks } from '../helpers';
import { seriousViolations } from './axe';

/** MediaRecorder stand-in that replays real Chrome WebM chunks. */
class FakeMediaRecorder extends EventTarget {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = (m: string) => m.startsWith('audio/webm');
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((ev: { data: { size: number; arrayBuffer(): Promise<ArrayBuffer> } }) => void) | null = null;
  private chunks = chromeChunks();
  private sent = 0;
  constructor() {
    super();
    FakeMediaRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
  }
  /** What the browser does every timeslice. */
  emit(n: number) {
    for (let i = 0; i < n && this.sent < this.chunks.length - 1; i++) this.push(this.chunks[this.sent++]!);
  }
  stop() {
    while (this.sent < this.chunks.length) this.push(this.chunks[this.sent++]!);
    this.state = 'inactive';
    setTimeout(() => this.dispatchEvent(new Event('stop')), 0);
  }
  private push(bytes: Uint8Array) {
    const copy = bytes.slice();
    this.ondataavailable?.({ data: { size: copy.length, arrayBuffer: async () => copy.buffer } });
  }
}

let onLine: PropertyDescriptor | undefined;

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  localStorage.clear();
  await getDb().open();
  await Promise.all(getDb().tables.map((t) => t.clear()));
  await i18n.changeLanguage('en');
  // Keep the outbox on the device so the tests can inspect exactly what was queued.
  onLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
  FakeMediaRecorder.instances = [];
  Object.assign(globalThis, { MediaRecorder: FakeMediaRecorder });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
  });
});

afterEach(() => {
  delete (navigator as { onLine?: boolean }).onLine;
  if (onLine) Object.defineProperty(Navigator.prototype, 'onLine', onLine);
});

async function renderCapture(role: 'owner' | 'contributor' = 'contributor') {
  setDemoRole(role);
  window.history.pushState({}, '', '/capture');
  render(<App />);
  await screen.findByRole('heading', { level: 1, name: 'Capture a recipe' });
}

async function throughConsent(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Cook's name, as the family calls them"), 'Aaji');
  await user.type(screen.getByLabelText('Dish (optional)'), 'Modak');
  await user.click(screen.getByRole('checkbox', { name: 'मराठी' }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('heading', { level: 1, name: 'Ask before you record' });
  await user.click(screen.getByRole('checkbox', { name: /Aaji said yes/ }));
  await user.click(screen.getByRole('button', { name: 'Start capturing' }));
  await screen.findByRole('heading', { level: 1, name: 'Modak' });
}

const seedDraft = (over: Partial<CaptureDraft> = {}): CaptureDraft => ({
  recipe_id: 'r1',
  vault_id: 'demo-vault',
  mode: 'keeper',
  cook_name: 'Aaji',
  title: 'Modak',
  languages: ['mr'],
  consent_id: 'c1',
  parts: [],
  status: 'collecting',
  created_at: 1,
  ...over,
});

describe('Capture setup and consent', () => {
  it('needs the cook name, then logs keeper consent before anything is recorded', async () => {
    const user = userEvent.setup();
    await renderCapture();
    expect(await seriousViolations()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText(/Add the cook's name/)).toBeTruthy();
    expect(screen.getByLabelText("Cook's name, as the family calls them").getAttribute('aria-invalid')).toBe('true');

    await user.type(screen.getByLabelText("Cook's name, as the family calls them"), 'Aaji');
    await user.type(screen.getByLabelText('Dish (optional)'), 'Modak');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('heading', { level: 1, name: 'Ask before you record' });
    expect(screen.getByText(/Google's Gemini AI/)).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Start capturing' });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(await seriousViolations()).toEqual([]);

    await user.click(screen.getByRole('checkbox', { name: /Aaji said yes/ }));
    await user.click(start);
    await screen.findByRole('heading', { level: 1, name: 'Modak' });

    const items = await getDb().upload_outbox.orderBy('created_at').toArray();
    expect(items.map((i) => i.kind)).toEqual(['recipe_create', 'consent']);
    expect(items[1]!.payload).toMatchObject({ person_recorded: 'Aaji', consent_text_version: 'keeper-consent-v1', recipe_id: items[0]!.recipe_id });
    expect(await seriousViolations()).toEqual([]);
  });
});

describe('Capture Studio', () => {
  it('records with one tap to start and one to stop, saving chunks as it goes', async () => {
    const user = userEvent.setup();
    await renderCapture();
    await throughConsent(user);

    const mic = screen.getByRole('button', { name: 'Start recording' });
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    await user.click(mic);
    const stop = await screen.findByRole('button', { name: 'Stop recording' });
    expect(stop.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('timer')).toBeTruthy();

    FakeMediaRecorder.instances[0]!.emit(2);
    await waitFor(async () => expect(await getDb().recording_chunks.count()).toBe(2));
    // Chunk saves are silent: the status region has nothing to say yet.
    expect(screen.getByTestId('capture-announcer').textContent).toBe('');

    await user.click(stop);
    await screen.findByText('Recording 1');
    expect(screen.getByTestId('capture-announcer').textContent).toBe('Recording saved.');
    expect(await getDb().recording_chunks.count()).toBe(0);
    const uploads = (await getDb().upload_outbox.toArray()).filter((i) => i.kind === 'media_upload');
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.payload).toMatchObject({ media_type: 'audio_segment', segment_index: 0 });
    expect(await seriousViolations()).toEqual([]);
  });

  it('offers to keep a recording interrupted by a closed tab', async () => {
    const db = getDb();
    await db.capture_drafts.put(seedDraft());
    await db.recording_sessions.put({ sessionId: 'dead', recipe_id: 'r1', vault_id: 'demo-vault', segment_index: 0, mimeType: 'audio/webm;codecs=opus', started_at: 1 });
    await db.recording_chunks.bulkPut(chromeChunks().map((data, seq) => ({ sessionId: 'dead', seq, mimeType: 'audio/webm;codecs=opus', data, created_at: seq })));

    const user = userEvent.setup();
    setDemoRole('contributor');
    window.history.pushState({}, '', '/capture');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'We saved an interrupted recording' })).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    await screen.findByText('Recovered recording');
    expect(screen.queryByRole('heading', { name: 'We saved an interrupted recording' })).toBeNull();
    expect((await db.upload_outbox.toArray()).map((i) => i.kind)).toEqual(['media_upload']);
  });

  it('scans at most five pages and ignores files that are not photos', async () => {
    await getDb().capture_drafts.put(seedDraft());
    const user = userEvent.setup({ applyAccept: false });
    setDemoRole('contributor');
    window.history.pushState({}, '', '/capture');
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Modak' });
    await user.click(screen.getByRole('tab', { name: 'Scan pages' }));
    expect(screen.getByRole('tab', { name: 'Scan pages' }).getAttribute('aria-selected')).toBe('true');

    const photos = Array.from({ length: 6 }, (_, i) => new File([new Uint8Array([0xff, 0xd8, 0xff, i])], `p${i}.jpg`, { type: 'image/jpeg' }));
    const pdf = new File(['%PDF'], 'x.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText('Take or choose photos'), [...photos, pdf]);
    await screen.findByText('Page 5');
    expect(screen.queryByText('Page 6')).toBeNull();
    expect(screen.getByTestId('capture-announcer').textContent).toContain('Added 5 pages.');
    expect(screen.getByTestId('capture-announcer').textContent).toContain("1 file isn't a photo we can read.");
    expect(screen.getByText('5 of 5 pages')).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
  });

  it('tabs follow the arrow keys', async () => {
    await getDb().capture_drafts.put(seedDraft());
    const user = userEvent.setup();
    setDemoRole('contributor');
    window.history.pushState({}, '', '/capture');
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Modak' });
    screen.getByRole('tab', { name: 'Record' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Voice notes' }));
    expect(screen.getByRole('tabpanel').textContent).toContain('WhatsApp');
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Scan pages' }));
  });

  it('"Write up this recipe" queues one extraction and returns to the Vault', async () => {
    await getDb().capture_drafts.put(
      seedDraft({ parts: [{ media_id: 'm1', kind: 'audio_segment', source: 'imported', label: 'note.opus', duration_sec: null, bytes: 10 }] }),
    );
    const user = userEvent.setup();
    setDemoRole('contributor');
    window.history.pushState({}, '', '/capture');
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Modak' });
    await user.click(screen.getByRole('button', { name: 'Write up this recipe' }));
    await screen.findByRole('heading', { level: 1, name: 'Family Vault' });
    const [item] = await getDb().upload_outbox.toArray();
    expect(item).toMatchObject({ kind: 'extract_request', recipe_id: 'r1', payload: { capture_mode: 'import' } });
    expect((await getDb().capture_drafts.get('r1'))!.status).toBe('submitted');
    expect(screen.getByText("1 item waiting to upload. It's safe on this device.")).toBeTruthy();
  });

  it('write-up is disabled until something has been added', async () => {
    await getDb().capture_drafts.put(seedDraft());
    setDemoRole('contributor');
    window.history.pushState({}, '', '/capture');
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Modak' });
    expect((screen.getByRole('button', { name: 'Write up this recipe' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Add a recording, a voice note or a page first.')).toBeTruthy();
  });
});
