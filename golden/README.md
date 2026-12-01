# Golden test set

Ten real recordings (2 each in English, Marathi, Hindi, Telugu, Gujarati) with hand-labelled ground truth. It is a **mandatory regression gate**: run it whenever `GEMINI_MODEL` or `PROMPT_VERSION` changes, and do not ship the change unless it passes.

| Metric | What it measures | Gate |
| --- | --- | --- |
| Ingredient recall | Labelled ingredients the model found (any alias, whole-word match) | ≥ 90 % |
| Sensory-cue fidelity | Labelled cues the model kept with an accepted type and every concept present | ≥ 85 % |

Both are micro-averaged over all labelled items. The scorer also lists predicted ingredients nobody labelled, to spot hallucinations.

## Adding a recipe

1. Pick an id: `<lang>-<nn>-<dish>`, e.g. `mr-01-varan`. Make `golden/recipes/<id>/`.
2. Put the recording there as `audio.<ext>` (git-ignored). Also upload it to private R2 at `golden/<id>/audio.<ext>` and note the key in `audio.r2_key`.
   Aim for a mix of sources: at least one each from Chrome, iPhone Safari and a WhatsApp voice note.
3. Copy `golden/recipes/example-kanda-poha/truth.json` and fill it in **from listening, not from model output**:
   * `ingredients[].names` — every way the model might write it: as spoken, native script, English, other transliterations (`["haldi", "halad", "हळद", "turmeric"]`).
   * `sensory_cues[]` — every cue the cook uses to judge readiness. `concepts` is a list of groups; a predicted cue matches when each group has at least one alias in its text (substring, so `तडतड` matches `तडतडली`). Keep groups to the essential meaning ("mustard" + "splutter"), not the full sentence. List two `types` only when the cue is genuinely ambiguous.
   * Set `consent.obtained: true` only once the cook has agreed to the recording being used to test the AI.
4. `npm run golden:validate` to check the file and see what is still missing.

## Running

```bash
npm run golden:validate                                   # format + coverage check
GEMINI_API_KEY=... GEMINI_MODEL=... npm run golden:run    # extract every recording, then score
npm run golden:run -- --only mr-01-varan                  # one recipe
npm run golden:run -- --gate                              # also require the full 10-recipe set
npm run golden:score -- golden/predictions/<run-dir>      # re-score saved predictions
npm run golden:score -- golden/examples --examples        # demo on the shipped example (fails on purpose: 75 % cues)
```

Predictions and `report.json` go to `golden/predictions/<model>__<prompt_version>/` (git-ignored, since they hold family recipes). Record the headline numbers in `docs/PHASE0.md`.
