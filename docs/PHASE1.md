# Phase 1 — Foundation, auth, vault & offline cache

Phase 1 (SPEC §8) builds the app skeleton everything else hangs off: the PWA shell, the
database with its security model, sign-in, households and roles, and the offline cache.

## Try it now (no accounts needed)

```bash
npm install
npm run dev        # http://localhost:5173
```

With `VITE_SUPABASE_URL` unset the app runs in **demo mode**: a sample household
("Aaji's Kitchen") with five recipes in Marathi, Gujarati, Hindi and Telugu. Go to
**Settings → Preview as** to see the app as an owner, contributor or learner.

## What is in the repo

| Piece | Where |
| --- | --- |
| Schema (all SPEC §4 tables + quota reservations + deletion requests) | `supabase/migrations/20261201000100_schema.sql` |
| RLS + column grants per role, deny-by-default | `supabase/migrations/20261201000200_rls.sql` |
| The 8 SECURITY DEFINER RPCs + `create_vault`, invite functions | `supabase/migrations/20261201000300_rpcs.sql` |
| Role matrix (client mirror of SPEC §2) | `src/auth/permissions.ts` |
| Session, vault and role context (Supabase or demo) | `src/auth/session.tsx`, `src/data/`, `src/demo/` |
| Worker `/api/*`: JWKS verification, Turnstile, invites, media | `workers/src/api.ts`, `workers/src/lib/{auth,turnstile,supabaseAdmin}.ts`, `workers/src/routes/` |
| Dexie cache + outbox, safe sign-out, "Save for Offline" | `src/db/cache.ts`, `src/db/signOut.ts`, `src/db/sync.ts` |
| i18next with 5 offline bundles + culinary glossary | `src/i18n/` |
| Design tokens (parchment/terracotta) and shadcn-style primitives | `src/styles/`, `src/components/ui/` |
| App shell, tabs, Vault, Settings, sign-in, invite, create-vault | `src/components/AppShell.tsx`, `src/pages/` |
| PWA (manifest, icons, Workbox precache, update prompt) | `vite.config.ts`, `public/icons/`, `src/app/UpdatePrompt.tsx` |

## Definition of Done

| SPEC §8 Phase 1 DoD | Status | Evidence |
| --- | --- | --- |
| RLS & RPC unit tests pass for all 3 roles | ✅ | `tests/db/` — 56 tests on the real migrations in PGlite (Postgres in WASM); migrations also apply cleanly on Postgres 16 |
| Users cannot write `vault_usage` | ✅ | insert/update/delete and direct `reserve_ai_quota` refused for owner, contributor, learner |
| Sign-out blocks when outbox is non-empty, wipes cache when empty | ✅ | `tests/db-local/signOut.test.ts`, plus the full UI flow in `tests/ui/app.test.tsx` |
| 0 critical/serious axe violations | ✅ | axe-core on Vault (all 3 roles), Settings, invite dialog, blocked sign-out dialog, sign-in. Colour contrast is checked numerically in `tests/ui/tokens.test.ts` because jsdom can't render colours |

Run it all: `npm test` (178 tests), `npm run typecheck`, `npm run build`.

## How the security model fits together

* **Reads** go straight from the app to Supabase; RLS limits every table to vaults where you are a member.
* **Writes** are split three ways:
  * plain table writes where RLS + column grants are enough (recipe title, utensil calibration, allergy profile, consents);
  * `SECURITY DEFINER` RPCs where the write must be atomic or crosses a trust line (`save_draft`, `patch_draft_field`, `publish_recipe`, `manage_share_link`, ownership transfer, account deletion);
  * service-role-only RPCs called by the Worker (quota reserve/settle, Workflow commits, invites).
* **Columns the client must never set directly** (`working_draft_json`, `draft_version`, `share_token`, published fields, `vault_usage.*`) have no grant at all, so a learner is blocked "at column level" before RLS is even consulted.
* **Invites** can only be created or accepted through the Worker, which checks the JWT and Turnstile first. The invite functions are service-role only, so Turnstile can't be bypassed by calling Supabase directly. Postgres stores only the sha256 of each invite token.
* **Sign-up / sign-in** uses Supabase magic links with Supabase Auth's built-in Turnstile CAPTCHA (the app passes `captchaToken`).
* **Media** is fetched through `GET /api/media/:media_id`; the Worker checks membership and returns the same 404 for "doesn't exist" and "not yours".

### Decisions worth a look

* **Conflicts are returned, not raised.** `save_draft`, `patch_draft_field` and `publish_recipe` return `{ ok: false, code: 'CONFLICT_DRAFT_VERSION', ... }` with the current server draft, so the Diff Modal gets everything in one round trip. Other failures raise SQLSTATEs that PostgREST maps to HTTP (42501→403, PT404→404, PT409→409, PT429→429, 22023→400).
* **`publish_recipe` refuses drafts whose `allergen_review_status` is missing or `pending`.** A human has to have looked at allergens before anything is published. Phase 3 designs the checklist; this is the server-side backstop.
* **`reserve_ai_quota` takes a `kind`** (`extract | clarify | translate | romanize`) so the 30-extraction and 100-assist monthly limits can be counted. Romanization only counts toward spend. Limits live in one function, `private.quota_limits()`.
* **Field hashes for `patch_draft_field`** are md5 of Postgres's canonical jsonb text. Clients get them from `draft_field_hash(recipe_id, path)` when queuing an offline answer, rather than recomputing jsonb's canonical form in JS.
* **Primary owner is protected by a trigger:** they can't be demoted or removed except via `transfer_vault_ownership`.
* **Sign-out wipes before it signs out**, so a failed network sign-out never leaves one person's recipes on a shared iPad. `unmeasured:ui_lang` survives (device setting); everything else under `unmeasured:` is cleared.

## Setting up real accounts (Satish)

None of this is needed for demo mode. When you're ready:

1. **Supabase project** (free tier is fine for now)
   1. Create a project. Under *Project Settings → JWT Keys*, make sure **asymmetric signing keys** are on (new projects default to this). The Worker verifies tokens against `…/auth/v1/.well-known/jwks.json`.
   2. Apply migrations: `npx supabase link --project-ref <ref>` then `npx supabase db push` (or paste the three files in `supabase/migrations/` into the SQL editor, in order).
   3. *Authentication → Sign In / Providers → Email*: keep magic links on. *Authentication → URL Configuration*: add `http://localhost:5173` and your production URL as redirect URLs.
   4. *Authentication → Attack Protection*: enable **CAPTCHA protection → Cloudflare Turnstile** and paste the Turnstile **secret** key.
2. **Cloudflare Turnstile**: create a widget for your app domains (plus `localhost`). Put the site key in `VITE_TURNSTILE_SITE_KEY` and the secret in the Worker (`TURNSTILE_SECRET_KEY`) and in Supabase (step 1.4). For local dev, Cloudflare's test keys in `.env.example` always pass.
3. **Worker**: set `SUPABASE_URL` and `APP_ORIGINS` in `workers/wrangler.toml`, then `npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY` and `npx wrangler secret put TURNSTILE_SECRET_KEY`.
4. **Frontend**: copy `.env.example` to `.env` and fill in the `VITE_*` values.

## Not in Phase 1 (by design)

* Capture, Cook Mode and recipe detail are placeholder screens so the tabs and role gating are real; they arrive in Phases 2–4.
* Family Allergy Profile, utensil calibration, privacy log, export and deletion UI: the tables, RLS and RPCs exist; the screens come later.
* Translations in `src/i18n/locales/{mr,hi,te,gu}.json` and the glossary were drafted by Claude and **need a native speaker's review** before the pilot.
* The JS bundle is ~240 KB gzipped (React, Supabase, router, Dexie); it's precached once. Route-level code splitting can come with Phase 2.
* No dark theme yet; the parchment palette is the brand and the spec defines only light tokens.
