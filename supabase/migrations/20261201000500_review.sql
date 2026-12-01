-- Unmeasured Phase 3: writes for translation and publish-time romanization.
-- Service-role only: the Worker verifies the caller's membership, reserves quota,
-- calls Gemini, runs the numeric guard, then stores the result here.

create function public.store_recipe_translation(
  p_recipe_id uuid, p_target_lang text, p_source_revision_number int, p_payload jsonb, p_model_id text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_payload jsonb;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'VALIDATION_FAILED: payload must be an object' using errcode = '22023';
  end if;
  if not exists (select 1 from public.recipe_revisions
                 where recipe_id = p_recipe_id and revision_number = p_source_revision_number) then
    raise exception 'NOT_FOUND: revision % of recipe %', p_source_revision_number, p_recipe_id using errcode = 'PT404';
  end if;
  -- First writer wins: concurrent requests for the same language return the same text.
  insert into public.recipe_translations (recipe_id, target_lang, source_revision_number, free_text_payload, model_id)
    values (p_recipe_id, p_target_lang::public.ui_lang, p_source_revision_number, p_payload, p_model_id)
    on conflict (recipe_id, target_lang, source_revision_number) do nothing;
  select free_text_payload into v_payload from public.recipe_translations
    where recipe_id = p_recipe_id and target_lang = p_target_lang::public.ui_lang
      and source_revision_number = p_source_revision_number;
  return v_payload;
end $$;

create function public.store_revision_romanization(p_recipe_id uuid, p_revision_number int, p_payload jsonb)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.recipe_revisions set original_romanized_json = p_payload
    where recipe_id = p_recipe_id and revision_number = p_revision_number and original_romanized_json is null;
  return found;
end $$;

revoke all on function public.store_recipe_translation(uuid, text, int, jsonb, text) from public, anon, authenticated;
revoke all on function public.store_revision_romanization(uuid, int, jsonb) from public, anon, authenticated;
grant execute on function public.store_recipe_translation(uuid, text, int, jsonb, text) to service_role;
grant execute on function public.store_revision_romanization(uuid, int, jsonb) to service_role;

-- Phase 4: the Worker reads share links with the service key to serve opted-in audio.
grant execute on function public.read_public_share(uuid) to service_role;
