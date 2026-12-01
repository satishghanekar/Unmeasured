# Phase 0 — Audio spike & golden regression gate

Phase 0 (SPEC §8) proves the audio path before any app code: **browser/WhatsApp audio → Worker → R2 → Gemini Files API → structured extraction**, plus crash recovery, the WebM→Ogg fallback, Gemini file cleanup and a golden test set that gates every model or prompt change.

## What is in the repo

| Piece | Where |
| --- | --- |
| Spike Worker (upload, extract, media playback, sweep) | `workers/src/index.ts`, `workers/wrangler.toml` |
| Extraction pipeline with format fallback + `files.delete()` in `finally` | `workers/src/spike/extractSpike.ts` |
| Hourly orphan sweeper (Cron `17 * * * *`) | `workers/src/cron/sweepGeminiFiles.ts` |
| Gemini port over `@google/genai` (model always from config) | `workers/src/lib/gemini.ts` |
| Prompt + `PROMPT_VERSION` | `workers/src/lib/extractPrompt.ts` |
| Container sniffing, EBML / Ogg / MP4 readers, pure-JS WebM→Ogg remux | `src/media/` |
| Crash-recovered chunk reassembly | `src/services/chunkRecovery.ts` |
| Recorder test page (served by the Worker at `/`) | `spike/index.html`, `spike/recorder.ts` |
| Golden set format, scorer and runner | `golden/` (see `golden/README.md`) |

## What has been verified in CI-style runs (no real keys)

* **Format sniffing** for Chrome WebM, Safari-style fragmented MP4 and WhatsApp-style Ogg (bytes, not Content-Type).
* **WebM→Ogg remux** on a *real* Chromium MediaRecorder recording: valid Ogg pages (CRC, BOS/EOS, monotonic granules), ffmpeg decodes it with zero errors, duration preserved (3.96 s of 3.96 s). Also works on a WebM truncated mid-block.
* **Chunk reassembly**: Chrome's chunk boundaries fall *inside* WebM elements, so the reassembler trims the tail to the last whole block; out-of-order and duplicate chunks are handled; a gap drops later chunks with a warning; missing chunk 0 is refused. Fragmented MP4 cut at arbitrary byte offsets is trimmed to the last whole `moof`+`mdat` and decodes.
* **Real-browser crash test** (`scripts/e2e-crash-recovery.mjs` against `wrangler dev`): record 4.5 s in 1 s chunks, kill the tab with no `stop()`, reopen → session shows "interrupted", recovered audio plays in Chromium (3.96 s), ffmpeg decodes the download cleanly, upload to local R2 returns 201 and plays back.
* **Pipeline logic** with a fake Gemini: WebM rejected at upload / processing / generate → Ogg remux succeeds; Safari `audio/mp4` refused → `video/mp4`; 429/5xx are *not* treated as format rejections; invalid model JSON → 422; every uploaded Gemini file is deleted in all of these paths.
* **Sweeper** deletes only `unmeasured:`-prefixed files older than 1 h (and undated ones), keeps going on individual failures.
* `wrangler deploy --dry-run` bundles the Worker with `@google/genai` (1.8 MB, 267 KB gzipped).

Run everything: `npm test` (47 tests) and `npm run typecheck`.

## What still needs Satish's accounts and devices

### 1. One-time setup

```bash
npm install
cp .env.example workers/.dev.vars    # fill GEMINI_API_KEY and SPIKE_TOKEN
npx wrangler login
npx wrangler r2 bucket create unmeasured-media-dev
npx wrangler secret put GEMINI_API_KEY --config workers/wrangler.toml
npx wrangler secret put SPIKE_TOKEN    --config workers/wrangler.toml
npm run worker:deploy                 # prints https://unmeasured-spike.<account>.workers.dev
```

Confirm `GEMINI_MODEL` in `workers/wrangler.toml` (defaults to `gemini-3.8-flash`, the model the `@google/genai` README uses today).

### 2. Device checklist (open the deployed URL on each device, paste the spike token)

| # | Device / source | Steps | Pass when |
| --- | --- | --- | --- |
| 1 | Chrome desktop or Android | Record 30 s → Stop → *Upload & extract* | Extract 200, first attempt `audio/webm` ok **or** fallback `audio/ogg (remuxed)` ok; every attempt `geminiFileDeleted: true` |
| 2 | Chrome | Same recording → *…forcing Ogg remux* | Extract 200 via `audio/ogg`, remuxed |
| 3 | iPhone Safari | Record 30 s → Stop → *Recover & play*, then *Upload & extract* | Plays in Safari; extract 200 via `audio/mp4` or `video/mp4` |
| 4 | iPhone Safari | Record 30 s → swipe Safari away (don't press Stop) → reopen page | Session shows "interrupted"; *Recover & play* plays ≥ 20 s; extract 200 |
| 5 | Chrome | Same as 4 (close the tab while recording) | As 4, and the recovered file also plays in Safari (download → AirDrop) |
| 6 | WhatsApp voice note | Export a voice note (.opus/.ogg) → *Import a voice note* | Extract 200 via `audio/ogg` |
| 7 | Any | `GET /spike/gemini-files` with the token after the runs above | `count: 0` |

Paste each Extract JSON's `attempts` array into the results table below. That table is the codec report SPEC §9 asks for before Phase 1.

### 3. Golden set

Record and label 10 recipes (2 each in en, mr, hi, te, gu) — see `golden/README.md`. Then:

```bash
GEMINI_API_KEY=... GEMINI_MODEL=gemini-3.8-flash npm run golden:run -- --gate
```

Definition of Done: **≥ 90 % ingredient recall** and **≥ 85 % sensory-cue fidelity** overall.

## Results (fill in)

| Source | Gemini accepted | Remux needed | Crash recovery plays (Chrome / Safari) | Notes |
| --- | --- | --- | --- | --- |
| Chrome WebM | | | / | |
| Safari MP4 | | n/a | / | |
| WhatsApp Ogg | | n/a | n/a | |

| Golden run | Model | Prompt | Ingredient recall | Cue fidelity | Gate |
| --- | --- | --- | --- | --- | --- |
| | | `extract-v0-spike` | | | |

## Known limits of the spike

* `/spike/*` uses a shared bearer token; Phase 1 replaces it with Supabase JWKS + vault membership.
* The Worker reads the whole recording into memory (fine for < 100 MB; Workers' request limit is 100 MB anyway).
* The remuxer handles unlaced single-track Opus, which is what MediaRecorder produces. Other WebM files (laced blocks, Vorbis) fall through to a 415.
* Safari MP4 → AAC remux is not built. If Gemini refuses both `audio/mp4` and `video/mp4`, that is the next thing to add.
* The crash test in CI closes the tab without unload handlers; Chromium's renderer-crash API takes the whole headless browser down, so the real iOS swipe-kill stays in the device checklist (#4).
