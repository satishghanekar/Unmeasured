/**
 * Pure edits on a RecipeDraft for the Review screen. Each returns a new draft.
 *
 * Provenance rules (SPEC §5):
 *  - A person editing a field makes it source 'manual', resolution 'verified'.
 *  - "Looks right" keeps the source and marks it 'verified'.
 *  - Answering a clarifying question makes the target source 'clarified', 'verified'.
 *  - "Nobody knows anymore" (memorial recipes) is 'accepted_unknown': honest, not a guess.
 *  - Allergens are never inferred: the checklist starts empty and pending.
 */
import type { DraftClarifyingQuestion, DraftIngredient, DraftStep, Provenance, RecipeDraft } from '../schemas/draft';

export const ALLERGENS = ['milk', 'wheat_gluten', 'peanut', 'tree_nut', 'sesame', 'mustard', 'soy', 'egg', 'fish', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

const verified = (source: Provenance['source']): Provenance => ({ source, resolution: 'verified' });

/** Every provenance in the draft with a path, for counting and "verify all" UIs. */
export function provenanceEntries(d: RecipeDraft): { path: string; p: Provenance }[] {
  const out: { path: string; p: Provenance }[] = [];
  d.ingredients.forEach((ing, i) => {
    for (const [k, p] of Object.entries(ing.provenance)) out.push({ path: `ingredients.${i}.provenance.${k}`, p });
  });
  d.steps.forEach((s, i) => {
    out.push({ path: `steps.${i}.provenance.instruction`, p: s.provenance.instruction });
    if (s.provenance.duration) out.push({ path: `steps.${i}.provenance.duration`, p: s.provenance.duration });
    s.sensory_cues.forEach((c, j) => out.push({ path: `steps.${i}.sensory_cues.${j}.provenance`, p: c.provenance }));
  });
  return out;
}

export function pendingCount(d: RecipeDraft): number {
  return provenanceEntries(d).filter((e) => e.p.resolution === 'pending').length;
}

export type PublishBlocker = 'allergens' | 'empty';

/**
 * What stops publishing. Pending provenance does NOT block (a family may publish and keep
 * checking), but allergens must be reviewed by a person, as the server also enforces.
 */
export function publishBlockers(d: RecipeDraft): PublishBlocker[] {
  const b: PublishBlocker[] = [];
  if (d.ingredients.length === 0 && d.steps.length === 0) b.push('empty');
  if (d.allergen_review_status !== 'confirmed') b.push('allergens');
  return b;
}

function mapIngredient(d: RecipeDraft, id: string, fn: (i: DraftIngredient) => DraftIngredient): RecipeDraft {
  return { ...d, ingredients: d.ingredients.map((i) => (i.id === id ? fn(i) : i)) };
}
function mapStep(d: RecipeDraft, id: string, fn: (s: DraftStep) => DraftStep): RecipeDraft {
  return { ...d, steps: d.steps.map((s) => (s.id === id ? fn(s) : s)) };
}

export interface IngredientEdit {
  name_display?: string;
  quantity_original?: string | null;
  unit_standard?: string | null;
  quantity_standard_value?: number | null;
  notes?: string | null;
}

export function editIngredient(d: RecipeDraft, id: string, e: IngredientEdit): RecipeDraft {
  return mapIngredient(d, id, (i) => {
    const p = { ...i.provenance };
    if ('name_display' in e && e.name_display !== i.name_display) p.name = verified('manual');
    if ('quantity_original' in e && e.quantity_original !== i.quantity_original) p.quantity_original = verified('manual');
    if ('unit_standard' in e && e.unit_standard !== i.unit_standard) p.unit = verified('manual');
    if ('quantity_standard_value' in e && e.quantity_standard_value !== i.quantity_standard_value) p.quantity_standard = verified('manual');
    return { ...i, ...e, provenance: p };
  });
}

/** "Looks right": verify every pending field of one ingredient, keeping its source. */
export function verifyIngredient(d: RecipeDraft, id: string): RecipeDraft {
  return mapIngredient(d, id, (i) => ({
    ...i,
    provenance: Object.fromEntries(Object.entries(i.provenance).map(([k, p]) => [k, p.resolution === 'pending' ? { ...p, resolution: 'verified' } : p])) as DraftIngredient['provenance'],
  }));
}

export function removeIngredient(d: RecipeDraft, id: string): RecipeDraft {
  return { ...d, ingredients: d.ingredients.filter((i) => i.id !== id) };
}

export function addIngredient(d: RecipeDraft, id: string, name: string): RecipeDraft {
  const m = verified('manual');
  const ing: DraftIngredient = {
    id,
    name_original: name,
    name_display: name,
    quantity_original: null,
    unit_standard: null,
    quantity_standard_value: null,
    notes: null,
    source_media_id: null,
    provenance: { name: m, quantity_original: m, unit: m, quantity_standard: m },
  };
  return { ...d, ingredients: [...d.ingredients, ing] };
}

export function editStepInstruction(d: RecipeDraft, id: string, text: string): RecipeDraft {
  return mapStep(d, id, (s) => (s.instruction_display === text ? s : { ...s, instruction_display: text, provenance: { ...s.provenance, instruction: verified('manual') } }));
}

export function verifyStep(d: RecipeDraft, id: string): RecipeDraft {
  const v = (p: Provenance): Provenance => (p.resolution === 'pending' ? { ...p, resolution: 'verified' } : p);
  return mapStep(d, id, (s) => ({
    ...s,
    provenance: { instruction: v(s.provenance.instruction), duration: s.provenance.duration ? v(s.provenance.duration) : null },
    sensory_cues: s.sensory_cues.map((c) => ({ ...c, provenance: v(c.provenance) })),
  }));
}

/** Utensil calibration (Settings, later phases) produces 'calibrated' standard quantities. */
export function calibrateIngredient(d: RecipeDraft, id: string, value: number, unit: string): RecipeDraft {
  return mapIngredient(d, id, (i) => ({
    ...i,
    quantity_standard_value: value,
    unit_standard: unit,
    provenance: { ...i.provenance, quantity_standard: verified('calibrated'), unit: verified('calibrated') },
  }));
}

export function setTitle(d: RecipeDraft, title: string): RecipeDraft {
  return { ...d, title };
}

export function setAllergens(d: RecipeDraft, allergens: string[], confirmed: boolean): RecipeDraft {
  return { ...d, confirmed_allergens: [...allergens].sort(), allergen_review_status: confirmed ? 'confirmed' : 'pending' };
}

// ---------------------------------------------------------------------------
// Clarifying questions
// ---------------------------------------------------------------------------

/** Resolve "steps.2.sensory_cues" style paths into a value, for showing the current state. */
export function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), obj);
}

function setPath<T>(obj: T, parts: string[], value: unknown): T {
  if (parts.length === 0) return value as T;
  const [k, ...rest] = parts;
  if (Array.isArray(obj)) {
    const copy = [...obj];
    copy[Number(k)] = setPath(copy[Number(k)], rest, value);
    return copy as T;
  }
  const o = (obj ?? {}) as Record<string, unknown>;
  return { ...o, [k!]: setPath(o[k!], rest, value) } as T;
}

export type ClarifyAnswer = { kind: 'answer'; text: string } | { kind: 'unknown' };

/**
 * The field-level patch a clarification makes, so it can go through patch_draft_field
 * (works offline and only conflicts if *that* field changed). Returns the target path
 * and the new value for it. Handles the three gap types the model emits.
 */
export function clarificationPatch(d: RecipeDraft, q: DraftClarifyingQuestion, a: ClarifyAnswer, newId: () => string): { path: string; value: unknown } {
  const resolution = a.kind === 'unknown' ? 'accepted_unknown' : 'verified';
  const prov: Provenance = { source: 'clarified', resolution };
  const parts = q.target_path.split('.');
  const current = getPath(d, q.target_path);

  // steps.N.sensory_cues -> add a cue (or a marker that nobody remembers)
  if (parts.at(-1) === 'sensory_cues' && Array.isArray(current)) {
    const type = q.gap_type === 'missing_sensory_cue' ? guessCueType(q.question) : 'visual';
    const cue = { id: newId(), type, text: a.kind === 'answer' ? a.text : '', provenance: prov };
    return { path: q.target_path, value: [...current, cue] };
  }
  // A provenance-bearing object (ingredient, step): fold the answer into notes / instruction.
  if (parts[0] === 'ingredients' && parts.length >= 2) {
    const base = `ingredients.${parts[1]}`;
    const ing = getPath(d, base) as DraftIngredient | undefined;
    if (ing) {
      const notes = a.kind === 'answer' ? [ing.notes, a.text].filter(Boolean).join('; ') : ing.notes;
      return { path: base, value: { ...ing, notes, provenance: { ...ing.provenance, quantity_original: prov, quantity_standard: { ...ing.provenance.quantity_standard, resolution: a.kind === 'unknown' ? 'accepted_unknown' : ing.provenance.quantity_standard.resolution } } } };
    }
  }
  if (parts[0] === 'steps' && parts.length >= 2) {
    const base = `steps.${parts[1]}`;
    const step = getPath(d, base) as DraftStep | undefined;
    if (step) {
      const instruction_display = a.kind === 'answer' ? `${step.instruction_display} (${a.text})` : step.instruction_display;
      const duration = q.gap_type === 'ambiguous_timing_or_heat' ? prov : step.provenance.duration;
      return { path: base, value: { ...step, instruction_display, provenance: { instruction: prov, duration } } };
    }
  }
  // Anything else: record the answer next to the gap so it isn't lost.
  return { path: 'additional_gaps', value: [...d.additional_gaps, `${q.question} → ${a.kind === 'answer' ? a.text : '?'}`] };
}

function guessCueType(question: string): 'visual' | 'aroma' | 'sound' | 'texture' | 'taste' {
  const q = question.toLowerCase();
  if (/smell|aroma|सुगंध|वास|खुशबू/.test(q)) return 'aroma';
  if (/sound|crackl|splutter|आवाज/.test(q)) return 'sound';
  if (/texture|feel|soft|consisten/.test(q)) return 'texture';
  if (/taste|salt|चव|स्वाद/.test(q)) return 'taste';
  return 'visual';
}

/** Apply a clarification locally (and drop the answered question). */
export function applyClarification(d: RecipeDraft, q: DraftClarifyingQuestion, patch: { path: string; value: unknown }): RecipeDraft {
  const next = setPath(d, patch.path.split('.'), patch.value);
  return { ...next, clarifying_questions: next.clarifying_questions.filter((x) => x.id !== q.id) };
}
