# Phase 2: Capture Studio and the durable write-up workflow

## What's built

**Capture Studio (`/capture`, owners and contributors only)**
1. *Who and what.* "I'm helping someone record" (Archivist-Assisted Keeper mode, no account needed for the Keeper) or "I'm recording my own recipe"; cook's name; optional dish name; every language the cook mixes in.
2. *Consent and AI disclosure.* Keeper mode shows a statement to read aloud, then "{cook} said yes". Both modes explain that recordings and photos go to Google Gemini, that our copy at Google is deleted after the write-up, and that nothing the AI writes is trusted until the family checks it. Confirming mints the recipe and consent ids on the device and queues a `consents` row (`keeper-consent-v1` / `self-ai-disclosure-v1`) **before** any audio is taken.
3. *Studio.* Record (single tap start/stop, 112–128 px button, Wake Lock, timer), Voice notes (multi-file import of WhatsApp `.opus`/`.ogg`, `.m4a`, `.mp3`, `.webm`, `.wav`, sniffed by bytes), Scan pages (camera or library, 1–5 pages). "Write up this recipe" queues the extraction and returns to the Vault, where progress shows live.

**Crash safety.** `MediaRecorder` runs with a 5 s timeslice; each chunk is written to IndexedDB as it arrives. If the tab dies, the next visit to Capture shows "We saved an interrupted recording" with Keep / Delete. Keep reassembles every chunk (Phase 0 `reassembleChunks`) into one upload in a single transaction. The recorder lives outside React (`src/services/recorderStore.ts`), so switching tabs mid-recording doesn't stop it. Chunk saves never touch a live region.

**Outbox (`src/db/outbox.ts`).** Every write is queued with ids generated on the device: recipe, consent, each media file, the extraction job. Items flush in order; a failure holds back later items for the same recipe only. The server treats a repeated id as "already done", so a lost response never makes a duplicate. Refusals that retrying can't fix (403, 404, 415...) are marked failed and shown as such. The queue drains on start, on `online`, right after something is queued, and every 30 s. The Vault and Capture screens show "N items waiting to upload". Sign-out is still blocked while anything is queued.

**Worker**
* `PUT /api/media/:id` checks the role, caps uploads at 100 MB, sniffs bytes (WebM/MP4/Ogg/MP3/WAV audio; JPEG/PNG/WebP/HEIC images), stores in R2 at `vaults/{vault}/recipes/{recipe}/{media}.{ext}`, then registers the row. Repeat = 200, new = 201.
* `POST /api/recipes/:id/extract {job_id}` queues the `ai_jobs` row and starts the Workflow with instance id = job id (a second start is a no-op). 202 on success.
* `ExtractRecipeWorkflow` (Cloudflare Workflows): load media, reserve quota, call Gemini (WebM falls back to an Ogg remux; Gemini files deleted in `finally`), commit via `workflow_commit_extraction`, settle. **Settle runs on every path**, including token usage from failed/invalid attempts. Every field is forced to `resolution: 'pending'`; allergens and dietary tags are never inferred; at most 3 clarifying questions with at most 4 options each.

**Database (`20261201000400_capture.sql`)**: service-role-only `register_recipe_media`, `enqueue_extraction` (one live job per recipe; needs at least one audio segment or scan) and `update_ai_job`. Clients can no longer insert `recipe_media` directly.

## Definition of done

| Criterion | Evidence |
| --- | --- |
| Killing a tab mid-recording recovers all prior chunks | `tests/db-local/capture.test.ts` (real Chrome WebM chunks), `tests/ui/capture.test.tsx` recovery banner |
| Offline retries create zero duplicates | `tests/db-local/outbox.test.ts` (every first response lost; one row per id), `tests/worker/api.test.ts` repeat uploads/extractions |
| Failed Gemini calls still settle token spend | `tests/worker/extractJob.test.ts` (failure, invalid output, quota exceeded) |
| Server forces `resolution: 'pending'` | `tests/worker/extractJob.test.ts`, `workers/src/lib/draft.ts` |

Plus 0 critical/serious axe violations on setup, consent, studio and recovery screens.

## Needs real accounts (stubbed today)
* Gemini pricing vars (`GEMINI_INPUT_CENTS_PER_MTOK`, `GEMINI_OUTPUT_CENTS_PER_MTOK`) should be checked against Google's current price list.
* Workflows need a Cloudflare account with Workflows enabled; `wrangler deploy` creates `unmeasured-extract-recipe`.
* In demo mode (no `VITE_SUPABASE_URL`) captures go to a fake backend that adds the recipe to the sample vault and walks the job through queued → writing up → ready.

## Not in Phase 2
Reviewing the write-up (provenance, clarify questions, allergens, publish) is Phase 3. A finished job currently shows "Ready to review" and the draft appears in the Vault.
