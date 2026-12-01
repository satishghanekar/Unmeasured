import glossaryJson from './glossary.json';
import type { UiLang } from '../index';

export type GlossaryKind = 'ingredient' | 'technique' | 'measure';

export interface GlossaryEntry {
  id: string;
  kind: GlossaryKind;
  en: string;
  mr: string;
  hi: string;
  te: string;
  gu: string;
  aliases: string[];
  note?: string;
  /** Human-review reminder only. Never used to infer allergens (SPEC principle 5). */
  allergen_note?: string;
}

export const glossary: GlossaryEntry[] = glossaryJson.entries as GlossaryEntry[];

const norm = (s: string) => s.normalize('NFC').toLocaleLowerCase().trim();

const index = new Map<string, GlossaryEntry>();
for (const e of glossary) {
  for (const term of [e.en, e.mr, e.hi, e.te, e.gu, ...e.aliases]) index.set(norm(term), e);
}

/** Exact lookup by any name, in any of the 5 languages or a common romanization. */
export function lookupTerm(term: string): GlossaryEntry | undefined {
  return index.get(norm(term));
}

/** The everyday name of a glossary entry in the given UI language. */
export function termIn(entry: GlossaryEntry, lang: UiLang): string {
  return entry[lang];
}

/**
 * Expands a search query with every glossary synonym, so searching "halad" finds a
 * recipe whose tags say "haldi" or "हळद".
 */
export function expandSearchTerms(query: string): string[] {
  const q = norm(query);
  if (!q) return [];
  const out = new Set([q]);
  for (const [term, entry] of index) {
    if (term === q || (q.length >= 3 && term.includes(q))) {
      for (const t of [entry.en, entry.mr, entry.hi, entry.te, entry.gu, ...entry.aliases]) out.add(norm(t));
    }
  }
  return [...out];
}
