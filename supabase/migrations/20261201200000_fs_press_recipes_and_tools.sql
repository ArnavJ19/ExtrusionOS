begin;
set local lock_timeout = '5s';

create table public.press_recipe_revisions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  profile_id uuid not null references public.aluminium_profiles(id),
  machine_id uuid not null references public.machines(id),
  revision integer not null check (revision > 0),
  settings jsonb not null check (jsonb_typeof(settings) = 'object'),
  standard_kg_per_hour numeric not null check (standard_kg_per_hour > 0 and standard_kg_per_hour <= 100000),
  standard_recovery_percent numeric not null check (standard_recovery_percent > 0 and standard_recovery_percent <= 100),
  die_change_minutes integer not null check (die_change_minutes between 0 and 480),
  ageing_recipe_id uuid references public.treatment_recipes(id),
  source_job_id uuid references public.production_jobs(id),
  note text not null,
  status text not null default 'draft' check (status in ('draft','approved','superseded')),
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  approved_by uuid references public.app_users(id),
  approved_at timestamptz,
  check ((status <> 'draft') = (approved_by is not null and approved_at is not null)),
  unique (company_id, profile_id, machine_id, revision)
);
create unique index press_recipe_one_draft on public.press_recipe_revisions(company_id, profile_id, machine_id) where status = 'draft';
create unique index press_recipe_one_standard on public.press_recipe_revisions(company_id, profile_id, machine_id) where status = 'approved';

create table public.press_recipe_runs (
  job_id uuid primary key references public.production_jobs(id),
  company_id uuid not null references public.companies(id),
  profile_id uuid not null references public.aluminium_profiles(id),
  machine_id uuid not null references public.machines(id),
  revision_id uuid references public.press_recipe_revisions(id),
  started_at timestamptz,
  actuals jsonb check (actuals is null or jsonb_typeof(actuals) = 'object'),
  ageing_recipe_id uuid references public.treatment_recipes(id),
  recorded_at timestamptz,
  recorded_by uuid references public.app_users(id),
  check ((actuals is not null) = (recorded_at is not null and recorded_by is not null))
);
create index press_recipe_runs_pair on public.press_recipe_runs(company_id, profile_id, machine_id, recorded_at desc)
  where recorded_at is not null;

create table public.press_tools (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  machine_id uuid not null references public.machines(id),
  kind text not null check (kind in ('container','liner','stem','dummy_block','bolster','backer','die_ring')),
  tool_code text not null check (length(btrim(tool_code)) between 1 and 60),
  installed_at timestamptz not null,
  inspection_pushes integer check (inspection_pushes between 1 and 10000000),
  inspection_days integer check (inspection_days between 1 and 3650),
  replacement_pushes integer check (replacement_pushes between 1 and 10000000),
  last_inspected_at timestamptz,
  removed_at timestamptz,
  due_task_id uuid references public.tasks(id),
  due_kind text check (due_kind in ('inspect','replace')),
  check (inspection_pushes is not null or inspection_days is not null),
  check (removed_at is null or removed_at >= installed_at),
  check ((due_task_id is null) = (due_kind is null))
);
create unique index press_tools_mounted_code on public.press_tools(company_id, lower(tool_code)) where removed_at is null;
create index press_tools_machine on public.press_tools(company_id, machine_id, installed_at desc);

create table public.press_tool_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  tool_id uuid not null references public.press_tools(id),
  kind text not null check (kind in ('installed','inspected','removed')),
  note text not null,
  actor_id uuid not null references public.app_users(id),
  occurred_at timestamptz not null default clock_timestamp()
);
create index press_tool_events_tool on public.press_tool_events(company_id, tool_id, occurred_at desc);
create trigger fs_press_tool_events_immutable before update or delete on public.press_tool_events
  for each row execute function private.olo_append_only();

alter table public.press_recipe_revisions enable row level security;
alter table public.press_recipe_runs enable row level security;
alter table public.press_tools enable row level security;
alter table public.press_tool_events enable row level security;
revoke all on public.press_recipe_revisions, public.press_recipe_runs, public.press_tools, public.press_tool_events from public, anon, authenticated;

create function private.fs_press_managers() returns text[]
language sql immutable set search_path = '' as $$
  select array['owner','admin','factory_manager','production_manager']::text[]
$$;

create function private.fs_press_readers() returns text[]
language sql immutable set search_path = '' as $$
  select private.fs_press_managers() || array['production','quality','inventory_manager','maintenance']::text[]
$$;

create function private.fs_press_recipe_settings(p_settings jsonb) returns jsonb
language plpgsql immutable set search_path = public, private as $$
begin
  perform private.ap_keys(p_settings, array['billet_temperature_c','container_temperature_c','die_temperature_c',
    'billet_length_mm','ram_speed_mm_s','exit_temperature_c','quench_type','puller_force_kn','stretch_percent','cut_plan']);
  return jsonb_build_object(
    'billet_temperature_c', private.ap4_num(p_settings, 'billet_temperature_c', 'Billet temperature', 1, 800),
    'container_temperature_c', private.ap4_num(p_settings, 'container_temperature_c', 'Container temperature', 1, 800),
    'die_temperature_c', private.ap4_num(p_settings, 'die_temperature_c', 'Die temperature', 1, 800),
    'billet_length_mm', private.ap4_num(p_settings, 'billet_length_mm', 'Billet length', 1, 10000),
    'ram_speed_mm_s', private.ap4_num(p_settings, 'ram_speed_mm_s', 'Ram speed', 0.001, 1000),
    'exit_temperature_c', private.ap4_num(p_settings, 'exit_temperature_c', 'Exit temperature', 1, 800),
    'quench_type', private.ap_text(p_settings ->> 'quench_type', 'Quench type', 2, 80),
    'puller_force_kn', private.ap4_num(p_settings, 'puller_force_kn', 'Puller force', 0, 10000),
    'stretch_percent', private.ap4_num(p_settings, 'stretch_percent', 'Stretch', 0, 100),
    'cut_plan', private.ap_text(p_settings ->> 'cut_plan', 'Cut length plan', 2, 300));
end
$$;

create function private.fs_press_capture_recipe() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if new.status <> 'in_progress' or new.machine_id is null or new.profile_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'in_progress' then return new; end if;
  insert into public.press_recipe_runs(job_id, company_id, profile_id, machine_id, revision_id, started_at)
  values (new.id, new.company_id, new.profile_id, new.machine_id,
    (select r.id from public.press_recipe_revisions r where r.company_id = new.company_id and r.profile_id = new.profile_id
      and r.machine_id = new.machine_id and r.status = 'approved'), clock_timestamp())
  on conflict (job_id) do nothing;
  return new;
end
$$;
create trigger fs_press_capture_recipe_start after insert or update of status on public.production_jobs
  for each row execute function private.fs_press_capture_recipe();

create function private.fs_press_recipe_detail(p_company uuid, p_profile uuid, p_machine uuid, p_job uuid)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with runs as materialized (
    select e.job_id, j.job_number, e.revision_id, e.actuals, e.ageing_recipe_id, e.recorded_at,
      case when j.input_billet_weight > 0 and j.actual_quantity_kg > 0 and j.actual_quantity_kg <= j.input_billet_weight
        then round(j.actual_quantity_kg * 100 / j.input_billet_weight, 2) end recovery_percent,
      case when clock.hours > 0 and j.actual_quantity_kg > 0 then round(j.actual_quantity_kg / clock.hours, 2) end kg_per_hour
    from public.press_recipe_runs e join public.production_jobs j on j.id = e.job_id and j.company_id = e.company_id
    cross join lateral (select extract(epoch from coalesce(
      (select max(p.event_at) - min(p.event_at) from private.ap2_pushes p
        where p.company_id = e.company_id and p.production_job_id = e.job_id having max(p.event_at) > min(p.event_at)),
      j.completed_at - e.started_at)) / 3600 hours) clock
    where e.company_id = p_company and e.profile_id = p_profile and e.machine_id = p_machine and e.recorded_at is not null
  ), chosen as (
    select to_jsonb(r) - 'company_id' doc, r.status, r.id, r.revision
    from public.press_recipe_revisions r where r.company_id = p_company and r.profile_id = p_profile and r.machine_id = p_machine
  )
  select jsonb_build_object(
    'standard', (select doc from chosen where status = 'approved'),
    'draft', (select doc from chosen where status = 'draft'),
    'history', (select coalesce(jsonb_agg(x.doc order by x.revision desc), '[]') from (select doc, revision from chosen order by revision desc limit 10) x),
    'ageing_options', (select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'label',t.name || ' rev ' || t.revision) order by t.name,t.revision),'[]')
      from public.treatment_recipes t join public.aluminium_profiles p on p.id = p_profile and p.company_id = p_company
      where t.company_id = p_company and t.process = 'artificial_ageing' and p.alloy = any(t.alloys)
        and (t.status = 'approved' or exists(select 1 from chosen c where (c.doc ->> 'ageing_recipe_id')::uuid = t.id))),
    'started_recipe', (select c.doc from public.press_recipe_runs e left join chosen c on c.id = e.revision_id
      where e.company_id = p_company and e.job_id = p_job),
    'captured_at_start', exists(select 1 from public.press_recipe_runs e where e.company_id = p_company and e.job_id = p_job and e.started_at is not null),
    'job_actuals', (select to_jsonb(r) from runs r where r.job_id = p_job),
    'last_run', (select to_jsonb(r) from runs r order by recorded_at desc, job_id limit 1),
    'best_recovery', (select to_jsonb(r) from runs r where recovery_percent > 0 order by recovery_percent desc, kg_per_hour desc nulls last, recorded_at desc, job_id limit 1),
    'best_speed', (select to_jsonb(r) from runs r where kg_per_hour > 0 order by kg_per_hour desc, recovery_percent desc nulls last, recorded_at desc, job_id limit 1),
    'suggested', (select to_jsonb(r) from runs r
      where r.recovery_percent > 0 and r.kg_per_hour between 0.01 and 100000 and r.revision_id = (select id from chosen where status = 'approved')
        and (select count(*) from runs x where x.revision_id = r.revision_id and x.recovery_percent > 0 and x.kg_per_hour between 0.01 and 100000) >= 3
        and (r.actuals is distinct from (select doc -> 'settings' from chosen where status = 'approved')
          or r.recovery_percent > (select (doc ->> 'standard_recovery_percent')::numeric from chosen where status = 'approved')
          or r.kg_per_hour > (select (doc ->> 'standard_kg_per_hour')::numeric from chosen where status = 'approved'))
      order by recovery_percent desc, kg_per_hour desc, recorded_at desc, job_id limit 1))
$$;

create function private.fs_press_recipe_command(p_company uuid, p_actor uuid, p_role text, p_command text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare j public.production_jobs; r public.press_recipe_revisions; v_profile uuid; v_machine uuid;
  v_ageing uuid; v_source uuid; v_settings jsonb; v_detail jsonb; v_revision integer; v_change integer;
begin
  if p_command = 'recipe.job' or p_command = 'recipe.actuals' then
    perform private.ap_keys(p, case when p_command = 'recipe.job' then array['job_id'] else array['job_id','settings','ageing_recipe_id'] end);
    if p_command = 'recipe.job' then
      select * into j from public.production_jobs where company_id = p_company and id = private.ap_uuid(p, 'job_id');
    else
      select * into j from public.production_jobs where company_id = p_company and id = private.ap_uuid(p, 'job_id') for update;
    end if;
    if j.id is null then raise exception 'AP: Job not found.'; end if;
    if j.machine_id is null or j.profile_id is null then return jsonb_build_object('assigned', false, 'status', j.status); end if;
    select coalesce(e.profile_id, j.profile_id), coalesce(e.machine_id, j.machine_id) into v_profile, v_machine
    from (select j.id) x left join public.press_recipe_runs e on e.job_id = x.id and e.company_id = p_company;
    if p_command = 'recipe.job' then
      return private.fs_press_recipe_detail(p_company, v_profile, v_machine, j.id) || jsonb_build_object('assigned', true, 'status', j.status);
    end if;
    if not p_role = any(private.fs_press_managers() || array['production']) then raise exception 'AP: Your role cannot record recipe actuals.' using errcode = '42501'; end if;
    if j.status <> 'completed' then raise exception 'AP: Complete the press job before recording its recipe actuals.'; end if;
  elsif p_command = 'recipe.approve' then
    perform private.ap_keys(p, array['id']);
    select * into r from public.press_recipe_revisions where company_id = p_company and id = private.ap_uuid(p, 'id');
    if r.id is null then raise exception 'AP: Recipe revision not found.'; end if;
    v_profile := r.profile_id; v_machine := r.machine_id;
  else
    perform private.ap_keys(p, case when p_command = 'recipe.get' then array['profile_id','machine_id']
      else array['profile_id','machine_id','settings','ageing_recipe_id','standard_kg_per_hour','standard_recovery_percent','die_change_minutes','note','source_job_id'] end);
    v_profile := private.ap_uuid(p, 'profile_id'); v_machine := private.ap_uuid(p, 'machine_id');
  end if;

  if not exists(select 1 from public.aluminium_profiles x where x.company_id = p_company and x.id = v_profile)
    or not exists(select 1 from public.machines x where x.company_id = p_company and x.id = v_machine and x.machine_type = 'extrusion_press')
  then raise exception 'AP: Choose a profile and extrusion press from this company.'; end if;
  if p_command = 'recipe.get' then return private.fs_press_recipe_detail(p_company, v_profile, v_machine, null); end if;

  if p_command in ('recipe.draft','recipe.approve') then
    if not p_role = any(private.fs_press_managers()) then raise exception 'AP: A production manager must manage the recipe standard.' using errcode = '42501'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':recipe:' || v_profile || ':' || v_machine, 0));
  end if;
  if p_command = 'recipe.approve' then
    if not exists(select 1 from public.press_recipe_revisions x where x.id = r.id and x.status = 'draft') then raise exception 'AP: This revision is no longer awaiting approval.'; end if;
    if r.ageing_recipe_id is not null and not exists(select 1 from public.treatment_recipes t
      where t.id = r.ageing_recipe_id and t.company_id = p_company and t.status = 'approved' and t.process = 'artificial_ageing')
    then raise exception 'AP: The linked ageing recipe is no longer approved.'; end if;
    update public.press_recipe_revisions set status = 'superseded'
      where company_id = p_company and profile_id = v_profile and machine_id = v_machine and status = 'approved';
    update public.press_recipe_revisions set status = 'approved', approved_by = p_actor, approved_at = clock_timestamp() where id = r.id;
  elsif p_command in ('recipe.draft','recipe.actuals') then
    v_settings := private.fs_press_recipe_settings(p -> 'settings');
    v_ageing := private.ap_uuid(p, 'ageing_recipe_id', false);
    if v_ageing is not null and not exists(select 1 from public.treatment_recipes t join public.aluminium_profiles pr on pr.id = v_profile
      where t.id = v_ageing and t.company_id = p_company and t.process = 'artificial_ageing' and pr.alloy = any(t.alloys)
        and (t.status = 'approved' or (p_command = 'recipe.actuals' and t.status = 'superseded')))
    then raise exception 'AP: Choose an approved ageing recipe that matches the profile alloy.'; end if;
    if p_command = 'recipe.actuals' then
      insert into public.press_recipe_runs(job_id, company_id, profile_id, machine_id, actuals, ageing_recipe_id, recorded_at, recorded_by)
      values (j.id, p_company, v_profile, v_machine, v_settings, v_ageing, clock_timestamp(), p_actor)
      on conflict (job_id) do update set actuals = excluded.actuals, ageing_recipe_id = excluded.ageing_recipe_id,
        recorded_at = excluded.recorded_at, recorded_by = excluded.recorded_by where press_recipe_runs.actuals is null;
      if not found and not exists(select 1 from public.press_recipe_runs e where e.job_id = j.id
        and e.actuals = v_settings and e.ageing_recipe_id is not distinct from v_ageing)
      then raise exception 'AP: Recipe actuals were already recorded for this job.'; end if;
    else
      v_source := private.ap_uuid(p, 'source_job_id', false);
      if v_source is not null then
        v_detail := private.fs_press_recipe_detail(p_company, v_profile, v_machine, null) -> 'suggested';
        if (v_detail ->> 'job_id')::uuid is distinct from v_source then raise exception 'AP: The suggested run changed. Refresh the recipe card.'; end if;
      end if;
      select coalesce(max(x.revision), 0) + 1 into v_revision from public.press_recipe_revisions x
        where x.company_id = p_company and x.profile_id = v_profile and x.machine_id = v_machine;
      if exists(select 1 from public.press_recipe_revisions x where x.company_id = p_company and x.profile_id = v_profile and x.machine_id = v_machine and x.status = 'draft')
      then raise exception 'AP: Review the existing draft before creating another revision.'; end if;
      v_change := private.ap9_int(p,'die_change_minutes','Die change',0,480);
      if v_change is null then raise exception 'AP: Enter the standard die-change time.'; end if;
      insert into public.press_recipe_revisions(company_id, profile_id, machine_id, revision, settings, standard_kg_per_hour,
        standard_recovery_percent, die_change_minutes, ageing_recipe_id, source_job_id, note, created_by)
      values(p_company, v_profile, v_machine, v_revision, v_settings, private.ap4_num(p, 'standard_kg_per_hour', 'Standard kg/hour', 0.01, 100000),
        private.ap4_num(p, 'standard_recovery_percent', 'Standard recovery', 0.01, 100), v_change,
        v_ageing, v_source, private.ap_text(p ->> 'note', 'Source or revision note', 5, 300), p_actor);
    end if;
  end if;
  return private.fs_press_recipe_detail(p_company, v_profile, v_machine, j.id);
end
$$;

create function private.fs_press_tool_usage(t public.press_tools)
returns table(total bigint, since_inspection bigint)
language sql stable security definer set search_path = public, private as $$
  select count(*), count(*) filter (where p.event_at >= coalesce(t.last_inspected_at,t.installed_at))
  from private.ap2_pushes p where p.company_id = t.company_id and p.machine_id = t.machine_id
    and p.event_at >= t.installed_at and (t.removed_at is null or p.event_at < t.removed_at)
$$;

create function private.fs_press_tool_due(t public.press_tools, p_since bigint, p_total bigint) returns text
language sql stable set search_path = public, private as $$
  select case when t.removed_at is not null then null
    when t.replacement_pushes <= p_total then 'replace'
    when t.inspection_pushes <= p_since or
      (coalesce(t.last_inspected_at,t.installed_at) at time zone 'Asia/Kolkata')::date + t.inspection_days <= private.ist_today()
    then 'inspect' end
$$;

create function private.fs_press_tool_tasks(p_company uuid, p_machine uuid)
returns void language plpgsql security definer set search_path = public, private as $$
declare t public.press_tools; v_due text; v_task uuid; v_status text; v_user uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':press-tool:' || p_machine, 0));
  for t in select * from public.press_tools where company_id = p_company and machine_id = p_machine and removed_at is null order by id
  loop
    select private.fs_press_tool_due(t, x.since_inspection, x.total) into v_due from private.fs_press_tool_usage(t) x;
    select status into v_status from public.tasks where id = t.due_task_id and company_id = p_company;
    if v_due is not distinct from t.due_kind and (v_due is null or v_status in ('open','in_progress')) then continue; end if;
    if t.due_task_id is not null then
      update public.tasks set status = 'cancelled', updated_at = clock_timestamp()
        where id = t.due_task_id and company_id = p_company and status in ('open','in_progress');
    end if;
    v_task := null;
    if v_due is not null then
      v_user := private.olo_pick_assignee(p_company, array['production_manager','factory_manager','admin','owner']);
      insert into public.tasks(company_id, task_type, title, description, priority, assigned_to, due_date, related_entity_type, related_entity_id)
      values(p_company, 'press_tool_service', initcap(v_due) || ' press tool ' || t.tool_code,
        'Record the physical work in Press tooling to close this task.', 'high', v_user, private.ist_today(), 'machine', p_machine)
      returning id into v_task;
    end if;
    update public.press_tools set due_task_id = v_task, due_kind = v_due where id = t.id;
  end loop;
end
$$;

create function private.fs_press_tool_push() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if exists(select 1 from public.press_tools t where t.company_id = new.company_id and t.machine_id = new.machine_id and t.removed_at is null) then
    perform private.fs_press_tool_tasks(new.company_id, new.machine_id);
  end if;
  return new;
end
$$;
create trigger fs_press_tool_push after insert on public.production_push_events for each row execute function private.fs_press_tool_push();

create function private.fs_press_tool_calendar() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare v_machine uuid;
begin
  for v_machine in select distinct t.machine_id from public.press_tools t where t.company_id = new.company_id
    and t.removed_at is null and t.inspection_days is not null order by t.machine_id
  loop
    perform private.fs_press_tool_tasks(new.company_id, v_machine);
  end loop;
  return new;
end
$$;
create trigger fs_press_tool_calendar after update of status on public.system_job_runs
  for each row when (new.job_key = 'intelligence.morning' and new.status = 'succeeded' and old.status <> 'succeeded')
  execute function private.fs_press_tool_calendar();

create function private.fs_press_tool_command(p_company uuid, p_actor uuid, p_role text, p_command text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare t public.press_tools; v_machine uuid; v_now timestamptz := clock_timestamp(); v_installed timestamptz;
  v_code text; v_note text; v_kind text; v_rows jsonb; v_total bigint; v_page integer;
begin
  if p_command = 'tools.list' then
    perform private.ap_keys(p, array['machine_id','page','search','history']);
    v_machine := private.ap_uuid(p, 'machine_id', false);
    v_page := private.ap3_page(p);
    v_code := lower(coalesce(private.ap_text(p ->> 'search', 'Search', 1, 80, false), ''));
    select count(*) into v_total from public.press_tools x join public.machines m on m.id = x.machine_id
      where x.company_id = p_company and (v_machine is null or x.machine_id = v_machine)
      and (coalesce(p ->> 'history', 'false') = 'true' or x.removed_at is null) and strpos(lower(x.tool_code || ' ' || m.machine_name), v_code) > 0;
    select coalesce(jsonb_agg(to_jsonb(q) order by q.removed_at nulls first, q.installed_at desc, q.id), '[]') into v_rows
      from (select x.id, x.tool_code, x.kind, x.installed_at, x.removed_at, x.inspection_pushes, x.inspection_days, x.replacement_pushes,
        x.last_inspected_at, m.machine_name, u.total, u.since_inspection, private.fs_press_tool_due(x, u.since_inspection, u.total) due,
        x.due_task_id,
        (select coalesce(jsonb_agg(jsonb_build_object('kind', e.kind,'note',e.note,'at',e.occurred_at,'by',a.full_name) order by e.occurred_at desc),'[]')
          from (select * from public.press_tool_events where company_id = p_company and tool_id = x.id order by occurred_at desc limit 10) e
          join public.app_users a on a.id = e.actor_id and a.company_id = p_company) events
      from public.press_tools x join public.machines m on m.id = x.machine_id and m.company_id = x.company_id
      cross join lateral private.fs_press_tool_usage(x) u
      where x.company_id = p_company and (v_machine is null or x.machine_id = v_machine)
        and (coalesce(p ->> 'history', 'false') = 'true' or x.removed_at is null) and strpos(lower(x.tool_code || ' ' || m.machine_name), v_code) > 0
      order by x.removed_at nulls first, x.installed_at desc, x.id offset (v_page - 1) * 10 limit 10) q;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total', v_total);
  end if;
  if not p_role = any(private.fs_press_managers()) then raise exception 'AP: A production manager must record physical tooling changes.' using errcode = '42501'; end if;
  v_note := private.ap_text(p ->> 'note', 'Service note', 5, 300);
  if p_command = 'tools.install' then
    perform private.ap_keys(p, array['machine_id','code','kind','installed_at','inspection_pushes','inspection_days','replacement_pushes','note']);
    v_machine := private.ap_uuid(p, 'machine_id');
    if not exists(select 1 from public.machines where company_id = p_company and id = v_machine and machine_type = 'extrusion_press' and is_active)
    then raise exception 'AP: Choose an active extrusion press.'; end if;
    v_code := private.ap_text(p ->> 'code', 'Tool code', 1, 60);
    v_kind := p ->> 'kind';
    if v_kind is null or v_kind not in ('container','liner','stem','dummy_block','bolster','backer','die_ring') then raise exception 'AP: Choose a tooling type.'; end if;
    v_installed := coalesce((p ->> 'installed_at')::timestamptz, v_now);
    if v_installed > v_now then raise exception 'AP: Installation cannot be in the future.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':press-tool:' || v_machine, 0));
    if exists (select 1 from public.press_tools where company_id = p_company and lower(tool_code) = lower(v_code)
      and (removed_at is null or removed_at > v_installed)) then raise exception 'AP: This tool is already mounted or the dates overlap.'; end if;
    insert into public.press_tools(company_id, machine_id, kind, tool_code, installed_at, inspection_pushes, inspection_days, replacement_pushes)
    values (p_company, v_machine, v_kind, v_code, v_installed, private.ap9_int(p,'inspection_pushes','Inspection pushes',1,10000000),
      private.ap9_int(p,'inspection_days','Inspection days',1,3650), private.ap9_int(p,'replacement_pushes','Replacement pushes',1,10000000))
    returning * into t;
    v_kind := 'installed';
  else
    perform private.ap_keys(p, array['id','note']);
    select machine_id into v_machine from public.press_tools where id = private.ap_uuid(p,'id') and company_id = p_company;
    perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':press-tool:' || v_machine, 0));
    select * into t from public.press_tools where id = private.ap_uuid(p,'id') and company_id = p_company and removed_at is null for update;
    if t.id is null then raise exception 'AP: Mounted tool not found.'; end if;
    v_kind := case when p_command = 'tools.inspect' then 'inspected' else 'removed' end;
    if v_kind = 'removed' or t.due_kind = 'inspect' then
      update public.tasks set status = 'completed', completed_at = v_now, updated_at = v_now
        where id = t.due_task_id and company_id = p_company and status in ('open','in_progress');
    end if;
    update public.press_tools set
      last_inspected_at = case when v_kind = 'inspected' then v_now else last_inspected_at end,
      removed_at = case when v_kind = 'removed' then v_now else null end,
      due_task_id = case when v_kind = 'removed' or due_kind = 'inspect' then null else due_task_id end,
      due_kind = case when v_kind = 'removed' or due_kind = 'inspect' then null else due_kind end
    where id = t.id;
  end if;
  insert into public.press_tool_events(company_id, tool_id, kind, note, actor_id) values(p_company, t.id, v_kind, v_note, p_actor);
  perform private.fs_press_tool_tasks(p_company, v_machine);
  return jsonb_build_object('id', t.id, 'event', v_kind);
end
$$;

create function public.fs_press_planning(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record;
begin
  select * into c from private.ap_ctx(private.fs_press_readers());
  if p_command in ('recipe.get','recipe.job','recipe.draft','recipe.approve','recipe.actuals') then
    return private.fs_press_recipe_command(c.company_id, c.actor_id, c.role, p_command, p_payload);
  elsif p_command in ('tools.list','tools.install','tools.inspect','tools.remove') then
    return private.fs_press_tool_command(c.company_id, c.actor_id, c.role, p_command, p_payload);
  end if;
  raise exception 'AP: Unknown press planning request.';
end
$$;
revoke all on function public.fs_press_planning(text,jsonb) from public, anon;
grant execute on function public.fs_press_planning(text,jsonb) to authenticated;
revoke all on function private.fs_press_managers(), private.fs_press_readers(), private.fs_press_recipe_settings(jsonb),
  private.fs_press_capture_recipe(), private.fs_press_recipe_detail(uuid,uuid,uuid,uuid),
  private.fs_press_recipe_command(uuid,uuid,text,text,jsonb), private.fs_press_tool_usage(public.press_tools),
  private.fs_press_tool_due(public.press_tools,bigint,bigint), private.fs_press_tool_tasks(uuid,uuid),
  private.fs_press_tool_push(), private.fs_press_tool_calendar(), private.fs_press_tool_command(uuid,uuid,text,text,jsonb)
  from public, anon, authenticated;

commit;
