import { describe, expect, it } from 'vitest';
import { ACTIONS, can, type Action, type Role } from '../../src/auth/permissions';

// Pinned copy of SPEC §2. A change here must be mirrored in the RLS migration.
const EXPECTED: Record<Role, Action[]> = {
  learner: ['vault.browse', 'recipe.translate', 'recipe.saveOffline', 'recipe.cook', 'recipe.copyWhatsApp'],
  contributor: [
    'vault.browse', 'recipe.translate', 'recipe.saveOffline', 'recipe.cook', 'recipe.copyWhatsApp',
    'recipe.capture', 'recipe.clarify', 'recipe.editDraft', 'recipe.publish', 'share.manage', 'utensil.calibrate', 'consent.record',
  ],
  owner: [...ACTIONS],
};

describe('role permissions matrix', () => {
  it.each(Object.entries(EXPECTED))('%s can do exactly its SPEC actions', (role, allowed) => {
    for (const a of ACTIONS) expect(can(role as Role, a), `${role} ${a}`).toBe(allowed.includes(a));
  });
  it('learners can never create or revoke public share links', () => {
    expect(can('learner', 'share.manage')).toBe(false);
  });
  it('no role means no access', () => {
    expect(can(null, 'vault.browse')).toBe(false);
  });
});
