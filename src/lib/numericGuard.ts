/**
 * Numeric-preservation guard (SPEC rule: "never let LLMs mutate numeric quantities during
 * translation"). Pulls the numbers out of a source and a translated string, in any of
 * our scripts, and checks they are the same multiset. Used by the Worker on every
 * translation and romanization; mismatches fall back to the original text and are flagged.
 */
const DIGIT_BASES = [0x0966 /* Devanagari */, 0x0ae6 /* Gujarati */, 0x0c66 /* Telugu */];
const FRACTIONS: Record<string, string> = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8' };

export function normalizeDigits(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const base = DIGIT_BASES.find((b) => c >= b && c <= b + 9);
    out += base !== undefined ? String(c - base) : (FRACTIONS[ch] ? ` ${FRACTIONS[ch]} ` : ch);
  }
  return out;
}

/** Numbers in a string, normalized: "2½ वाट्या" -> ["2", "1/2"]; "१.५" -> ["1.5"]; "1,5" -> ["1.5"]. */
export function numberTokens(s: string | null | undefined): string[] {
  if (!s) return [];
  const norm = normalizeDigits(s);
  return [...norm.matchAll(/\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?/g)]
    .map((m) => m[0].replace(/\s+/g, '').replace(',', '.').replace(/^0+(?=\d)/, ''))
    .sort();
}

export function sameNumbers(source: string | null | undefined, translated: string | null | undefined): boolean {
  const a = numberTokens(source);
  const b = numberTokens(translated);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
