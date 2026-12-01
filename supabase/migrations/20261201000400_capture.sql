-- Unmeasured Phase 2 — capture plumbing (docs/SPEC.md §6.1, §8 Phase 2).
-- Service-role-only functions the Worker calls after verifying the user's JWT. Each
-- one re-checks the caller's role itself (defense in depth: the Worker passes the
-- verified user id, never one from the request body).
--
-- Idempotency is by client-generated ids (media id, job id), so an outbox that retries
-- after a lost response never creates a duplicate row (Phase 2 DoD).

-- ---------------------------------------------------------------------------
-- register_recipe_media: record an uploaded R2 object. Same id + same content => no-op.
-- ---------------------------------------------------------------------------
create function public.register_recipe_media(
  p_id uuid, p_user_id uuid, p_vault_id uuid, p_recipe_id uuid, p_media_type text,
  p_r2_key text, p_mime_type text, p_segment_index int default null,
  p_offset_sec numeric default null, p_duration_sec numeric default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_existing public.recipe_media;
begin
  if not exists (select 1 from public.vault_members
                 where vault_id = p_vault_id and user_id = p_user_id and role in ('owner', 'contributor')) then
    raise exception 'UNAUTHORIZED: only owners and contributors can upload' using errcode = '42501';
  end if;
  if not exists (select 1 from public.recipes where id = p_recipe_id and vault_id = p_vault_id) then
    raise exception 'NOT_FOUND: recipe % in this vault', p_recipe_id using errcode = 'PT404';
  end if;

  select * into v_existing from public.recipe_media where id = p_id;
  if v_existing.id is not null then
    if v_existing.vault_id = p_vault_id and v_existing.recipe_id = p_recipe_id and v_existing.r2_key = p_r2_key then
      return jsonb_build_object('id', p_id, 'r2_key', p_r2_key, 'created', false);
    end if;
    raise exception 'CONFLICT: media id % already used for different content', p_id using errcode = 'PT409';
  end if;

  insert into public.recipe_media (id, vault_id, recipe_id, media_type, r2_key, mime_type, segment_index, offset_sec, duration_sec)
    values (p_id, p_vault_id, p_recipe_id, p_media_type, p_r2_key, p_mime_type, p_segment_index, p_offset_sec, p_duration_sec);
  return jsonb_build_object('id', p_id, 'r2_key', p_r2_key, 'created', true);
end $$;

-- ---------------------------------------------------------------------------
-- enqueue_extraction: create (or return) the ai_jobs row for a client-chosen job id.
-- ---------------------------------------------------------------------------
create function public.enqueue_extraction(p_job_id uuid, p_user_id uuid, p_recipe_id uuid, p_capture_mode text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_vault uuid;
  v_job public.ai_jobs;
begin
  select vault_id into v_vault from public.recipes where id = p_recipe_id;
  if v_vault is null then
    raise exception 'NOT_FOUND: recipe %', p_recipe_id using errcode = 'PT404';
  end if;
  if not exists (select 1 from public.vault_members
                 where vault_id = v_vault and user_id = p_user_id and role in ('owner', 'contributor')) then
    raise exception 'UNAUTHORIZED: only owners and contributors can start a write-up' using errcode = '42501';
  end if;

  select * into v_job from public.ai_jobs where id = p_job_id;
  if v_job.id is not null then
    if v_job.recipe_id <> p_recipe_id then
      raise exception 'CONFLICT: job id reused for another recipe' using errcode = 'PT409';
    end if;
    return jsonb_build_object('job_id', v_job.id, 'vault_id', v_job.vault_id, 'status', v_job.status, 'created', false);
  end if;

  if not exists (select 1 from public.recipe_media where recipe_id = p_recipe_id
                 and media_type in ('audio_segment', 'scan_ocr_page')) then
    raise exception 'VALIDATION_FAILED: nothing to write up yet (no recording or scan uploaded)' using errcode = '22023';
  end if;
  -- One live extraction per recipe at a time.
  if exists (select 1 from public.ai_jobs where recipe_id = p_recipe_id
             and status in ('queued', 'uploading', 'processing', 'retrying')) then
    raise exception 'CONFLICT: a write-up is already running for this recipe' using errcode = 'PT409';
  end if;

  if p_capture_mode is not null then
    if p_capture_mode not in ('voice', 'ocr', 'voice_plus_ocr', 'import') then
      raise exception 'VALIDATION_FAILED: unknown capture_mode %', p_capture_mode using errcode = '22023';
    end if;
    update public.recipes set capture_mode = p_capture_mode where id = p_recipe_id;
  end if;
  insert into public.ai_jobs (id, vault_id, recipe_id, job_type, status)
    values (p_job_id, v_vault, p_recipe_id, 'extract', 'queued');
  return jsonb_build_object('job_id', p_job_id, 'vault_id', v_vault, 'status', 'queued', 'created', true);
end $$;

-- ---------------------------------------------------------------------------
-- update_ai_job: Workflow progress (Realtime pushes each change to the Vault screen).
-- ---------------------------------------------------------------------------
create function public.update_ai_job(
  p_job_id uuid, p_status text, p_error_message text default null,
  p_token_usage jsonb default null, p_workflow_instance_id text default null, p_attempt_count int default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.ai_jobs set
    status = p_status,
    error_message = case when p_status = 'failed' then left(p_error_message, 500) else null end,
    token_usage_json = coalesce(p_token_usage, token_usage_json),
    workflow_instance_id = coalesce(p_workflow_instance_id, workflow_instance_id),
    attempt_count = coalesce(p_attempt_count, attempt_count)
  where id = p_job_id;
  if not found then
    raise exception 'NOT_FOUND: job %', p_job_id using errcode = 'PT404';
  end if;
end $$;

revoke execute on function public.register_recipe_media(uuid, uuid, uuid, uuid, text, text, text, int, numeric, numeric) from public, anon, authenticated;
revoke execute on function public.enqueue_extraction(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.update_ai_job(uuid, text, text, jsonb, text, int) from public, anon, authenticated;
grant execute on function public.register_recipe_media(uuid, uuid, uuid, uuid, text, text, text, int, numeric, numeric) to service_role;
grant execute on function public.enqueue_extraction(uuid, uuid, uuid, text) to service_role;
grant execute on function public.update_ai_job(uuid, text, text, jsonb, text, int) to service_role;

-- Media rows are created by the Worker after the R2 write; clients no longer insert them.
revoke insert on public.recipe_media from authenticated;
drop policy media_insert on public.recipe_media;

