import { describe, expect, it } from 'vitest';
import { loadPredictions, loadTruths } from '../../golden/lib/io';
import { normalize, scoreRecipe, scoreSet } from '../../golden/lib/scoring';
import type { GoldenRecipe } from '../../golden/lib/schema';
import type { GeminiExtractionOutput } from '../../src/schemas/recipe';

const truth = loadTruths({ includeExamples: true }).find((t) => t.truth.id === 'example-kanda-poha')!.truth;
const prediction = loadPredictions(new URL('../../golden/examples/', import.meta.url).pathname).get('example-kanda-poha')!;

describe('normalize', () => {
  it('keeps Indic vowel signs and strips punctuation', () => {
    expect(normalize('  Kadhi-Patta, ')).toBe('kadhi patta');
    expect(normalize('मोहरी!')).toBe('मोहरी');
  });
});

describe('scoreRecipe on the shipped example', () => {
  const s = scoreRecipe(truth, prediction);

  it('finds 10 of 11 ingredients, matching transliterations and native script', () => {
    expect(s.ingredients).toMatchObject({ total: 11, matched: 10, missed: ['sugar'], extraPredicted: ['peanuts'] });
  });

  it('finds 3 of 4 sensory cues', () => {
    expect(s.cues.matched).toBe(3);
    expect(s.cues.missed.map((c) => c.id)).toEqual(['steam-aroma']);
  });
});

describe('matching rules', () => {
  const mini = (cues: GoldenRecipe['sensory_cues'], names: string[][]): GoldenRecipe =>
    ({ ...truth, ingredients: names.map((n, i) => ({ id: `i${i}`, names: n, quantity_spoken: null })), sensory_cues: cues }) as GoldenRecipe;
  const pred = (ings: string[], cues: { type: 'visual' | 'sound' | 'aroma' | 'texture' | 'taste'; text: string }[]): GeminiExtractionOutput =>
    ({
      ...prediction,
      ingredients: ings.map((n) => ({ ...prediction.ingredients[0]!, name_original: n, name_display: n })),
      steps: [{ ...prediction.steps[0]!, sensory_cues: cues.map((c) => ({ ...c, source: 'spoken' as const })) }],
    }) as GeminiExtractionOutput;

  it('needs whole words for ingredients ("salt" does not match "saltpetre")', () => {
    expect(scoreRecipe(mini([], [['salt']]), pred(['saltpetre'], [])).ingredients.matched).toBe(0);
    expect(scoreRecipe(mini([], [['salt']]), pred(['rock salt'], [])).ingredients.matched).toBe(1);
  });

  it('matches one prediction to at most one labelled ingredient', () => {
    expect(scoreRecipe(mini([], [['oil'], ['oil', 'groundnut oil']]), pred(['groundnut oil'], [])).ingredients.matched).toBe(1);
  });

  it('requires the right cue type and every concept group', () => {
    const cue = { id: 'c', step_hint: '', types: ['sound' as const], concepts: [['mustard'], ['splutter', 'तडतड']], quote: '' };
    expect(scoreRecipe(mini([cue], [['x']]), pred([], [{ type: 'sound', text: 'मोहरी तडतडली, mustard ready' }])).cues.matched).toBe(1);
    expect(scoreRecipe(mini([cue], [['x']]), pred([], [{ type: 'visual', text: 'mustard splutters' }])).cues.matched).toBe(0);
    expect(scoreRecipe(mini([cue], [['x']]), pred([], [{ type: 'sound', text: 'it splutters' }])).cues.matched).toBe(0);
  });
});

describe('scoreSet gate', () => {
  it('fails on cue fidelity for the example and lists missing predictions', () => {
    const s = scoreSet([truth, { ...truth, id: 'en-other' }], new Map([[truth.id, prediction]]));
    expect(s.pass).toBe(false);
    expect(s.failures.join('\n')).toMatch(/Missing predictions for: en-other/);
    expect(s.failures.join('\n')).toMatch(/Sensory-cue fidelity 75.0% < 85%/);
  });

  it('requires 2 recipes per language with requireComplete', () => {
    const s = scoreSet([truth], new Map([[truth.id, prediction]]), { requireComplete: true, languages: ['en', 'mr'] });
    expect(s.failures).toEqual(expect.arrayContaining(['Golden set has 1/2 en recipes', 'Golden set has 0/2 mr recipes']));
  });
});
