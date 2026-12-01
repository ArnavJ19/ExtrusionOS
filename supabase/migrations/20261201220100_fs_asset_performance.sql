begin;
set local lock_timeout = '5s';

create table public.press_stage_outputs (
  id uuid primary key,
  company_id uuid not null references public.companies(id),
  job_id uuid not null,
  stage text not null check (stage in ('stretching','cutting')),
  input_kg numeric(14,3) not null check (input_kg > 0),
  good_kg numeric(14,3) not null check (good_kg >= 0 and good_kg <= input_kg),
  loss_kg numeric(14,3) generated always as (input_kg - good_kg) stored,
  reference text not null,
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id,job_id) references public.production_jobs(company_id,id),
  unique (company_id,job_id,stage)
);

create table public.press_ageing_hardness (
  id uuid primary key,
  company_id uuid not null references public.companies(id),
  input_id uuid not null,
  observed_hw numeric(5,2) not null check (observed_hw between 0 and 20),
  required_min_hw numeric(5,2) not null check (required_min_hw between 0 and 20),
  instrument_reference text not null,
  passed boolean generated always as (observed_hw >= required_min_hw) stored,
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id,input_id) references public.treatment_inputs(company_id,id)
);
create index press_ageing_hardness_input on public.press_ageing_hardness(company_id,input_id,recorded_at desc);

create table public.asset_meter_periods (
  id uuid primary key,
  company_id uuid not null references public.companies(id),
  machine_id uuid not null,
  reading_day date not null,
  shift_name text,
  stage text not null check (stage in ('press','melting','homogenising','ageing','compressed_air')),
  energy_type text not null check (energy_type in ('electricity','natural_gas')),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  opening numeric(14,3) not null check (opening >= 0),
  closing numeric(14,3) not null check (closing >= opening),
  throughput_kg numeric(14,3) check (throughput_kg >= 0),
  throughput_reference text check ((throughput_kg is null) = (throughput_reference is null)),
  kg_co2_per_unit numeric(12,6) check (kg_co2_per_unit > 0),
  factor_source text check ((kg_co2_per_unit is null) = (factor_source is null)),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,machine_id) references public.machines(company_id,id)
);
create index asset_meter_machine_period on public.asset_meter_periods(company_id,machine_id,reading_day,energy_type);
create index asset_meter_period_company on public.asset_meter_periods(company_id,reading_day);

alter table public.press_stage_outputs enable row level security;
alter table public.press_ageing_hardness enable row level security;
alter table public.asset_meter_periods enable row level security;
revoke all on public.press_stage_outputs,public.press_ageing_hardness,public.asset_meter_periods from public,anon,authenticated;

alter table public.pm_plans drop constraint pm_plans_basis_check;
alter table public.pm_plans add constraint pm_plans_basis_check check (basis in ('calendar_days','running_hours','pushes'));
alter table public.pm_plans add column checklist text[] not null default '{}' check (cardinality(checklist) <= 12);
alter table public.pm_work_orders add column checklist_result text[],
  add column completion_request_id uuid unique;
alter table public.maintenance_spare_parts add column is_critical boolean not null default false;

create function private.fs_press_ageing_recipe(p_company uuid,p_job uuid) returns uuid
language sql stable set search_path = pg_catalog as $$
  select coalesce(e.ageing_recipe_id,r.ageing_recipe_id) from public.press_recipe_runs e
  left join public.press_recipe_revisions r on (r.company_id,r.id) = (e.company_id,e.revision_id)
  where (e.company_id,e.job_id) = (p_company,p_job)
$$;
revoke all on function private.fs_press_ageing_recipe(uuid,uuid) from public,anon,authenticated;

create function private.fs_press_treatment_gate() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  required_recipe uuid := private.fs_press_ageing_recipe(new.company_id,new.production_job_id);
  batch public.treatment_batches;
  good numeric;
begin
  if required_recipe is null then return new; end if;
  select * into batch from public.treatment_batches where (company_id,id)=(new.company_id,new.batch_id);
  if not exists(select 1 from public.treatment_recipes actual join public.treatment_recipes standard
      on (actual.company_id,actual.recipe_code)=(standard.company_id,standard.recipe_code)
    where (actual.company_id,actual.id,standard.id)=(new.company_id,batch.recipe_id,required_recipe)
      and actual.process = 'artificial_ageing') then
    raise exception 'AP: Use the ageing recipe captured for this press job.' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' and batch.retreatment_of is null then
    perform 1 from public.production_jobs where (company_id,id)=(new.company_id,new.production_job_id) for update;
    select good_kg into good from public.press_stage_outputs
      where (company_id,job_id,stage)=(new.company_id,new.production_job_id,'cutting');
    if good is null or new.quantity_kg + coalesce((
      select sum(i.quantity_kg) from public.treatment_inputs i join public.treatment_batches b
        on (b.company_id,b.id)=(i.company_id,i.batch_id)
      where (i.company_id,i.production_job_id)=(new.company_id,new.production_job_id) and b.retreatment_of is null
    ),0) > good then
      raise exception 'AP: Record the cut-stage output before loading, and stay within its unallocated kilograms.' using errcode = '23514';
    end if;
  end if;
  if coalesce(new.accepted_kg,0) > 0 and not coalesce((
    select h.passed from public.press_ageing_hardness h
    where (h.company_id,h.input_id)=(new.company_id,new.id) and h.recorded_at >= batch.ended_at
    order by h.recorded_at desc,h.id desc limit 1
  ),false) then
    raise exception 'AP: Record a passing post-cycle Webster hardness reading on the production job before accepting this ageing load.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_press_treatment_gate() from public,anon,authenticated;
create trigger fs_press_treatment_gate before insert or update of accepted_kg on public.treatment_inputs
  for each row execute function private.fs_press_treatment_gate();

create function private.fs_press_stock_ageing_gate() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  released_kg numeric;
  accepted_kg numeric;
begin
  if new.qc_status in ('released','not_required') and new.production_job_id is not null and new.status <> 'transformed'
    and new.dealer_id is null and new.source_dispatch_id is null
    and (tg_op = 'INSERT' or (new.production_job_id,new.qc_status,new.total_weight_kg) is distinct from (old.production_job_id,old.qc_status,old.total_weight_kg))
    and private.fs_press_ageing_recipe(new.company_id,new.production_job_id) is not null then
    perform 1 from public.production_jobs where (company_id,id)=(new.company_id,new.production_job_id) for update nowait;
    select coalesce(sum(i.accepted_kg),0) into accepted_kg from public.treatment_inputs i
      join public.treatment_batches b on (b.company_id,b.id)=(i.company_id,i.batch_id)
      where (i.company_id,i.production_job_id)=(new.company_id,new.production_job_id) and b.status in ('released','partially_released');
    select coalesce(sum(b.total_weight_kg),0) into released_kg from public.profile_stock_batches b
      where (b.company_id,b.production_job_id)=(new.company_id,new.production_job_id) and b.id<>new.id
      and b.qc_status in ('released','not_required') and b.status<>'transformed' and b.dealer_id is null and b.source_dispatch_id is null;
    if new.total_weight_kg + released_kg > accepted_kg then
      raise exception 'AP: Release requires accepted ageing with passing hardness for the full released weight.' using errcode = '23514';
    end if;
  end if;
  return new;
exception when lock_not_available then
  raise exception 'AP: The job is being updated. Refresh and retry stock release.' using errcode = '55P03';
end;
$$;
revoke all on function private.fs_press_stock_ageing_gate() from public,anon,authenticated;
create trigger fs_press_stock_ageing_gate before insert or update of qc_status,production_job_id,total_weight_kg on public.profile_stock_batches
  for each row execute function private.fs_press_stock_ageing_gate();

create or replace function private.ap2_pm_counter(p_plan public.pm_plans)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  since_at timestamptz;
  run_hours numeric;
  pushes bigint;
  measured numeric;
begin
  select greatest(p_plan.counter_start_at,max(w.done_at)) into since_at from public.pm_work_orders w
    where (w.company_id,w.plan_id) = (p_plan.company_id,p_plan.id) and w.status = 'done';
  select count(*) into pushes from private.ap2_pushes p where (p.company_id,p.machine_id)=(p_plan.company_id,p_plan.machine_id)
    and p.event_at >= since_at and p.event_at <= statement_timestamp();
  if cardinality(p_plan.checklist)=0 then
    select r.running_seconds/3600,r.pushes into run_hours,pushes
      from private.ap2_runtime(p_plan.company_id,p_plan.machine_id,since_at,now()+interval '1 minute') r;
  else
    run_hours := (private.fs_press_period(p_plan.company_id,p_plan.machine_id,since_at,statement_timestamp()) ->> 'seconds_running')::numeric/3600;
  end if;
  measured := case p_plan.basis when 'running_hours' then run_hours when 'pushes' then pushes
    else extract(epoch from statement_timestamp()-since_at)/86400 end;
  return jsonb_build_object('since',since_at,'running_hours',round(run_hours,2),'pushes',pushes,'value',round(measured,4),
    'percent',round(measured*100/p_plan.interval_value,1));
end;
$$;

create function private.fs_pm_checklist_gate() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare required text[];
begin
  if new.status = 'done' then
    select checklist into required from public.pm_plans where (company_id,id)=(new.company_id,new.plan_id);
    if coalesce(new.checklist_result,'{}') is distinct from required then
      raise exception 'AP: Confirm each checklist item before recording completion.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.fs_pm_checklist_gate() from public,anon,authenticated;
create trigger fs_pm_checklist_gate before insert or update of status on public.pm_work_orders
  for each row execute function private.fs_pm_checklist_gate();

alter table public.die_health_metrics
  add column billets_since_new bigint not null default 0,
  add column measured_press_output_kg numeric;

create function private.fs_die_physical_counters() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  since_day date;
  pushed bigint;
  pushed_since bigint;
  legacy bigint;
  legacy_since bigint;
begin
  select max(n.nitriding_date) into since_day from public.die_nitriding_history n
    where (n.company_id,n.die_id)=(new.company_id,new.die_id)
      and coalesce(n.status,'completed') = 'completed' and n.nitriding_date <= private.business_today();
  select count(*),count(*) filter (where since_day is null or (p.event_at at time zone 'Asia/Kolkata')::date > since_day),
    sum(w.gross_kg) into pushed,pushed_since,new.measured_press_output_kg
  from private.ap2_pushes p left join public.press_push_measurements w on (w.company_id,w.push_id)=(p.company_id,p.id)
  where (p.company_id,p.die_id)=(new.company_id,new.die_id);
  select count(*),count(*) filter (where since_day is null or private.die_run_date(j) > since_day) into legacy,legacy_since
  from public.production_jobs j join public.foundry_billets b on (b.company_id,b.production_job_id)=(j.company_id,j.id)
  where (j.company_id,j.die_id) = (new.company_id,new.die_id) and j.status = 'completed' and b.status in ('issued','consumed')
    and not exists(select 1 from public.production_push_events e where (e.company_id,e.production_job_id)=(j.company_id,j.id));
  new.last_nitriding_date := since_day;
  new.billets_since_new := pushed + legacy;
  new.billets_since_nitriding := pushed_since + legacy_since;
  select coalesce(sum(j.actual_quantity_kg),0) into new.kg_since_nitriding
    from public.production_jobs j where (j.company_id,j.die_id)=(new.company_id,new.die_id) and j.status = 'completed'
      and (since_day is null or private.die_run_date(j) > since_day);
  new.basis := new.basis || jsonb_build_object('billets','Non-void press pushes plus linked billets on completed jobs predating press capture');
  return new;
end;
$$;
revoke all on function private.fs_die_physical_counters() from public,anon,authenticated;
create trigger fs_die_physical_counters before insert or update on public.die_health_metrics
  for each row execute function private.fs_die_physical_counters();

create function private.fs_die_refresh_press_evidence() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare die uuid;
begin
  if tg_table_name = 'production_push_events' then
    die := new.die_id;
  else
    select e.die_id into die from public.production_push_events e where (e.company_id,e.id)=(new.company_id,new.push_id);
  end if;
  update public.die_health_metrics set updated_at=clock_timestamp() where (company_id,die_id)=(new.company_id,die);
  return null;
end;
$$;
revoke all on function private.fs_die_refresh_press_evidence() from public,anon,authenticated;
create trigger fs_die_refresh_push after insert on public.production_push_events for each row execute function private.fs_die_refresh_press_evidence();
create trigger fs_die_refresh_measurement after insert or update on public.press_push_measurements for each row execute function private.fs_die_refresh_press_evidence();
update public.die_health_metrics set updated_at=clock_timestamp();

create function private.fs_energy_stage_kg(p_company uuid,p_machine uuid,p_stage text,p_start timestamptz,p_end timestamptz) returns numeric
language sql stable set search_path = pg_catalog as $$
  select case p_stage
    when 'press' then (select case when count(*)=count(x.gross_kg) then sum(x.gross_kg) end
      from private.ap2_pushes p left join public.press_push_measurements x on (x.company_id,x.push_id)=(p.company_id,p.id)
      where (p.company_id,p.machine_id)=(p_company,p_machine) and p.event_at>=p_start and p.event_at<p_end)
    when 'homogenising' then (select sum(b.loaded_kg) from public.foundry_homogenising_runs b
      where (b.company_id,b.machine_id)=(p_company,p_machine) and b.ended_at>=p_start and b.ended_at<p_end)
    when 'ageing' then (select sum(i.quantity_kg) from public.treatment_batches b join public.treatment_inputs i
      on (i.company_id,i.batch_id)=(b.company_id,b.id) join public.treatment_recipes r on (r.company_id,r.id)=(b.company_id,b.recipe_id)
      where (b.company_id,b.machine_id)=(p_company,p_machine) and r.process='artificial_ageing' and b.ended_at>=p_start and b.ended_at<p_end)
  end
$$;
revoke all on function private.fs_energy_stage_kg(uuid,uuid,text,timestamptz,timestamptz) from public,anon,authenticated;

create function private.fs_asset_meter_shifts(p_company uuid,p_machine uuid,p_day date)
returns table(shift_name text,starts_local time,ends_local time)
language sql stable set search_path = pg_catalog as $$
  with nearby as (
    select s.shift_name,s.starts_local,s.ends_local,s.machine_id=p_machine own
    from public.factory_shift_capacities s
    join public.machines m on (m.company_id,m.id)=(s.company_id,s.machine_id)
    join public.machines target on (target.company_id,target.id)=(p_company,p_machine)
    where s.company_id=p_company and s.weekday=extract(isodow from p_day)
      and (s.machine_id=p_machine or (m.machine_type='extrusion_press' and m.branch_id is not distinct from target.branch_id))
  )
  select n.shift_name,min(n.starts_local),min(n.ends_local)
  from nearby n where n.own or not exists(select 1 from nearby x where x.own)
  group by n.shift_name having count(distinct (n.starts_local,n.ends_local))=1
$$;
revoke all on function private.fs_asset_meter_shifts(uuid,uuid,date) from public,anon,authenticated;

create function private.fs_asset_energy_rows(p_company uuid,p_from date,p_to date,p_machine uuid default null)
returns table(id uuid,machine_id uuid,machine text,reading_day date,shift_name text,stage text,energy_type text,unit text,
  consumption numeric,throughput_kg numeric,throughput_source text,units_per_tonne numeric,estimated_kg_co2_per_tonne numeric,factor_source text)
language sql stable set search_path = pg_catalog as $$
  with readings as (
    select r.id,r.machine_id,r.reading_day,r.shift_name,r.stage,r.energy_type,r.starts_at,r.ends_at,r.closing-r.opening consumption,
      r.throughput_kg,r.throughput_reference,r.kg_co2_per_unit,r.factor_source from public.asset_meter_periods r
      where r.company_id=p_company and r.reading_day between p_from and p_to and (p_machine is null or r.machine_id=p_machine)
    union all
    select r.id,r.machine_id,r.shift_day,r.shift_name,'press','electricity',r.window_start,r.window_end,r.closing_kwh-r.opening_kwh,
      null,null,0.727,'CEA Annual Report 2024-25, FY 2023-24 all-India grid benchmark'
    from public.press_meter_readings r where r.company_id=p_company and r.shift_day between p_from and p_to
      and r.closing_kwh is not null and (p_machine is null or r.machine_id=p_machine)
  )
  select r.id,r.machine_id,m.machine_name,r.reading_day,r.shift_name,r.stage,r.energy_type,
    case r.energy_type when 'electricity' then 'kWh' else 'Sm3' end,r.consumption,w.kg,
    coalesce(r.throughput_reference,case when w.kg is not null then case r.stage when 'press' then 'Weighed press output'
      when 'homogenising' then 'Completed furnace load' when 'ageing' then 'Completed oven load' end end),
    round(r.consumption*1000/nullif(w.kg,0),2),round(r.consumption*r.kg_co2_per_unit*1000/nullif(w.kg,0),2),r.factor_source
  from readings r join public.machines m on (m.company_id,m.id)=(p_company,r.machine_id)
  cross join lateral (values (coalesce(r.throughput_kg,private.fs_energy_stage_kg(p_company,r.machine_id,r.stage,r.starts_at,r.ends_at)))) w(kg)
$$;
revoke all on function private.fs_asset_energy_rows(uuid,date,date,uuid) from public,anon,authenticated;

create function private.fs_asset_machine_summary(p_company uuid,p_machine uuid) returns jsonb
language sql stable set search_path = pg_catalog as $$
  with bounds as (
    select private.business_today()-29 first_day,private.business_today() last_day,
      ((private.business_today()-29)::timestamp at time zone 'Asia/Kolkata') starts,statement_timestamp() ends
  ), failures as (
    select b.* from public.breakdown_logs b cross join bounds w
    where (b.company_id,b.machine_ref_id)=(p_company,p_machine) and b.start_time>=w.starts and b.start_time<w.ends
  ), metrics as (
    select count(*) incidents,avg(extract(epoch from end_time-start_time)/3600) filter (where status='resolved' and end_time is not null) mttr
    from failures
  ), expense as (
    select sum(e.base_amount-e.discount_amount+e.freight_amount) cost from public.expense_ledger e cross join bounds w
    where (e.company_id,e.machine_id)=(p_company,p_machine) and e.deleted_at is null and e.approval_status in ('approved','paid')
      and (e.maintenance_record_id is not null or e.maintenance_breakdown_id is not null or e.source_module='maintenance')
      and coalesce(e.invoice_date,(e.created_at at time zone 'Asia/Kolkata')::date) between w.first_day and w.last_day
  )
  select jsonb_build_object('machine',m.machine_name,'incidents',f.incidents,'mttr_hours',round(f.mttr,2),
    'observed_running_hours',round((runtime.data ->> 'seconds_running')::numeric/3600,2),
    'mtbf_hours',round(nullif((runtime.data ->> 'seconds_running')::numeric,0)/3600/nullif(f.incidents,0),2),
    'cost_per_tonne',round(e.cost*1000/nullif(private.fs_energy_stage_kg(p_company,p_machine,'press',w.starts,w.ends),0),2),
    'breakdowns',coalesce((select jsonb_agg(x order by x.start_time desc) from (
      select b.id,b.start_time,b.end_time,b.issue_description,b.status,b.failure_category,
        (select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'number',j.job_number) order by j.job_number),'[]')
          from public.press_breakdown_jobs a join public.production_jobs j on (j.company_id,j.id)=(a.company_id,a.production_job_id)
          where (a.company_id,a.breakdown_id)=(b.company_id,b.id)) jobs
      from failures b order by b.start_time desc,b.id limit 10
    ) x),'[]'),
    'energy',coalesce((select jsonb_agg(x order by x.reading_day desc) from (
      select * from private.fs_asset_energy_rows(p_company,w.first_day,w.last_day,p_machine) r order by r.reading_day desc,r.id limit 10
    ) x),'[]'),
    'jobs',coalesce((select jsonb_agg(x order by x.updated_at desc) from (
      select j.id,j.job_number,j.status,j.actual_quantity_kg,j.updated_at from public.production_jobs j
      where (j.company_id,j.machine_id)=(p_company,p_machine) order by j.updated_at desc,j.id limit 10
    ) x),'[]'),
    'critical_spares',coalesce((select jsonb_agg(x order by x.current_stock <= x.reorder_level desc,x.part_name) from (
      select id,part_code,part_name,unit,current_stock,reorder_level from public.maintenance_spare_parts s
      where s.company_id=p_company and s.is_active and s.is_critical and (s.machine_type is null or s.machine_type=m.machine_type)
      order by s.current_stock <= s.reorder_level desc,s.part_name limit 10
    ) x),'[]'))
  from public.machines m cross join bounds w cross join metrics f cross join expense e
  cross join lateral (values (private.fs_press_period(p_company,p_machine,w.starts,w.ends))) runtime(data)
  where (m.company_id,m.id)=(p_company,p_machine)
$$;
revoke all on function private.fs_asset_machine_summary(uuid,uuid) from public,anon,authenticated;

create function private.fs_asset_postprocess(p_command text,p jsonb,p_company uuid,p_actor uuid,p_role text) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  j public.production_jobs;
  stage_name text;
  request uuid;
  input_kg numeric;
  good numeric;
  b public.treatment_batches;
  i public.treatment_inputs;
  hardness numeric;
  requirement text[];
  evidence_ref text;
begin
  select * into j from public.production_jobs where (company_id,id)=(p_company,private.ap_uuid(p,'job_id'));
  if not found then raise exception 'AP: Production job unavailable.'; end if;
  if p_command='stages' then
    perform private.ap_keys(p,array['job_id']);
    return jsonb_build_object('is_completed',j.status='completed','press_kg',j.actual_quantity_kg,
      'recipe_id',private.fs_press_ageing_recipe(p_company,j.id),
      'stages',coalesce((select jsonb_agg(s order by s.recorded_at) from (
        select x.stage,x.input_kg,x.good_kg,x.loss_kg,x.reference,x.recorded_at
          from public.press_stage_outputs x where (x.company_id,x.job_id)=(p_company,j.id)
      ) s),'[]'),
      'ageing',coalesce((select jsonb_agg(x order by x.created_at desc) from (
        select i1.id,b1.id batch_id,b1.batch_number,b1.status,b1.ended_at,b1.created_at,m.machine_name,r.name recipe_name,
          i1.quantity_kg,i1.accepted_kg,i1.rejected_kg,i1.retreat_kg,
          (select jsonb_build_object('observed_hw',h.observed_hw,'required_min_hw',h.required_min_hw,'passed',h.passed,'instrument_reference',h.instrument_reference)
            from public.press_ageing_hardness h where (h.company_id,h.input_id)=(p_company,i1.id) order by h.recorded_at desc,h.id desc limit 1) hardness
        from public.treatment_inputs i1 join public.treatment_batches b1 on (b1.company_id,b1.id)=(i1.company_id,i1.batch_id)
        join public.machines m on (m.company_id,m.id)=(b1.company_id,b1.machine_id)
        join public.treatment_recipes r on (r.company_id,r.id)=(b1.company_id,b1.recipe_id)
        where (i1.company_id,i1.production_job_id)=(p_company,j.id) and r.process='artificial_ageing'
        order by b1.created_at desc,b1.id limit 10
      ) x),'[]'));
  end if;
  request := private.ap_uuid(p,'id');
  evidence_ref := private.ap_text(p ->> 'reference','Evidence reference',3,120);
  if p_command='stage.save' then
    perform private.ap4_need(p_role,private.ap2_floor_roles());
    perform private.ap_keys(p,array['job_id','id','stage','good_kg','reference']);
    select * into j from public.production_jobs where (company_id,id)=(p_company,j.id) for update;
    stage_name := p ->> 'stage';
    if j.status <> 'completed' or stage_name is null or stage_name not in ('stretching','cutting') then
      raise exception 'AP: Finish the press job before confirming stretching or cutting.';
    end if;
    if stage_name='stretching' then input_kg := j.actual_quantity_kg;
    else select s.good_kg into input_kg from public.press_stage_outputs s where (s.company_id,s.job_id,s.stage)=(p_company,j.id,'stretching'); end if;
    if coalesce(input_kg,0)<=0 then raise exception 'AP: Record the previous stage with a positive weighed output first.'; end if;
    good := private.ap4_num(p,'good_kg','Good output',0,input_kg);
    insert into public.press_stage_outputs(id,company_id,job_id,stage,input_kg,good_kg,reference,recorded_by)
    values(request,p_company,j.id,stage_name,input_kg,good,evidence_ref,p_actor)
    on conflict (id) do nothing;
    if not exists(select 1 from public.press_stage_outputs s where
      (s.id,s.company_id,s.job_id,s.stage,s.good_kg,s.reference,s.recorded_by)=(request,p_company,j.id,stage_name,good,evidence_ref,p_actor))
      then raise exception 'AP: This request was used for different details.'; end if;
  elsif p_command='hardness.save' then
    perform private.ap4_need(p_role,array['owner','admin','factory_manager','quality']);
    perform private.ap_keys(p,array['job_id','id','input_id','hardness_webster','reference']);
    select * into i from public.treatment_inputs where (company_id,production_job_id,id)=(p_company,j.id,private.ap_uuid(p,'input_id'));
    if not found then raise exception 'AP: Choose an ageing load for this job.'; end if;
    select * into b from public.treatment_batches where (company_id,id)=(p_company,i.batch_id) for update;
    if exists(select 1 from public.press_ageing_hardness h where h.id=request) then
      if exists(select 1 from public.press_ageing_hardness h where
        (h.id,h.company_id,h.input_id,h.observed_hw,h.instrument_reference,h.recorded_by)=(request,p_company,i.id,(p ->> 'hardness_webster')::numeric,evidence_ref,p_actor))
        then return jsonb_build_object('id',request); end if;
      raise exception 'AP: This request was used for different details.';
    end if;
    if b.ended_at is null or b.status not in ('ended','interrupted') or not exists(select 1 from public.treatment_recipes r
      where (r.company_id,r.id,r.process)=(p_company,b.recipe_id,'artificial_ageing')) then
      raise exception 'AP: Record hardness after the ageing cycle ends and before treatment review.';
    end if;
    select regexp_match(replace(coalesce(pr.hardness_requirement,''),chr(8805),'>='),'^\s*(?:>=|min\.?|minimum)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:hw|webster)?\s*$','i')
      into requirement from public.aluminium_profiles pr where (pr.company_id,pr.id)=(p_company,j.profile_id);
    if requirement is null or requirement[1]::numeric not between 0 and 20 then
      raise exception 'AP: Approve a Webster minimum on the profile specification first.';
    end if;
    hardness := private.ap4_num(p,'hardness_webster','Webster hardness',0,20);
    insert into public.press_ageing_hardness(id,company_id,input_id,observed_hw,required_min_hw,instrument_reference,recorded_by)
    values(request,p_company,i.id,hardness,requirement[1]::numeric,evidence_ref,p_actor);
  else raise exception 'AP: Unknown post-press command.';
  end if;
  return jsonb_build_object('id',request);
end;
$$;
revoke all on function private.fs_asset_postprocess(text,jsonb,uuid,uuid,text) from public,anon,authenticated;

create function private.fs_asset_performance_command(p_command text,p jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  c record;
  m public.machines;
  plan public.pm_plans;
  work public.pm_work_orders;
  reading public.asset_meter_periods;
  saved public.asset_meter_periods;
  day date;
  checks text[];
  request uuid;
  amount numeric;
  window_hours numeric;
  asset_label text;
  note text;
  win tstzrange;
  managers constant text[] := array['owner','admin','factory_manager','production_manager'];
begin
  select * into c from private.ap_ctx(private.ap2_floor_roles() || array['accounts','quality']);
  if p_command in ('stages','stage.save','hardness.save') then
    perform private.ap4_need(c.role,private.ap2_floor_roles() || array['quality']);
    return private.fs_asset_postprocess(p_command,p,c.company_id,c.actor_id,c.role);
  elsif p_command='machine' then
    perform private.ap4_need(c.role,managers);
    perform private.ap_keys(p,array['machine_id']);
    return private.fs_asset_machine_summary(c.company_id,private.ap_uuid(p,'machine_id'));
  elsif p_command='heat' then
    perform private.ap4_need(c.role,private.ap2_floor_roles() || array['quality']);
    perform private.ap_keys(p,array['heat_id']);
    return (select jsonb_build_object('charged_kg',s.charged_kg,'recycled_kg',r.kg,'recycled_percent',round(r.kg*100/s.charged_kg,2))
      from public.foundry_charge_sheets s cross join lateral (
        select coalesce(sum(l.charge_kg) filter (where l.scrap_lot_id is not null or x.item_type='aluminum_chips'),0) kg
        from public.foundry_charge_lines l left join public.foundry_external_aluminium_sources x on (x.company_id,x.id)=(l.company_id,l.external_lot_id)
        where (l.company_id,l.sheet_id)=(s.company_id,s.id)
      ) r where (s.company_id,s.heat_id)=(c.company_id,private.ap_uuid(p,'heat_id')));
  elsif p_command='pm.save' then
    perform private.ap4_need(c.role,managers);
    perform private.ap_keys(p,array['id','machine_id','asset_kind','asset_label','task','basis','interval_value','window_hours','safety_critical','checklist']);
    if not exists(select 1 from public.machines where (company_id,id)=(c.company_id,private.ap_uuid(p,'machine_id')) and machine_type='extrusion_press' and is_active) then
      raise exception 'AP: Choose an active extrusion press for this plan.';
    end if;
    if jsonb_typeof(p -> 'checklist') is distinct from 'array' or jsonb_array_length(p -> 'checklist') not between 1 and 12
      or exists(select 1 from jsonb_array_elements(p -> 'checklist') x where jsonb_typeof(x)<>'string') then
      raise exception 'AP: Enter one to twelve checklist items.';
    end if;
    select array_agg(private.ap_text(x,'Checklist item',3,120) order by ord) into checks
      from jsonb_array_elements_text(p -> 'checklist') with ordinality t(x,ord);
    if cardinality(checks)<>(select count(distinct lower(x)) from unnest(checks) x) then raise exception 'AP: Checklist items must be different.'; end if;
    amount := private.ap4_num(p,'interval_value','Interval',0.01,1000000);
    if p ->> 'basis' in ('pushes','calendar_days') and amount<>trunc(amount) then raise exception 'AP: Enter a whole number of days or pushes.'; end if;
    request := private.ap_uuid(p,'id');
    note := private.ap_text(p ->> 'task','Task',3,120);
    window_hours := round(coalesce(private.ap4_num(p,'window_hours','Window',0.25,72,false),2),2);
    asset_label := private.ap_text(p ->> 'asset_label','Asset name',2,80,false);
    insert into public.pm_plans(id,company_id,machine_id,asset_kind,asset_label,task,basis,interval_value,window_hours,safety_critical,created_by,checklist)
    values(request,c.company_id,private.ap_uuid(p,'machine_id'),p ->> 'asset_kind',asset_label,note,p ->> 'basis',round(amount,2),window_hours,
      (p ->> 'safety_critical')::boolean,c.actor_id,checks) on conflict (id) do nothing returning * into plan;
    if not found then
      select * into plan from public.pm_plans x where x.id=request;
      if (plan.company_id,plan.machine_id,plan.asset_kind,plan.asset_label,plan.task,plan.basis,plan.interval_value,
          plan.window_hours,plan.safety_critical,plan.created_by,plan.checklist) is distinct from
         (c.company_id,private.ap_uuid(p,'machine_id'),p ->> 'asset_kind',asset_label,note,p ->> 'basis',round(amount,2),
          window_hours,(p ->> 'safety_critical')::boolean,c.actor_id,checks) then
        raise exception 'AP: This request was used for different details.';
      end if;
    end if;
    return jsonb_build_object('id',plan.id);
  elsif p_command='pm.complete' then
    perform private.ap4_need(c.role,private.ap2_floor_roles());
    perform private.ap_keys(p,array['plan_id','id','note','confirmed']);
    request := private.ap_uuid(p,'id');
    note := private.ap_text(p ->> 'note','Completion note',3,300);
    select * into plan from public.pm_plans where (company_id,id)=(c.company_id,private.ap_uuid(p,'plan_id')) and status='active' for update;
    if not found then raise exception 'AP: Active plan unavailable.'; end if;
    if p -> 'confirmed' is distinct from to_jsonb(plan.checklist) then raise exception 'AP: Confirm each checklist item in order.'; end if;
    select * into work from public.pm_work_orders w where w.completion_request_id=request;
    if found then
      if (work.company_id,work.plan_id,work.completed_by,work.done_note) is distinct from (c.company_id,plan.id,c.actor_id,note) then
        raise exception 'AP: This request was used for different details.';
      end if;
      return jsonb_build_object('id',work.id);
    end if;
    amount := (private.ap2_pm_counter(plan) ->> 'value')::numeric;
    select * into work from public.pm_work_orders w where (w.company_id,w.plan_id)=(c.company_id,plan.id) and w.status='scheduled' for update;
    if found then
      update public.pm_work_orders set status='done',done_at=statement_timestamp(),counter_at_done=amount,done_note=note,
        completed_by=c.actor_id,checklist_result=plan.checklist,completion_request_id=request where id=work.id;
      request := work.id;
    else
      insert into public.pm_work_orders(id,company_id,plan_id,status,counter_at_done,done_at,done_note,created_by,completed_by,checklist_result,completion_request_id)
      values(request,c.company_id,plan.id,'done',amount,statement_timestamp(),note,c.actor_id,c.actor_id,plan.checklist,request);
    end if;
    update public.proposals set status='stale' where company_id=c.company_id and proposal_type='maintenance.pm_due' and target_key=plan.id::text and status='open';
    return jsonb_build_object('id',request);
  end if;
  perform private.ap4_need(c.role,private.ap2_floor_roles() || array['accounts']);
  day := private.ap10_day(p,'day','Meter day');
  if day>private.business_today() then raise exception 'AP: Choose today or an earlier meter day.'; end if;
  if p_command='energy' then
    perform private.ap_keys(p,array['day']);
    return jsonb_build_object('machines',(select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.machine_name,'kind',a.machine_type,
      'shifts',(select coalesce(jsonb_agg(s.shift_name order by s.starts_local),'[]')
        from private.fs_asset_meter_shifts(a.company_id,a.id,day) s)) order by a.machine_name),'[]')
      from public.machines a where a.company_id=c.company_id and a.is_active),
      'rows',(select coalesce(jsonb_agg(x order by x.stage,x.machine,x.shift_name,x.energy_type),'[]') from private.fs_asset_energy_rows(c.company_id,day,day) x));
  elsif p_command='energy.save' then
    perform private.ap4_need(c.role,private.ap2_floor_roles());
    perform private.ap_keys(p,array['id','machine_id','day','shift_name','stage','energy_type','opening','closing','throughput_kg','throughput_reference','factor','factor_source','gas_ncv_mj_sm3']);
    select * into m from public.machines where (company_id,id)=(c.company_id,private.ap_uuid(p,'machine_id')) and is_active for update;
    if not found then raise exception 'AP: Choose an active metered machine.'; end if;
    reading.id := private.ap_uuid(p,'id');
    reading.stage := p ->> 'stage';
    reading.energy_type := p ->> 'energy_type';
    if (reading.stage='press') is distinct from (m.machine_type='extrusion_press') or
      (reading.stage='ageing' and m.machine_type<>'aging_oven') or
      (m.machine_type='aging_oven' and reading.stage not in ('ageing','homogenising')) then
      raise exception 'AP: Meter stage must match the selected machine type.';
    end if;
    if (reading.stage,reading.energy_type)=('press','electricity') then raise exception 'AP: Use the existing press electricity meter form.'; end if;
    reading.shift_name := private.ap_text(p ->> 'shift_name','Shift',1,40,false);
    if reading.shift_name is null then
      win := tstzrange(day::timestamp at time zone 'Asia/Kolkata',(day+1)::timestamp at time zone 'Asia/Kolkata','[)');
    else
      select tstzrange((day+s.starts_local) at time zone 'Asia/Kolkata',
        (day+case when s.ends_local<s.starts_local then 1 else 0 end+s.ends_local) at time zone 'Asia/Kolkata','[)') into win
      from private.fs_asset_meter_shifts(c.company_id,m.id,day) s where s.shift_name=reading.shift_name;
      if win is null then
        raise exception 'AP: Choose a named shift configured for this machine and day.';
      end if;
    end if;
    reading.opening := private.ap4_num(p,'opening','Opening reading',0,999999999);
    reading.closing := private.ap4_num(p,'closing','Closing reading',reading.opening,999999999);
    reading.throughput_kg := private.ap4_num(p,'throughput_kg','Weighed stage throughput',0,100000000,false);
    reading.throughput_reference := private.ap_text(p ->> 'throughput_reference','Throughput evidence',3,160,false);
    if reading.throughput_kg is not null and reading.stage in ('press','homogenising','ageing') then
      raise exception 'AP: This stage uses the measured production or treatment records for throughput.';
    end if;
    if reading.energy_type='natural_gas' then
      amount := private.ap4_num(p,'gas_ncv_mj_sm3','Net calorific value',0.01,100,false);
      if amount is not null then
        reading.kg_co2_per_unit := amount * 0.0561;
        reading.factor_source := 'IPCC 2006 Vol 2 Ch 2 Table 2.3, 56.1 kg CO2/GJ; supplier NCV ' || amount || ' MJ/Sm3';
      end if;
    else
      reading.kg_co2_per_unit := private.ap4_num(p,'factor','Electricity kg CO2/kWh',0.000001,10,false);
      reading.factor_source := private.ap_text(p ->> 'factor_source','Published factor reference',5,200,false);
    end if;
    select * into saved from public.asset_meter_periods where id=reading.id;
    if found then
      if (saved.company_id,saved.machine_id,saved.reading_day,saved.shift_name,saved.energy_type,saved.stage,saved.opening,saved.closing,
          saved.throughput_kg,saved.throughput_reference,saved.kg_co2_per_unit,saved.factor_source,saved.recorded_by) is distinct from
         (c.company_id,m.id,day,reading.shift_name,reading.energy_type,reading.stage,reading.opening,reading.closing,
          reading.throughput_kg,reading.throughput_reference,reading.kg_co2_per_unit,reading.factor_source,c.actor_id) then
        raise exception 'AP: This request was used for different details.';
      end if;
      return jsonb_build_object('id',reading.id);
    end if;
    if exists(select 1 from public.asset_meter_periods r where (r.company_id,r.machine_id,r.energy_type)=(c.company_id,m.id,reading.energy_type)
      and tstzrange(r.starts_at,r.ends_at,'[)') && win) then raise exception 'AP: This meter already has a reading covering part of that period.'; end if;
    insert into public.asset_meter_periods(id,company_id,machine_id,reading_day,shift_name,stage,energy_type,starts_at,ends_at,opening,closing,
      throughput_kg,throughput_reference,kg_co2_per_unit,factor_source,recorded_by)
    values(reading.id,c.company_id,m.id,day,reading.shift_name,reading.stage,reading.energy_type,lower(win),upper(win),reading.opening,reading.closing,
      reading.throughput_kg,reading.throughput_reference,reading.kg_co2_per_unit,reading.factor_source,c.actor_id);
    return jsonb_build_object('id',reading.id);
  end if;
  raise exception 'AP: Unknown asset performance command.';
end;
$$;
revoke all on function private.fs_asset_performance_command(text,jsonb) from public,anon,authenticated;
grant execute on function private.fs_asset_performance_command(text,jsonb) to authenticated;

create function public.fs_asset_performance(p_command text,p_payload jsonb) returns jsonb
language sql security invoker set search_path = pg_catalog as $$
  select private.fs_asset_performance_command(p_command,p_payload)
$$;
revoke all on function public.fs_asset_performance(text,jsonb) from public,anon,authenticated;
grant execute on function public.fs_asset_performance(text,jsonb) to authenticated;

-- Use the same summary for the preview and for the signed snapshot.
alter function private.shift_handover_summary(uuid,timestamptz,timestamptz) rename to fs_handover_summary_base;
create function private.shift_handover_summary(p_company uuid,p_start timestamptz,p_end timestamptz) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select private.fs_handover_summary_base(p_company,p_start,p_end) ||
    jsonb_build_object('press',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'machine',x.machine_name) || x.report order by x.machine_name,x.id)
      from (select m.id,m.machine_name,private.fs_press_period(p_company,m.id,p_start,p_end) report
        from public.machines m where m.company_id=p_company and m.machine_type='extrusion_press' and m.is_active
        order by m.machine_name,m.id limit 100) x),'[]'))
$$;
revoke all on function private.shift_handover_summary(uuid,timestamptz,timestamptz) from public,anon,authenticated;

create function private.fs_press_handover_supervisor() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if (tg_op='INSERT' or old.status is distinct from new.status)
    and exists(select 1 from jsonb_array_elements(coalesce(new.summary->'press','[]')) p
      where (p->>'running_minutes')::numeric>0 or (p->>'pushes')::integer>0 or (p->'reasons') - 'unclassified' <> '{}')
    and private.get_current_user_role() not in ('owner','admin','factory_manager','production_manager') then
    raise exception 'AP: A supervisor must sign the press shift handover.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_press_handover_supervisor() from public,anon,authenticated;
create trigger fs_press_handover_supervisor before insert or update of status on public.shift_handovers
  for each row execute function private.fs_press_handover_supervisor();

commit;
