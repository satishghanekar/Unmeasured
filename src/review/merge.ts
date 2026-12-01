/**
 * Three-way merge for the Review Diff Modal (SPEC §4 save_draft, Phase 3 DoD "concurrent
 * draft edit opens Diff Modal with zero data loss").
 *
 * When save_draft says someone else saved first, we have three drafts: `base` (what this
 * screen loaded), `mine` (what's on screen now) and `theirs` (the server's current one).
 * Changes are compared per unit: each top-level field, and each ingredient / step by id.
 * A unit only one side changed is taken automatically; a unit both sides changed
 * differently is a conflict the person picks. Nothing is dropped silently.
 */
import type { DraftIngredient, DraftStep, RecipeDraft } from '../schemas/draft';

type ListKey = 'ingredients' | 'steps';
const LIST_KEYS: ListKey[] = ['ingredients', 'steps'];
type Item = DraftIngredient | DraftStep;

export type UnitKey = `field:${string}` | `ingredients:${string}` | `steps:${string}` | `order:${ListKey}`;

export interface Conflict {
  key: UnitKey;
  /** Undefined means "deleted on that side". */
  mine: unknown;
  theirs: unknown;
}

export interface MergeResult {
  /** Draft with every non-conflicting change applied (conflicts default to theirs). */
  merged: RecipeDraft;
  conflicts: Conflict[];
  /** Units taken from the other person's save without asking. */
  autoTheirs: UnitKey[];
}

export type Choice = 'mine' | 'theirs';

const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

export function stableJson(v: unknown): string {
  if (v === undefined) return 'undefined';
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.keys(val as object).sort().map((k) => [k, (val as Record<string, unknown>)[k]]))
      : val,
  );
}

const byId = (items: Item[] | undefined) => new Map((items ?? []).map((i) => [i.id, i]));
const ids = (items: Item[] | undefined) => (items ?? []).map((i) => i.id);

/** Pick between base/mine/theirs for one unit. */
function three<T>(base: T, mine: T, theirs: T): { value: T; conflict: boolean; tookTheirs: boolean } {
  if (same(mine, theirs)) return { value: mine, conflict: false, tookTheirs: false };
  if (same(mine, base)) return { value: theirs, conflict: false, tookTheirs: true };
  if (same(theirs, base)) return { value: mine, conflict: false, tookTheirs: false };
  return { value: theirs, conflict: true, tookTheirs: false };
}

export function mergeDrafts(base: RecipeDraft, mine: RecipeDraft, theirs: RecipeDraft): MergeResult {
  const conflicts: Conflict[] = [];
  const autoTheirs: UnitKey[] = [];
  const merged: Record<string, unknown> = {};

  const fieldKeys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)]);
  for (const k of fieldKeys) {
    if ((LIST_KEYS as string[]).includes(k)) continue;
    const b = (base as unknown as Record<string, unknown>)[k];
    const m = (mine as unknown as Record<string, unknown>)[k];
    const t = (theirs as unknown as Record<string, unknown>)[k];
    const r = three(b, m, t);
    const key = `field:${k}` as UnitKey;
    if (r.conflict) conflicts.push({ key, mine: m, theirs: t });
    if (r.tookTheirs) autoTheirs.push(key);
    if (r.value !== undefined) merged[k] = r.value;
  }

  for (const list of LIST_KEYS) {
    const b = byId(base[list] as Item[]);
    const m = byId(mine[list] as Item[]);
    const t = byId(theirs[list] as Item[]);
    const items = new Map<string, Item>();
    for (const id of new Set([...b.keys(), ...m.keys(), ...t.keys()])) {
      const r = three(b.get(id), m.get(id), t.get(id));
      const key = `${list}:${id}` as UnitKey;
      if (r.conflict) conflicts.push({ key, mine: m.get(id), theirs: t.get(id) });
      if (r.tookTheirs) autoTheirs.push(key);
      if (r.value) items.set(id, r.value);
    }
    // Order: whoever reordered wins; if both did, theirs (and it's listed as a conflict).
    // Only the relative order of items all three share counts as "reordering"; additions
    // and deletions are handled per item above.
    const shared = (xs: Item[]) => ids(xs).filter((id) => b.has(id) && m.has(id) && t.has(id));
    const order = three(shared(base[list] as Item[]), shared(mine[list] as Item[]), shared(theirs[list] as Item[]));
    const orderKey = `order:${list}` as UnitKey;
    if (order.conflict) conflicts.push({ key: orderKey, mine: shared(mine[list] as Item[]), theirs: shared(theirs[list] as Item[]) });
    merged[list] = arrange(order.value, items);
  }

  return { merged: merged as unknown as RecipeDraft, conflicts, autoTheirs };
}

/** Lay out items in the chosen order; items added on the other side go at the end. */
function arrange(order: string[], items: Map<string, Item>): Item[] {
  const out: Item[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const it = items.get(id);
    if (it && !seen.has(id)) {
      out.push(it);
      seen.add(id);
    }
  }
  for (const [id, it] of items) if (!seen.has(id)) out.push(it);
  return renumberSteps(out);
}

/** Steps are numbered by position; copies rather than mutating the inputs. */
function renumberSteps(items: Item[]): Item[] {
  return items.map((it, i) => ('step_number' in it && it.step_number !== i + 1 ? { ...it, step_number: i + 1 } : it));
}

/** Apply the person's choices to a merge result. Unlisted conflicts keep the default (theirs). */
export function resolveConflicts(result: MergeResult, choices: Partial<Record<UnitKey, Choice>>): RecipeDraft {
  const draft = structuredClone(result.merged) as RecipeDraft & Record<string, unknown>;
  for (const c of result.conflicts) {
    if (choices[c.key] !== 'mine') continue;
    const [kind, rest] = splitKey(c.key);
    if (kind === 'field') {
      if (c.mine === undefined) delete draft[rest];
      else draft[rest] = structuredClone(c.mine);
    } else if (kind === 'order') {
      const list = rest as ListKey;
      draft[list] = arrange(c.mine as string[], byId(draft[list] as Item[])) as never;
    } else {
      const list = kind as ListKey;
      const arr = [...(draft[list] as Item[])];
      const i = arr.findIndex((x) => x.id === rest);
      if (c.mine === undefined) {
        if (i >= 0) arr.splice(i, 1);
      } else if (i >= 0) arr[i] = structuredClone(c.mine as Item);
      else arr.push(structuredClone(c.mine as Item));
      draft[list] = renumberSteps(arr) as never;
    }
  }
  return draft;
}

function splitKey(key: UnitKey): [string, string] {
  const i = key.indexOf(':');
  return [key.slice(0, i), key.slice(i + 1)];
}
