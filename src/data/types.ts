import type { Role } from '../auth/permissions';
import type { UiLang } from '../i18n';
import type { RecipeDraft } from '../schemas/draft';
import type { TranslationPayload } from '../schemas/recipe';

export interface VaultSummary {
  id: string;
  name: string;
  role: Role;
  max_seats: number;
  ui_language: UiLang;
}

export interface Member {
  user_id: string;
  role: Role;
  display_name: string | null;
  email?: string | null;
}

export type AllergenReviewStatus = 'pending' | 'confirmed' | null;

export interface RecipeSummary {
  id: string;
  title: string;
  /** BCP-47 code of the title's language: drives the `lang` attribute (SPEC §3). */
  title_lang: string;
  /** Optional title in the current UI language, when a translation exists. */
  title_translated?: string | null;
  cook_name: string | null;
  original_languages: string[];
  lifecycle_status: 'draft' | 'published' | 'archived';
  dietary_tags: string[];
  allergen_review_status: AllergenReviewStatus;
  current_revision: number;
  updated_at: string;
}

export type JobStatus = 'queued' | 'uploading' | 'processing' | 'retrying' | 'succeeded' | 'failed';

export interface AiJob {
  id: string;
  recipe_id: string;
  recipe_title: string | null;
  status: JobStatus;
  updated_at: string;
}

export interface InviteLink {
  url: string;
  expires_at: string;
}

// ---------------------------------------------------------------------------
// Phase 3: one recipe, its working draft and its published revision
// ---------------------------------------------------------------------------

export interface RecipeMediaInfo {
  id: string;
  media_type: 'audio_segment' | 'scan_ocr_page' | 'step_photo' | 'consent_audio';
  mime_type: string;
  segment_index: number | null;
  duration_sec: number | null;
}

export interface PublishedRevision {
  revision_number: number;
  snapshot: RecipeDraft;
  original_romanized: Record<string, unknown> | null;
}

export interface RecipeDetail {
  id: string;
  vault_id: string;
  title: string;
  cook_name: string | null;
  original_languages: string[];
  lifecycle_status: 'draft' | 'published' | 'archived';
  current_revision: number;
  draft_version: number;
  /** Null until the write-up finishes (and again right after publishing). */
  draft: RecipeDraft | null;
  published: PublishedRevision | null;
  media: RecipeMediaInfo[];
  /** Share link state; only owners and contributors can see it. */
  share?: ShareState | null;
}

export type DraftWriteResult = { ok: true; draft_version: number } | { ok: false; draft_version: number; draft: RecipeDraft };
export type FieldPatchResult = { ok: true; draft_version: number } | { ok: false; draft_version: number; current_value: unknown };
export type PublishResult = { ok: true; revision_number: number; draft_version: number } | { ok: false; draft_version: number; draft: RecipeDraft };

export interface StoredTranslation {
  target_lang: string;
  source_revision_number: number;
  payload: TranslationPayload & { numeric_mismatches?: string[] };
}

// ---------------------------------------------------------------------------
// Phase 4: sharing, account safety
// ---------------------------------------------------------------------------
export interface ShareSettings {
  include_story: boolean;
  include_allergens: boolean;
  include_audio: boolean;
}

export interface ShareState {
  share_token: string | null;
  share_settings_json: ShareSettings;
}

/** What read_public_share returns: a sanitized published revision. */
export interface PublicShare {
  title: string;
  cook_name: string | null;
  original_languages: string[];
  servings_display: string | null;
  equipment: string[];
  ingredients: RecipeDraft['ingredients'];
  steps: (Omit<RecipeDraft['steps'][number], 'audio_media_id' | 'audio_start_sec' | 'audio_end_sec'> & {
    audio_media_id?: string | null;
    audio_start_sec?: number | null;
    audio_end_sec?: number | null;
  })[];
  revision_number: number;
  story_summary?: string | null;
  allergen_review_status?: 'pending' | 'confirmed';
  confirmed_allergens?: string[];
  audio_media_ids?: string[];
}

export type AccountDeletionResult =
  | { ok: true; vault_deletion_scheduled_for: string }
  | { ok: false; code: 'OWNERSHIP_TRANSFER_REQUIRED'; vaults: { vault_id: string; name: string; members: number }[] };
