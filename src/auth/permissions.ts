/**
 * Role Permissions Matrix (docs/SPEC.md §2), client side.
 *
 * This only decides what the UI *offers*. The database (RLS + SECURITY DEFINER RPCs,
 * supabase/migrations) and the Worker enforce the same rules, so a tampered client
 * gains nothing. Keep the two in sync: tests/auth/permissions.test.ts pins this table.
 */
export const ROLES = ['owner', 'contributor', 'learner'] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  'vault.browse',
  'recipe.capture', // voice / OCR / import
  'recipe.clarify',
  'recipe.editDraft',
  'recipe.publish',
  'recipe.translate', // learners may trigger translate via the Worker
  'recipe.saveOffline',
  'recipe.cook',
  'recipe.copyWhatsApp',
  'share.manage', // create / revoke public links
  'utensil.calibrate',
  'household.invite',
  'household.manageRoles', // incl. promote contributor -> owner
  'household.allergyProfile',
  'vault.export',
  'vault.deleteOrTransfer',
  'consent.record', // Archivist-Assisted Keeper sessions
] as const;
export type Action = (typeof ACTIONS)[number];

const LEARNER: readonly Action[] = [
  'vault.browse',
  'recipe.translate',
  'recipe.saveOffline',
  'recipe.cook',
  'recipe.copyWhatsApp',
];

const CONTRIBUTOR: readonly Action[] = [
  ...LEARNER,
  'recipe.capture',
  'recipe.clarify',
  'recipe.editDraft',
  'recipe.publish',
  'share.manage',
  'utensil.calibrate',
  'consent.record',
];

const OWNER: readonly Action[] = [
  ...CONTRIBUTOR,
  'household.invite',
  'household.manageRoles',
  'household.allergyProfile',
  'vault.export',
  'vault.deleteOrTransfer',
];

export const PERMISSIONS: Record<Role, ReadonlySet<Action>> = {
  owner: new Set(OWNER),
  contributor: new Set(CONTRIBUTOR),
  learner: new Set(LEARNER),
};

export function can(role: Role | null | undefined, action: Action): boolean {
  return role ? PERMISSIONS[role].has(action) : false;
}

export const MAX_SEATS = 6;
