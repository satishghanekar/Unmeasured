# Phase 3: Review, allergens and five-language reading

## What's built

**Review & Clarify (`/recipes/:id/review`, owners and contributors)**: 55/45 split on iPad, stacked on phones.
* Left: the draft. Every field carries a provenance badge (Heard / Read from page / AI guess / Answered / Typed / Measured, plus check / checked / nobody knows), always as icon and text. "Looks right" verifies a field and keeps its source; editing makes it Typed + checked. A count of what's still to check stays at the top.
* Allergen check: 10 common allergens, never pre-filled, with the reminder about compounded hing (wheat), ghee (milk) and nut pastes. Changing the list un-confirms it. Publish stays disabled until a person confirms; the server enforces the same.
* Right: up to 3 questions for the cook (suggested answers, a typed answer, or "Nobody knows anymore" for memorial recipes, stored honestly as `accepted_unknown`), other unclear points, and the source recordings and scans, fetched through the Worker on demand.
* **Clarifications use `patch_draft_field`.** The client computes the same field hash Postgres does (`src/lib/pgJson.ts` + `src/lib/md5.ts`, tested byte-for-byte against real Postgres), so an answer only conflicts if that field changed.
* **Saving uses `save_draft` compare-and-swap.** On a conflict the screen does a three-way merge (`src/review/merge.ts`): units only one person changed go in automatically; units both changed open the Diff dialog, defaulting to keeping your own work. Nothing is dropped silently, including delete-versus-edit.
* **Publish** calls `publish_recipe`, then asks the Worker to romanize the new revision (best effort, quota-billed).

**Recipe page (`/recipes/:id`, everyone)** shows the published revision only. Its allergen panel reads the revision snapshot, so a newer draft never changes it. A "Read in" picker switches between the cook's own words and en, mr, hi, te, gu. Learners can trigger translations.

**Worker**
* `POST /api/recipes/:id/translate {target_lang}`: any member. Serves a stored translation for the current revision without spending; otherwise reserve, Gemini, guard, store, settle on every path.
* `POST /api/recipes/:id/romanize {revision_number}`: owner or contributor, non-English originals, once per revision.
* **Numeric guard** (`src/lib/numericGuard.ts`): reads numbers in Latin, Devanagari, Gujarati and Telugu digits and ½ ¼ ¾ fractions. If any field's numbers differ from the source, the original text is kept for that field and listed in `numeric_mismatches`. The page then says some lines are shown as originally said. Translations are matched by id, never by position.

**Database (`20261201000500_review.sql`)**: service-role-only `store_recipe_translation` (first writer wins) and `store_revision_romanization`.

## Definition of done

| Criterion | Evidence |
| --- | --- |
| Concurrent draft edit opens the Diff Modal with zero data loss | `tests/ui/review.test.tsx` (two editors, both changes survive), `tests/review/merge.test.ts` |
| Editing a draft doesn't alter the published allergen banner | `tests/ui/review.test.tsx` "a newer draft never changes the published allergen banner" |
| Numeric-preservation guard catches mutated quantities | `tests/worker/translate.test.ts` (12→15 minutes, 2→3 cups, romanization 2→3) |

There are also 0 critical or serious axe violations on the review screen, the Diff dialog and the recipe page.

## Not yet
* Utensil calibration UI. `calibrateIngredient` and the 'Measured' provenance are in place for when Settings gets it.
* Offline queueing of clarification answers (they need a connection today).
* Cook Mode, sharing and export: see [PHASE4.md](PHASE4.md).
