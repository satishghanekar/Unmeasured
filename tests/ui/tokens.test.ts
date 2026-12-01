/** Every text/background pairing the UI uses must meet WCAG 2.2 AA. Reads the real CSS. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast';

const css = readFileSync(new URL('../../src/styles/tokens.css', import.meta.url), 'utf8');
const tokens = Object.fromEntries([...css.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]));
const t = (name: string) => {
  const v = tokens[name];
  if (!v) throw new Error(`token --${name} missing`);
  return v;
};

const TEXT_PAIRS: [string, string][] = [
  ['ink', 'parchment'],
  ['ink', 'card'],
  ['ink', 'sunken'],
  ['ink-muted', 'parchment'],
  ['ink-muted', 'card'],
  ['ink-muted', 'sunken'],
  ['on-accent', 'terracotta'],
  ['on-accent', 'terracotta-dark'],
  ['terracotta-dark', 'parchment'],
  ['terracotta-dark', 'card'],
  ['terracotta-dark', 'terracotta-tint'],
  ['verified', 'verified-tint'],
  ['pending', 'pending-tint'],
  ['danger', 'danger-tint'],
  ['on-accent', 'danger'],
];

const UI_PAIRS: [string, string][] = [
  ['border-strong', 'parchment'],
  ['border-strong', 'card'],
  ['border-strong', 'sunken'],
  ['terracotta-dark', 'parchment'], // focus ring
  ['terracotta', 'parchment'], // primary button boundary
];

describe('design tokens meet WCAG 2.2 AA', () => {
  it('matches the SPEC §3 brand values', () => {
    expect(t('parchment')).toBe('#faf6f0');
    expect(t('card')).toBe('#fffdf9');
    expect(t('ink')).toBe('#1c1917');
    expect(t('terracotta')).toBe('#b84a27');
    expect(t('terracotta-dark')).toBe('#9a3412');
  });
  it.each(TEXT_PAIRS)('text --%s on --%s >= 4.5:1', (fg, bg) => {
    expect(contrast(t(fg), t(bg))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(UI_PAIRS)('UI boundary --%s on --%s >= 3:1', (fg, bg) => {
    expect(contrast(t(fg), t(bg))).toBeGreaterThanOrEqual(3);
  });
});
