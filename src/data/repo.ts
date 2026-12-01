/**
 * Data access behind one interface, so pages don't care whether they're talking to
 * Supabase (RLS-scoped, real) or the demo household (in-memory, for previews).
 */
import type { Role } from '../auth/permissions';
import type {
  AiJob,
  DraftWriteResult,
  FieldPatchResult,
  InviteLink,
  Member,
  PublishResult,
  RecipeDetail,
  RecipeSummary,
  StoredTranslation,
  VaultSummary,
  AccountDeletionResult,
  PublicShare,
  ShareSettings,
  ShareState,
} from './types';
import type { RecipeDraft } from '../schemas/draft';
import type { UiLang } from '../i18n';

export interface VaultRepo {
  listVaults(): Promise<VaultSummary[]>;
  createVault(name: string, lang: UiLang): Promise<string>;
  listRecipes(vaultId: string, lang: UiLang): Promise<RecipeSummary[]>;
  listMembers(vaultId: string): Promise<Member[]>;
  /** Seats used = members + outstanding invites (owners only see invites). */
  seatsUsed(vaultId: string): Promise<number>;
  listActiveJobs(vaultId: string): Promise<AiJob[]>;
  /** Realtime ai_jobs updates. Returns an unsubscribe function. */
  subscribeJobs(vaultId: string, onChange: () => void): () => void;
  setMemberRole(vaultId: string, userId: string, role: Role): Promise<void>;
  createInvite(vaultId: string, role: Exclude<Role, 'owner'>, turnstileToken: string): Promise<InviteLink>;
  acceptInvite(token: string, turnstileToken: string): Promise<{ vault_id: string; role: Role }>;

  // Phase 3: review, publish, translate
  getRecipe(recipeId: string): Promise<RecipeDetail | null>;
  /** save_draft: compare-and-swap on draft_version. A conflict returns the server's draft. */
  saveDraft(recipeId: string, expectedVersion: number, draft: RecipeDraft): Promise<DraftWriteResult>;
  /** patch_draft_field: only conflicts if *that* field changed since `expectedHash`. */
  patchDraftField(recipeId: string, path: string, expectedHash: string, value: unknown): Promise<FieldPatchResult>;
  publishRecipe(recipeId: string, expectedVersion: number): Promise<PublishResult>;
  getTranslation(recipeId: string, lang: UiLang, revision: number): Promise<StoredTranslation | null>;
  /** Worker: translate the published revision (any member, learners included). */
  translateRecipe(recipeId: string, lang: UiLang): Promise<StoredTranslation>;
  /** Worker: best-effort romanization of a just-published non-English revision. */
  romanizeRevision(recipeId: string, revision: number): Promise<void>;
  fetchMedia(mediaId: string): Promise<Blob>;

  // Phase 4: sharing and account safety
  manageShareLink(recipeId: string, action: 'create' | 'revoke' | 'update_settings', settings?: Partial<ShareSettings>): Promise<ShareState>;
  /** Anonymous: null when the link is revoked, unknown or the recipe isn't published. */
  readPublicShare(token: string): Promise<PublicShare | null>;
  /** Anonymous audio for a share link that includes audio. */
  fetchSharedMedia(token: string, mediaId: string): Promise<Blob>;
  transferOwnership(vaultId: string, newOwnerId: string): Promise<void>;
  requestAccountDeletion(confirmVaultDeletion: boolean): Promise<AccountDeletionResult>;
}
