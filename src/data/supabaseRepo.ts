/** VaultRepo backed by Supabase (RLS does the scoping) and the Worker (/api/invites). */
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiFetch } from '../lib/api';
import type { VaultRepo } from './repo';
import type { AiJob, AllergenReviewStatus, Member, RecipeDetail, RecipeMediaInfo, RecipeSummary, ShareState, StoredTranslation, VaultSummary, AccountDeletionResult, PublicShare } from './types';
import type { RecipeDraft } from '../schemas/draft';
import { ApiError } from '../lib/api';
import { config } from '../lib/config';
import { isUiLang } from '../i18n';
import type { Role } from '../auth/permissions';

function unwrap<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

const ACTIVE_JOB_STATUSES = ['queued', 'uploading', 'processing', 'retrying', 'failed'];

export function createSupabaseRepo(sb: SupabaseClient): VaultRepo {
  return {
    async listVaults() {
      const { data: auth } = await sb.auth.getUser();
      const rows = unwrap(
        await sb.from('vault_members').select('role, vaults(id, name, max_seats, ui_language)').eq('user_id', auth.user?.id ?? ''),
      ) as unknown as { role: Role; vaults: { id: string; name: string; max_seats: number; ui_language: string } }[];
      return rows.map(
        (r): VaultSummary => ({
          id: r.vaults.id,
          name: r.vaults.name,
          role: r.role,
          max_seats: r.vaults.max_seats,
          ui_language: isUiLang(r.vaults.ui_language) ? r.vaults.ui_language : 'en',
        }),
      );
    },

    async createVault(name, lang) {
      return unwrap(await sb.rpc('create_vault', { p_name: name, p_ui_language: lang })) as string;
    },

    async listRecipes(vaultId, lang) {
      const rows = unwrap(
        await sb
          .from('recipes')
          .select(
            'id, title, cook_name, original_languages, lifecycle_status, dietary_tags, current_revision, updated_at, ' +
              'draft_allergen_status:working_draft_json->>allergen_review_status, ' +
              'recipe_revisions(revision_number, allergen_review_status:snapshot_json->>allergen_review_status), ' +
              'recipe_translations(target_lang, source_revision_number, title:free_text_payload->>title)',
          )
          .eq('vault_id', vaultId)
          .neq('lifecycle_status', 'archived')
          .order('updated_at', { ascending: false }),
      ) as unknown as (Omit<RecipeSummary, 'allergen_review_status' | 'title_lang'> & {
        draft_allergen_status: string | null;
        recipe_revisions: { revision_number: number; allergen_review_status: string | null }[];
        recipe_translations: { target_lang: string; source_revision_number: number; title: string | null }[];
      })[];
      return rows.map((r) => {
        // Published recipes show the *published* revision's allergen state, never the draft's (SPEC principle 5).
        const rev = r.recipe_revisions.find((x) => x.revision_number === r.current_revision);
        const raw = r.lifecycle_status === 'published' ? rev?.allergen_review_status : r.draft_allergen_status;
        const status: AllergenReviewStatus = raw == null ? null : raw === 'pending' ? 'pending' : 'confirmed';
        const tr = r.recipe_translations.find((x) => x.target_lang === lang && x.source_revision_number === r.current_revision);
        return {
          id: r.id,
          title: r.title,
          title_lang: r.original_languages[0] ?? 'en',
          title_translated: tr?.title ?? null,
          cook_name: r.cook_name,
          original_languages: r.original_languages,
          lifecycle_status: r.lifecycle_status,
          dietary_tags: r.dietary_tags,
          allergen_review_status: status,
          current_revision: r.current_revision,
          updated_at: r.updated_at,
        };
      });
    },

    async listMembers(vaultId) {
      return unwrap(await sb.from('vault_members').select('user_id, role, display_name').eq('vault_id', vaultId).order('joined_at')) as Member[];
    },

    async seatsUsed(vaultId) {
      const m = await sb.from('vault_members').select('user_id', { count: 'exact', head: true }).eq('vault_id', vaultId);
      const i = await sb
        .from('vault_invites')
        .select('id', { count: 'exact', head: true })
        .eq('vault_id', vaultId)
        .is('used_at', null)
        .is('revoked_at', null)
        .gt('expires_at', new Date().toISOString());
      return (m.count ?? 0) + (i.count ?? 0); // non-owners see 0 invites (RLS), which is fine for display
    },

    async listActiveJobs(vaultId) {
      const rows = unwrap(
        await sb
          .from('ai_jobs')
          .select('id, recipe_id, status, updated_at, recipes(title)')
          .eq('vault_id', vaultId)
          .in('status', ACTIVE_JOB_STATUSES)
          .order('created_at', { ascending: false })
          .limit(10),
      ) as unknown as (Omit<AiJob, 'recipe_title'> & { recipes: { title: string } | null })[];
      return rows.map((r) => ({ id: r.id, recipe_id: r.recipe_id, status: r.status, updated_at: r.updated_at, recipe_title: r.recipes?.title ?? null }));
    },

    subscribeJobs(vaultId, onChange) {
      const channel = sb
        .channel(`ai_jobs:${vaultId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_jobs', filter: `vault_id=eq.${vaultId}` }, () => onChange())
        .subscribe();
      return () => {
        void sb.removeChannel(channel);
      };
    },

    async setMemberRole(vaultId, userId, role) {
      unwrap(await sb.from('vault_members').update({ role }).eq('vault_id', vaultId).eq('user_id', userId).select('user_id'));
    },

    async createInvite(vaultId, role, turnstileToken) {
      return apiFetch('/api/invites', { method: 'POST', body: JSON.stringify({ vault_id: vaultId, role, turnstile_token: turnstileToken }) });
    },

    async acceptInvite(token, turnstileToken) {
      return apiFetch('/api/invites/accept', { method: 'POST', body: JSON.stringify({ token, turnstile_token: turnstileToken }) });
    },

    async getRecipe(recipeId) {
      const res = await sb
        .from('recipes')
        .select(
          'id, vault_id, title, cook_name, original_languages, lifecycle_status, current_revision, draft_version, working_draft_json, share_token, share_settings_json, ' +
            'recipe_revisions(revision_number, snapshot_json, original_romanized_json), ' +
            'recipe_media(id, media_type, mime_type, segment_index, duration_sec)',
        )
        .eq('id', recipeId)
        .maybeSingle();
      const row = unwrap(res) as unknown as
        | (Omit<RecipeDetail, 'draft' | 'published' | 'media'> & {
            working_draft_json: RecipeDraft | null;
            recipe_revisions: { revision_number: number; snapshot_json: RecipeDraft; original_romanized_json: Record<string, unknown> | null }[];
            recipe_media: RecipeMediaInfo[];
          })
        | null;
      if (!row) return null;
      const rev = row.recipe_revisions.find((r) => r.revision_number === row.current_revision);
      const { working_draft_json, recipe_revisions: _revs, recipe_media, share_token, share_settings_json, ...rest } = row as typeof row & {
        share_token?: string | null;
        share_settings_json?: ShareState['share_settings_json'];
      };
      return {
        ...rest,
        // Learners can't read share_token (column grant); the select above then simply omits it.
        share: share_settings_json ? { share_token: share_token ?? null, share_settings_json } : null,
        draft: working_draft_json,
        published: rev ? { revision_number: rev.revision_number, snapshot: rev.snapshot_json, original_romanized: rev.original_romanized_json } : null,
        media: [...recipe_media].sort((a, b) => (a.segment_index ?? 0) - (b.segment_index ?? 0)),
      };
    },

    async saveDraft(recipeId, expectedVersion, draft) {
      const r = unwrap(await sb.rpc('save_draft', { p_recipe_id: recipeId, p_expected_draft_version: expectedVersion, p_next_draft_json: draft })) as {
        ok: boolean;
        draft_version: number;
        working_draft_json?: RecipeDraft;
      };
      return r.ok ? { ok: true, draft_version: r.draft_version } : { ok: false, draft_version: r.draft_version, draft: r.working_draft_json! };
    },

    async patchDraftField(recipeId, path, expectedHash, value) {
      const r = unwrap(
        await sb.rpc('patch_draft_field', { p_recipe_id: recipeId, p_target_path: path, p_expected_field_hash: expectedHash, p_patch_value: value }),
      ) as { ok: boolean; draft_version: number; current_value?: unknown };
      return r.ok ? { ok: true, draft_version: r.draft_version } : { ok: false, draft_version: r.draft_version, current_value: r.current_value };
    },

    async publishRecipe(recipeId, expectedVersion) {
      const r = unwrap(await sb.rpc('publish_recipe', { p_recipe_id: recipeId, p_expected_draft_version: expectedVersion })) as {
        ok: boolean;
        draft_version: number;
        revision_number?: number;
        working_draft_json?: RecipeDraft;
      };
      return r.ok
        ? { ok: true, revision_number: r.revision_number!, draft_version: r.draft_version }
        : { ok: false, draft_version: r.draft_version, draft: r.working_draft_json! };
    },

    async getTranslation(recipeId, lang, revision) {
      const rows = unwrap(
        await sb
          .from('recipe_translations')
          .select('target_lang, source_revision_number, free_text_payload')
          .eq('recipe_id', recipeId)
          .eq('target_lang', lang)
          .eq('source_revision_number', revision)
          .limit(1),
      ) as { target_lang: string; source_revision_number: number; free_text_payload: StoredTranslation['payload'] }[];
      const r = rows[0];
      return r ? { target_lang: r.target_lang, source_revision_number: r.source_revision_number, payload: r.free_text_payload } : null;
    },

    async translateRecipe(recipeId, lang) {
      return apiFetch<StoredTranslation>(`/api/recipes/${recipeId}/translate`, { method: 'POST', body: JSON.stringify({ target_lang: lang }) });
    },

    async romanizeRevision(recipeId, revision) {
      await apiFetch(`/api/recipes/${recipeId}/romanize`, { method: 'POST', body: JSON.stringify({ revision_number: revision }) });
    },

    async fetchMedia(mediaId) {
      const token = (await sb.auth.getSession()).data.session?.access_token;
      const res = await fetch(`${config.workerApiUrl}/api/media/${mediaId}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new ApiError(res.status, 'NOT_FOUND', res.statusText);
      return res.blob();
    },

    async manageShareLink(recipeId, action, settings) {
      return unwrap(await sb.rpc('manage_share_link', { p_recipe_id: recipeId, p_action: action, p_settings_json: settings ?? null })) as ShareState;
    },
    async readPublicShare(token) {
      const r = await sb.rpc('read_public_share', { p_share_token: token });
      if (r.error) return null; // malformed tokens look exactly like revoked ones
      return (r.data as PublicShare | null) ?? null;
    },
    async fetchSharedMedia(token, mediaId) {
      const res = await fetch(`${config.workerApiUrl}/api/share/${token}/media/${mediaId}`);
      if (!res.ok) throw new ApiError(res.status, 'NOT_FOUND', res.statusText);
      return res.blob();
    },
    async transferOwnership(vaultId, newOwnerId) {
      unwrap(await sb.rpc('transfer_vault_ownership', { p_vault_id: vaultId, p_new_owner_id: newOwnerId }));
    },
    async requestAccountDeletion(confirm) {
      return unwrap(await sb.rpc('request_account_deletion', { p_confirm_vault_deletion: confirm })) as AccountDeletionResult;
    },
  };
}
