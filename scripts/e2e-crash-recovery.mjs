// Real-browser crash-recovery check for the Phase 0 recorder page (Chromium only).
//
//   npm run worker:dev            # in one terminal (needs workers/.dev.vars with SPIKE_TOKEN)
//   node scripts/e2e-crash-recovery.mjs [baseUrl] [token]
//
// Records ~4.5 s from Chromium's fake microphone in 1 s chunks, crashes the renderer
// (page closed with no stop() and no unload handlers), reopens the page in the same
// profile, recovers the chunks from IndexedDB, downloads the recovered file and checks
// it decodes with ffmpeg, then uploads it through the Worker to R2 and plays it back.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const token = process.argv[3] ?? 'local-test';
const fail = (msg) => {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
};

process.on('unhandledRejection', (e) => fail(String(e)));
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const context = await browser.newContext({ permissions: ['microphone'], acceptDownloads: true });
context.setDefaultTimeout(15000);
let page = await context.newPage();
await page.goto(`${base}/?slice=1000`);
await page.fill('#token', token);
await page.dispatchEvent('#token', 'change');
await page.click('#toggle');
await page.waitForTimeout(4500);
const saved = await page.textContent('#chunks');
console.log(`before crash: ${saved}`);

// Kill the tab mid-recording: no stop(), no beforeunload, no final dataavailable.
// (CDP Page.crash takes the whole headless context down, so this is the closest we can
// get in CI; the real iOS swipe-kill is in the manual checklist in docs/PHASE0.md.)
await page.close({ runBeforeUnload: false });
await new Promise((r) => setTimeout(r, 500));

page = await context.newPage();
await page.goto(`${base}/`);
await page.waitForSelector('#sessions li');
const row = await page.textContent('#sessions li');
console.log(`after reopen: ${row.replace(/\s+/g, ' ').trim()}`);
if (!/interrupted/.test(row)) fail('session not flagged as interrupted');

await page.getByRole('button', { name: 'Recover & play', exact: true }).first().click();
await page.waitForFunction(() => /Recovered|failed/.test(document.querySelector('#log').textContent));
if (!(await page.textContent('#log')).includes('Recovered')) fail(await page.textContent('#log'));
const duration = await page.evaluate(async () => {
  const a = document.querySelector('#player');
  if (!Number.isFinite(a.duration) || a.duration === 0) {
    // WebM from MediaRecorder has no duration header; seek to the end to make Chrome compute it.
    await new Promise((r) => {
      a.onloadedmetadata = r;
      if (a.readyState >= 1) r();
    });
    a.currentTime = 1e9;
    await new Promise((r) => (a.ontimeupdate = r));
  }
  return a.duration;
});
console.log(`recovered audio plays in Chromium, duration ${duration.toFixed(2)} s`);
if (!(duration > 2)) fail('recovered audio too short');

const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download', exact: true }).first().click()]);
const file = join(mkdtempSync(join(tmpdir(), 'um-e2e-')), download.suggestedFilename());
await download.saveAs(file);
const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
if (dec.status !== 0 || dec.stderr.trim()) fail(`ffmpeg could not decode recovered file: ${dec.stderr}`);
console.log(`ffmpeg decodes recovered file cleanly: ${file}`);

await page.getByRole('button', { name: 'Upload & extract', exact: true }).first().click();
await page.waitForFunction(() => /Extract \d+/.test(document.querySelector('#log').textContent));
const log = await page.textContent('#log');
const upload = log.match(/Upload (\d+)/)?.[1];
console.log(`upload to Worker/R2: HTTP ${upload}`);
if (upload !== '201') fail('upload failed');
const media = await page.evaluate(async () => {
  const a = document.querySelector('#player');
  const r = await fetch(a.src);
  return { status: r.status, type: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength };
});
console.log(`R2 playback fetch: ${JSON.stringify(media)}`);
if (media.status !== 200) fail('media GET failed');
console.log(`extract step (expected to need a real GEMINI_API_KEY): ${log.match(/Extract (\d+)/)[1]}`);
await browser.close();
console.log('PASS');
