import { describe, expect, it } from 'vitest';
import { expandSearchTerms, glossary, lookupTerm } from '../../src/i18n/glossary';
import en from '../../src/i18n/locales/en.json';
import gu from '../../src/i18n/locales/gu.json';
import hi from '../../src/i18n/locales/hi.json';
import mr from '../../src/i18n/locales/mr.json';
import te from '../../src/i18n/locales/te.json';

function keys(obj: object, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
}
const placeholders = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
function get(obj: any, path: string): string {
  return path.split('.').reduce((o, k) => o[k], obj);
}

const enKeys = keys(en).sort();

describe.each([
  ['mr', mr],
  ['hi', hi],
  ['te', te],
  ['gu', gu],
])('%s UI bundle', (_lang, bundle) => {
  it('has exactly the English keys', () => {
    expect(keys(bundle).sort()).toEqual(enKeys);
  });
  it('keeps every {{placeholder}}', () => {
    for (const k of enKeys) expect(placeholders(get(bundle, k)), k).toEqual(placeholders(get(en, k)));
  });
  it('has no empty strings', () => {
    for (const k of enKeys) expect(get(bundle, k).trim(), k).not.toBe('');
  });
});

describe('culinary glossary', () => {
  it('has every language for every entry and unique ids', () => {
    const ids = new Set<string>();
    for (const e of glossary) {
      expect(ids.has(e.id), e.id).toBe(false);
      ids.add(e.id);
      for (const l of ['en', 'mr', 'hi', 'te', 'gu'] as const) expect(e[l], `${e.id}.${l}`).toBeTruthy();
    }
  });
  it('maps regional names to one entry', () => {
    expect(lookupTerm('halad')?.id).toBe('turmeric');
    expect(lookupTerm('हळद')?.id).toBe('turmeric');
    expect(lookupTerm('Haldi')?.id).toBe('turmeric');
    expect(lookupTerm('phodni')?.id).toBe('tempering');
    expect(lookupTerm('vaghar')?.id).toBe('tempering');
    expect(lookupTerm('hing')?.allergen_note).toMatch(/wheat/);
  });
  it('expands search across languages', () => {
    const terms = expandSearchTerms('halad');
    expect(terms).toEqual(expect.arrayContaining(['haldi', 'हल्दी', 'పసుపు', 'turmeric']));
    expect(expandSearchTerms('a')).toEqual(['a']);
  });
});
