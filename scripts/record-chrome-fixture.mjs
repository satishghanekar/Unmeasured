// Records a real Chromium MediaRecorder WebM/Opus clip (sine sweep via WebAudio) with a
// 1s timeslice and writes each dataavailable chunk to tests/fixtures/chrome-webm/.
// Usage: node scripts/record-chrome-fixture.mjs [seconds]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // pre-installed globally in CI images; or npm i -D playwright
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';

const seconds = Number(process.argv[2] ?? 4);
const outDir = new URL('../tests/fixtures/chrome-webm/', import.meta.url);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.goto('about:blank');
const result = await page.evaluate(async (seconds) => {
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  osc.frequency.setValueAtTime(220, ctx.currentTime);
  osc.frequency.linearRampToValueAtTime(880, ctx.currentTime + seconds);
  const dest = ctx.createMediaStreamDestination();
  osc.connect(dest);
  osc.start();
  const mimeType = 'audio/webm;codecs=opus';
  const rec = new MediaRecorder(dest.stream, { mimeType });
  const chunks = [];
  rec.ondataavailable = async (e) => chunks.push(e.data);
  const stopped = new Promise((r) => (rec.onstop = r));
  rec.start(1000);
  await new Promise((r) => setTimeout(r, seconds * 1000));
  rec.stop();
  await stopped;
  const out = [];
  for (const c of chunks) out.push(Array.from(new Uint8Array(await c.arrayBuffer())));
  return { mimeType: rec.mimeType, chunks: out };
}, seconds);
await browser.close();
result.chunks.forEach((c, i) => writeFileSync(new URL(`chunk-${String(i).padStart(3, '0')}.webm`, outDir), Buffer.from(c)));
writeFileSync(new URL('meta.json', outDir), JSON.stringify({ mimeType: result.mimeType, chunks: result.chunks.length, seconds, recordedWith: 'Chromium MediaRecorder, timeslice 1000ms' }, null, 2) + '\n');
console.log(result.mimeType, result.chunks.map((c) => c.length));
