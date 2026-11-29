begin;
set local lock_timeout = '5s';

create function private.fs_press_fits(p_company uuid, p_profile uuid, p_machine uuid, p_diameter numeric)
returns boolean language sql stable security definer set search_path = public, private as $$
  select exists (
    select 1 from public.aluminium_profiles p
    join public.machines m on m.company_id = p.company_id and m.id = p_machine
    left join public.press_billet_settings b on b.company_id = p.company_id and b.machine_id = m.id
    where p.company_id = p_company and p.id = p_profile and m.machine_type = 'extrusion_press'
      and (coalesce(cardinality(p.compatible_presses),0) = 0 or m.machine_name = any(p.compatible_presses) or m.machine_code = any(p.compatible_presses))
      and (p_diameter is null or b.container_diameter_mm is null or p_diameter * 25.4 <= b.container_diameter_mm)
  )
$$;

create function private.fs_press_billet_spec(p_company uuid, p_profile uuid, p_die uuid, p_order uuid)
returns table(alloy text, diameter numeric, prep_conflict boolean)
language sql stable security definer set search_path = public, private as $$
  select upper(nullif(btrim(coalesce(requirement.alloy,p.alloy)),'')),
    coalesce(d.billet_diameter_required_inch, requirement.billet_diameter_inch, p.billet_diameter_required_inch),
    requirement.billet_diameter_inch is not null and d.billet_diameter_required_inch is not null
      and requirement.billet_diameter_inch <> d.billet_diameter_required_inch
  from public.aluminium_profiles p left join public.dies d on d.company_id = p_company and d.id = p_die
  left join lateral (select r.alloy, r.billet_diameter_inch from public.order_billet_requirements r
    where r.company_id = p_company and r.order_id = p_order and r.profile_id = p_profile and r.status <> 'cancelled'
    order by r.id limit 1) requirement on true
  where p.company_id = p_company and p.id = p_profile
$$;

create function private.fs_press_billet_free(p_company uuid, p_alloy text, p_diameter numeric)
returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce((select sum(b.available_weight_kg) from public.billet_batches b
    where b.company_id = p_company and b.status = 'available' and upper(btrim(b.alloy)) = p_alloy
      and abs(b.diameter_mm - p_diameter * 25.4) <= 1), 0)
  + coalesce((select sum(coalesce(b.measured_weight_kg, b.weight_kg)) from public.foundry_billets b
    where b.company_id = p_company and b.status = 'cast' and b.order_id is null and b.production_job_id is null
      and upper(btrim(b.alloy)) = p_alloy and abs(b.billet_diameter_mm - p_diameter * 25.4) <= 1), 0)
$$;

create function private.fs_press_job_billet_need(p_company uuid, j public.production_jobs, p_alloy text, p_diameter numeric,
  p_kg numeric, p_recovery numeric)
returns numeric language sql stable security definer set search_path = public, private as $$
  select greatest(0,
    coalesce(p_kg / nullif(p_recovery / 100,0),
      greatest(j.input_billet_weight, 0) * p_kg / nullif(j.planned_quantity_kg,0), 0)
    - coalesce((select sum(coalesce(b.measured_weight_kg,b.weight_kg)) from public.foundry_billets b
      where b.company_id = p_company and b.production_job_id = j.id and b.status in ('allocated','issued','consumed')
        and upper(btrim(b.alloy)) = p_alloy and abs(b.billet_diameter_mm - p_diameter * 25.4) <= 1), 0))
$$;

create function private.fs_press_uncommitted_billet(p_company uuid, p_alloy text, p_diameter numeric, p_job uuid)
returns numeric language sql stable security definer set search_path = public, private as $$
  select greatest(0, private.fs_press_billet_free(p_company,p_alloy,p_diameter) -
    coalesce((select sum(private.fs_press_job_billet_need(p_company,j,p_alloy,p_diameter,s.capacity_kg,
      coalesce(r.standard_recovery_percent,j.extrusion_efficiency_percent)))
    from public.production_plan_slots s
    join public.production_jobs j on j.id = s.production_job_id and j.company_id = s.company_id
    cross join lateral private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id) b
    left join public.press_recipe_revisions r on r.company_id = s.company_id and r.profile_id = j.profile_id
      and r.machine_id = s.machine_id and r.status = 'approved'
    where s.company_id = p_company and s.status in ('scheduled','released') and j.status not in ('completed','cancelled')
      and j.id is distinct from p_job and b.alloy = p_alloy and abs((b.diameter - p_diameter) * 25.4) <= 1),0))
$$;

create function private.fs_press_slot_guard() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare j public.production_jobs; d public.dies; r public.press_recipe_revisions; b record; v_day date;
begin
  if new.status not in ('scheduled','released') then return new; end if;
  select * into j from public.production_jobs where id = new.production_job_id and company_id = new.company_id;
  select * into d from public.dies where id = j.die_id and company_id = new.company_id;
  v_day := (new.planned_start_at at time zone 'Asia/Kolkata')::date;
  if j.die_id is not null and (d.id is null or d.deleted_at is not null or d.profile_id is distinct from j.profile_id
    or d.die_status not in ('active','approved')) then raise exception 'This job needs an active, approved die for the selected profile' using errcode = '23514'; end if;
  if exists (select 1 from public.die_availability_windows w where w.company_id = new.company_id and w.die_id = d.id and w.status = 'open'
    and w.starts_on <= ((new.planned_end_at - interval '1 microsecond') at time zone 'Asia/Kolkata')::date
    and (w.expected_return is null or w.expected_return > v_day))
  then raise exception 'This die is away during the requested slot' using errcode = '23P01'; end if;
  if exists (select 1 from public.breakdown_logs bl where bl.company_id = new.company_id and bl.machine_ref_id = new.machine_id and bl.status in ('open','in_progress'))
  then raise exception 'This press has an open breakdown' using errcode = '23P01'; end if;
  if exists(select 1 from public.factory_calendar_settings k where k.company_id = new.company_id)
    or exists(select 1 from public.factory_calendar_exceptions k where k.company_id = new.company_id and k.removed_at is null and v_day between k.date_from and k.date_to)
  then
    if not private.factory_is_working_day(new.company_id,v_day)
      and not exists(select 1 from public.factory_shift_capacities c where c.company_id = new.company_id and c.machine_id = new.machine_id
        and lower(c.shift_name) = lower(new.shift) and c.weekday = extract(isodow from v_day - 1) and c.ends_local < c.starts_local
        and (new.planned_start_at at time zone 'Asia/Kolkata')::time < c.ends_local and private.factory_is_working_day(new.company_id,v_day - 1))
    then raise exception 'This slot starts on a factory closure' using errcode = '23514'; end if;
  end if;
  select * into b from private.fs_press_billet_spec(new.company_id,j.profile_id,j.die_id,j.order_id);
  if not private.fs_press_fits(new.company_id,j.profile_id,new.machine_id,b.diameter) or b.prep_conflict
  then raise exception 'The die or billet diameter is incompatible with this press or order' using errcode = '23514'; end if;
  select * into r from public.press_recipe_revisions where company_id = new.company_id and profile_id = j.profile_id
    and machine_id = new.machine_id and status = 'approved';
  if r.id is not null then
    if d.id is null or d.die_status not in ('active','approved') then raise exception 'Choose a usable job die' using errcode = '23514'; end if;
    if extract(epoch from (new.planned_end_at - new.planned_start_at)) <
      ceil(new.capacity_kg * 60 / r.standard_kg_per_hour + r.die_change_minutes) * 60
    then raise exception 'This slot is shorter than the approved extrusion and die-change time' using errcode = '23514'; end if;
    if b.alloy is null or b.diameter is null then raise exception 'Record the required billet alloy and diameter before scheduling' using errcode = '23514'; end if;
    -- One lock per alloy also covers neighbouring diameter registrations with the same physical size tolerance.
    perform pg_advisory_xact_lock(hashtextextended(new.company_id::text || ':press-billet:' || b.alloy, 0));
    if private.fs_press_job_billet_need(new.company_id,j,b.alloy,b.diameter,new.capacity_kg,r.standard_recovery_percent)
      > private.fs_press_uncommitted_billet(new.company_id,b.alloy,b.diameter,j.id) + 0.001
    then raise exception 'Compatible billet stock is insufficient after existing press commitments' using errcode = '23514'; end if;
  end if;
  return new;
end
$$;
create trigger fs_press_slot_constraints before insert or update of status, machine_id, production_job_id, planned_start_at, planned_end_at, shift, capacity_kg
  on public.production_plan_slots for each row execute function private.fs_press_slot_guard();

create function private.fs_press_free_windows(p_company uuid, p_machine uuid, p_die uuid, p_from date, p_to date, p_ignore uuid default null)
returns table(shift text, starts_at timestamptz, ends_at timestamptz, kg numeric, shift_start timestamptz)
language sql stable security definer set search_path = public, private as $$
  with shifts as (
    select c.shift_name, c.capacity_kg,
      (d.work_day + c.starts_local) at time zone 'Asia/Kolkata' lo,
      (d.work_day + c.ends_local + case when c.ends_local <= c.starts_local then interval '1 day' else interval '0' end) at time zone 'Asia/Kolkata' hi
    from generate_series(0,p_to-p_from) n
    cross join lateral (select p_from + n as work_day) d
    join public.factory_shift_capacities c on c.company_id = p_company and c.machine_id = p_machine and c.weekday = extract(isodow from d.work_day)
    join public.machines m on m.company_id = p_company and m.id = c.machine_id
    where m.is_active and m.status in ('active','operational','idle')
      and (private.factory_is_working_day(p_company,d.work_day)
        or (not exists(select 1 from public.factory_calendar_settings k where k.company_id = p_company)
          and not exists(select 1 from public.factory_calendar_exceptions e where e.company_id = p_company and e.removed_at is null and d.work_day between e.date_from and e.date_to)))
      and not exists(select 1 from public.breakdown_logs b where b.company_id = p_company and b.machine_ref_id = p_machine and b.status in ('open','in_progress'))
  )
  select s.shift_name, lower(free.r), upper(free.r), s.capacity_kg - used.kg, s.lo
  from shifts s
  cross join lateral (select coalesce(sum(x.capacity_kg),0) kg from public.production_plan_slots x where x.company_id = p_company
    and x.machine_id = p_machine and x.status in ('scheduled','released') and x.id is distinct from p_ignore
    and x.planned_start_at >= s.lo and x.planned_start_at < s.hi and lower(x.shift) = lower(s.shift_name)) used
  cross join lateral (select coalesce(range_agg(v.r),'{}'::tstzmultirange) periods from (
    select tstzrange(x.planned_start_at,x.planned_end_at,'[)') r from public.production_plan_slots x
    join public.production_jobs j on j.id = x.production_job_id and j.company_id = x.company_id
    where x.company_id = p_company and x.status in ('scheduled','released') and x.id is distinct from p_ignore
      and x.planned_start_at < s.hi and (x.planned_end_at is null or x.planned_end_at > s.lo)
      and (x.machine_id = p_machine or j.die_id = p_die)
    union all
    select tstzrange(b.starts_at,b.ends_at,'[)') from public.factory_maintenance_blocks b where b.company_id = p_company
      and b.machine_id = p_machine and b.status = 'planned' and b.starts_at < s.hi and b.ends_at > s.lo
    union all
    select tstzrange(w.starts_on::timestamp at time zone 'Asia/Kolkata', w.expected_return::timestamp at time zone 'Asia/Kolkata','[)')
      from public.die_availability_windows w where w.company_id = p_company and w.die_id = p_die and w.status = 'open'
        and w.starts_on <= (s.hi at time zone 'Asia/Kolkata')::date and (w.expected_return is null or w.expected_return > w.starts_on)
    union all
    select tstzrange(now(),null,'[)') from public.production_jobs j where j.company_id = p_company and j.status = 'in_progress'
      and j.die_id = p_die and not exists(select 1 from public.production_plan_slots x where x.company_id = p_company
        and x.production_job_id = j.id and x.status = 'released' and x.planned_end_at > now())
  ) v) busy
  cross join lateral unnest(tstzmultirange(tstzrange(greatest(s.lo,least(now(),s.hi)),s.hi,'[)')) - busy.periods) free(r)
  where s.hi > now() and s.capacity_kg > used.kg
$$;

create function private.fs_press_lot_completion(p_company uuid,p_machine uuid,p_die uuid,p_from date,p_to date,p_kg numeric,p_rate numeric,p_setup integer)
returns timestamptz language plpgsql stable security definer set search_path = public, private as $$
declare w record; v_needed numeric := p_kg; v_cursor timestamptz := now(); v_start timestamptz;
  v_window_key text; v_used numeric; v_fit numeric; v_usage jsonb := '{}';
begin
  for w in select * from private.fs_press_free_windows(p_company,p_machine,p_die,p_from,p_to) order by starts_at,ends_at,shift loop
    v_start := greatest(w.starts_at,v_cursor);
    v_window_key := w.shift_start::text || '/' || lower(w.shift);
    v_used := coalesce((v_usage ->> v_window_key)::numeric,0);
    v_fit := least(v_needed,w.kg-v_used,
      greatest(0,floor(extract(epoch from w.ends_at - v_start)/60)-p_setup)*p_rate/60);
    if v_fit <= 0 then continue; end if;
    v_cursor := v_start + make_interval(mins=>ceil(v_fit*60/p_rate+p_setup)::integer);
    v_needed := v_needed - v_fit;
    if v_needed <= 0 then return v_cursor; end if;
    v_usage := jsonb_set(v_usage,array[v_window_key],to_jsonb(v_used+v_fit));
  end loop;
  return null;
end
$$;

create function private.fs_press_suggest(p_company uuid, p_job uuid, p_machine uuid, p_day date)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare j public.production_jobs; r public.press_recipe_revisions; b record; w record; v_slot uuid; v_kg numeric; v_minutes numeric; v_day date := greatest(p_day,private.ist_today());
begin
  select * into j from public.production_jobs where id = p_job and company_id = p_company and status in ('planned','ready','on_hold');
  if j.id is null then raise exception 'AP: An open production job is required.'; end if;
  select * into r from public.press_recipe_revisions where company_id = p_company and profile_id = j.profile_id and machine_id = p_machine and status = 'approved';
  if r.id is null then raise exception 'AP: Approve a recipe for this profile and press to calculate a duration.'; end if;
  if not exists(select 1 from public.dies d where d.id = j.die_id and d.company_id = p_company and d.profile_id = j.profile_id
    and d.die_status in ('active','approved') and d.deleted_at is null) then raise exception 'AP: This job does not have a usable die.'; end if;
  select * into b from private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id);
  if b.alloy is null or b.diameter is null or b.prep_conflict or not private.fs_press_fits(p_company,j.profile_id,p_machine,b.diameter)
  then raise exception 'AP: Check press compatibility and the required billet alloy and diameter.'; end if;
  select s.id,s.capacity_kg into v_slot,v_kg from public.production_plan_slots s where s.company_id = p_company and s.production_job_id = j.id and s.status = 'scheduled';
  v_kg := coalesce(v_kg,greatest(j.planned_quantity_kg - j.actual_quantity_kg,0));
  if v_kg <= 0 then raise exception 'AP: This job has no output remaining.'; end if;
  if private.fs_press_job_billet_need(p_company,j,b.alloy,b.diameter,v_kg,r.standard_recovery_percent)
    > private.fs_press_uncommitted_billet(p_company,b.alloy,b.diameter,j.id) + 0.001
  then raise exception 'AP: Compatible billet stock is insufficient. Check the material plan.'; end if;
  v_minutes := ceil(v_kg * 60 / r.standard_kg_per_hour + r.die_change_minutes);
  if v_minutes > 1440 then raise exception 'AP: Split this job into lots that fit a press shift.'; end if;
  select x.shift, rounded.starts_at into w from private.fs_press_free_windows(p_company,p_machine,j.die_id,v_day,v_day + 13,v_slot) x
    cross join lateral (select date_trunc('minute',x.starts_at + interval '59.999999 seconds') starts_at) rounded
    where x.kg + 0.001 >= v_kg and x.ends_at - rounded.starts_at >= make_interval(mins => v_minutes::integer)
    order by rounded.starts_at limit 1;
  if not found then raise exception 'AP: No feasible shift with enough time and kg capacity in the next 14 days.'; end if;
  return jsonb_build_object('shift',w.shift,'starts_at',w.starts_at,'ends_at',w.starts_at + make_interval(mins => v_minutes::integer),
    'minutes',v_minutes,'kg',v_kg,'recipe_revision',r.revision);
end
$$;

create or replace function private.fs4_promise_estimate(p_company uuid, p_profile uuid, p_kg numeric, p_finishing text)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare cap jsonb; v_dies integer; v_ready date; v_production date; v_dispatch date; v_lead integer;
  v_free numeric; v_material_ok boolean; v_recipe_ok boolean; v_run record; v_constraints jsonb := '[]'; v_first_week date;
begin
  cap := private.ap8_capacity_for(p_company,p_profile,p_kg,13,p_finishing);
  v_first_week := (cap ->> 'earliest_week')::date;
  v_lead := case when coalesce(nullif(p_finishing,''),'mill_finish') = 'mill_finish' then 0 else (cap ->> 'finishing_lead_days')::integer end;
  select count(*), min(availability.ready) into v_dies,v_ready
  from public.dies d
  cross join lateral (select case when count(*) filter (where w.expected_return is null) = 0
    then greatest(private.ist_today(),max(w.expected_return)) end ready
    from public.die_availability_windows w where w.company_id = p_company and w.die_id = d.id and w.status = 'open'
      and w.starts_on <= private.ist_today()) availability
  where d.company_id = p_company and d.profile_id = p_profile and d.die_status in ('active','approved') and d.deleted_at is null;

  with fits as materialized (
    select r.machine_id, d.id die_id, r.standard_kg_per_hour rate, r.die_change_minutes change_minutes,
      p_kg / (r.standard_recovery_percent / 100) required,
      private.fs_press_uncommitted_billet(p_company,b.alloy,b.diameter,null) free
    from public.press_recipe_revisions r join public.dies d on d.company_id = r.company_id and d.profile_id = r.profile_id
    cross join lateral private.fs_press_billet_spec(p_company,p_profile,d.id,null) b
    where r.company_id = p_company and r.profile_id = p_profile and r.status = 'approved'
      and d.deleted_at is null and d.die_status in ('active','approved') and b.alloy is not null and b.diameter is not null
      and private.fs_press_fits(p_company,p_profile,r.machine_id,b.diameter)
  ), completions as materialized (
    select fit.machine_id,fit.die_id,private.fs_press_lot_completion(p_company,fit.machine_id,fit.die_id,
      greatest(private.ist_today(),v_first_week),private.ist_today()+90,p_kg,fit.rate,fit.change_minutes) ends_at
    from fits fit where v_first_week is not null and fit.free + 0.001 >= fit.required
  ), window_choice as (
    select * from completions where ends_at is not null order by ends_at,machine_id,die_id limit 1
  )
  select (select max(free) from fits) free, exists(select 1 from fits) recipe_ok, exists(select 1 from fits where free + 0.001 >= required) material_ok,
    (select ends_at from window_choice) ends_at, (select machine_id from window_choice) machine_id, (select die_id from window_choice) die_id into v_run;
  v_free := coalesce(v_run.free,0);
  v_recipe_ok := v_run.recipe_ok;
  v_material_ok := v_run.material_ok;
  if v_dies = 0 or v_ready is null then
    v_constraints := v_constraints || jsonb_build_array(jsonb_build_object('kind','die','blocking',true,'text','A usable die with a known return date is required.'));
  elsif v_ready > private.ist_today() then
    v_constraints := v_constraints || jsonb_build_array(jsonb_build_object('kind','die','blocking',false,'text','The die is away until ' || to_char(v_ready,'DD Mon') || '.'));
  end if;
  if not v_recipe_ok then
    v_constraints := v_constraints || jsonb_build_array(jsonb_build_object('kind','recipe','blocking',true,'text','Approve a recipe on a compatible press and record the billet size.'));
  elsif not v_material_ok then
    v_constraints := v_constraints || jsonb_build_array(jsonb_build_object('kind','billet','blocking',true,'text','Compatible billet is short after existing press commitments. See the material plan.'));
  end if;
  if v_run.ends_at is null and v_dies > 0 and v_recipe_ok and v_material_ok then
    v_constraints := v_constraints || jsonb_build_array(jsonb_build_object('kind','capacity','blocking',true,'text','No compatible press has enough free shift capacity in thirteen weeks.'));
  end if;
  if v_lead is null then
    v_constraints := v_constraints || jsonb_build_array(jsonb_build_object('kind','finishing','blocking',true,'text','The finishing lead time is not recorded.'));
  end if;
  if v_run.ends_at is not null then
    v_production := (v_run.ends_at at time zone 'Asia/Kolkata')::date;
    if v_lead is not null then v_dispatch := private.factory_add_working_days(p_company,v_production,v_lead+1); end if;
  end if;
  return jsonb_build_object('earliest_dispatch',v_dispatch,'production_by',v_production,'die_ready',v_ready,'usable_dies',v_dies,
    'free_billet_kg',round(v_free,1),'constraints',v_constraints,'capacity',cap,'machine_id',v_run.machine_id,'die_id',v_run.die_id,
    'basis','Approved rate and die-change time, available shifts, maintenance and active press bookings. Existing demand consumes capacity first. Finishing uses the recorded lead time. Packing adds one working day.');
end
$$;

create or replace function public.fs_press_planning(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record;
begin
  select * into c from private.ap_ctx(private.fs_press_readers());
  if p_command in ('recipe.get','recipe.job','recipe.draft','recipe.approve','recipe.actuals') then
    return private.fs_press_recipe_command(c.company_id, c.actor_id, c.role, p_command, p_payload);
  elsif p_command in ('tools.list','tools.install','tools.inspect','tools.remove') then
    return private.fs_press_tool_command(c.company_id, c.actor_id, c.role, p_command, p_payload);
  elsif p_command = 'schedule.suggest' then
    if not c.role = any(private.fs_press_managers()) then raise exception 'AP: Your role cannot plan press slots.' using errcode = '42501'; end if;
    perform private.ap_keys(p_payload,array['job_id','machine_id','day']);
    return private.fs_press_suggest(c.company_id,private.ap_uuid(p_payload,'job_id'),private.ap_uuid(p_payload,'machine_id'),
      coalesce((p_payload ->> 'day')::date,private.ist_today()));
  end if;
  raise exception 'AP: Unknown press planning request.';
end
$$;

revoke all on function private.fs_press_fits(uuid,uuid,uuid,numeric), private.fs_press_billet_spec(uuid,uuid,uuid,uuid),
  private.fs_press_billet_free(uuid,text,numeric), private.fs_press_job_billet_need(uuid,public.production_jobs,text,numeric,numeric,numeric),
  private.fs_press_uncommitted_billet(uuid,text,numeric,uuid), private.fs_press_slot_guard(),
  private.fs_press_free_windows(uuid,uuid,uuid,date,date,uuid), private.fs_press_lot_completion(uuid,uuid,uuid,date,date,numeric,numeric,integer),
  private.fs_press_suggest(uuid,uuid,uuid,date)
  from public, anon, authenticated;

commit;
