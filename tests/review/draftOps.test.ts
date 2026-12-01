import { describe, expect, it } from 'vitest';
import { sampleDraft } from '../../src/demo/sampleDraft';
import {
  applyClarification,
  calibrateIngredient,
  clarificationPatch,
  editIngredient,
  pendingCount,
  publishBlockers,
  setAllergens,
  verifyIngredient,
  verifyStep,
} from '../../src/review/draftOps';

describe('provenance edits', () => {
  const d = sampleDraft();

  it('editing a field makes only that field manual + verified', () => {
    const next = editIngredient(d, 'ing-rice', { quantity_original: '3 वाट्या' });
    const ing = next.ingredients[0]!;
    expect(ing.provenance.quantity_original).toEqual({ source: 'manual', resolution: 'verified' });
    expect(ing.provenance.name).toEqual({ source: 'spoken', resolution: 'pending' });
    expect(d.ingredients[0]!.quantity_original).toBe('2 वाट्या'); // input untouched
  });

  it('"looks right" verifies but keeps the source', () => {
    const next = verifyStep(verifyIngredient(d, 'ing-rice'), 'step-1');
    expect(next.ingredients[0]!.provenance.unit).toEqual({ source: 'inferred', resolution: 'verified' });
    expect(next.steps[0]!.sensory_cues[0]!.provenance).toEqual({ source: 'spoken', resolution: 'verified' });
    expect(pendingCount(next)).toBe(pendingCount(d) - 4 - 3);
  });

  it('calibration is recorded as calibrated', () => {
    const next = calibrateIngredient(d, 'ing-jaggery', 0.75, 'cup');
    expect(next.ingredients[2]!.provenance.quantity_standard).toEqual({ source: 'calibrated', resolution: 'verified' });
  });

  it('publishing needs a person to review allergens; nothing is pre-ticked', () => {
    expect(d.confirmed_allergens).toEqual([]);
    expect(publishBlockers(d)).toEqual(['allergens']);
    expect(publishBlockers(setAllergens(d, ['milk'], true))).toEqual([]);
  });
});

describe('clarifications', () => {
  const d = sampleDraft();
  let n = 0;
  const id = () => `new-${++n}`;

  it('a sensory-cue answer adds a clarified cue to that step', () => {
    const q = d.clarifying_questions[0]!;
    const patch = clarificationPatch(d, q, { kind: 'answer', text: 'Smooth' }, id);
    expect(patch.path).toBe('steps.1.sensory_cues');
    const next = applyClarification(d, q, patch);
    expect(next.steps[1]!.sensory_cues).toEqual([{ id: 'new-1', type: 'texture', text: 'Smooth', provenance: { source: 'clarified', resolution: 'verified' } }]);
    expect(next.clarifying_questions.map((x) => x.id)).toEqual(['q-2']);
  });

  it('"nobody knows anymore" is recorded honestly as accepted_unknown', () => {
    const q = d.clarifying_questions[1]!;
    const patch = clarificationPatch(d, q, { kind: 'unknown' }, id);
    const next = applyClarification(d, q, patch);
    const ing = next.ingredients[2]!;
    expect(ing.provenance.quantity_original).toEqual({ source: 'clarified', resolution: 'accepted_unknown' });
    expect(ing.quantity_original).toBe('अंदाजाने'); // the cook's own words are kept
  });
});
