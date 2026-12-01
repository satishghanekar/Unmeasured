# Phase 4: Cook Mode, sharing, export and account safety

## What's built

**Cook Mode (`/recipes/:id/cook`, everyone, including learners)**: full screen with no nav rail. On iPad the step is on the left and the ingredients on the right (62/38); phones stack them. The screen stays on (Wake Lock).
* One big step at a time, with Back and Next buttons, arrow keys, and focus moved to the step heading on each change.
* Ingredients named in the step are highlighted inline and in the side list ("peek"). Matching tolerates Marathi/Hindi inflection.
* **Timers appear only for durations a person verified.** An AI-guessed duration never gets a timer. Only the end of a timer is announced (`role="alert"`); the ticking is not. The device vibrates where supported.
* "Hear this step" plays the cook's own voice for that step. Speed (0.75–1.5×) is personal and kept in `localStorage` `unmeasured:audio_speed`. Clip start and end can be nudged ±2 s per step, also kept on the device.
* `/cook` lists the published recipes, plus any saved on the device when offline.

**Save for offline (recipe page)**: stores the whole recipe and every voice clip it uses, keyed by media id, in IndexedDB (`src/hooks/useRecipe.ts`). Cook Mode reads the network first and falls back to the saved copy, so it works in Airplane Mode. "Remove from this device" deletes both.

**Sharing (recipe page)**
* Everyone: "Copy recipe text" and "Send on WhatsApp" (`src/lib/whatsapp.ts`). The text includes allergens only when the family confirmed them.
* Owners and contributors: a revocable link `/share/:token`. You choose what it includes: allergens (on by default), story (off) and the cook's voice (off by default, per spec). Turning the link off clears the token, so the old link shows "This link no longer works". Shared pages carry `robots: noindex`.
* Worker `GET /api/share/:token/media/:id` (anonymous) serves a clip only if the link is live, `include_audio` is on, and the clip belongs to that published revision. Otherwise it returns 404.

**Settings**
* **Download everything** (owners): a ZIP built in the browser with fflate (`src/services/exportVault.ts`). It contains `unmeasured-export.json` (format `unmeasured-open-export` v1: published revision, working draft, provenance, allergens, members' names and roles), a `README.txt`, and the original recordings and scans under `media/<recipe>/`. Media is stored as is, not recompressed. Any file that can't be fetched is counted and reported.
* **Transfer ownership** (owners): pick a member and confirm.
* **Delete my account** (everyone): an owner of a vault others use is blocked. They must transfer ownership first or type the vault's exact name to delete it for everyone. Deletion is scheduled 14 days out by the existing `request_account_deletion` RPC.

## Definition of done

| Criterion | Evidence |
| --- | --- |
| A prefetched recipe works in Airplane Mode | `tests/ui/phase4.test.tsx` "works in airplane mode once saved for offline": every network call fails, Cook Mode still opens from the device and plays the voice clip |
| A revoked share token returns 404 | `tests/worker/share.test.ts` (media 404 after revoke), `tests/db` share RPC tests, `tests/ui/phase4.test.tsx` (revoked link shows "no longer works") |
| An owner can't delete their account without transferring or confirming vault deletion | `tests/ui/phase4.test.tsx` "must transfer or type the vault name" and "after transferring ownership, deletion goes straight through", on top of the RPC tests |
| WCAG audit passes | axe (0 critical/serious) on Cook Mode, the recipe page with the share panel, the public share page and Settings with the deletion block |

Also fixed: a duplicate React key in Cook Mode could leave the previous step's timer on screen. A test now covers it.

Screenshots: `/mnt/project-files/phase4/` (Cook Mode on iPad, share panel, deletion blocked on a phone).

## Not yet
* Allergy profile, utensil calibration and privacy settings (still listed as coming soon).
* The deletion job that actually purges a vault after 14 days runs server-side on a schedule, which isn't set up yet.
* Shared links don't show voice clips in demo mode (there's no media in the demo household).
