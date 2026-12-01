import { describe, expect, it } from 'vitest';
import { sampleDraft } from '../../src/demo/sampleDraft';
import { mergeDrafts, resolveConflicts } from '../../src/review/merge';
import { editIngredient, editStepInstruction, removeIngredient, setTitle } from '../../src/review/draftOps';

describe('mergeDrafts (Diff Modal, zero data loss)', () => {
  const base = sampleDraft();

  it('takes non-overlapping edits from both sides with no questions', () => {
    const mine = editIngredient(base, 'ing-rice', { quantity_original: '2½ वाट्या' });
    const theirs = editStepInstruction(base, 'step-3', 'मोदक वळून 15 मिनिटं वाफवा.');
    const r = mergeDrafts(base, mine, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.merged.ingredients[0]!.quantity_original).toBe('2½ वाट्या');
    expect(r.merged.steps[2]!.instruction_display).toBe('मोदक वळून 15 मिनिटं वाफवा.');
    expect(r.autoTheirs).toEqual(['steps:step-3']);
  });

  it('reports the same unit edited differently on both sides, and keeps both versions', () => {
    const mine = setTitle(base, 'Modak (Aaji)');
    const theirs = setTitle(base, 'Ukadiche modak');
    const r = mergeDrafts(base, mine, theirs);
    expect(r.conflicts).toEqual([{ key: 'field:title', mine: 'Modak (Aaji)', theirs: 'Ukadiche modak' }]);
    expect(resolveConflicts(r, {}).title).toBe('Ukadiche modak');
    expect(resolveConflicts(r, { 'field:title': 'mine' }).title).toBe('Modak (Aaji)');
  });

  it('handles delete-vs-edit as a conflict rather than silently losing the edit', () => {
    const mine = editIngredient(base, 'ing-ghee', { quantity_original: '2 चमचे' });
    const theirs = removeIngredient(base, 'ing-ghee');
    const r = mergeDrafts(base, mine, theirs);
    expect(r.conflicts.map((c) => c.key)).toEqual(['ingredients:ing-ghee']);
    expect(r.merged.ingredients.some((i) => i.id === 'ing-ghee')).toBe(false);
    const kept = resolveConflicts(r, { 'ingredients:ing-ghee': 'mine' });
    expect(kept.ingredients.find((i) => i.id === 'ing-ghee')!.quantity_original).toBe('2 चमचे');
  });

  it('keeps items added on either side', () => {
    const mine = { ...base, ingredients: [...base.ingredients, { ...base.ingredients[0]!, id: 'mine-new' }] };
    const theirs = { ...base, ingredients: [...base.ingredients, { ...base.ingredients[1]!, id: 'their-new' }] };
    const r = mergeDrafts(base, mine, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.merged.ingredients.map((i) => i.id)).toEqual(['ing-rice', 'ing-coconut', 'ing-jaggery', 'ing-ghee', 'mine-new', 'their-new']);
  });

  it('never mutates its inputs', () => {
    const mine = { ...base, steps: [base.steps[2]!, base.steps[0]!, base.steps[1]!] };
    const frozen = JSON.stringify(mine);
    const r = mergeDrafts(base, mine, base);
    expect(r.merged.steps.map((s) => s.step_number)).toEqual([1, 2, 3]);
    expect(r.merged.steps[0]!.id).toBe('step-3');
    expect(JSON.stringify(mine)).toBe(frozen);
  });
});
