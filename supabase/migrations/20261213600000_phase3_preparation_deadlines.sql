-- Phase 3 (§10) intelligent preparation deadlines.
--
-- The rank-five billet and rank-three die safeguards (olo_settings thresholds, olo_queue_ranks) are unchanged. This adds
-- a time basis on top of them, from the live press schedule:
--
--   preparation deadline = planned production start - required preparation duration - risk buffer
--
-- for billets (allocate from compatible stock, or cast and homogenise, or buy) and for the die (correction when the die
-- is in correction or trial, then preheat and soak from the approved preheat standard). It is computed when read and by
-- the hourly orchestration run, so a rescheduled job, a new billet receipt or a finished die preparation re-evaluates
-- every dependent deadline without a separate trigger.
--
-- Durations are factory policy. They are stored per company and start empty: a component whose duration is not set is
-- reported as "lead time not set" instead of using an invented number. Preheat and soak come from the approved die
-- preheat standards that already exist.
--
-- Alerts: at most one open alert per job and component (condition key), to the department that prepares it; it
-- resolves when the component is ready, the job starts or leaves the schedule.
begin;
set local lock_timeout = '5s';

create table public.preparation_lead_times (
  company_id uuid primary key references public.companies(id),
  risk_buffer_hours numeric(6,2) check (risk_buffer_hours >= 0 and risk_buffer_hours <= 168),
  billet_allocation_hours numeric(6,2) check (billet_allocation_hours >= 0 and billet_allocation_hours <= 168),
  billet_casting_hours numeric(6,2) check (billet_casting_hours >= 0 and billet_casting_hours <= 336),
  billet_homogenization_hours numeric(6,2) check (billet_homogenization_hours >= 0 and billet_homogenization_hours <= 168),
  billet_purchase_lead_days numeric(5,1) check (billet_purchase_lead_days >= 0 and billet_purchase_lead_days <= 120),
  die_correction_hours numeric(6,2) check (die_correction_hours >= 0 and die_correction_hours <= 336),
  updated_by uuid references public.app_users(id),
  updated_at timestamptz not null default now()
);
alter table public.preparation_lead_times enable row level security;
create policy preparation_lead_times_read on public.preparation_lead_times for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null);
revoke all on public.preparation_lead_times from public, anon, authenticated;
grant select on public.preparation_lead_times to authenticated;

create function private.prep_status(p_hours numeric, p_start timestamptz, p_buffer numeric, p_now timestamptz)
returns jsonb language sql immutable set search_path = pg_catalog as $$
  select case
    when p_hours is null then jsonb_build_object('status', 'lead_time_not_set', 'deadline', null)
    else jsonb_build_object(
      'deadline', p_start - make_interval(secs => ((p_hours + coalesce(p_buffer, 0)) * 3600)::double precision),
      'status', case
        when p_now > p_start - make_interval(secs => ((p_hours + coalesce(p_buffer, 0)) * 3600)::double precision) then 'late'
        when p_now > p_start - make_interval(secs => ((p_hours + coalesce(p_buffer, 0)) * 3600 + 86400)::double precision) then 'due_within_24h'
        else 'on_track' end)
  end
$$;

-- One row per scheduled job (first live plan slot), in press order.
create function private.preparation_deadlines(p_company uuid, p_now timestamptz default clock_timestamp())
returns table(production_job_id uuid, job_number text, order_id uuid, machine_id uuid, queue_rank integer, planned_start_at timestamptz,
  job_status text, billet jsonb, die jsonb, overall text)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  s public.preparation_lead_times;
  r record; j public.production_jobs; b jsonb; v_avail integer; v_short integer; v_hours numeric; v_route text;
  d public.dies; v_soak numeric; v_die_hours numeric; v_die_route text; v_bs jsonb; v_ds jsonb;
begin
  select * into s from public.preparation_lead_times where company_id = p_company;
  select max(ps.min_soak_minutes) / 60.0 into v_soak from public.die_preheat_standards ps
  where ps.company_id = p_company and ps.is_active and ps.retired_at is null;
  for r in select q.* from private.olo_queue_ranks(p_company) q(job_id, machine_id, rank, slot_id, planned_start_at) order by q.planned_start_at loop
    select * into j from public.production_jobs pj where pj.company_id = p_company and pj.id = r.job_id;
    -- Billets
    b := private.olo_billet_state(p_company, j.id);
    v_short := coalesce((b ->> 'short')::integer, 0);
    if b ->> 'state' in ('allocated', 'not_required') or (b ->> 'state' = 'not_calculated' and coalesce(j.required_billet_count, 0) = 0) then
      v_route := case when b ->> 'state' = 'not_calculated' then 'not_calculated' else 'ready' end; v_hours := 0;
    else
      select count(*) into v_avail from public.foundry_billets fb
      where fb.company_id = p_company and fb.status = 'cast' and fb.order_id is null and fb.allocation_requirement_id is null and fb.production_job_id is null
        and (b ->> 'alloy' is null or lower(btrim(coalesce(fb.alloy, ''))) = lower(btrim(b ->> 'alloy')))
        and (b ->> 'temper' is null or lower(btrim(coalesce(fb.temper, ''))) = lower(btrim(b ->> 'temper')))
        and (b ->> 'diameter_inch' is null or fb.billet_diameter_inch = (b ->> 'diameter_inch')::numeric);
      if v_avail >= v_short then
        v_route := 'allocate_from_stock'; v_hours := s.billet_allocation_hours;
      elsif s.billet_casting_hours is not null and s.billet_homogenization_hours is not null
        and (s.billet_purchase_lead_days is null or s.billet_casting_hours + s.billet_homogenization_hours <= s.billet_purchase_lead_days * 24) then
        v_route := 'cast'; v_hours := s.billet_casting_hours + s.billet_homogenization_hours + coalesce(s.billet_allocation_hours, 0);
      elsif s.billet_purchase_lead_days is not null then
        v_route := 'purchase'; v_hours := s.billet_purchase_lead_days * 24 + coalesce(s.billet_allocation_hours, 0);
      else
        v_route := 'cast_or_purchase'; v_hours := null;
      end if;
    end if;
    v_bs := case when v_route in ('ready', 'not_calculated') then jsonb_build_object('status', v_route, 'deadline', null)
      else private.prep_status(v_hours, r.planned_start_at, s.risk_buffer_hours, p_now) end;
    -- Die
    select * into d from public.dies x where x.company_id = p_company and x.id = j.die_id;
    if j.die_id is null then
      v_die_route := 'no_die'; v_die_hours := 0;
    elsif private.olo_prep_is_prepared(private.olo_prep_live(p_company, j.id), j.die_id) then
      v_die_route := 'ready'; v_die_hours := 0;
    elsif d.die_status in ('correction', 'under_correction', 'trial', 'under_trial') then
      v_die_route := 'correct_and_preheat';
      v_die_hours := case when s.die_correction_hours is null or v_soak is null then null else s.die_correction_hours + v_soak end;
    else
      v_die_route := 'preheat'; v_die_hours := v_soak;
    end if;
    v_ds := case when v_die_route in ('ready', 'no_die') then jsonb_build_object('status', v_die_route, 'deadline', null)
      else private.prep_status(v_die_hours, r.planned_start_at, s.risk_buffer_hours, p_now) end;

    production_job_id := j.id; job_number := j.job_number; order_id := j.order_id; machine_id := r.machine_id; queue_rank := r.rank;
    planned_start_at := r.planned_start_at; job_status := j.status;
    billet := v_bs || jsonb_build_object('route', v_route, 'hours', v_hours, 'short', v_short);
    die := v_ds || jsonb_build_object('route', v_die_route, 'hours', v_die_hours, 'die_id', j.die_id, 'die_status', d.die_status);
    overall := case
      when j.status = 'on_hold' then 'on_hold'
      when 'late' in (v_bs ->> 'status', v_ds ->> 'status') then 'late'
      when 'due_within_24h' in (v_bs ->> 'status', v_ds ->> 'status') then 'due_within_24h'
      when 'lead_time_not_set' in (v_bs ->> 'status', v_ds ->> 'status') then 'lead_time_not_set'
      else 'on_track' end;
    return next;
  end loop;
end;
$$;

create function private.preparation_alerts(p_company uuid)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare r record; v_n integer := 0; v integer;
begin
  for r in select * from private.preparation_deadlines(p_company) where job_status <> 'on_hold' loop
    if r.billet ->> 'status' in ('late', 'due_within_24h') then
      v_n := v_n + private.olo_p8_alert(p_company, array['billet_inventory', 'foundry'] || case when r.billet ->> 'route' = 'purchase' then array['procurement'] else array[]::text[] end,
        'prep_billet_deadline', case when r.billet ->> 'status' = 'late' then 'critical' else 'warning' end,
        left(format('Billets for job %s: %s', coalesce(r.job_number, '-'), case when r.billet ->> 'status' = 'late' then 'preparation is late' else 'prepare within 24 hours' end), 200),
        format('Press start %s. %s billets short; route %s needs %s h plus buffer, so preparation had to start by %s.',
          to_char(r.planned_start_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), r.billet ->> 'short', replace(r.billet ->> 'route', '_', ' '),
          r.billet ->> 'hours', to_char((r.billet ->> 'deadline')::timestamptz at time zone 'Asia/Kolkata', 'DD Mon HH24:MI')),
        'production_job', r.production_job_id, '/production/preparation', 'prep-billet:' || r.production_job_id);
    end if;
    if r.die ->> 'status' in ('late', 'due_within_24h') then
      v_n := v_n + private.olo_p8_alert(p_company, array['tool_room'], 'prep_die_deadline',
        case when r.die ->> 'status' = 'late' then 'critical' else 'warning' end,
        left(format('Die for job %s: %s', coalesce(r.job_number, '-'), case when r.die ->> 'status' = 'late' then 'preparation is late' else 'prepare within 24 hours' end), 200),
        format('Press start %s. %s needs %s h plus buffer, so preparation had to start by %s.',
          to_char(r.planned_start_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), initcap(replace(r.die ->> 'route', '_', ' ')), r.die ->> 'hours',
          to_char((r.die ->> 'deadline')::timestamptz at time zone 'Asia/Kolkata', 'DD Mon HH24:MI')),
        'production_job', r.production_job_id, '/production/preparation', 'prep-die:' || r.production_job_id);
    end if;
  end loop;
  -- Resolve when the component is no longer due or late (ready, rescheduled, started or unscheduled).
  update public.notifications n set resolved_at = clock_timestamp(), resolution = 'Preparation is on time or complete', is_read = true, read_at = coalesce(n.read_at, now())
  where n.company_id = p_company and n.resolved_at is null and (n.condition_key like 'prep-billet:%' or n.condition_key like 'prep-die:%')
    and not exists (select 1 from private.preparation_deadlines(p_company) x
      where x.production_job_id = n.related_entity_id and x.job_status <> 'on_hold'
        and ((n.condition_key like 'prep-billet:%' and x.billet ->> 'status' in ('late', 'due_within_24h'))
          or (n.condition_key like 'prep-die:%' and x.die ->> 'status' in ('late', 'due_within_24h'))));
  get diagnostics v = row_count;
  return v_n + v;
end;
$$;

-- Hourly orchestration run: existing evaluations first, then the preparation deadlines.
alter function private.olo_run_all(uuid, text) rename to olo_run_all_p8;
create function private.olo_run_all(p_company uuid, p_source text)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v jsonb := private.olo_run_all_p8(p_company, p_source); v_prep integer;
begin
  begin
    v_prep := private.preparation_alerts(p_company);
  exception when others then
    insert into public.olo_engine_errors(company_id, source, message) values (p_company, 'phase3:preparation_deadlines', left(sqlerrm, 500));
    v_prep := 0;
  end;
  return v || jsonb_build_object('preparation_alerts_changed', v_prep);
end;
$$;

create function public.preparation_planning(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; v_company uuid; v_rows jsonb; s public.preparation_lead_times; k text; v numeric;
  v_keys text[] := array['risk_buffer_hours','billet_allocation_hours','billet_casting_hours','billet_homogenization_hours','billet_purchase_lead_days','die_correction_hours'];
begin
  if p_command = 'deadlines.list' then
    a := private.olo_actor(private.olo_reader_roles());
    v_company := (a ->> 'company')::uuid;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.planned_start_at), '[]'::jsonb) into v_rows from private.preparation_deadlines(v_company) x;
    select * into s from public.preparation_lead_times where company_id = v_company;
    return jsonb_build_object('rows', v_rows, 'lead_times', coalesce(to_jsonb(s) - 'company_id' - 'updated_by', '{}'::jsonb),
      'preheat_soak_hours', (select max(ps.min_soak_minutes) / 60.0 from public.die_preheat_standards ps
        where ps.company_id = v_company and ps.is_active and ps.retired_at is null),
      'can_edit', (a ->> 'role') = any(private.olo_manager_roles()));
  elsif p_command = 'lead_times.set' then
    a := private.olo_actor(private.olo_manager_roles());
    v_company := (a ->> 'company')::uuid;
    if exists (select 1 from jsonb_object_keys(coalesce(p_payload, '{}'::jsonb)) x where x <> all(v_keys)) then
      raise exception 'Unknown lead time' using errcode = '22023';
    end if;
    foreach k in array v_keys loop
      if p_payload ? k and jsonb_typeof(p_payload -> k) not in ('number', 'null') then raise exception 'Lead times are numbers of hours or days' using errcode = '22023'; end if;
    end loop;
    select * into s from public.preparation_lead_times where company_id = v_company for update;
    insert into public.preparation_lead_times as t(company_id, risk_buffer_hours, billet_allocation_hours, billet_casting_hours, billet_homogenization_hours,
        billet_purchase_lead_days, die_correction_hours, updated_by, updated_at)
      values (v_company, (p_payload ->> 'risk_buffer_hours')::numeric, (p_payload ->> 'billet_allocation_hours')::numeric, (p_payload ->> 'billet_casting_hours')::numeric,
        (p_payload ->> 'billet_homogenization_hours')::numeric, (p_payload ->> 'billet_purchase_lead_days')::numeric, (p_payload ->> 'die_correction_hours')::numeric,
        (a ->> 'actor')::uuid, now())
      on conflict (company_id) do update set
        risk_buffer_hours = case when p_payload ? 'risk_buffer_hours' then excluded.risk_buffer_hours else t.risk_buffer_hours end,
        billet_allocation_hours = case when p_payload ? 'billet_allocation_hours' then excluded.billet_allocation_hours else t.billet_allocation_hours end,
        billet_casting_hours = case when p_payload ? 'billet_casting_hours' then excluded.billet_casting_hours else t.billet_casting_hours end,
        billet_homogenization_hours = case when p_payload ? 'billet_homogenization_hours' then excluded.billet_homogenization_hours else t.billet_homogenization_hours end,
        billet_purchase_lead_days = case when p_payload ? 'billet_purchase_lead_days' then excluded.billet_purchase_lead_days else t.billet_purchase_lead_days end,
        die_correction_hours = case when p_payload ? 'die_correction_hours' then excluded.die_correction_hours else t.die_correction_hours end,
        updated_by = excluded.updated_by, updated_at = now();
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (v_company, (a ->> 'actor')::uuid, 'preparation_lead_times.updated', 'preparation_lead_times', v_company,
      jsonb_build_object('before', coalesce(to_jsonb(s) - 'company_id' - 'updated_by' - 'updated_at', '{}'::jsonb), 'changes', p_payload));
    perform private.preparation_alerts(v_company);
    return public.preparation_planning('deadlines.list', '{}'::jsonb);
  end if;
  raise exception 'Unknown preparation command' using errcode = '22023';
end;
$$;

revoke all on function private.prep_status(numeric, timestamptz, numeric, timestamptz), private.preparation_deadlines(uuid, timestamptz),
  private.preparation_alerts(uuid), private.olo_run_all(uuid, text), private.olo_run_all_p8(uuid, text) from public, anon, authenticated;
revoke all on function public.preparation_planning(text, jsonb) from public, anon;
grant execute on function public.preparation_planning(text, jsonb) to authenticated;
commit;
