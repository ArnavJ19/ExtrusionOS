-- Phase 5 (final-development directive §14–16): advanced planning and scheduling, built on the existing engine.
--
-- Already present and kept (see docs/final-development/07_IMPLEMENTATION_PROGRESS.md, Phase 5): configurable machines of any
-- tonnage, shift capacity, factory calendar, maintenance blocks, approved press recipes (rate, recovery, die change), die and
-- billet-diameter compatibility, die availability, preheat standards, finite free-window search, auto-arrange drafts with
-- publish, promise-date (capable-to-promise) estimate, breakdown re-flow, MRP and isolated what-if scenarios (NOV-024).
--
-- Added here:
--   1. Schedule freezing: an optional frozen horizon. Inside it a scheduled slot may be moved, cancelled or added only by a
--      manager, or through a reschedule request that a different manager approves. Every frozen change is recorded.
--   2. Capacity forecast and bottleneck identification per resource and week, from recorded shift capacity, the factory
--      calendar and maintenance blocks. A resource with no recorded capacity is reported as not measured, never as unlimited.
--   3. Scenario kinds for die failure, billet shortage and a customer delivery-date change.
--
-- Nothing is invented: the frozen horizon starts unset (no fence) until the owner sets it. Feasibility of every approved
-- change is still checked by the existing slot triggers (capacity, die, billet, calendar, breakdown).
-- Additive; no data change.

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Planning policy and frozen horizon
-- ---------------------------------------------------------------------------------------------------------------
create table public.planning_policies (
  company_id uuid primary key references public.companies(id),
  frozen_horizon_hours integer check (frozen_horizon_hours between 1 and 336),
  updated_by uuid references public.app_users(id),
  updated_at timestamptz not null default now()
);
alter table public.planning_policies enable row level security;
create policy planning_policies_read on public.planning_policies for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null);
revoke all on public.planning_policies from public, anon, authenticated;
grant select on public.planning_policies to authenticated;

create table public.schedule_change_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  slot_id uuid not null references public.production_plan_slots(id),
  kind text not null check (kind in ('move', 'cancel')),
  before_state jsonb not null,
  proposed jsonb not null,
  reason text not null check (length(btrim(reason)) between 5 and 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'stale', 'applied_by_manager')),
  requested_by uuid not null references public.app_users(id),
  requested_by_name text not null,
  requested_at timestamptz not null default now(),
  decided_by uuid references public.app_users(id),
  decided_by_name text,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(btrim(decision_note)) between 3 and 500),
  constraint schedule_change_requests_checker check (status in ('pending', 'stale', 'applied_by_manager') or decided_by is distinct from requested_by)
);
create index schedule_change_requests_open_idx on public.schedule_change_requests(company_id, status, requested_at desc);
create unique index schedule_change_requests_one_pending on public.schedule_change_requests(slot_id) where status = 'pending';
alter table public.schedule_change_requests enable row level security;
create policy schedule_change_requests_read on public.schedule_change_requests for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null);
revoke all on public.schedule_change_requests from public, anon, authenticated;
grant select on public.schedule_change_requests to authenticated;

create function private.aps_frozen_until(p_company uuid) returns timestamptz
language sql stable security definer set search_path = pg_catalog as $$
  select clock_timestamp() + make_interval(hours => p.frozen_horizon_hours)
  from public.planning_policies p where p.company_id = p_company and p.frozen_horizon_hours is not null
$$;

create function private.aps_slot_state(s public.production_plan_slots) returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object('machine_id', s.machine_id, 'planned_start_at', s.planned_start_at, 'planned_end_at', s.planned_end_at, 'status', s.status)
$$;

-- Inside the frozen horizon a scheduled slot changes only by a manager or an approved request. Releasing a slot for
-- execution is not a reschedule and is always allowed. Processes without a signed-in employee are not blocked here.
create function private.aps_frozen_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_company uuid := coalesce(new.company_id, old.company_id); v_until timestamptz; v_role text; v_name text; v_changed boolean;
  v_in_fence boolean; v_approved text := current_setting('extrusionos.aps_approved_slot', true);
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  v_until := private.aps_frozen_until(v_company);
  if v_until is null then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    v_changed := new.status = 'scheduled';
    v_in_fence := new.planned_start_at < v_until;
  elsif tg_op = 'DELETE' then
    v_changed := old.status = 'scheduled';
    v_in_fence := old.planned_start_at < v_until;
  else
    v_changed := old.status = 'scheduled' and (new.machine_id is distinct from old.machine_id or new.planned_start_at is distinct from old.planned_start_at
      or new.planned_end_at is distinct from old.planned_end_at or new.status in ('draft', 'cancelled'));
    v_in_fence := old.status = 'scheduled' and (old.planned_start_at < v_until or new.planned_start_at < v_until);
  end if;
  if not v_changed or not v_in_fence then return coalesce(new, old); end if;
  if v_approved is not null and v_approved = coalesce(old.id, new.id)::text then return coalesce(new, old); end if;
  v_role := private.get_current_user_role();
  if not (v_role = any(private.olo_manager_roles())) then
    raise exception 'This slot is inside the frozen schedule (until %). Submit a reschedule request for a manager to approve',
      to_char(v_until at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') using errcode = '42501';
  end if;
  select coalesce(nullif(full_name, ''), 'Manager') into v_name from public.app_users where id = auth.uid();
  if tg_op <> 'INSERT' then
    insert into public.schedule_change_requests(company_id, slot_id, kind, before_state, proposed, reason, status, requested_by, requested_by_name,
        decided_by, decided_by_name, decided_at)
      values (v_company, old.id, case when tg_op = 'DELETE' or new.status in ('draft', 'cancelled') then 'cancel' else 'move' end,
        private.aps_slot_state(old), case when tg_op = 'DELETE' then '{"deleted": true}'::jsonb else private.aps_slot_state(new) end,
        'Changed directly by a manager inside the frozen schedule', 'applied_by_manager', auth.uid(), v_name, auth.uid(), v_name, clock_timestamp());
  end if;
  return coalesce(new, old);
end;
$$;
-- Named to fire before the feasibility triggers: the authority check comes first.
create trigger aa_phase5_frozen_schedule before insert or update or delete on public.production_plan_slots
  for each row execute function private.aps_frozen_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Capacity forecast and bottleneck per resource and ISO week
-- ---------------------------------------------------------------------------------------------------------------
create function private.aps_load_forecast(p_company uuid, p_from date, p_weeks integer)
returns table(machine_id uuid, machine_name text, machine_type text, press_capacity_ton numeric, week_start date, measured boolean,
  capacity_kg numeric, scheduled_kg numeric, unsized_slots integer, unscheduled_kg numeric, utilisation numeric, bottleneck boolean)
language sql stable security definer set search_path = pg_catalog as $$
  with weeks as (
    select (date_trunc('week', p_from::timestamp)::date + 7 * g) ws from generate_series(0, greatest(1, least(p_weeks, 12)) - 1) g
  ), days as (
    select w.ws, w.ws + d dd from weeks w cross join generate_series(0, 6) d
  ), base as (
    select m.id, m.machine_name, m.machine_type, m.press_capacity_ton, w.ws,
      exists (select 1 from public.factory_shift_capacities c where c.company_id = m.company_id and c.machine_id = m.id) measured,
      (select coalesce(sum(
          case when (exists (select 1 from public.factory_calendar_settings k where k.company_id = m.company_id)
                     or exists (select 1 from public.factory_calendar_exceptions k where k.company_id = m.company_id and k.removed_at is null and dy.dd between k.date_from and k.date_to))
                    and not private.factory_is_working_day(m.company_id, dy.dd) then 0
          else coalesce((select sum(c.capacity_kg) from public.factory_shift_capacities c where c.company_id = m.company_id and c.machine_id = m.id
                  and c.weekday = extract(isodow from dy.dd)::integer), 0)
            * (1 - least(1, coalesce((select sum(extract(epoch from least(b.ends_at, ((dy.dd + 1)::timestamp at time zone 'Asia/Kolkata'))
                  - greatest(b.starts_at, (dy.dd::timestamp at time zone 'Asia/Kolkata'))) / 86400)
                from public.factory_maintenance_blocks b where b.company_id = m.company_id and b.machine_id = m.id and b.status = 'planned'
                  and b.starts_at < ((dy.dd + 1)::timestamp at time zone 'Asia/Kolkata') and b.ends_at > (dy.dd::timestamp at time zone 'Asia/Kolkata')), 0)))
          end), 0)
        from days dy where dy.ws = w.ws) capacity_kg,
      (select coalesce(sum(s.capacity_kg), 0) from public.production_plan_slots s where s.company_id = m.company_id and s.machine_id = m.id
        and s.status in ('scheduled', 'released') and (s.planned_start_at at time zone 'Asia/Kolkata')::date between w.ws and w.ws + 6) scheduled_kg,
      (select count(*)::integer from public.production_plan_slots s where s.company_id = m.company_id and s.machine_id = m.id and s.capacity_kg is null
        and s.status in ('scheduled', 'released') and (s.planned_start_at at time zone 'Asia/Kolkata')::date between w.ws and w.ws + 6) unsized_slots,
      (select coalesce(sum(greatest(j.planned_quantity_kg - coalesce(j.actual_quantity_kg, 0), 0)), 0) from public.production_jobs j
        where j.company_id = m.company_id and j.machine_id = m.id and j.status in ('planned', 'ready') and j.planned_date between w.ws and w.ws + 6
          and not exists (select 1 from public.production_plan_slots s where s.production_job_id = j.id and s.status in ('scheduled', 'released'))) unscheduled_kg
    from public.machines m cross join weeks w
    where m.company_id = p_company and m.is_active and coalesce(m.status, 'active') <> 'inactive'
  ), rated as (
    select b.*, case when b.measured and b.capacity_kg > 0 then round((b.scheduled_kg + b.unscheduled_kg) / b.capacity_kg, 3) end util from base b
  )
  select r.id, r.machine_name, r.machine_type, r.press_capacity_ton, r.ws, r.measured, round(r.capacity_kg, 1), round(r.scheduled_kg, 1), r.unsized_slots,
    round(r.unscheduled_kg, 1), r.util,
    r.util is not null and r.util > 0 and r.util = (select max(x.util) from rated x where x.ws = r.ws)
  from rated r order by r.ws, r.machine_type, r.machine_name, r.id
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Commands: policy, forecast, reschedule requests
-- ---------------------------------------------------------------------------------------------------------------
create function public.aps_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; v_company uuid; v_actor uuid; v_role text; v_name text; s public.production_plan_slots; r public.schedule_change_requests;
  v_from date; v_weeks integer; v_hours integer; v_until timestamptz; v_proposed jsonb; v_kind text; v_reason text; v_note text;
  v_start timestamptz; v_end timestamptz; v_machine uuid;
begin
  if p_command in ('forecast.load', 'requests.list') then
    a := private.olo_actor(private.olo_reader_roles());
  elsif p_command = 'policy.set' then
    a := private.olo_actor(array['owner', 'admin']);
  elsif p_command in ('request.approve', 'request.reject') then
    a := private.olo_actor(private.olo_manager_roles());
  elsif p_command in ('request.create', 'request.withdraw') then
    a := private.olo_actor(array['owner', 'admin', 'factory_manager', 'production_manager', 'production']);
  else
    raise exception 'Unknown planning command' using errcode = '22023';
  end if;
  v_company := (a ->> 'company')::uuid; v_actor := (a ->> 'actor')::uuid; v_role := a ->> 'role'; v_name := a ->> 'name';

  if p_command = 'forecast.load' then
    v_from := coalesce(nullif(p_payload ->> 'from', '')::date, private.ist_today());
    v_weeks := coalesce((p_payload ->> 'weeks')::integer, 6);
    if v_weeks not between 1 and 12 then raise exception 'Forecast 1 to 12 weeks' using errcode = '22023'; end if;
    return jsonb_build_object(
      'rows', coalesce((select jsonb_agg(to_jsonb(f)) from private.aps_load_forecast(v_company, v_from, v_weeks) f), '[]'::jsonb),
      'frozen_horizon_hours', (select frozen_horizon_hours from public.planning_policies where company_id = v_company),
      'frozen_until', private.aps_frozen_until(v_company),
      -- Scheduled slots inside the fence, so a planner can ask for a change to one of them.
      'frozen_slots', coalesce((select jsonb_agg(jsonb_build_object('id', fz.id, 'job_number', j.job_number, 'machine_id', fz.machine_id, 'machine_name', m.machine_name,
          'planned_start_at', fz.planned_start_at, 'planned_end_at', fz.planned_end_at, 'capacity_kg', fz.capacity_kg,
          'pending_request', exists (select 1 from public.schedule_change_requests q where q.slot_id = fz.id and q.status = 'pending')) order by fz.planned_start_at)
        from (select * from public.production_plan_slots x where x.company_id = v_company and x.status = 'scheduled' and x.planned_start_at >= now() - interval '12 hours'
                and x.planned_start_at < private.aps_frozen_until(v_company) order by x.planned_start_at limit 50) fz
        left join public.production_jobs j on j.id = fz.production_job_id left join public.machines m on m.id = fz.machine_id), '[]'::jsonb),
      'can_set_policy', v_role in ('owner', 'admin'),
      'can_decide', v_role = any(private.olo_manager_roles()));
  elsif p_command = 'requests.list' then
    return jsonb_build_object('rows', coalesce((select jsonb_agg(to_jsonb(x) - 'company_id' order by x.requested_at desc) from (
      select q.*, j.job_number, m.machine_name from public.schedule_change_requests q
      join public.production_plan_slots ps on ps.id = q.slot_id left join public.production_jobs j on j.id = ps.production_job_id
      left join public.machines m on m.id = ps.machine_id
      where q.company_id = v_company and (q.status = 'pending' or q.requested_at > now() - interval '30 days') order by q.requested_at desc limit 50) x), '[]'::jsonb),
      'user_id', v_actor, 'can_decide', v_role = any(private.olo_manager_roles()));
  elsif p_command = 'policy.set' then
    if exists (select 1 from jsonb_object_keys(coalesce(p_payload, '{}'::jsonb)) k where k <> 'frozen_horizon_hours')
       or jsonb_typeof(p_payload -> 'frozen_horizon_hours') not in ('number', 'null') then
      raise exception 'Set the frozen horizon in whole hours, or clear it' using errcode = '22023';
    end if;
    v_hours := (p_payload ->> 'frozen_horizon_hours')::numeric;
    if v_hours is not null and ((p_payload ->> 'frozen_horizon_hours')::numeric <> v_hours or v_hours not between 1 and 336) then
      raise exception 'The frozen horizon is 1 to 336 whole hours' using errcode = '22023';
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (v_company, v_actor, 'planning_policy.frozen_horizon_set', 'planning_policy', v_company,
        jsonb_build_object('before', (select frozen_horizon_hours from public.planning_policies where company_id = v_company), 'after', v_hours));
    insert into public.planning_policies as p(company_id, frozen_horizon_hours, updated_by, updated_at) values (v_company, v_hours, v_actor, now())
      on conflict (company_id) do update set frozen_horizon_hours = excluded.frozen_horizon_hours, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    return public.aps_command('forecast.load', '{}'::jsonb);
  elsif p_command = 'request.create' then
    if exists (select 1 from jsonb_object_keys(coalesce(p_payload, '{}'::jsonb)) k where k not in ('slot_id', 'kind', 'machine_id', 'planned_start_at', 'planned_end_at', 'reason')) then
      raise exception 'Unknown request field' using errcode = '22023';
    end if;
    select * into s from public.production_plan_slots where id = (p_payload ->> 'slot_id')::uuid and company_id = v_company for update;
    if s.id is null then raise exception 'The slot was not found' using errcode = 'P0002'; end if;
    if s.status <> 'scheduled' then raise exception 'Only a scheduled slot can be rescheduled' using errcode = '22023'; end if;
    v_kind := p_payload ->> 'kind'; v_reason := btrim(coalesce(p_payload ->> 'reason', ''));
    if length(v_reason) not between 5 and 500 then raise exception 'Give the reason for the change (5 to 500 characters)' using errcode = '22023'; end if;
    if v_kind = 'move' then
      v_machine := coalesce(nullif(p_payload ->> 'machine_id', '')::uuid, s.machine_id);
      v_start := (p_payload ->> 'planned_start_at')::timestamptz; v_end := (p_payload ->> 'planned_end_at')::timestamptz;
      if v_start is null or v_end is null or v_end <= v_start then raise exception 'Give a start and a later end' using errcode = '22023'; end if;
      if not exists (select 1 from public.machines m where m.id = v_machine and m.company_id = v_company and m.is_active) then raise exception 'Choose an active machine' using errcode = '22023'; end if;
      v_proposed := jsonb_build_object('machine_id', v_machine, 'planned_start_at', v_start, 'planned_end_at', v_end, 'status', 'scheduled');
    elsif v_kind = 'cancel' then
      v_proposed := jsonb_build_object('status', 'cancelled');
    else
      raise exception 'A request moves or cancels a slot' using errcode = '22023';
    end if;
    insert into public.schedule_change_requests(company_id, slot_id, kind, before_state, proposed, reason, requested_by, requested_by_name)
      values (v_company, s.id, v_kind, private.aps_slot_state(s), v_proposed, v_reason, v_actor, v_name) returning * into r;
    return to_jsonb(r) - 'company_id';
  else
    select * into r from public.schedule_change_requests where id = (p_payload ->> 'id')::uuid and company_id = v_company for update;
    if r.id is null then raise exception 'The request was not found' using errcode = 'P0002'; end if;
    if r.status <> 'pending' then raise exception 'This request is already %', r.status using errcode = '22023'; end if;
    v_note := nullif(btrim(coalesce(p_payload ->> 'note', '')), '');
    if p_command = 'request.withdraw' then
      if r.requested_by <> v_actor then raise exception 'Only the requester can withdraw a request' using errcode = '42501'; end if;
      update public.schedule_change_requests set status = 'stale', decision_note = 'Withdrawn by the requester', decided_at = clock_timestamp() where id = r.id returning * into r;
      return to_jsonb(r) - 'company_id';
    end if;
    if r.requested_by = v_actor then raise exception 'A different manager must decide this request' using errcode = '42501'; end if;
    if v_note is null or length(v_note) not between 3 and 500 then raise exception 'Record the decision note' using errcode = '22023'; end if;
    select * into s from public.production_plan_slots where id = r.slot_id and company_id = v_company for update;
    if private.aps_slot_state(s) is distinct from r.before_state then
      update public.schedule_change_requests set status = 'stale', decision_note = 'The slot changed after the request; submit a new request', decided_at = clock_timestamp()
        where id = r.id returning * into r;
      return to_jsonb(r) - 'company_id';
    end if;
    if p_command = 'request.approve' then
      -- The existing slot triggers recheck capacity, die, billet, calendar and breakdown feasibility here.
      perform set_config('extrusionos.aps_approved_slot', s.id::text, true);
      if r.kind = 'cancel' then
        update public.production_plan_slots set status = 'cancelled' where id = s.id;
      else
        update public.production_plan_slots set machine_id = (r.proposed ->> 'machine_id')::uuid, planned_start_at = (r.proposed ->> 'planned_start_at')::timestamptz,
          planned_end_at = (r.proposed ->> 'planned_end_at')::timestamptz where id = s.id;
      end if;
      perform set_config('extrusionos.aps_approved_slot', '', true);
    end if;
    update public.schedule_change_requests set status = case when p_command = 'request.approve' then 'approved' else 'rejected' end,
      decided_by = v_actor, decided_by_name = v_name, decided_at = clock_timestamp(), decision_note = v_note where id = r.id returning * into r;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (v_company, v_actor, 'schedule_change_request.' || r.status, 'production_plan_slot', r.slot_id,
        jsonb_build_object('request_id', r.id, 'before', r.before_state, 'proposed', r.proposed, 'note', v_note));
    return to_jsonb(r) - 'company_id';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. What-if scenarios: die failure, billet shortage, delivery-date change (NOV-024 functions extended)
-- ---------------------------------------------------------------------------------------------------------------
-- The snapshot now carries each job's die and billet alloy. Earlier scenarios therefore show as stale and must be recreated
-- from current data before acceptance, which the existing accept rule already requires.
create or replace function private.scenario_snapshot(p_company uuid,p_start date,p_days integer) returns jsonb language plpgsql stable security definer set search_path=public,private as $$
declare v_machines jsonb; v_jobs jsonb; v_excl jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.machine_name,'measured',cap.n>0,'caps',cap.arr) order by m.machine_name,m.id),'[]'::jsonb) into v_machines
  from public.machines m cross join lateral (
    select (select count(*) from public.factory_shift_capacities c where c.company_id=m.company_id and c.machine_id=m.id) n,
      (select coalesce(jsonb_agg(greatest(
        coalesce((select sum(c.capacity_kg) from public.factory_shift_capacities c where c.company_id=m.company_id and c.machine_id=m.id and c.weekday=extract(isodow from p_start+g)::integer),0)
        *(1-least(1,coalesce((select sum(extract(epoch from least(b.ends_at,((p_start+g+1)::timestamp at time zone 'Asia/Kolkata'))-greatest(b.starts_at,((p_start+g)::timestamp at time zone 'Asia/Kolkata')))/86400)
          from public.factory_maintenance_blocks b where b.company_id=m.company_id and b.machine_id=m.id and b.status='planned'
            and b.starts_at<((p_start+g+1)::timestamp at time zone 'Asia/Kolkata') and b.ends_at>((p_start+g)::timestamp at time zone 'Asia/Kolkata')),0))),0) order by g),'[]'::jsonb)
       from generate_series(0,p_days-1) g) arr) cap
  where m.company_id=p_company and m.is_active;
  select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'number',coalesce(j.job_number,'Job'),'order_number',o.order_number,'machine_id',j.machine_id,'planned_idx',greatest(0,coalesce(j.planned_date,p_start)-p_start),
      'planned_date',j.planned_date,'kg',greatest(j.planned_quantity_kg-j.actual_quantity_kg,0),'due',o.expected_dispatch_date,'status',j.status,
      'die_id',j.die_id,'alloy',(select b.alloy from private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id) b)) order by j.machine_id,j.planned_date nulls first,j.job_number,j.id),'[]'::jsonb) into v_jobs
  from public.production_jobs j join public.orders o on o.id=j.order_id and o.company_id=j.company_id
  where j.company_id=p_company and j.status in ('planned','ready','in_progress') and j.machine_id is not null and o.deleted_at is null and o.current_stage not in ('cancelled','closed')
    and (j.planned_date is null or j.planned_date<=p_start+p_days-1) and j.planned_quantity_kg-j.actual_quantity_kg>0;
  select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'number',coalesce(j.job_number,'Job'),'reason',case when j.machine_id is null then 'No press assigned' else 'On hold' end) order by j.job_number,j.id),'[]'::jsonb) into v_excl
  from public.production_jobs j join public.orders o on o.id=j.order_id and o.company_id=j.company_id
  where j.company_id=p_company and ((j.status in ('planned','ready','in_progress') and j.machine_id is null) or j.status='on_hold') and o.deleted_at is null and o.current_stage not in ('cancelled','closed')
    and (j.planned_date is null or j.planned_date<=p_start+p_days-1);
  return jsonb_build_object('start',p_start,'days',p_days,'machines',v_machines,'jobs',v_jobs,'excluded',v_excl);
end $$;

create or replace function private.scenario_simulate(p_snap jsonb,p_changes jsonb) returns jsonb language plpgsql immutable set search_path=public,private as $$
declare v_start date:=(p_snap->>'start')::date; v_days integer:=(p_snap->>'days')::integer; v_caps jsonb:='{}'::jsonb; v_jobs jsonb:=p_snap->'jobs'; ch jsonb; m jsonb; rec record; d integer; v_rem numeric; v_take numeric; v_fin integer;
  v_cap numeric; v_out jsonb:='[]'::jsonb; v_measured boolean; v_machine text; v_n integer; v_due date; v_until integer; v_die text;
begin
  for m in select value from jsonb_array_elements(p_snap->'machines') loop
    v_caps:=v_caps||jsonb_build_object(m->>'id',jsonb_build_object('measured',(m->>'measured')::boolean,'caps',m->'caps'));
  end loop;
  for ch in select value from jsonb_array_elements(coalesce(p_changes,'[]'::jsonb)) loop
    if ch->>'type'='machine_down' then
      for d in 0..v_days-1 loop
        if v_start+d>=(ch->>'from_date')::date and v_start+d<(ch->>'from_date')::date+(ch->>'days')::integer then
          v_caps:=jsonb_set(v_caps,array[ch->>'machine_id','caps',d::text],'0'::jsonb);
        end if;
      end loop;
    elsif ch->>'type'='extra_shift' then
      d:=(ch->>'date')::date-v_start;
      v_caps:=jsonb_set(v_caps,array[ch->>'machine_id','caps',d::text],to_jsonb((v_caps->(ch->>'machine_id')->'caps'->>d)::numeric+(ch->>'kg')::numeric));
    elsif ch->>'type'='delayed_receipt' then
      select coalesce(jsonb_agg(case when x->>'id'=ch->>'job_id' then jsonb_set(x,'{planned_idx}',to_jsonb((x->>'planned_idx')::integer+(ch->>'days')::integer)) else x end),'[]'::jsonb) into v_jobs from jsonb_array_elements(v_jobs) x;
    elsif ch->>'type' in ('die_failure','billet_shortage') then
      -- Jobs needing the die or the alloy cannot start before the stated return; a job already running stops and resumes then.
      v_until:=(ch->>'from_date')::date-v_start+(ch->>'days')::integer;
      -- A die failure is named through a job; every job in the horizon on the same die waits.
      v_die:=(select y.value->>'die_id' from jsonb_array_elements(v_jobs) y where y.value->>'id'=ch->>'job_id' limit 1);
      select coalesce(jsonb_agg(case when (ch->>'type'='die_failure' and x->>'die_id'=v_die) or (ch->>'type'='billet_shortage' and x->>'alloy'=ch->>'alloy')
          then jsonb_set(x,'{planned_idx}',to_jsonb(greatest((x->>'planned_idx')::integer,v_until))) else x end),'[]'::jsonb) into v_jobs from jsonb_array_elements(v_jobs) x;
    elsif ch->>'type'='due_date_change' then
      select coalesce(jsonb_agg(case when x->>'id'=ch->>'job_id' then jsonb_set(x,'{due}',to_jsonb(ch->>'due_date')) else x end),'[]'::jsonb) into v_jobs from jsonb_array_elements(v_jobs) x;
    elsif ch->>'type'='urgent_order' then
      v_jobs:=v_jobs||jsonb_build_array(jsonb_build_object('id',null,'number','HYPOTHETICAL URGENT ORDER','order_number','Hypothetical','machine_id',ch->>'machine_id','planned_idx',0,'planned_date',v_start,
        'kg',(ch->>'kg')::numeric,'due',ch->>'due_date','status','hypothetical','hypothetical',true));
    end if;
  end loop;
  for rec in select x.value job from jsonb_array_elements(v_jobs) x
      order by x.value->>'machine_id',case when x.value->>'status'='in_progress' or coalesce((x.value->>'hypothetical')::boolean,false) then 0 else 1 end,(x.value->>'planned_idx')::integer,x.value->>'number',x.value->>'id' loop
    v_machine:=rec.job->>'machine_id'; v_measured:=coalesce((v_caps->v_machine->>'measured')::boolean,false); v_due:=nullif(rec.job->>'due','')::date;
    if not v_measured then
      v_out:=v_out||jsonb_build_array(rec.job||jsonb_build_object('simulated',false,'finish_date',null,'unscheduled_kg',null,'late',null));
      continue;
    end if;
    v_rem:=(rec.job->>'kg')::numeric; v_fin:=null;
    for d in least((rec.job->>'planned_idx')::integer,v_days)..v_days-1 loop
      v_cap:=(v_caps->v_machine->'caps'->>d)::numeric; v_take:=least(v_rem,v_cap);
      v_caps:=jsonb_set(v_caps,array[v_machine,'caps',d::text],to_jsonb(v_cap-v_take)); v_rem:=v_rem-v_take;
      if v_rem<=0 then v_fin:=d; exit; end if;
    end loop;
    v_out:=v_out||jsonb_build_array(rec.job||jsonb_build_object('simulated',true,'finish_date',case when v_fin is null then null else v_start+v_fin end,'unscheduled_kg',case when v_fin is null then v_rem else 0 end,
      'late',case when v_fin is null then null when v_due is null then null else (v_start+v_fin)>v_due end));
  end loop;
  return v_out;
end $$;

create or replace function private.scenario_validate_changes(p_snap jsonb,p_changes jsonb) returns void language plpgsql immutable set search_path=public,private as $$
declare v_start date:=(p_snap->>'start')::date; v_days integer:=(p_snap->>'days')::integer; ch jsonb; v_n integer; i integer; v_date date;
begin
  if jsonb_typeof(p_changes) is distinct from 'array' then raise exception 'NOV: Enter the hypothetical changes.'; end if;
  v_n:=jsonb_array_length(p_changes);
  if v_n not between 1 and 6 then raise exception 'NOV: A scenario holds 1 to 6 hypothetical changes.'; end if;
  for i in 0..v_n-1 loop
    ch:=p_changes->i;
    if jsonb_typeof(ch) is distinct from 'object' or ch->>'type' not in ('machine_down','extra_shift','urgent_order','delayed_receipt','die_failure','billet_shortage','due_date_change') then raise exception 'NOV: Change % is not a supported kind.',i+1; end if;
    if ch->>'type' in ('machine_down','extra_shift','urgent_order') and not exists(select 1 from jsonb_array_elements(p_snap->'machines') m where m.value->>'id'=ch->>'machine_id') then
      raise exception 'NOV: Change % names a press that is not in the snapshot.',i+1; end if;
    if ch->>'type' in ('extra_shift','urgent_order','machine_down') and (select not (m.value->>'measured')::boolean from jsonb_array_elements(p_snap->'machines') m where m.value->>'id'=ch->>'machine_id') then
      raise exception 'NOV: Change % names a press with no recorded shift capacity, so it cannot be simulated.',i+1; end if;
    if ch->>'type'='machine_down' then
      if exists(select 1 from jsonb_object_keys(ch) k where k not in ('type','machine_id','from_date','days')) or ch->>'from_date' !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(ch->'days') is distinct from 'number' then raise exception 'NOV: Change % needs a press, a first day and a number of days.',i+1; end if;
      v_date:=(ch->>'from_date')::date;
      if v_date<v_start or v_date>v_start+v_days-1 or (ch->>'days')::numeric<>round((ch->>'days')::numeric) or (ch->>'days')::integer not between 1 and v_days then raise exception 'NOV: Change % must start inside the horizon and last 1 to % whole days.',i+1,v_days; end if;
    elsif ch->>'type' in ('die_failure','billet_shortage') then
      if exists(select 1 from jsonb_object_keys(ch) k where k not in ('type','from_date','days',case when ch->>'type'='die_failure' then 'job_id' else 'alloy' end))
        or ch->>'from_date' !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(ch->'days') is distinct from 'number' then
        raise exception 'NOV: Change % needs a %, a first day and a number of days.',i+1,case when ch->>'type'='die_failure' then 'job whose die fails' else 'billet alloy' end; end if;
      v_date:=(ch->>'from_date')::date;
      if v_date<v_start or v_date>v_start+v_days-1 or (ch->>'days')::numeric<>round((ch->>'days')::numeric) or (ch->>'days')::integer not between 1 and v_days then raise exception 'NOV: Change % must start inside the horizon and last 1 to % whole days.',i+1,v_days; end if;
      if ch->>'type'='die_failure' and not exists(select 1 from jsonb_array_elements(p_snap->'jobs') j where j.value->>'id'=ch->>'job_id' and j.value->>'die_id' is not null) then
        raise exception 'NOV: Change %: the job is not in the horizon or has no die.',i+1; end if;
      if ch->>'type'='billet_shortage' and not exists(select 1 from jsonb_array_elements(p_snap->'jobs') j where j.value->>'alloy'=ch->>'alloy') then
        raise exception 'NOV: Change %: no job in the horizon needs this billet alloy.',i+1; end if;
    elsif ch->>'type'='due_date_change' then
      if exists(select 1 from jsonb_object_keys(ch) k where k not in ('type','job_id','due_date')) or ch->>'due_date' !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(ch->'job_id') is distinct from 'string' then raise exception 'NOV: Change % needs a job and a new delivery date.',i+1; end if;
      perform (ch->>'due_date')::date;
      if not exists(select 1 from jsonb_array_elements(p_snap->'jobs') j where j.value->>'id'=ch->>'job_id') then raise exception 'NOV: Change % names a job that is not in the snapshot.',i+1; end if;
    elsif ch->>'type'='extra_shift' then
      if exists(select 1 from jsonb_object_keys(ch) k where k not in ('type','machine_id','date','kg')) or ch->>'date' !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(ch->'kg') is distinct from 'number' then raise exception 'NOV: Change % needs a press, a day and the extra kilograms.',i+1; end if;
      v_date:=(ch->>'date')::date;
      if v_date<v_start or v_date>v_start+v_days-1 or (ch->>'kg')::numeric<=0 or (ch->>'kg')::numeric>1000000 or (ch->>'kg')::numeric<>round((ch->>'kg')::numeric,3) then raise exception 'NOV: Change % must fall inside the horizon with 0.001 to 1,000,000 kg.',i+1; end if;
    elsif ch->>'type'='urgent_order' then
      if exists(select 1 from jsonb_object_keys(ch) k where k not in ('type','machine_id','kg','due_date')) or ch->>'due_date' !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(ch->'kg') is distinct from 'number' then raise exception 'NOV: Change % needs a press, a quantity and a due date.',i+1; end if;
      if (ch->>'kg')::numeric<=0 or (ch->>'kg')::numeric>1000000 or (ch->>'kg')::numeric<>round((ch->>'kg')::numeric,3) then raise exception 'NOV: Change % needs 0.001 to 1,000,000 kg.',i+1; end if;
      perform (ch->>'due_date')::date;
    else
      if exists(select 1 from jsonb_object_keys(ch) k where k not in ('type','job_id','days')) or jsonb_typeof(ch->'days') is distinct from 'number' or jsonb_typeof(ch->'job_id') is distinct from 'string' then raise exception 'NOV: Change % needs a job and a delay in days.',i+1; end if;
      if (ch->>'days')::numeric<>round((ch->>'days')::numeric) or (ch->>'days')::integer not between 1 and 14 then raise exception 'NOV: Change % delays by 1 to 14 whole days.',i+1; end if;
      if not exists(select 1 from jsonb_array_elements(p_snap->'jobs') j where j.value->>'id'=ch->>'job_id') then raise exception 'NOV: Change % names a job that is not in the snapshot.',i+1; end if;
    end if;
  end loop;
exception when invalid_datetime_format or datetime_field_overflow then raise exception 'NOV: A scenario change has an invalid date.';
end $$;

revoke all on function private.aps_frozen_until(uuid), private.aps_slot_state(public.production_plan_slots), private.aps_frozen_guard(),
  private.aps_load_forecast(uuid, date, integer), private.scenario_snapshot(uuid,date,integer), private.scenario_simulate(jsonb,jsonb),
  private.scenario_validate_changes(jsonb,jsonb) from public, anon, authenticated;
revoke all on function public.aps_command(text, jsonb) from public, anon;
grant execute on function public.aps_command(text, jsonb) to authenticated;
commit;
