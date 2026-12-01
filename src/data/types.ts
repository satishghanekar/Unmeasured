import type { Role } from '../auth/permissions';
import type { UiLang } from '../i18n';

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
