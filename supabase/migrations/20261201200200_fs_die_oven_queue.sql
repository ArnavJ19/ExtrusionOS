begin;
set local lock_timeout = '5s';

alter table public.die_preheat_standards
  add column max_oven_minutes integer check (max_oven_minutes between min_soak_minutes and 1440),
  add column dwell_limit_recorded_by uuid references public.app_users(id),
  add column dwell_limit_recorded_at timestamptz,
  add column dwell_limit_reason text;

alter table public.die_preparations add column preheat_load_limit_minutes integer;

create function private.fs_oven_guard_load() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if new.status <> 'preheating' or (tg_op = 'UPDATE' and old.status = 'preheating') then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text || ':die-oven:' || new.die_id,0));
  if exists(select 1 from public.die_preparations p where p.company_id = new.company_id and p.die_id = new.die_id
    and p.status = 'preheating' and p.id <> new.id)
  then raise exception 'AP: This die is already in an oven.' using errcode = '23514'; end if;
  select s.max_oven_minutes into new.preheat_load_limit_minutes
    from public.die_preheat_standards s where s.company_id = new.company_id and s.id = new.preheat_standard_id;
  return new;
end
$$;
create trigger fs_oven_guard_load before insert or update of status on public.die_preparations
  for each row execute function private.fs_oven_guard_load();

create function private.fs_oven_event_evidence() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare p public.die_preparations; v_seconds numeric;
begin
  select * into p from public.die_preparations x where x.id = new.preparation_id and x.company_id = new.company_id;
  v_seconds := extract(epoch from p.preheat_completed_at - p.preheat_started_at);
  new.facts := new.facts || jsonb_build_object('oven',p.oven_reference,'die_id',p.die_id,'loaded_at',p.preheat_started_at,
    'max_oven_minutes',p.preheat_load_limit_minutes,'dwell_seconds',v_seconds,
    'over_limit',p.preheat_load_limit_minutes is not null and v_seconds > 60 * p.preheat_load_limit_minutes);
  return new;
end
$$;
create trigger fs_oven_event_evidence before insert on public.die_preparation_events
  for each row when (new.action in ('preheat_started','preheat_completed','cancelled')) execute function private.fs_oven_event_evidence();

create function private.fs_oven_history(p_company uuid, p_die uuid)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.unloaded_at desc), '[]') from (
    select e.id, j.id job_id, j.job_number, e.actor_name, e.occurred_at unloaded_at,
      e.facts ->> 'oven' oven, e.facts ->> 'loaded_at' loaded_at,
      round((e.facts ->> 'dwell_seconds')::numeric / 60,1) dwell_minutes,
      (e.facts ->> 'max_oven_minutes')::integer max_oven_minutes, (e.facts ->> 'over_limit')::boolean over_limit,
      coalesce((e.facts ->> 'passed')::boolean,true) passed,
      (e.facts ->> 'temperature_c')::numeric temperature_c
    from public.die_preparations p join public.die_preparation_events e on e.company_id = p.company_id and e.preparation_id = p.id
    join public.production_jobs j on j.company_id = p.company_id and j.id = p.production_job_id
    where p.company_id = p_company and p.die_id = p_die and e.action = 'preheat_completed'
    order by e.occurred_at desc,e.id limit 20
  ) x
$$;

create function private.fs_oven_queue(p_company uuid, p_until timestamptz, p_page integer)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with relevant as (
    select j.id job_id,j.job_number,d.id die_id,d.die_number,m.machine_name,
      s.id slot_id, s.planned_start_at, p.id preparation_id, p.status, p.preheat_started_at, p.oven_reference,
      st.id standard_id, st.name standard_name, st.min_soak_minutes,
      case when p.status = 'preheating' then p.preheat_load_limit_minutes else st.max_oven_minutes end max_oven_minutes,
      s.planned_start_at - make_interval(mins => st.min_soak_minutes) load_by
    from public.production_jobs j
    join public.dies d on d.company_id = j.company_id and d.id = j.die_id
    left join public.production_plan_slots s on s.company_id = j.company_id and s.production_job_id = j.id
      and s.status in ('scheduled','released')
    left join public.die_preparations p on p.company_id = j.company_id and p.production_job_id = j.id and p.die_id = j.die_id
      and p.status not in ('returned','cancelled')
    left join public.machines m on m.company_id = j.company_id and m.id = coalesce(s.machine_id,p.machine_id,j.machine_id)
    left join lateral (select x.* from public.die_preheat_standards x where x.company_id = p_company
      and (case when p.status = 'preheating' then x.id = p.preheat_standard_id
        else x.is_active and (x.die_type = d.die_type or x.die_type is null) end)
      order by x.die_type nulls last limit 1) st on true
    where j.company_id = p_company and (
      p.status = 'preheating' or (j.status in ('planned','ready','on_hold') and s.planned_start_at < p_until
        and coalesce(s.planned_end_at,s.planned_start_at) >= now() - interval '1 day'))
  ), page as (
    select r.*, count(*) over() total, coalesce(r.status = 'preheating',false) in_oven
    from relevant r
    order by in_oven desc, r.planned_start_at nulls last, r.job_id
    offset (p_page-1)*10 limit 10
  )
  select jsonb_build_object('page',p_page,'total',coalesce(max(total),0),
    'rows',coalesce(jsonb_agg(to_jsonb(page) - 'total' order by in_oven desc, planned_start_at nulls last, job_id),'[]'))
  from page
$$;

create function public.fs_die_oven(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; p public.die_preparations; s public.production_plan_slots; j public.production_jobs; d public.dies;
  st public.die_preheat_standards; v_input text; v_minutes integer; v_result jsonb; v_seconds numeric; v_temperature numeric; v_pass boolean; v_done timestamptz;
begin
  select * into c from private.ap_ctx(private.fs_press_readers());
  if p_command = 'queue' then
    perform private.ap_keys(p_payload,array['page']);
    return private.fs_oven_queue(c.company_id,now() + interval '14 days',private.ap3_page(p_payload));
  elsif p_command = 'history' then
    perform private.ap_keys(p_payload,array['die_id']);
    return private.fs_oven_history(c.company_id,private.ap_uuid(p_payload,'die_id'));
  elsif p_command = 'standards' then
    perform private.ap_keys(p_payload,'{}');
    return coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'min_soak_minutes',x.min_soak_minutes,
      'max_oven_minutes',x.max_oven_minutes) order by x.name) from public.die_preheat_standards x where x.company_id = c.company_id and x.is_active),'[]');
  elsif p_command = 'limit' then
    if not c.role = any(private.fs_press_managers()) then raise exception 'AP: A production manager must record the dwell limit.' using errcode = '42501'; end if;
    perform private.ap_keys(p_payload,array['standard_id','max_oven_minutes','reason']);
    v_minutes := private.ap9_int(p_payload,'max_oven_minutes','Dwell limit',1,1440);
    select * into st from public.die_preheat_standards x where x.company_id = c.company_id and x.id = private.ap_uuid(p_payload,'standard_id') and x.is_active for update;
    if st.id is null then raise exception 'AP: An active preheat standard is required.'; end if;
    if v_minutes is null or v_minutes < st.min_soak_minutes then raise exception 'AP: The dwell limit must allow the approved minimum soak.'; end if;
    update public.die_preheat_standards set max_oven_minutes = v_minutes, dwell_limit_recorded_by = c.actor_id,
      dwell_limit_recorded_at = clock_timestamp(), dwell_limit_reason = private.ap_text(p_payload ->> 'reason','Source or approval',5,300) where id = st.id;
    return jsonb_build_object('id',st.id,'max_oven_minutes',v_minutes);
  elsif p_command in ('load','unload') then
    if not c.role = any(private.olo_die_writer_roles()) then raise exception 'AP: Your role cannot scan dies into or out of the oven.' using errcode = '42501'; end if;
    perform private.ap_keys(p_payload,case when p_command = 'load' then array['preparation_id','die_scan','oven']
      else array['preparation_id','die_scan','temperature_c'] end);
    select * into p from public.die_preparations x where x.company_id = c.company_id
      and x.id = private.ap_uuid(p_payload,'preparation_id') for update;
    if p.id is null then raise exception 'AP: Die preparation not found.'; end if;
    select * into j from public.production_jobs where id = p.production_job_id and company_id = c.company_id;
    select * into d from public.dies where id = p.die_id and company_id = c.company_id;
    v_input := upper(private.ap_text(p_payload ->> 'die_scan','Scanned die code',1,160));
    if v_input not in (upper(d.die_number),upper(d.id::text)) then raise exception 'AP: The scanned die does not match this oven entry.'; end if;
    if p_command = 'load' then
      if j.die_id is distinct from d.id or d.die_status not in ('active','approved') or d.deleted_at is not null then raise exception 'AP: The scheduled die is unavailable.'; end if;
      select * into s from public.production_plan_slots x where x.company_id = c.company_id and x.production_job_id = j.id and x.status in ('scheduled','released');
      if s.id is null then raise exception 'AP: The press job needs a scheduled slot before loading.'; end if;
      select * into st from public.die_preheat_standards x where x.company_id = c.company_id and x.is_active and (x.die_type = d.die_type or x.die_type is null)
        order by x.die_type nulls last limit 1;
      if st.max_oven_minutes is null then raise exception 'AP: Record the approved maximum oven dwell for this die first.'; end if;
      if p.status not in ('prepared','preheat_scheduled','ready') then raise exception 'AP: Complete die preparation before loading.'; end if;
      perform public.die_preparation_command('prep.schedule_preheat',jsonb_build_object('id',p.id,'scheduled_for',
        greatest(clock_timestamp(),s.planned_start_at - make_interval(mins => st.min_soak_minutes))));
      return public.die_preparation_command('prep.start_preheat',jsonb_build_object('id',p.id,'oven_reference',
        private.ap_text(p_payload ->> 'oven','Oven code',1,60)));
    end if;
    if p.status <> 'preheating' then raise exception 'AP: This die is not in the oven.'; end if;
    v_done := clock_timestamp();
    v_seconds := extract(epoch from v_done - p.preheat_started_at);
    v_minutes := least(1440,floor(v_seconds/60));
    v_temperature := private.ap4_num(p_payload,'temperature_c','Measured temperature',1,800);
    select * into st from public.die_preheat_standards x where x.company_id = c.company_id and x.id = p.preheat_standard_id;
    v_pass := v_minutes >= st.min_soak_minutes and v_temperature between st.min_temperature_c and st.max_temperature_c;
    if v_pass then
      v_result := public.die_preparation_command('prep.complete_preheat',jsonb_build_object('id',p.id,'soak_minutes',v_minutes,'temperature_c',v_temperature));
    else
      update public.die_preparations set status = 'prepared', preheat_completed_at = v_done, preheat_completed_by = c.actor_id,
        preheat_temperature_c = v_temperature, preheat_soak_minutes = nullif(v_minutes,0), updated_at = v_done where id = p.id;
      insert into public.die_preparation_events(company_id,preparation_id,action,from_status,to_status,actor_id,actor_name,note,facts,occurred_at)
      values(c.company_id,p.id,'preheat_completed','preheating','prepared',c.actor_id,
        (select full_name from public.app_users where id = c.actor_id and company_id = c.company_id),
        'Unloaded outside the approved preheat standard.',
        jsonb_build_object('temperature_c',v_temperature,'soak_minutes',v_minutes,'standard',st.sop_reference,'passed',false),v_done);
      v_result := jsonb_build_object('id',p.id,'status','prepared');
    end if;
    return v_result || jsonb_build_object('dwell_minutes',round(v_seconds/60,1),'over_limit',
      p.preheat_load_limit_minutes is not null and v_seconds > p.preheat_load_limit_minutes * 60, 'passed',v_pass);
  end if;
  raise exception 'AP: Unknown die oven request.';
end
$$;
revoke all on function public.fs_die_oven(text,jsonb) from public,anon;
grant execute on function public.fs_die_oven(text,jsonb) to authenticated;
revoke all on function private.fs_oven_guard_load(), private.fs_oven_event_evidence(),
  private.fs_oven_history(uuid,uuid), private.fs_oven_queue(uuid,timestamptz,integer) from public,anon,authenticated;

commit;
