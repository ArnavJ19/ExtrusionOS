-- FS-108: three commands the app offers that could never succeed. Found by running them instead of reading them.
begin;
set local lock_timeout = '10s';

-- 1. Saving a profile's production routing always failed: WITH ORDINALITY cannot follow a typed column list.
create or replace function private.replace_profile_routing_atomic(p_profile_id uuid, p_steps jsonb) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_company_id uuid := private.get_current_user_company_id();
begin
  if auth.uid() is null or v_company_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if private.get_current_user_role() not in ('owner', 'admin') then raise exception 'Permission denied to change profile routing' using errcode = '42501'; end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' then raise exception 'Profile routing must be an array'; end if;
  if jsonb_array_length(p_steps) not between 1 and 50 then raise exception 'Profile routing requires between 1 and 50 steps'; end if;
  perform 1 from public.aluminium_profiles where id = p_profile_id and company_id = v_company_id for update;
  if not found then raise exception 'Profile not found for this company'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_steps) s(step)
    where nullif(btrim(step ->> 'stage_name'), '') is null or char_length(step ->> 'stage_name') > 120 or coalesce((step ->> 'estimated_duration_hours')::numeric, 0) < 0
  ) then raise exception 'Every routing step requires a valid stage and duration'; end if;

  delete from public.profile_routing_steps where company_id = v_company_id and profile_id = p_profile_id;
  insert into public.profile_routing_steps(company_id, profile_id, step_order, stage_name, is_required, department, estimated_duration_hours, notes)
  select v_company_id, p_profile_id, n::integer, btrim(step ->> 'stage_name'), coalesce((step ->> 'is_required')::boolean, true),
    nullif(btrim(step ->> 'department'), ''), (step ->> 'estimated_duration_hours')::numeric, nullif(btrim(step ->> 'notes'), '')
  from jsonb_array_elements(p_steps) with ordinality s(step, n);
end;
$$;

-- 2. Releasing small loads to production always failed: the public command ran as the caller, who may not run the
-- private one. The private command checks the company and the manager role itself.
alter function public.release_factory_loads_atomic(uuid[], text, boolean, text) security definer;
alter function public.release_factory_loads_atomic(uuid[], text, boolean, text) set search_path = pg_catalog;

-- 3. Sign-outs were never recorded: the command was closed because it also accepted sign-ins, which the database now
-- records itself. It opens again for a person's own sign-out only.
create or replace function public.record_current_login_event(p_event_type text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare c record;
begin
  if p_event_type is distinct from 'logout' then raise exception 'Only a sign-out can be recorded here' using errcode = '22023'; end if;
  select u.id, u.company_id into c from public.app_users u where u.id = auth.uid() and u.is_active;
  if c.id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  insert into public.login_events(company_id, user_id, event_type) values (c.company_id, c.id, 'logout');
end;
$$;
revoke all on function public.record_current_login_event(text) from public, anon, authenticated;
grant execute on function public.record_current_login_event(text) to authenticated;
commit;
