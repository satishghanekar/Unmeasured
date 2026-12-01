-- Unmeasured Phase 1 — named SECURITY DEFINER RPCs (docs/SPEC.md §4).
--
-- Every function: SECURITY DEFINER, empty search_path (all names schema-qualified),
-- EXECUTE revoked from PUBLIC and granted explicitly. Errors use SQLSTATEs that
-- PostgREST turns into sensible HTTP codes; messages start with the SPEC §7 code:
--   42501 -> 403 UNAUTHORIZED        PT404 -> 404 NOT_FOUND
--   22023 -> 400 VALIDATION_FAILED   PT429 -> 429 QUOTA_EXCEEDED
-- Draft conflicts are *returned* (not raised) so the client gets the current server
-- draft for the Diff Modal in the same round trip: { ok: false, code: 'CONFLICT_DRAFT_VERSION', ... }.
--
-- The 8 SPEC RPCs:
--   1 reserve_ai_quota / settle_ai_quota        service_role (Worker, Workflows)
--   2 workflow_commit_extraction                service_role
--   3 save_draft                                owner, contributor
--   4 patch_draft_field                         owner, contributor
--   5 publish_recipe                            owner, contributor
--   6 manage_share_link                         owner, contributor (never learner)
--   7 read_public_share                         anon, authenticated
--   8 transfer_vault_ownership / request_account_deletion   owner / any signed-in user
-- Plus account plumbing that needs to bypass RLS:
--   create_vault                                authenticated
--   create_vault_invite / accept_vault_invite   service_role (Worker checks Turnstile first)

-- ---------------------------------------------------------------------------
-- Shared private helpers
-- ---------------------------------------------------------------------------
create function private.require_vault_role(p_vault_id uuid, p_roles text[]) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not private.has_vault_role(p_vault_id, p_roles) then
    raise exception 'UNAUTHORIZED: requires role % in this vault', array_to_string(p_roles, ' or ')
      using errcode = '42501';
  end if;
end $$;

-- Locks the recipe row and checks the caller's role. Returns the vault id.
create function private.lock_recipe_for(p_recipe_id uuid, p_roles text[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_vault uuid;
begin
  select vault_id into v_vault from public.recipes where id = p_recipe_id for update;
  if v_vault is null then
    raise exception 'NOT_FOUND: recipe %', p_recipe_id using errcode = 'PT404';
  end if;
  perform private.require_vault_role(v_vault, p_roles);
  return v_vault;
end $$;

create function private.billing_month(p_at timestamptz default now()) returns text
language sql immutable set search_path = '' as $$
  select to_char(p_at at time zone 'UTC', 'YYYY-MM')
$$;

-- MVP defaults (SPEC §7). Change here; one place.
create function private.quota_limits(
  out vault_extracts int, out vault_assists int, out vault_cents int, out global_cents int
) language sql immutable set search_path = '' as $$
  select 30, 100, 300, 15000
$$;

-- Hash used for field-level conflict checks: md5 of Postgres' canonical jsonb text.
-- Clients get it from draft_field_hash() alongside the question they will answer offline.
create function private.field_hash(p_value jsonb) returns text
language sql immutable set search_path = '' as $$
  select md5(coalesce(p_value::text, 'null'))
$$;

create function private.parse_target_path(p_target_path text) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  v_parts text[];
begin
  if p_target_path is null or p_target_path !~ '^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$' then
    raise exception 'VALIDATION_FAILED: bad target_path %', p_target_path using errcode = '22023';
  end if;
  v_parts := string_to_array(p_target_path, '.');
  if v_parts[1] in ('_provenance_meta', 'schema_version') then
    raise exception 'VALIDATION_FAILED: % is not editable', v_parts[1] using errcode = '22023';
  end if;
  return v_parts;
end $$;

create function private.jsonb_text_array(p_value jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array(select jsonb_array_elements_text(
    case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end)), '{}')
$$;

-- ---------------------------------------------------------------------------
-- create_vault: inserts the vault and the caller's owner membership atomically.
-- ---------------------------------------------------------------------------
create function public.create_vault(p_name text, p_ui_language text default 'en') returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED: sign in first' using errcode = '42501';
  end if;
  insert into public.vaults (name, owner_id, ui_language) values (p_name, v_uid, p_ui_language)
    returning id into v_id;
  insert into public.vault_members (vault_id, user_id, role) values (v_id, v_uid, 'owner');
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Invites (service_role only; the Worker verifies the JWT and Turnstile first)
-- ---------------------------------------------------------------------------
create function public.create_vault_invite(
  p_vault_id uuid, p_created_by uuid, p_role text, p_token_hash text, p_ttl_hours int default 72
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_max int;
  v_used int;
  v_id uuid;
begin
  if p_role not in ('contributor', 'learner') then
    raise exception 'VALIDATION_FAILED: invites can only grant contributor or learner' using errcode = '22023';
  end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'VALIDATION_FAILED: token_hash must be sha256 hex' using errcode = '22023';
  end if;
  if p_ttl_hours not between 1 and 336 then
    raise exception 'VALIDATION_FAILED: ttl must be 1-336 hours' using errcode = '22023';
  end if;
  select max_seats into v_max from public.vaults where id = p_vault_id and deletion_scheduled_at is null for update;
  if v_max is null then
    raise exception 'NOT_FOUND: vault %', p_vault_id using errcode = 'PT404';
  end if;
  if not exists (select 1 from public.vault_members
                 where vault_id = p_vault_id and user_id = p_created_by and role = 'owner') then
    raise exception 'UNAUTHORIZED: only owners can invite' using errcode = '42501';
  end if;
  select (select count(*) from public.vault_members where vault_id = p_vault_id)
       + (select count(*) from public.vault_invites where vault_id = p_vault_id
            and used_at is null and revoked_at is null and expires_at > now())
    into v_used;
  if v_used >= v_max then
    raise exception 'SEATS_FULL: this vault already has % of % seats taken or invited', v_used, v_max
      using errcode = 'PT409';
  end if;
  insert into public.vault_invites (vault_id, token_hash, role, created_by, expires_at)
    values (p_vault_id, p_token_hash, p_role, p_created_by, now() + make_interval(hours => p_ttl_hours))
    returning id into v_id;
  return v_id;
end $$;

create function public.accept_vault_invite(p_token_hash text, p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.vault_invites;
  v_max int;
  v_members int;
begin
  select * into v_inv from public.vault_invites where token_hash = p_token_hash for update;
  if v_inv.id is null or v_inv.revoked_at is not null or v_inv.expires_at <= now() then
    raise exception 'NOT_FOUND: invite is invalid or expired' using errcode = 'PT404';
  end if;
  if v_inv.used_at is not null then
    if v_inv.used_by = p_user_id then
      return jsonb_build_object('vault_id', v_inv.vault_id, 'role', v_inv.role, 'already_member', true);
    end if;
    raise exception 'NOT_FOUND: invite already used' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.vault_members where vault_id = v_inv.vault_id and user_id = p_user_id) then
    raise exception 'ALREADY_MEMBER: you are already in this vault' using errcode = 'PT409';
  end if;
  select max_seats into v_max from public.vaults where id = v_inv.vault_id and deletion_scheduled_at is null for update;
  if v_max is null then
    raise exception 'NOT_FOUND: vault is gone' using errcode = 'PT404';
  end if;
  select count(*) into v_members from public.vault_members where vault_id = v_inv.vault_id;
  if v_members >= v_max then
    raise exception 'SEATS_FULL: vault is full' using errcode = 'PT409';
  end if;
  insert into public.vault_members (vault_id, user_id, role) values (v_inv.vault_id, p_user_id, v_inv.role);
  update public.vault_invites set used_by = p_user_id, used_at = now() where id = v_inv.id;
  return jsonb_build_object('vault_id', v_inv.vault_id, 'role', v_inv.role, 'already_member', false);
end $$;

-- ---------------------------------------------------------------------------
-- RPC 1: reserve_ai_quota / settle_ai_quota
-- ---------------------------------------------------------------------------
create function public.reserve_ai_quota(p_vault_id uuid, p_estimated_cents int, p_kind text default 'extract')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_month text := private.billing_month();
  v_limits record := private.quota_limits();
  v_usage public.vault_usage;
  v_kind_count int;
  v_global int;
  v_id uuid;
begin
  if p_estimated_cents is null or p_estimated_cents < 0 then
    raise exception 'VALIDATION_FAILED: estimated_cents must be >= 0' using errcode = '22023';
  end if;
  if p_kind not in ('extract', 'clarify', 'translate', 'romanize') then
    raise exception 'VALIDATION_FAILED: unknown kind %', p_kind using errcode = '22023';
  end if;
  if not exists (select 1 from public.vaults where id = p_vault_id and deletion_scheduled_at is null) then
    raise exception 'NOT_FOUND: vault %', p_vault_id using errcode = 'PT404';
  end if;

  -- Serialize all reservations so the global ceiling can't be overshot by concurrent calls.
  perform pg_advisory_xact_lock(hashtext('unmeasured.global_ai_quota'));

  insert into public.vault_usage (vault_id, billing_month) values (p_vault_id, v_month)
    on conflict do nothing;
  select * into v_usage from public.vault_usage
    where vault_id = p_vault_id and billing_month = v_month for update;

  if p_kind = 'extract' then
    select count(*) into v_kind_count from public.ai_quota_reservations
      where vault_id = p_vault_id and billing_month = v_month and kind = 'extract';
    if v_kind_count >= v_limits.vault_extracts then
      raise exception 'QUOTA_EXCEEDED: % extractions this month', v_limits.vault_extracts using errcode = 'PT429';
    end if;
  elsif p_kind in ('clarify', 'translate') then
    select count(*) into v_kind_count from public.ai_quota_reservations
      where vault_id = p_vault_id and billing_month = v_month and kind in ('clarify', 'translate');
    if v_kind_count >= v_limits.vault_assists then
      raise exception 'QUOTA_EXCEEDED: % clarifications/translations this month', v_limits.vault_assists using errcode = 'PT429';
    end if;
  end if;

  if v_usage.reserved_cents + v_usage.settled_cents + p_estimated_cents > v_limits.vault_cents then
    raise exception 'QUOTA_EXCEEDED: vault monthly spend ceiling reached' using errcode = 'PT429';
  end if;

  select coalesce(sum(reserved_cents + settled_cents), 0) into v_global
    from public.vault_usage where billing_month = v_month;
  if v_global + p_estimated_cents > v_limits.global_cents then
    raise exception 'QUOTA_EXCEEDED: global monthly spend ceiling reached' using errcode = 'PT429';
  end if;

  insert into public.ai_quota_reservations (vault_id, billing_month, kind, estimated_cents)
    values (p_vault_id, v_month, p_kind, p_estimated_cents) returning id into v_id;
  update public.vault_usage
    set ai_calls_count = ai_calls_count + 1, reserved_cents = reserved_cents + p_estimated_cents
    where vault_id = p_vault_id and billing_month = v_month;
  return v_id;
end $$;

-- Idempotent: settling twice is a no-op. Call on success AND failure (SPEC principle 3).
-- p_actual_tokens: { "input": <int>, "output": <int> } from Gemini usageMetadata.
create function public.settle_ai_quota(p_vault_id uuid, p_reservation_id uuid, p_actual_tokens jsonb, p_actual_cents int)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_res public.ai_quota_reservations;
  v_in bigint := coalesce((p_actual_tokens ->> 'input')::bigint, 0);
  v_out bigint := coalesce((p_actual_tokens ->> 'output')::bigint, 0);
begin
  if p_actual_cents is null or p_actual_cents < 0 then
    raise exception 'VALIDATION_FAILED: actual_cents must be >= 0' using errcode = '22023';
  end if;
  select * into v_res from public.ai_quota_reservations
    where id = p_reservation_id and vault_id = p_vault_id for update;
  if v_res.id is null then
    raise exception 'NOT_FOUND: reservation %', p_reservation_id using errcode = 'PT404';
  end if;
  if v_res.settled_at is not null then
    return;
  end if;
  update public.ai_quota_reservations
    set settled_at = now(), actual_cents = p_actual_cents, input_tokens = v_in, output_tokens = v_out
    where id = v_res.id;
  update public.vault_usage
    set reserved_cents = greatest(reserved_cents - v_res.estimated_cents, 0),
        settled_cents = settled_cents + p_actual_cents,
        input_tokens = input_tokens + v_in,
        output_tokens = output_tokens + v_out
    where vault_id = v_res.vault_id and billing_month = v_res.billing_month;
end $$;

-- ---------------------------------------------------------------------------
-- RPC 2: workflow_commit_extraction (Workflows run after user JWTs expire)
-- ---------------------------------------------------------------------------
create function public.workflow_commit_extraction(
  p_job_id uuid, p_recipe_id uuid, p_draft_json jsonb, p_model_id text, p_prompt_version text
) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_version int;
begin
  if jsonb_typeof(p_draft_json) is distinct from 'object' then
    raise exception 'VALIDATION_FAILED: draft_json must be an object' using errcode = '22023';
  end if;
  if not exists (select 1 from public.ai_jobs where id = p_job_id and recipe_id = p_recipe_id) then
    raise exception 'NOT_FOUND: job % for recipe %', p_job_id, p_recipe_id using errcode = 'PT404';
  end if;
  update public.recipes
    set working_draft_json = p_draft_json || jsonb_build_object(
          '_provenance_meta', jsonb_build_object('model_id', p_model_id, 'prompt_version', p_prompt_version)),
        draft_version = draft_version + 1 -- monotonic: never resets on re-extraction
    where id = p_recipe_id
    returning draft_version into v_version;
  update public.ai_jobs set status = 'succeeded', error_message = null where id = p_job_id;
  return v_version;
end $$;

-- ---------------------------------------------------------------------------
-- RPC 3: save_draft — compare-and-swap on draft_version
-- ---------------------------------------------------------------------------
create function public.save_draft(p_recipe_id uuid, p_expected_draft_version int, p_next_draft_json jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r public.recipes;
  v_next jsonb := p_next_draft_json;
begin
  if jsonb_typeof(p_next_draft_json) is distinct from 'object' then
    raise exception 'VALIDATION_FAILED: draft must be a JSON object' using errcode = '22023';
  end if;
  perform private.lock_recipe_for(p_recipe_id, array['owner', 'contributor']);
  select * into v_r from public.recipes where id = p_recipe_id;
  if v_r.draft_version <> p_expected_draft_version then
    return jsonb_build_object('ok', false, 'code', 'CONFLICT_DRAFT_VERSION',
      'draft_version', v_r.draft_version, 'working_draft_json', v_r.working_draft_json);
  end if;
  -- Clients can't forge or drop model provenance.
  v_next := (v_next - '_provenance_meta')
    || case when v_r.working_draft_json ? '_provenance_meta'
         then jsonb_build_object('_provenance_meta', v_r.working_draft_json -> '_provenance_meta')
         else '{}'::jsonb end;
  update public.recipes set working_draft_json = v_next, draft_version = draft_version + 1
    where id = p_recipe_id returning draft_version into v_r.draft_version;
  return jsonb_build_object('ok', true, 'draft_version', v_r.draft_version);
end $$;

-- ---------------------------------------------------------------------------
-- RPC 4: patch_draft_field — field-level CAS so queued offline clarifications
-- only conflict when *that field* changed.
-- target_path is dotted, array indexes as numbers: "steps.2.sensory_cues".
-- ---------------------------------------------------------------------------
create function public.patch_draft_field(
  p_recipe_id uuid, p_target_path text, p_expected_field_hash text, p_patch_value jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_path text[] := private.parse_target_path(p_target_path);
  v_r public.recipes;
  v_current jsonb;
  v_version int;
begin
  perform private.lock_recipe_for(p_recipe_id, array['owner', 'contributor']);
  select * into v_r from public.recipes where id = p_recipe_id;
  if v_r.working_draft_json is null then
    raise exception 'NOT_FOUND: recipe has no working draft' using errcode = 'PT404';
  end if;
  v_current := v_r.working_draft_json #> v_path;
  if private.field_hash(v_current) <> p_expected_field_hash then
    return jsonb_build_object('ok', false, 'code', 'CONFLICT_DRAFT_VERSION', 'target_path', p_target_path,
      'current_value', v_current, 'field_hash', private.field_hash(v_current), 'draft_version', v_r.draft_version);
  end if;
  update public.recipes
    set working_draft_json = jsonb_set(working_draft_json, v_path, coalesce(p_patch_value, 'null'::jsonb), true),
        draft_version = draft_version + 1
    where id = p_recipe_id returning draft_version into v_version;
  return jsonb_build_object('ok', true, 'draft_version', v_version,
    'field_hash', private.field_hash(coalesce(p_patch_value, 'null'::jsonb)));
end $$;

-- Read helper for the client: hash of a draft field, to queue with an offline answer.
create function public.draft_field_hash(p_recipe_id uuid, p_target_path text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_vault uuid := private.recipe_vault(p_recipe_id);
  v_draft jsonb;
begin
  perform private.require_vault_role(v_vault, array['owner', 'contributor']);
  select working_draft_json into v_draft from public.recipes where id = p_recipe_id;
  return private.field_hash(v_draft #> private.parse_target_path(p_target_path));
end $$;

-- ---------------------------------------------------------------------------
-- RPC 5: publish_recipe — one transaction: draft -> new revision -> denormalized columns.
-- ---------------------------------------------------------------------------
create function public.publish_recipe(p_recipe_id uuid, p_expected_draft_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r public.recipes;
  v_draft jsonb;
  v_snapshot jsonb;
  v_rev int;
  v_version int;
begin
  perform private.lock_recipe_for(p_recipe_id, array['owner', 'contributor']);
  select * into v_r from public.recipes where id = p_recipe_id;
  if v_r.draft_version <> p_expected_draft_version then
    return jsonb_build_object('ok', false, 'code', 'CONFLICT_DRAFT_VERSION',
      'draft_version', v_r.draft_version, 'working_draft_json', v_r.working_draft_json);
  end if;
  v_draft := v_r.working_draft_json;
  if v_draft is null then
    raise exception 'VALIDATION_FAILED: nothing to publish' using errcode = '22023';
  end if;
  -- Allergen safety: a human must have reviewed allergens on this draft (no AI inference).
  if coalesce(v_draft ->> 'allergen_review_status', 'pending') = 'pending' then
    raise exception 'VALIDATION_FAILED: allergen review is not complete' using errcode = '22023';
  end if;

  v_snapshot := v_draft - '_provenance_meta';
  v_rev := v_r.current_revision + 1;
  insert into public.recipe_revisions
    (recipe_id, revision_number, snapshot_json, model_id, prompt_version, schema_version, created_by)
  values (p_recipe_id, v_rev, v_snapshot,
          v_draft #>> '{_provenance_meta,model_id}', v_draft #>> '{_provenance_meta,prompt_version}',
          coalesce(v_draft ->> 'schema_version', '1'), (select auth.uid()));

  update public.recipes set
    title = coalesce(nullif(v_draft ->> 'title', ''), title),
    original_languages = case when v_draft ? 'original_languages'
                           then private.jsonb_text_array(v_draft -> 'original_languages') else original_languages end,
    prep_ahead = private.jsonb_text_array(v_draft -> 'prep_ahead'),
    equipment = private.jsonb_text_array(v_draft -> 'equipment'),
    servings_display = v_draft ->> 'servings_display',
    dietary_tags = private.jsonb_text_array(v_draft -> 'dietary_tags'),
    current_revision = v_rev,
    lifecycle_status = 'published',
    working_draft_json = null,
    draft_version = draft_version + 1
  where id = p_recipe_id
  returning draft_version into v_version;

  return jsonb_build_object('ok', true, 'revision_number', v_rev, 'draft_version', v_version);
end $$;

-- ---------------------------------------------------------------------------
-- RPC 6: manage_share_link — owner/contributor only; learners blocked here AND at column level.
-- p_action: 'create' (new token; rotates any old one) | 'revoke' | 'update_settings'
-- ---------------------------------------------------------------------------
create function public.manage_share_link(p_recipe_id uuid, p_action text, p_settings_json jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r public.recipes;
  v_settings jsonb;
  v_key text;
begin
  perform private.lock_recipe_for(p_recipe_id, array['owner', 'contributor']);
  select * into v_r from public.recipes where id = p_recipe_id;

  v_settings := v_r.share_settings_json;
  if p_settings_json is not null then
    if jsonb_typeof(p_settings_json) <> 'object' then
      raise exception 'VALIDATION_FAILED: settings must be an object' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_settings_json) loop
      if v_key not in ('include_story', 'include_allergens', 'include_audio')
         or jsonb_typeof(p_settings_json -> v_key) <> 'boolean' then
        raise exception 'VALIDATION_FAILED: unknown or non-boolean share setting %', v_key using errcode = '22023';
      end if;
    end loop;
    v_settings := v_settings || p_settings_json;
  end if;

  if p_action = 'create' then
    if v_r.current_revision < 1 then
      raise exception 'VALIDATION_FAILED: publish the recipe before sharing it' using errcode = '22023';
    end if;
    update public.recipes set share_token = gen_random_uuid(), share_settings_json = v_settings
      where id = p_recipe_id returning * into v_r;
  elsif p_action = 'revoke' then
    update public.recipes set share_token = null where id = p_recipe_id returning * into v_r;
  elsif p_action = 'update_settings' then
    update public.recipes set share_settings_json = v_settings where id = p_recipe_id returning * into v_r;
  else
    raise exception 'VALIDATION_FAILED: unknown action %', p_action using errcode = '22023';
  end if;
  return jsonb_build_object('share_token', v_r.share_token, 'share_settings_json', v_r.share_settings_json);
end $$;

-- ---------------------------------------------------------------------------
-- RPC 7: read_public_share — sanitized published revision for anonymous /share/:token.
-- Returns NULL for unknown/revoked tokens (the Worker answers 404).
-- ---------------------------------------------------------------------------
create function public.read_public_share(p_share_token uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_r public.recipes;
  v_snap jsonb;
  v_rom jsonb;
  v_s jsonb;
  v_steps jsonb;
  v_out jsonb;
begin
  if p_share_token is null then
    return null;
  end if;
  select r.* into v_r from public.recipes r join public.vaults v on v.id = r.vault_id
    where r.share_token = p_share_token and r.lifecycle_status = 'published' and r.current_revision > 0
      and v.deletion_scheduled_at is null;
  if v_r.id is null then
    return null;
  end if;
  select snapshot_json, original_romanized_json into v_snap, v_rom from public.recipe_revisions
    where recipe_id = v_r.id and revision_number = v_r.current_revision;
  v_s := v_r.share_settings_json;

  -- Steps: drop audio references unless include_audio.
  select coalesce(jsonb_agg(
           case when coalesce((v_s ->> 'include_audio')::boolean, false) then st
                else st - 'audio_media_id' - 'audio_media_index' - 'audio_start_sec' - 'audio_end_sec' end
           order by ord), '[]'::jsonb)
    into v_steps
    from jsonb_array_elements(coalesce(v_snap -> 'steps', '[]'::jsonb)) with ordinality as t(st, ord);

  v_out := jsonb_build_object(
    'title', coalesce(v_snap ->> 'title', v_r.title),
    'cook_name', v_r.cook_name,
    'original_languages', to_jsonb(v_r.original_languages),
    'servings_display', v_r.servings_display,
    'prep_ahead', to_jsonb(v_r.prep_ahead),
    'equipment', to_jsonb(v_r.equipment),
    'dietary_tags', to_jsonb(v_r.dietary_tags),
    'ingredients', coalesce(v_snap -> 'ingredients', '[]'::jsonb),
    'steps', v_steps,
    'revision_number', v_r.current_revision,
    'original_romanized', v_rom
  );
  if coalesce((v_s ->> 'include_story')::boolean, false) then
    v_out := v_out || jsonb_build_object('story_summary', v_snap -> 'story_summary');
  end if;
  if coalesce((v_s ->> 'include_allergens')::boolean, true) then
    v_out := v_out || jsonb_build_object(
      'allergen_review_status', v_snap -> 'allergen_review_status',
      'confirmed_allergens', coalesce(v_snap -> 'confirmed_allergens', '[]'::jsonb));
  end if;
  if coalesce((v_s ->> 'include_audio')::boolean, false) then
    v_out := v_out || jsonb_build_object('audio_media_ids', coalesce(
      (select jsonb_agg(m.id order by m.segment_index) from public.recipe_media m
        where m.recipe_id = v_r.id and m.media_type = 'audio_segment'), '[]'::jsonb));
  end if;
  return v_out;
end $$;

-- ---------------------------------------------------------------------------
-- RPC 8: transfer_vault_ownership / request_account_deletion
-- ---------------------------------------------------------------------------
create function public.transfer_vault_ownership(p_vault_id uuid, p_new_owner_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not exists (select 1 from public.vaults where id = p_vault_id and owner_id = v_uid for update) then
    raise exception 'UNAUTHORIZED: only the vault owner can transfer ownership' using errcode = '42501';
  end if;
  if p_new_owner_id = v_uid then
    return;
  end if;
  if not exists (select 1 from public.vault_members where vault_id = p_vault_id and user_id = p_new_owner_id) then
    raise exception 'VALIDATION_FAILED: new owner must already be a member' using errcode = '22023';
  end if;
  perform set_config('unmeasured.internal', 'on', true);
  update public.vaults set owner_id = p_new_owner_id where id = p_vault_id;
  update public.vault_members set role = 'owner' where vault_id = p_vault_id and user_id = p_new_owner_id;
  perform set_config('unmeasured.internal', 'off', true);
end $$;

-- Blocks deletion while the caller is the primary owner of a vault other people use,
-- unless they explicitly confirm deleting those vaults (14-day grace, then purge job).
create function public.request_account_deletion(p_confirm_vault_deletion boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_blocking jsonb;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED: sign in first' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('vault_id', v.id, 'name', v.name, 'members', c.n)), '[]'::jsonb)
    into v_blocking
    from public.vaults v
    cross join lateral (select count(*) as n from public.vault_members m where m.vault_id = v.id) c
    where v.owner_id = v_uid and v.deletion_scheduled_at is null and c.n > 1;

  if jsonb_array_length(v_blocking) > 0 and not p_confirm_vault_deletion then
    return jsonb_build_object('ok', false, 'code', 'OWNERSHIP_TRANSFER_REQUIRED', 'vaults', v_blocking);
  end if;

  update public.vaults set deletion_scheduled_at = now() + interval '14 days'
    where owner_id = v_uid and deletion_scheduled_at is null;
  insert into public.account_deletion_requests (user_id) values (v_uid)
    on conflict (user_id) do update set requested_at = now();
  return jsonb_build_object('ok', true, 'vault_deletion_scheduled_for', now() + interval '14 days');
end $$;

-- ---------------------------------------------------------------------------
-- EXECUTE grants: deny by default, then allow per function.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.create_vault(text, text) to authenticated;
grant execute on function public.save_draft(uuid, int, jsonb) to authenticated;
grant execute on function public.patch_draft_field(uuid, text, text, jsonb) to authenticated;
grant execute on function public.draft_field_hash(uuid, text) to authenticated;
grant execute on function public.publish_recipe(uuid, int) to authenticated;
grant execute on function public.manage_share_link(uuid, text, jsonb) to authenticated;
grant execute on function public.read_public_share(uuid) to anon, authenticated;
grant execute on function public.transfer_vault_ownership(uuid, uuid) to authenticated;
grant execute on function public.request_account_deletion(boolean) to authenticated;

grant execute on function public.create_vault_invite(uuid, uuid, text, text, int) to service_role;
grant execute on function public.accept_vault_invite(text, uuid) to service_role;
grant execute on function public.reserve_ai_quota(uuid, int, text) to service_role;
grant execute on function public.settle_ai_quota(uuid, uuid, jsonb, int) to service_role;
grant execute on function public.workflow_commit_extraction(uuid, uuid, jsonb, text, text) to service_role;

-- Owners can revoke an outstanding invite.
grant update (revoked_at) on public.vault_invites to authenticated;
create policy invites_revoke on public.vault_invites for update to authenticated
  using (private.has_vault_role(vault_id, array['owner']))
  with check (private.has_vault_role(vault_id, array['owner']));
