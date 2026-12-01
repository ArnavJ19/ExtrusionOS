begin;
set local lock_timeout = '5s';

create table public.press_run_segments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  production_job_id uuid not null,
  machine_id uuid not null,
  recipe_revision_id uuid references public.press_recipe_revisions(id),
  standard_kg_per_hour numeric check (standard_kg_per_hour > 0),
  starts_at timestamptz not null,
  ends_at timestamptz check (ends_at is null or ends_at >= starts_at),
  foreign key (company_id, production_job_id) references public.production_jobs(company_id, id),
  foreign key (company_id, machine_id) references public.machines(company_id, id)
);
create unique index press_run_one_open on public.press_run_segments(production_job_id) where ends_at is null;
create index press_run_machine_time on public.press_run_segments(company_id, machine_id, starts_at);

create table public.press_stops (
  id uuid primary key,
  company_id uuid not null references public.companies(id),
  machine_id uuid not null,
  production_job_id uuid,
  reason text not null check (reason in ('die_change','die_trial','no_billet','no_order','power','waiting_stretcher','waiting_qc','no_operator','other')),
  note text,
  starts_at timestamptz not null,
  ends_at timestamptz check (ends_at is null or ends_at >= starts_at),
  opened_by uuid not null references public.app_users(id),
  closed_by uuid references public.app_users(id),
  foreign key (company_id, production_job_id) references public.production_jobs(company_id, id),
  foreign key (company_id, machine_id) references public.machines(company_id, id)
);
create unique index press_stop_one_open on public.press_stops(company_id, machine_id) where ends_at is null;
create index press_stop_machine_time on public.press_stops(company_id, machine_id, starts_at);

create table public.press_push_measurements (
  push_id uuid primary key references public.production_push_events(id),
  company_id uuid not null references public.companies(id),
  billet_length_mm numeric(9, 2) check (billet_length_mm > 0 and billet_length_mm <= 10000),
  breakthrough_bar numeric(9, 2) check (breakthrough_bar > 0 and breakthrough_bar <= 10000),
  ram_speed_mm_s numeric(9, 3) check (ram_speed_mm_s > 0 and ram_speed_mm_s <= 10000),
  runout_length_m numeric(12, 3) check (runout_length_m > 0),
  butt_kg numeric(12, 3) check (butt_kg >= 0),
  gross_kg numeric(12, 3) check (gross_kg > 0),
  good_kg numeric(12, 3) check (good_kg >= 0 and good_kg <= gross_kg),
  check ((gross_kg is null) = (good_kg is null)),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  supplemented_by uuid references public.app_users(id),
  supplemented_at timestamptz,
  check ((supplemented_by is null) = (supplemented_at is null))
);
create index press_push_measurements_company on public.press_push_measurements(company_id, push_id);

alter table public.breakdown_logs add column failure_category text not null default 'unspecified'
  check (failure_category in ('mechanical','electrical','hydraulic','unspecified'));

create table public.press_breakdown_jobs (
  company_id uuid not null references public.companies(id),
  breakdown_id uuid not null references public.breakdown_logs(id),
  production_job_id uuid not null,
  hold_id uuid not null unique references public.production_job_holds(id),
  primary key (company_id, breakdown_id, production_job_id),
  foreign key (company_id, production_job_id) references public.production_jobs(company_id, id)
);
create index press_breakdown_jobs_by_job on public.press_breakdown_jobs(company_id, production_job_id);

alter table public.press_run_segments enable row level security;
alter table public.press_stops enable row level security;
alter table public.press_push_measurements enable row level security;
alter table public.press_breakdown_jobs enable row level security;
revoke all on public.press_run_segments, public.press_stops, public.press_push_measurements, public.press_breakdown_jobs
  from public, anon, authenticated;

create function private.fs_press_track_job() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  observed_at timestamptz := clock_timestamp();
begin
  if old.status = 'in_progress' and new.status <> 'in_progress' then
    update public.press_run_segments set ends_at = greatest(starts_at, observed_at)
      where company_id = new.company_id and production_job_id = new.id and ends_at is null;
  elsif old.status <> 'in_progress' and new.status = 'in_progress' then
    insert into public.press_run_segments(company_id,production_job_id,machine_id,recipe_revision_id,standard_kg_per_hour,starts_at)
    select new.company_id,new.id,new.machine_id,r.id,r.standard_kg_per_hour,observed_at
    from (values (new.id)) j(id)
    left join public.press_recipe_runs e on e.company_id = new.company_id and e.job_id = j.id
    left join public.press_recipe_revisions r on r.id = e.revision_id and r.company_id = new.company_id
      and r.profile_id = new.profile_id and r.machine_id = new.machine_id;
  end if;
  return null;
end;
$$;
revoke all on function private.fs_press_track_job() from public, anon, authenticated;
create trigger fs_press_track_job after update of status on public.production_jobs
  for each row when (old.status is distinct from new.status) execute function private.fs_press_track_job();
comment on trigger fs_press_track_job on public.production_jobs is 'Record observed run intervals with the profile and press recipe rate captured at start.';

insert into public.press_run_segments(company_id,production_job_id,machine_id,recipe_revision_id,standard_kg_per_hour,starts_at)
select j.company_id,j.id,j.machine_id,r.id,r.standard_kg_per_hour,statement_timestamp()
from public.production_jobs j
left join public.press_recipe_runs e on (e.company_id,e.job_id) = (j.company_id,j.id)
left join public.press_recipe_revisions r on (r.company_id,r.id) = (e.company_id,e.revision_id)
where j.status = 'in_progress' and j.machine_id is not null;

create function private.fs_press_capture_breakdown_jobs() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  j record;
  h uuid;
begin
  if new.machine_ref_id is null or new.status not in ('open','in_progress','recurring')
     or new.start_time > clock_timestamp() or (new.end_time is not null and new.end_time <= clock_timestamp())
     or (tg_op = 'UPDATE' and old.status in ('open','in_progress','recurring') and old.machine_ref_id = new.machine_ref_id) then
    return null;
  end if;
  -- The existing breakdown guard locks the machine first. A concurrent job change must retry rather than invert that lock order.
  for j in select id from public.production_jobs where company_id = new.company_id and machine_id = new.machine_ref_id
    and status = 'in_progress' order by id for update nowait
  loop
    h := (public.production_hold_command('holds.place',jsonb_build_object(
      'job_id',j.id, 'request_id',gen_random_uuid(), 'expected_status','in_progress',
      'reason','machine_breakdown','note',left(new.issue_description,1000),'responsible_user_id',actor,
      'material_condition','Inspect work in progress and issued billets before resuming',
      'resume_condition','Resolve the breakdown and record the machine return to service')) ->> 'id')::uuid;
    insert into public.press_breakdown_jobs(company_id,breakdown_id,production_job_id,hold_id) values(new.company_id,new.id,j.id,h);
  end loop;
  return null;
exception when lock_not_available then
  raise exception 'AP: The running job changed at this press. Refresh and retry the breakdown.' using errcode = '55P03';
end;
$$;
revoke all on function private.fs_press_capture_breakdown_jobs() from public, anon, authenticated;
create trigger fs_press_capture_breakdown_jobs after insert or update of status, machine_ref_id on public.breakdown_logs
  for each row execute function private.fs_press_capture_breakdown_jobs();

create function private.fs_press_lock_breakdown_identity() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if (new.company_id,new.machine_ref_id) is distinct from (old.company_id,old.machine_ref_id)
    and exists(select 1 from public.press_breakdown_jobs where company_id = old.company_id and breakdown_id = old.id) then
    raise exception 'AP: The breakdown machine is linked to a production hold.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_press_lock_breakdown_identity() from public, anon, authenticated;
create trigger fs_press_lock_breakdown_identity before update on public.breakdown_logs
  for each row execute function private.fs_press_lock_breakdown_identity();

create function private.fs_press_push_check() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.kind = 'push' and new.source = 'tap' then
    perform 1 from public.machines where (company_id,id) = (new.company_id,new.machine_id)
      and status in ('active','operational','idle') and is_active for update nowait;
    if not found or exists (
      select 1 from public.press_stops s where (s.company_id,s.machine_id) = (new.company_id,new.machine_id)
        and (s.ends_at is null or new.event_at >= s.starts_at and new.event_at < s.ends_at)
    ) or exists (
      select 1 from public.breakdown_logs b where (b.company_id,b.machine_ref_id) = (new.company_id,new.machine_id)
        and new.event_at >= b.start_time
        and new.event_at < private.shift_breakdown_end(b.status,b.start_time,b.end_time,b.resolved_at,'infinity')
    ) then
      raise exception 'AP: Resume the press before recording a billet push.';
    end if;
  end if;
  return new;
exception when lock_not_available then
  raise exception 'AP: The press state changed. Refresh and retry the push.' using errcode = '55P03';
end;
$$;
revoke all on function private.fs_press_push_check() from public, anon, authenticated;
create trigger fs_press_push_check before insert on public.production_push_events
  for each row execute function private.fs_press_push_check();

-- An already authenticated station may still display its held queue during a breakdown.
alter function public.workstation_command(text,jsonb) set schema private;
revoke all on function private.workstation_command(text,jsonb) from public,anon,authenticated;
create function public.workstation_command(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  c record;
  s public.workstation_sessions;
begin
  if p_command = 'station.queue' then
    perform private.ap_keys(p_payload,array['id']);
    select * into c from private.ap_ctx(private.ap2_floor_roles());
    select * into s from public.workstation_sessions where (id,company_id,operator_id)=(private.ap_uuid(p_payload,'id'),c.company_id,c.actor_id)
      and ended_at is null and expires_at>clock_timestamp() for update;
    if found and exists(select 1 from public.machines m where (m.company_id,m.id)=(s.company_id,s.machine_id)
      and m.is_active and m.status in ('breakdown','maintenance')) then
      return jsonb_build_object('kind','queue','expires_at',s.expires_at,'items',coalesce((select jsonb_agg(to_jsonb(j)) from (
        select id,job_number,status,order_id,profile_id,planned_quantity_kg from public.production_jobs
        where (company_id,machine_id)=(s.company_id,s.machine_id) and status='on_hold'
        order by planned_date nulls last,id limit 10
      ) j),'[]'));
    end if;
  end if;
  return private.workstation_command(p_command,p_payload);
end;
$$;
revoke all on function public.workstation_command(text,jsonb) from public,anon,authenticated;
grant execute on function public.workstation_command(text,jsonb) to authenticated;

-- Cut the window at every recorded boundary so overlapping evidence can only account for time once.
create function private.fs_press_period(p_company uuid, p_machine uuid, p_from timestamptz, p_until timestamptz) returns jsonb
language sql stable set search_path = pg_catalog as $$
  with bounds as (
    select p_from lo, greatest(p_from,least(p_until,statement_timestamp())) hi
  ), intervals as materialized (
    select greatest(r.starts_at,w.lo) lo, least(coalesce(r.ends_at,w.hi),w.hi) hi,
      'running' reason, 4 priority, r.standard_kg_per_hour rate
    from public.press_run_segments r cross join bounds w
    where (r.company_id,r.machine_id) = (p_company,p_machine) and r.starts_at < w.hi and coalesce(r.ends_at,w.hi) > w.lo
    union all
    select greatest(s.starts_at,w.lo),least(coalesce(s.ends_at,w.hi),w.hi),s.reason,3,null
    from public.press_stops s cross join bounds w
    where (s.company_id,s.machine_id) = (p_company,p_machine) and s.starts_at < w.hi and coalesce(s.ends_at,w.hi) > w.lo
    union all
    select greatest(b.start_time,w.lo),least(e.ends,w.hi),'breakdown_' || b.failure_category,2,null
    from public.breakdown_logs b cross join bounds w
    cross join lateral (values (private.shift_breakdown_end(b.status,b.start_time,b.end_time,b.resolved_at,w.hi))) e(ends)
    where (b.company_id,b.machine_ref_id) = (p_company,p_machine) and b.start_time < w.hi and e.ends > w.lo
    union all
    select greatest(b.starts_at,w.lo),least(b.ends_at,w.hi),'planned_maintenance',1,null
    from public.factory_maintenance_blocks b cross join bounds w
    where (b.company_id,b.machine_id) = (p_company,p_machine) and b.status = 'planned' and b.starts_at < w.hi and b.ends_at > w.lo
  ), points as (
    select lo t from bounds union select hi from bounds union select lo from intervals where hi > lo union select hi from intervals where hi > lo
  ), bands as (
    select t lo,lead(t) over (order by t) hi from points
  ), classified as materialized (
    select b.lo,b.hi,extract(epoch from b.hi-b.lo) seconds,coalesce(hit.reason,'unclassified') reason,
      case when hit.reason = 'running' and (select count(distinct i.rate) = 1 and bool_and(i.rate is not null)
        from intervals i where i.priority = 4 and i.lo <= b.lo and i.hi >= b.hi) then hit.rate end rate
    from bands b left join lateral (
      select i.reason,i.rate from intervals i where i.lo <= b.lo and i.hi >= b.hi order by i.priority,i.reason limit 1
    ) hit on true where b.hi > b.lo
  ), time_summary as (
    select coalesce(sum(seconds) filter (where reason <> 'planned_maintenance'),0) planned,
      coalesce(sum(seconds) filter (where reason = 'running'),0) running,
      coalesce(sum(seconds) filter (where reason = 'unclassified'),0) unknown,
      coalesce(sum(seconds) filter (where reason = 'running' and rate is null),0) no_standard,
      sum(rate*seconds/3600) standard_kg from classified
  ), weight_summary as (
    select count(*) pushes,count(x.gross_kg) weighed,sum(x.gross_kg) gross,sum(x.good_kg) good,
      count(*) filter (where c.reason is distinct from 'running') conflicting
    from private.ap2_pushes p cross join bounds w
    left join public.press_push_measurements x on (x.company_id,x.push_id)=(p.company_id,p.id)
    left join classified c on p.event_at >= c.lo and p.event_at < c.hi
    where (p.company_id,p.machine_id) = (p_company,p_machine) and p.event_at >= w.lo and p.event_at < w.hi
  ), measures as (
    select t.*,w.*,
      case when t.unknown = 0 then t.running/nullif(t.planned,0) end availability,
      case when t.unknown = 0 and t.no_standard = 0 and w.pushes = w.weighed and w.conflicting = 0
        then coalesce(w.gross,0)/nullif(t.standard_kg,0) end performance,
      case when w.pushes = w.weighed and w.conflicting = 0 then w.good/nullif(w.gross,0) end quality
    from time_summary t cross join weight_summary w
  )
  select jsonb_build_object('planned_minutes',round(planned/60,1),'running_minutes',round(running/60,1),'unclassified_minutes',round(unknown/60,1),
    'seconds_running',running,'missing_standard_minutes',round(no_standard/60,1),'ideal_kg',round(standard_kg,3),
    'gross_kg',gross,'good_kg',good,'pushes',pushes,'weighed_pushes',weighed,'conflicting_pushes',conflicting,
    'availability',round(100*availability,2),'performance',round(100*performance,2),'quality',round(100*quality,2),
    'oee',round(100*availability*performance*quality,2),
    'reasons',(select coalesce(jsonb_object_agg(reason,minutes),'{}') from (
      select reason,round(sum(seconds)/60,1) minutes from classified group by reason
    ) per_reason))
  from measures
$$;
revoke all on function private.fs_press_period(uuid,uuid,timestamptz,timestamptz) from public, anon, authenticated;

create function private.fs_press_shifts(p_company uuid, p_day date, p_machine uuid default null)
returns table(machine_id uuid,machine text,shift_name text,starts_at timestamptz,ends_at timestamptz)
language sql stable set search_path = pg_catalog as $$
  select s.machine_id,m.machine_name,s.shift_name,
    (p_day+s.starts_local) at time zone 'Asia/Kolkata',
    (p_day + case when s.ends_local < s.starts_local then 1 else 0 end + s.ends_local) at time zone 'Asia/Kolkata'
  from public.factory_shift_capacities s join public.machines m on (m.company_id,m.id)=(s.company_id,s.machine_id)
  where s.company_id = p_company and s.weekday = extract(isodow from p_day)
    and m.machine_type = 'extrusion_press' and (p_machine is null or m.id = p_machine)
$$;
revoke all on function private.fs_press_shifts(uuid,date,uuid) from public, anon, authenticated;

create function private.fs_press_station_evidence(p_company uuid,p_machine uuid,p_job uuid) returns jsonb
language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'stop', (select jsonb_build_object('id',s.id,'reason',s.reason,'starts_at',s.starts_at) from public.press_stops s
      where (s.company_id,s.machine_id) = (p_company,p_machine) and s.ends_at is null),
    'breakdown', (select jsonb_build_object('id',b.id,'issue',b.issue_description,'category',b.failure_category,'job_id',bj.production_job_id)
      from public.breakdown_logs b left join public.press_breakdown_jobs bj on (bj.company_id,bj.breakdown_id)=(b.company_id,b.id)
      where (b.company_id,b.machine_ref_id) = (p_company,p_machine) and b.status in ('open','in_progress','recurring')
      order by b.start_time desc,b.id,bj.production_job_id limit 1),
    'service_lock', (select m.status not in ('active','operational','idle') or not m.is_active
      from public.machines m where (m.company_id,m.id)=(p_company,p_machine)),
    'billet_length_mm', coalesce(
      (select b.billet_length_mm from public.foundry_billets b where b.company_id = p_company and b.production_job_id = p_job
        and b.status in ('allocated','issued','consumed') and not exists(select 1 from private.ap2_pushes p where p.billet_id = b.id)
        order by b.billet_number,b.billet_code,b.id limit 1),
      (select (r.settings ->> 'billet_length_mm')::numeric from public.press_recipe_runs e
        join public.press_recipe_revisions r on (r.company_id,r.id)=(e.company_id,e.revision_id)
        where (e.company_id,e.job_id)=(p_company,p_job))),
    'measured_good_kg', (select sum(x.good_kg) from private.ap2_pushes p join public.press_push_measurements x
      on (x.company_id,x.push_id) = (p.company_id,p.id) where (p.company_id,p.production_job_id)=(p_company,p_job)),
    'recent', (select coalesce(jsonb_agg(to_jsonb(p) order by p.seq desc),'[]') from (
      select e.id,e.seq,e.event_at,b.billet_code,coalesce(x.billet_length_mm,b.billet_length_mm) billet_length_mm,
        x.breakthrough_bar,x.ram_speed_mm_s,x.runout_length_m,x.butt_kg,x.gross_kg,x.good_kg,x.push_id is not null measured
      from private.ap2_pushes e left join public.foundry_billets b on (b.company_id,b.id)=(e.company_id,e.billet_id)
      left join public.press_push_measurements x on (x.company_id,x.push_id)=(e.company_id,e.id)
      where (e.company_id,e.production_job_id)=(p_company,p_job) order by e.seq desc limit 10
    ) p))
$$;
revoke all on function private.fs_press_station_evidence(uuid,uuid,uuid) from public, anon, authenticated;

create function private.fs_press_execute(p_command text,p jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  c record;
  s public.workstation_sessions;
  m public.machines;
  e public.production_push_events;
  x public.press_push_measurements;
  saved public.press_push_measurements;
  stopped public.press_stops;
  breakdown public.breakdown_logs;
  j uuid;
  request uuid;
  reason text;
  note text;
  day date;
begin
  select * into c from private.ap_ctx(private.ap2_floor_roles());
  if p_command = 'shifts' then
    perform private.ap_keys(p,array['day','machine_id']);
    day := private.ap10_day(p,'day','Shift day');
    if day > private.business_today() then raise exception 'AP: Choose today or an earlier day.'; end if;
    return jsonb_build_object('shifts',coalesce((select jsonb_agg(to_jsonb(w) ||
      private.fs_press_period(c.company_id,w.machine_id,w.starts_at,w.ends_at) order by w.machine,w.starts_at)
      from private.fs_press_shifts(c.company_id,day,private.ap_uuid(p,'machine_id',false)) w),'[]'));
  end if;
  if p_command = 'evidence' then
    perform private.ap_keys(p,array['job_id']);
    j := private.ap_uuid(p,'job_id');
    select m1.* into m from public.production_jobs j1 join public.machines m1
      on (m1.company_id,m1.id)=(j1.company_id,j1.machine_id) where (j1.company_id,j1.id)=(c.company_id,j);
    if not found then raise exception 'AP: Job unavailable on a press.'; end if;
    return private.fs_press_station_evidence(c.company_id,m.id,j);
  end if;
  s := private.ap2_session(c.company_id,c.actor_id,private.ap_uuid(p,'session_id'));
  if p_command = 'station' then
    perform private.ap_keys(p,array['session_id','job_id']);
    j := private.ap2_running_job(c.company_id,s.machine_id,private.ap_uuid(p,'job_id',false));
    return private.fs_press_station_evidence(c.company_id,s.machine_id,j);
  elsif p_command = 'measure' then
    perform private.ap_keys(p,array['session_id','push_id','billet_length_mm','breakthrough_bar','ram_speed_mm_s','runout_length_m','butt_kg','gross_kg','good_kg']);
    select * into e from public.production_push_events
      where id = private.ap_uuid(p,'push_id') and (company_id,machine_id) = (c.company_id,s.machine_id) and kind = 'push' for update;
    if not found or exists(select 1 from public.production_push_events v where v.voids_event_id = e.id) then
      raise exception 'AP: Choose a recorded, active billet push at this press.';
    end if;
    x.billet_length_mm := private.ap4_num(p,'billet_length_mm','Billet length',0.01,10000,false);
    x.breakthrough_bar := private.ap4_num(p,'breakthrough_bar','Breakthrough pressure',0.01,10000,false);
    x.ram_speed_mm_s := private.ap4_num(p,'ram_speed_mm_s','Ram speed',0.001,10000,false);
    x.runout_length_m := private.ap4_num(p,'runout_length_m','Runout length',0.001,100000,false);
    x.butt_kg := private.ap4_num(p,'butt_kg','Butt weight',0,100000,false);
    x.gross_kg := private.ap4_num(p,'gross_kg','Total output',0.001,100000,false);
    x.good_kg := private.ap4_num(p,'good_kg','Good output',0,100000,false);
    if num_nonnulls(x.billet_length_mm,x.breakthrough_bar,x.ram_speed_mm_s,x.runout_length_m,x.butt_kg,x.gross_kg,x.good_kg) = 0
      or (x.gross_kg is null) <> (x.good_kg is null) or x.good_kg > x.gross_kg then
      raise exception 'AP: Enter a measurement. Record good and total output together, with good output at or below total.';
    end if;
    select * into saved from public.press_push_measurements where push_id = e.id;
    if found then
      if saved.billet_length_mm <> x.billet_length_mm or saved.breakthrough_bar <> x.breakthrough_bar
        or saved.ram_speed_mm_s <> x.ram_speed_mm_s or saved.runout_length_m <> x.runout_length_m
        or saved.butt_kg <> x.butt_kg or saved.gross_kg <> x.gross_kg or saved.good_kg <> x.good_kg then
        raise exception 'AP: Recorded measurements can only be corrected by voiding a mistaken push.';
      end if;
      x.billet_length_mm := coalesce(saved.billet_length_mm,x.billet_length_mm);
      x.breakthrough_bar := coalesce(saved.breakthrough_bar,x.breakthrough_bar);
      x.ram_speed_mm_s := coalesce(saved.ram_speed_mm_s,x.ram_speed_mm_s);
      x.runout_length_m := coalesce(saved.runout_length_m,x.runout_length_m);
      x.butt_kg := coalesce(saved.butt_kg,x.butt_kg);
      x.gross_kg := coalesce(saved.gross_kg,x.gross_kg);
      x.good_kg := coalesce(saved.good_kg,x.good_kg);
    end if;
    if e.billet_kg_basis = 'linked_billet' and coalesce(x.butt_kg,0) + coalesce(x.gross_kg,0) > e.billet_kg then
      raise exception 'AP: Total output and butt weight exceed the weighed billet.';
    end if;
    if saved.push_id is not null then
      update public.press_push_measurements w set billet_length_mm=x.billet_length_mm,breakthrough_bar=x.breakthrough_bar,
        ram_speed_mm_s=x.ram_speed_mm_s,runout_length_m=x.runout_length_m,butt_kg=x.butt_kg,gross_kg=x.gross_kg,good_kg=x.good_kg,
        supplemented_by=c.actor_id,supplemented_at=clock_timestamp()
      where w.push_id=e.id and (w.billet_length_mm,w.breakthrough_bar,w.ram_speed_mm_s,w.runout_length_m,w.butt_kg,w.gross_kg,w.good_kg)
        is distinct from (x.billet_length_mm,x.breakthrough_bar,x.ram_speed_mm_s,x.runout_length_m,x.butt_kg,x.gross_kg,x.good_kg);
    else
      insert into public.press_push_measurements(push_id,company_id,billet_length_mm,breakthrough_bar,ram_speed_mm_s,runout_length_m,butt_kg,gross_kg,good_kg,recorded_by)
      values(e.id,c.company_id,x.billet_length_mm,x.breakthrough_bar,x.ram_speed_mm_s,x.runout_length_m,x.butt_kg,x.gross_kg,x.good_kg,c.actor_id);
    end if;
    return jsonb_build_object('id',e.id);
  elsif p_command in ('stop','resume') then
    select * into m from public.machines where (company_id,id)=(c.company_id,s.machine_id) and machine_type = 'extrusion_press' for update;
    if not found then raise exception 'AP: Press unavailable.'; end if;
    if p_command = 'resume' then
      perform private.ap_keys(p,array['session_id','stop_id']);
      request := private.ap_uuid(p,'stop_id');
      if not (m.is_active and m.status in ('active','operational','idle')) then raise exception 'AP: Maintenance must return this press to service first.'; end if;
      update public.press_stops set ends_at = clock_timestamp(),closed_by = c.actor_id
        where (company_id,machine_id,id)=(c.company_id,m.id,request) and ends_at is null;
      if not found and not exists(select 1 from public.press_stops where (company_id,machine_id,id)=(c.company_id,m.id,request)) then
        raise exception 'AP: Stoppage unavailable at this press.';
      end if;
      return jsonb_build_object('id',request);
    end if;
    perform private.ap_keys(p,array['session_id','id','reason','note','job_id']);
    request := private.ap_uuid(p,'id');
    reason := p ->> 'reason';
    note := private.ap_text(p ->> 'note','Details',3,300,false);
    j := private.ap_uuid(p,'job_id',false);
    if reason in ('mechanical','electrical','hydraulic') then
      select * into breakdown from public.breakdown_logs where id = request;
      if found then
        if (breakdown.company_id,breakdown.machine_ref_id,breakdown.failure_category,breakdown.issue_description,breakdown.reported_by)
          is distinct from (c.company_id,m.id,reason,note,c.actor_id::text) then raise exception 'AP: This request was used for different details.'; end if;
        return jsonb_build_object('id',request);
      end if;
      if note is null then raise exception 'AP: Describe the equipment fault for maintenance.'; end if;
      if m.status = 'inactive' or not m.is_active then raise exception 'AP: Press unavailable.'; end if;
      insert into public.breakdown_logs(id,company_id,machine_ref_id,machine_id,machine_type,issue_description,breakdown_date,start_time,reported_by,status,failure_category)
      values(request,c.company_id,m.id,coalesce(m.machine_code,m.machine_name),'extrusion_press',note,private.business_today(),clock_timestamp(),c.actor_id::text,'open',reason);
    else
      select * into stopped from public.press_stops where id = request;
      if found then
        if (stopped.company_id,stopped.machine_id,stopped.reason,stopped.note,stopped.opened_by,stopped.production_job_id)
          is distinct from (c.company_id,m.id,reason,note,c.actor_id,j) then raise exception 'AP: This request was used for different details.'; end if;
        return jsonb_build_object('id',request);
      end if;
      if reason = 'other' and note is null then raise exception 'AP: Describe the stoppage.'; end if;
      if not (m.is_active and m.status in ('active','operational','idle')) then raise exception 'AP: The press has a maintenance lock.'; end if;
      if j is not null and private.ap2_running_job(c.company_id,m.id,j) is null then
        raise exception 'AP: The running job changed. Refresh and retry.';
      end if;
      if exists(select 1 from public.press_stops where (company_id,machine_id)=(c.company_id,m.id) and ends_at is null) then
        raise exception 'AP: Resume the existing stoppage first.';
      end if;
      insert into public.press_stops(id,company_id,machine_id,production_job_id,reason,note,starts_at,opened_by)
      values(request,c.company_id,m.id,j,reason,note,clock_timestamp(),c.actor_id);
    end if;
    return jsonb_build_object('id',request);
  end if;
  raise exception 'AP: Unknown press command.';
end;
$$;
revoke all on function private.fs_press_execute(text,jsonb) from public, anon, authenticated;
grant execute on function private.fs_press_execute(text,jsonb) to authenticated;

create function public.fs_press_execution(p_command text,p_payload jsonb) returns jsonb
language sql security invoker set search_path = pg_catalog as $$
  select private.fs_press_execute(p_command,p_payload)
$$;
revoke all on function public.fs_press_execution(text,jsonb) from public, anon, authenticated;
grant execute on function public.fs_press_execution(text,jsonb) to authenticated;

commit;
