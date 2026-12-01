import axe from 'axe-core';

/**
 * Phase 1 DoD: 0 critical/serious axe violations. color-contrast is disabled because
 * jsdom can't compute styles; tokens.test.ts checks every colour pair numerically.
 */
export async function seriousViolations(root: Element = document.body) {
  const res = await axe.run(root, { rules: { 'color-contrast': { enabled: false } }, resultTypes: ['violations'] });
  return res.violations
    .filter((v) => v.impact === 'critical' || v.impact === 'serious')
    .map((v) => `${v.impact} ${v.id}: ${v.help} -> ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}
