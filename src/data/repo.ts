/**
 * Data access behind one interface, so pages don't care whether they're talking to
 * Supabase (RLS-scoped, real) or the demo household (in-memory, for previews).
 */
import type { Role } from '../auth/permissions';
import type { AiJob, InviteLink, Member, RecipeSummary, VaultSummary } from './types';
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
}
