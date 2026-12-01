-- Unmeasured Phase 1 — core schema (docs/SPEC.md §4).
-- All tables: uuid primary keys, timestamptz. RLS lives in ..._rls.sql, RPCs in ..._rpcs.sql.

-- ---------------------------------------------------------------------------
-- Enum-like domains. Plain CHECK constraints keep migrations easy to evolve.
-- ---------------------------------------------------------------------------
create domain public.vault_role as text check (value in ('owner', 'contributor', 'learner'));
create domain public.ui_lang as text check (value in ('en', 'mr', 'hi', 'te', 'gu'));

-- ---------------------------------------------------------------------------
-- Vaults & membership
-- ---------------------------------------------------------------------------
create table public.vaults (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  owner_id uuid not null references auth.users (id),
  max_seats int not null default 6 check (max_seats between 1 and 6),
  ui_language public.ui_lang not null default 'en',
  deletion_scheduled_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.vault_members (
  vault_id uuid not null references public.vaults (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.vault_role not null,
  display_name text,
  joined_at timestamptz not null default now(),
  primary key (vault_id, user_id)
);
create index vault_members_user_idx on public.vault_members (user_id);

create table public.vault_invites (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null references public.vaults (id) on delete cascade,
  token_hash text not null unique, -- sha256 hex of the raw invite token; the raw token is never stored
  role public.vault_role not null check (role in ('contributor', 'learner')),
  created_by uuid not null references auth.users (id),
  expires_at timestamptz not null,
  used_by uuid references auth.users (id),
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index vault_invites_vault_idx on public.vault_invites (vault_id);

-- ---------------------------------------------------------------------------
-- AI quota (zero direct user writes; mutated only by reserve/settle RPCs)
-- ---------------------------------------------------------------------------
create table public.vault_usage (
  vault_id uuid not null references public.vaults (id) on delete cascade,
  billing_month text not null check (billing_month ~ '^\d{4}-\d{2}$'),
  ai_calls_count int not null default 0,
  reserved_cents int not null default 0,
  settled_cents int not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  primary key (vault_id, billing_month)
);

-- One row per reserve call; lets settle be idempotent and lets quotas count calls by kind.
create table public.ai_quota_reservations (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null references public.vaults (id) on delete cascade,
  billing_month text not null,
  kind text not null check (kind in ('extract', 'clarify', 'translate', 'romanize')),
  estimated_cents int not null check (estimated_cents >= 0),
  actual_cents int,
  input_tokens bigint,
  output_tokens bigint,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index ai_quota_reservations_month_idx on public.ai_quota_reservations (vault_id, billing_month, kind);

-- ---------------------------------------------------------------------------
-- Household settings
-- ---------------------------------------------------------------------------
create table public.vault_allergies (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null unique references public.vaults (id) on delete cascade,
  -- US FDA Big 9 + mustard + coconut. Never auto-inferred by AI.
  allergens text[] not null default '{}' check (
    allergens <@ array['milk','egg','fish','shellfish','tree_nuts','peanuts','wheat','soy','sesame','mustard','coconut']::text[]
  ),
  updated_at timestamptz not null default now()
);

create table public.measurement_profiles (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null references public.vaults (id) on delete cascade,
  display_name text not null,
  capacity_ml numeric check (capacity_ml is null or capacity_ml > 0),
  staple_grams_note text,
  photo_r2_key text,
  verified_by uuid references auth.users (id),
  updated_at timestamptz not null default now()
);
create index measurement_profiles_vault_idx on public.measurement_profiles (vault_id);

-- ---------------------------------------------------------------------------
-- Recipes
-- ---------------------------------------------------------------------------
create table public.recipes (
  id uuid primary key, -- client-generated so offline capture is idempotent
  vault_id uuid not null references public.vaults (id) on delete cascade,
  title text not null default '',
  cook_name text,
  recorded_by uuid references auth.users (id),
  original_languages text[] not null default '{}',
  capture_mode text not null check (capture_mode in ('voice', 'ocr', 'voice_plus_ocr', 'import')),
  lifecycle_status text not null default 'draft' check (lifecycle_status in ('draft', 'published', 'archived')),
  -- Denormalized published columns: written ONLY by publish_recipe().
  prep_ahead text[] not null default '{}',
  equipment text[] not null default '{}',
  servings_display text,
  dietary_tags text[] not null default '{}',
  current_revision int not null default 0,
  draft_version int not null default 1 check (draft_version >= 1), -- strictly monotonic
  working_draft_json jsonb,
  share_token uuid unique,
  share_settings_json jsonb not null default '{"include_story": false, "include_allergens": true, "include_audio": false}',
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index recipes_vault_idx on public.recipes (vault_id, updated_at desc);

create table public.consents (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null references public.vaults (id) on delete cascade,
  recipe_id uuid references public.recipes (id) on delete set null,
  person_recorded text not null,
  recorded_by uuid not null references auth.users (id),
  consent_text_version text not null,
  consent_audio_media_id uuid,
  recorded_at timestamptz not null default now()
);
create index consents_vault_idx on public.consents (vault_id);

create table public.recipe_revisions (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null references public.recipes (id) on delete cascade,
  revision_number int not null,
  snapshot_json jsonb not null,
  original_romanized_json jsonb,
  model_id text,
  prompt_version text,
  schema_version text,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  unique (recipe_id, revision_number)
);

create table public.recipe_media (
  id uuid primary key, -- client-generated
  vault_id uuid not null references public.vaults (id) on delete cascade,
  recipe_id uuid references public.recipes (id) on delete cascade,
  media_type text not null check (media_type in ('audio_segment', 'audio_clarification', 'photo_cooking', 'scan_ocr_page')),
  r2_key text not null unique,
  mime_type text not null,
  segment_index int,
  offset_sec numeric,
  duration_sec numeric,
  created_at timestamptz not null default now()
);
create index recipe_media_recipe_idx on public.recipe_media (recipe_id);

create table public.ai_jobs (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null references public.vaults (id) on delete cascade,
  recipe_id uuid not null references public.recipes (id) on delete cascade,
  job_type text not null default 'extract' check (job_type in ('extract')),
  status text not null default 'queued' check (status in ('queued', 'uploading', 'processing', 'retrying', 'succeeded', 'failed')),
  attempt_count int not null default 0,
  workflow_instance_id text,
  error_message text,
  token_usage_json jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ai_jobs_vault_idx on public.ai_jobs (vault_id, created_at desc);

create table public.recipe_translations (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null references public.recipes (id) on delete cascade,
  target_lang public.ui_lang not null,
  source_revision_number int not null,
  free_text_payload jsonb not null,
  romanized_payload jsonb,
  model_id text,
  created_at timestamptz not null default now(),
  unique (recipe_id, target_lang, source_revision_number)
);

-- Account deletion requests (Apple 5.1.1(v)); written only by request_account_deletion().
create table public.account_deletion_requests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  requested_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- updated_at housekeeping
-- ---------------------------------------------------------------------------
create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger recipes_touch before update on public.recipes for each row execute function public.touch_updated_at();
create trigger ai_jobs_touch before update on public.ai_jobs for each row execute function public.touch_updated_at();
create trigger measurement_profiles_touch before update on public.measurement_profiles for each row execute function public.touch_updated_at();
create trigger vault_allergies_touch before update on public.vault_allergies for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Realtime: the Vault screen subscribes to ai_jobs progress.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.ai_jobs;
  end if;
end $$;
