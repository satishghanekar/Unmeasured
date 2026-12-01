-- Unmeasured Phase 1 — Row Level Security & grants (docs/SPEC.md §2, §4).
--
-- Model: every table is RLS-on and deny-by-default. Access is scoped to vault_members
-- where user_id = auth.uid(), and narrowed further by role:
--   owner        full read/write of household settings, invites, members
--   contributor  capture, edit drafts (via save_draft), calibrate utensils, consents
--   learner      read-only
-- Writes that must be atomic or that cross trust boundaries go through the named
-- SECURITY DEFINER RPCs in ..._rpcs.sql, never through table grants.
--
-- Note for future migrations: Supabase's default privileges grant ALL on new public
-- tables to anon/authenticated. Every new table must repeat the revoke/grant pattern below.

-- ---------------------------------------------------------------------------
-- Private helpers (schema is NOT exposed through PostgREST)
-- ---------------------------------------------------------------------------
create schema if not exists private;
grant usage on schema private to authenticated, service_role;

-- SECURITY DEFINER so policies on vault_members don't recurse into themselves.
create function private.member_role(p_vault_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role::text from public.vault_members m
  where m.vault_id = p_vault_id and m.user_id = (select auth.uid())
$$;

create function private.has_vault_role(p_vault_id uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.member_role(p_vault_id) = any (p_roles), false)
$$;

create function private.is_member(p_vault_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.member_role(p_vault_id) is not null
$$;

create function private.recipe_vault(p_recipe_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select r.vault_id from public.recipes r where r.id = p_recipe_id
$$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Baseline: strip Supabase's default grants, then add back only what each role needs.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;

alter table public.vaults enable row level security;
alter table public.vault_members enable row level security;
alter table public.vault_invites enable row level security;
alter table public.vault_usage enable row level security;
alter table public.ai_quota_reservations enable row level security;
alter table public.vault_allergies enable row level security;
alter table public.measurement_profiles enable row level security;
alter table public.consents enable row level security;
alter table public.recipes enable row level security;
alter table public.recipe_revisions enable row level security;
alter table public.recipe_media enable row level security;
alter table public.ai_jobs enable row level security;
alter table public.recipe_translations enable row level security;
alter table public.account_deletion_requests enable row level security;

-- ---------------------------------------------------------------------------
-- vaults: created via create_vault(); owners may rename / change UI language.
-- ---------------------------------------------------------------------------
grant select on public.vaults to authenticated;
grant update (name, ui_language) on public.vaults to authenticated;

create policy vaults_select on public.vaults for select to authenticated
  using (private.is_member(id));
create policy vaults_update on public.vaults for update to authenticated
  using (private.has_vault_role(id, array['owner']))
  with check (private.has_vault_role(id, array['owner']));

-- ---------------------------------------------------------------------------
-- vault_members: joined via accept_vault_invite(); owners change roles / remove people.
-- ---------------------------------------------------------------------------
grant select, delete on public.vault_members to authenticated;
grant update (role, display_name) on public.vault_members to authenticated;

create policy members_select on public.vault_members for select to authenticated
  using (private.is_member(vault_id));
create policy members_update_owner on public.vault_members for update to authenticated
  using (private.has_vault_role(vault_id, array['owner']))
  with check (private.has_vault_role(vault_id, array['owner']));
create policy members_update_self_name on public.vault_members for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy members_delete on public.vault_members for delete to authenticated
  using (private.has_vault_role(vault_id, array['owner']) or user_id = (select auth.uid()));

-- Guard rails RLS can't express: the vault's primary owner always stays an owner
-- member, and non-owners may only touch their own display_name.
create function private.guard_vault_members() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_primary uuid;
begin
  -- Service role (invites, ownership transfer) and cascades from vault deletion bypass.
  if (select auth.role()) = 'service_role' or current_setting('unmeasured.internal', true) = 'on' then
    return coalesce(new, old);
  end if;
  select owner_id into v_primary from public.vaults where id = coalesce(new.vault_id, old.vault_id);
  if v_primary is null then
    return coalesce(new, old); -- vault being deleted
  end if;
  if tg_op = 'DELETE' then
    if old.user_id = v_primary then
      raise exception 'The vault owner cannot leave or be removed; transfer ownership first'
        using errcode = '42501';
    end if;
    return old;
  end if;
  -- UPDATE
  if new.vault_id <> old.vault_id or new.user_id <> old.user_id then
    raise exception 'vault_id and user_id are immutable' using errcode = '42501';
  end if;
  if new.role <> old.role then
    if not private.has_vault_role(old.vault_id, array['owner']) then
      raise exception 'Only owners can change roles' using errcode = '42501';
    end if;
    if old.user_id = v_primary then
      raise exception 'Use transfer_vault_ownership to change the primary owner' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger vault_members_guard before update or delete on public.vault_members
  for each row execute function private.guard_vault_members();

-- ---------------------------------------------------------------------------
-- vault_invites: owners can list them. Creating and accepting go through the Worker
-- (Turnstile + JWT) which calls the service-role-only invite functions.
-- ---------------------------------------------------------------------------
grant select (id, vault_id, role, created_by, expires_at, used_by, used_at, revoked_at, created_at)
  on public.vault_invites to authenticated;
create policy invites_select on public.vault_invites for select to authenticated
  using (private.has_vault_role(vault_id, array['owner']));

-- ---------------------------------------------------------------------------
-- vault_usage: owners may read. NOBODY but SECURITY DEFINER RPCs writes it.
-- ---------------------------------------------------------------------------
grant select on public.vault_usage to authenticated;
create policy usage_select on public.vault_usage for select to authenticated
  using (private.has_vault_role(vault_id, array['owner']));
-- ai_quota_reservations: no grants at all to clients.

-- ---------------------------------------------------------------------------
-- vault_allergies: everyone reads (Cook Mode banner); owner sets the Family Allergy Profile.
-- ---------------------------------------------------------------------------
grant select, insert, update on public.vault_allergies to authenticated;
create policy allergies_select on public.vault_allergies for select to authenticated
  using (private.is_member(vault_id));
create policy allergies_insert on public.vault_allergies for insert to authenticated
  with check (private.has_vault_role(vault_id, array['owner']));
create policy allergies_update on public.vault_allergies for update to authenticated
  using (private.has_vault_role(vault_id, array['owner']))
  with check (private.has_vault_role(vault_id, array['owner']));

-- ---------------------------------------------------------------------------
-- measurement_profiles (utensil calibration): owner + contributor write.
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on public.measurement_profiles to authenticated;
create policy mp_select on public.measurement_profiles for select to authenticated
  using (private.is_member(vault_id));
create policy mp_insert on public.measurement_profiles for insert to authenticated
  with check (private.has_vault_role(vault_id, array['owner', 'contributor']));
create policy mp_update on public.measurement_profiles for update to authenticated
  using (private.has_vault_role(vault_id, array['owner', 'contributor']))
  with check (private.has_vault_role(vault_id, array['owner', 'contributor']));
create policy mp_delete on public.measurement_profiles for delete to authenticated
  using (private.has_vault_role(vault_id, array['owner', 'contributor']));

-- ---------------------------------------------------------------------------
-- consents: owner + contributor record (as themselves); append-only; owner deletes on request.
-- ---------------------------------------------------------------------------
grant select, insert, delete on public.consents to authenticated;
create policy consents_select on public.consents for select to authenticated
  using (private.has_vault_role(vault_id, array['owner', 'contributor']));
create policy consents_insert on public.consents for insert to authenticated
  with check (
    private.has_vault_role(vault_id, array['owner', 'contributor'])
    and recorded_by = (select auth.uid())
  );
create policy consents_delete on public.consents for delete to authenticated
  using (private.has_vault_role(vault_id, array['owner']));

-- ---------------------------------------------------------------------------
-- recipes: members read. Owner/contributor create drafts and edit title/cook name.
-- draft content goes through save_draft / patch_draft_field; publishing through
-- publish_recipe; share columns through manage_share_link. Those columns are not
-- granted at all, which also blocks learners "at column level" (SPEC §4 RPC 6).
-- ---------------------------------------------------------------------------
grant select on public.recipes to authenticated;
grant insert (id, vault_id, title, cook_name, recorded_by, original_languages, capture_mode, working_draft_json)
  on public.recipes to authenticated;
grant update (title, cook_name) on public.recipes to authenticated;
grant delete on public.recipes to authenticated;

create policy recipes_select on public.recipes for select to authenticated
  using (private.is_member(vault_id));
create policy recipes_insert on public.recipes for insert to authenticated
  with check (
    private.has_vault_role(vault_id, array['owner', 'contributor'])
    and recorded_by = (select auth.uid())
  );
create policy recipes_update on public.recipes for update to authenticated
  using (private.has_vault_role(vault_id, array['owner', 'contributor']))
  with check (private.has_vault_role(vault_id, array['owner', 'contributor']));
create policy recipes_delete on public.recipes for delete to authenticated
  using (private.has_vault_role(vault_id, array['owner']));

-- ---------------------------------------------------------------------------
-- Read-only (for clients) tables
-- ---------------------------------------------------------------------------
grant select on public.recipe_revisions to authenticated;
create policy revisions_select on public.recipe_revisions for select to authenticated
  using (private.is_member(private.recipe_vault(recipe_id)));

grant select, insert, delete on public.recipe_media to authenticated;
create policy media_select on public.recipe_media for select to authenticated
  using (private.is_member(vault_id));
create policy media_insert on public.recipe_media for insert to authenticated
  with check (
    private.has_vault_role(vault_id, array['owner', 'contributor'])
    and (recipe_id is null or private.recipe_vault(recipe_id) = vault_id)
  );
create policy media_delete on public.recipe_media for delete to authenticated
  using (private.has_vault_role(vault_id, array['owner']));

grant select on public.ai_jobs to authenticated;
create policy jobs_select on public.ai_jobs for select to authenticated
  using (private.is_member(vault_id));

grant select on public.recipe_translations to authenticated;
create policy translations_select on public.recipe_translations for select to authenticated
  using (private.is_member(private.recipe_vault(recipe_id)));

grant select on public.account_deletion_requests to authenticated;
create policy deletion_select_self on public.account_deletion_requests for select to authenticated
  using (user_id = (select auth.uid()));
