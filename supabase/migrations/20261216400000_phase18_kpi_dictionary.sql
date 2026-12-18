-- Phase 18 (§53): one canonical KPI dictionary.
--
-- lib/kpi/dictionary.ts defines every management KPI once with the twelve §53 fields; private.p18_kpi_dictionary()
-- mirrors its key, department, unit, calculation version, engine, money flag and minimum coverage, and
-- tests/phase18-kpi-unit.test.mjs keeps the two equal.
--
-- What changes for existing figures (calculation version P18.1, decision D-48):
--   * Shipped kg and on-time dispatch exclude returned and damaged shipments, as their definitions always said
--     (private.kpi_shipments counted them).
--   * Receivables count positive balances only; an overpayment is a customer credit, not a negative receivable.
--   * OEE availability and performance are measured from press run segments and the shift calendar when at least
--     95 % of completed press kg is covered; below that they say so instead of reporting a number.
--   * The KPI workspace takes every figure it shares with fs_kpi from the same computation, and the control tower's
--     order profitability uses the canonical one, so a KPI cannot differ between screens, the MIS pack, its PDF,
--     exports and the API.
-- New: twenty-nine department KPIs in private.p18_kpi_values, read through public.kpi_command.
-- No table is added and no row is changed.

-- 1. Shipments the dictionary counts: activated, moved, with positive packed kg; returned and damaged excluded.
create or replace function private.kpi_shipments(p_company uuid, p_from date, p_to date)
returns table(dispatch_id uuid, movement_date date, expected_dispatch_date date, net_kg numeric)
language sql stable security definer set search_path = public, private as $$
  select d.id, (d.actual_dispatched_at at time zone 'Asia/Kolkata')::date, o.expected_dispatch_date,
    coalesce((select sum(p.net_weight_kg) from public.packing_list_items p where p.company_id = p_company and p.dispatch_id = d.id), 0)
  from public.dispatches d join public.orders o on o.id = d.order_id and o.company_id = d.company_id
  where d.company_id = p_company and o.deleted_at is null and d.delivery_status not in ('pending', 'returned', 'damaged') and d.actual_dispatched_at is not null
    and (d.actual_dispatched_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    and exists (select 1 from public.packing_list_items p where p.company_id = p_company and p.dispatch_id = d.id and p.net_weight_kg > 0)
$$;
revoke all on function private.kpi_shipments(uuid, date, date) from public, anon, authenticated;

-- 2. The dictionary mirror.
create or replace function private.p18_kpi_dictionary()
returns table(key text, department text, unit text, version text, engine text, financial boolean, min_coverage numeric)
language sql immutable set search_path = pg_catalog as $$
  select * from (values
    ('rfq_conversion', 'sales', '%', 'P18.1', 'p18', false, null),
    ('quotation_turnaround', 'sales', 'hours', 'P18.1', 'p18', false, null),
    ('quotation_value', 'sales', 'INR', 'P18.1', 'p18', false, null),
    ('quote_win_rate', 'sales', '%', 'FS77.1', 'kpi_values', false, null),
    ('order_intake', 'sales', 'INR', 'FS77.1', 'kpi_values', false, null),
    ('contribution_margin', 'sales', '%', 'P18.1', 'p18', true, 95),
    ('followup_compliance', 'sales', '%', 'P18.1', 'p18', false, null),
    ('customer_retention', 'sales', '%', 'P18.1', 'p18', false, null),
    ('lost_business', 'sales', 'INR', 'P18.1', 'p18', false, null),
    ('cast_recovery', 'foundry', '%', 'P18.1', 'p18', false, 95),
    ('chemistry_first_pass', 'foundry', '%', 'P18.1', 'p18', false, null),
    ('dross_generation', 'foundry', '%', 'P18.1', 'p18', false, 95),
    ('foundry_energy_per_kg', 'foundry', 'kWh/kg', 'P18.1', 'p18', false, 95),
    ('billet_cost', 'foundry', 'INR/kg', 'P18.1', 'p18', true, null),
    ('metal_reconciliation', 'foundry', '%', 'P18.1', 'p18', false, 95),
    ('melt_loss_kg', 'foundry', 'kg', 'AP44.1', 'record', false, null),
    ('oee', 'production', '%', 'P18.1', 'kpi_values', false, 95),
    ('oee_availability', 'production', '%', 'P18.1', 'kpi_values', false, 95),
    ('oee_performance', 'production', '%', 'P18.1', 'kpi_values', false, 95),
    ('oee_quality', 'production', '%', 'FS77.1', 'kpi_values', false, null),
    ('kg_per_press_hour', 'production', 'kg/h', 'P18.1', 'p18', false, 95),
    ('recovery', 'production', '%', 'FS77.1', 'kpi_values', false, null),
    ('process_scrap_percent', 'production', '%', 'FS77.1', 'kpi_values', false, null),
    ('scrap_kg', 'production', 'kg', 'FS77.1', 'kpi_values', false, null),
    ('breakdown_downtime_hours', 'production', 'hours', 'P18.1', 'p18', false, null),
    ('schedule_adherence', 'production', '%', 'P18.1', 'p18', false, null),
    ('capacity_utilisation', 'production', '%', 'P18.1', 'p18', false, null),
    ('production_planned_kg', 'production', 'kg', 'FS77.1', 'kpi_values', false, null),
    ('production_completed_kg', 'production', 'kg', 'FS77.1', 'kpi_values', false, null),
    ('plan_attainment', 'production', '%', 'WS1030.1', 'workspace', false, null),
    ('kwh_per_tonne', 'production', 'kWh/t', 'FS77.1', 'kpi_values', false, null),
    ('die_life_kg', 'production', 'kg', 'FS77.1', 'kpi_values', false, null),
    ('held_jobs', 'production', 'count', 'WS1030.1', 'workspace', false, null),
    ('runtime_hours', 'production', 'hours', 'WS1030.1', 'workspace', false, null),
    ('meter_paused_hours', 'production', 'hours', 'WS1030.1', 'workspace', false, null),
    ('energy_kwh', 'production', 'kWh', 'WS1030.1', 'workspace', false, null),
    ('open_meter_runs', 'production', 'count', 'WS1030.1', 'workspace', false, null),
    ('recoverable_scrap_kg', 'production', 'kg', 'AP44.1', 'record', false, null),
    ('die_usage', 'production', 'kg', 'AP44.1', 'record', false, null),
    ('first_pass_yield', 'quality', '%', 'P18.1', 'p18', false, 95),
    ('rejection_rate', 'quality', '%', 'P18.1', 'p18', false, null),
    ('quality_pass', 'quality', '%', 'WS1030.1', 'workspace', false, null),
    ('process_capability', 'quality', '%', 'P18.1', 'p18', false, null),
    ('complaints', 'quality', 'count', 'P18.1', 'p18', false, null),
    ('rework_decisions', 'quality', 'count', 'P18.1', 'p18', false, null),
    ('ncr_closure_days', 'quality', 'days', 'P18.1', 'p18', false, null),
    ('traceability_completeness', 'quality', '%', 'P18.1', 'p18', false, null),
    ('qc_rejected_kg', 'quality', 'kg', 'FS77.1', 'kpi_values', false, null),
    ('mtbf_hours', 'maintenance', 'hours', 'P18.1', 'p18', false, null),
    ('mttr_hours', 'maintenance', 'hours', 'P18.1', 'p18', false, null),
    ('pm_compliance', 'maintenance', '%', 'P18.1', 'p18', false, null),
    ('breakdown_count', 'maintenance', 'count', 'P18.1', 'p18', false, null),
    ('maintenance_cost', 'maintenance', 'INR', 'P18.1', 'p18', true, null),
    ('stock_accuracy', 'inventory', '%', 'P18.1', 'p18', false, null),
    ('stock_turnover', 'inventory', 'count', 'P18.1', 'p18', false, null),
    ('stock_ageing', 'inventory', '%', 'P18.1', 'p18', false, null),
    ('stockouts', 'inventory', 'count', 'P18.1', 'p18', false, null),
    ('low_stock', 'inventory', 'count', 'WS1030.1', 'workspace', false, null),
    ('reserved_kg', 'inventory', 'kg', 'P18.1', 'p18', false, null),
    ('count_variance_kg', 'inventory', 'kg', 'P18.1', 'p18', false, null),
    ('working_capital', 'inventory', 'INR', 'P18.1', 'p18', true, null),
    ('receivables_outstanding', 'finance', 'INR', 'P18.1', 'kpi_values', true, null),
    ('receivables_overdue', 'finance', 'INR', 'P18.1', 'kpi_values', true, null),
    ('receivables_over_90', 'finance', '%', 'P18.1', 'p18', true, null),
    ('dso_days', 'finance', 'days', 'P18.1', 'kpi_values', true, null),
    ('collection_efficiency', 'finance', '%', 'P18.1', 'p18', true, null),
    ('cash_forecast_accuracy', 'finance', '%', 'P18.1', 'p18', true, null),
    ('order_profitability', 'finance', '%', 'P18.1', 'p18', true, 95),
    ('contribution_per_kg', 'finance', 'INR/kg', 'P18.1', 'p18', true, 95),
    ('metal_exposure_kg', 'finance', 'kg', 'P18.1', 'p18', true, null),
    ('collections', 'finance', 'INR', 'FS77.1', 'kpi_values', true, null),
    ('invoiced_value', 'finance', 'INR', 'FS77.1', 'kpi_values', true, null),
    ('invoiced_gross', 'finance', 'INR', 'WS1030.1', 'workspace', true, null),
    ('overdue_invoices', 'finance', 'count', 'WS1030.1', 'workspace', true, null),
    ('conversion_cost_per_tonne', 'finance', 'INR/t', 'FS12.1', 'kpi_values', true, null),
    ('otif', 'logistics', '%', 'FS77.1', 'kpi_values', false, null),
    ('shipped_kg', 'logistics', 'kg', 'P18.1', 'kpi_values', false, null),
    ('on_time_dispatch', 'logistics', '%', 'P18.1', 'kpi_values', false, null),
    ('loading_accuracy', 'logistics', '%', 'P18.1', 'p18', false, null),
    ('freight_per_kg', 'logistics', 'INR/kg', 'P18.1', 'p18', true, 95),
    ('dispatch_turnaround', 'logistics', 'hours', 'P18.1', 'p18', false, null),
    ('delivery_discrepancies', 'logistics', '%', 'P18.1', 'p18', false, null),
    ('unbilled_dispatches', 'logistics', 'count', 'WS1030.1', 'workspace', false, null),
    ('shipment_evidence_gaps', 'logistics', 'count', 'WS1030.1', 'workspace', false, null),
    ('orders_created', 'sales', 'count', 'WS1030.1', 'workspace', false, null),
    ('quotes_issued', 'sales', 'count', 'WS1030.1', 'workspace', false, null),
    ('active_orders', 'sales', 'count', 'WS1030.1', 'workspace', false, null),
    ('delayed_orders', 'sales', 'count', 'WS1030.1', 'workspace', false, null)

  ) d(key, department, unit, version, engine, financial, min_coverage)
$$;
revoke all on function private.p18_kpi_dictionary() from public, anon, authenticated;

-- Departments a role may read (lib/kpi/dictionary.ts KPI_ROLE_DEPARTMENTS). Money figures need a finance role too.
create or replace function private.p18_kpi_departments(p_role text) returns text[]
language sql immutable set search_path = pg_catalog as $$
  select case p_role
    when 'owner' then array['sales', 'foundry', 'production', 'quality', 'maintenance', 'inventory', 'finance', 'logistics']
    when 'admin' then array['sales', 'foundry', 'production', 'quality', 'maintenance', 'inventory', 'finance', 'logistics']
    when 'accounts' then array['sales', 'inventory', 'finance', 'logistics']
    when 'sales_manager' then array['sales', 'logistics']
    when 'production_manager' then array['foundry', 'production', 'quality', 'maintenance', 'inventory']
    when 'factory_manager' then array['foundry', 'production', 'quality', 'maintenance', 'inventory', 'logistics']
    when 'inventory_manager' then array['inventory', 'logistics']
    when 'dispatch_manager' then array['logistics']
    when 'quality' then array['production', 'quality']
    else array[]::text[] end
$$;
revoke all on function private.p18_kpi_departments(text) from public, anon, authenticated;

create or replace function private.p18_min(p_key text) returns numeric
language sql immutable set search_path = pg_catalog, private as $$
  select d.min_coverage from private.p18_kpi_dictionary() d where d.key = p_key
$$;
revoke all on function private.p18_min(text) from public, anon, authenticated;

-- A figure measured on too little of its population is not reported as reliable.
create or replace function private.p18_gate(p_item jsonb, p_coverage numeric, p_min numeric) returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select case when p_item ->> 'status' = 'measured' and p_min is not null and (p_coverage is null or p_coverage < p_min)
    then p_item || jsonb_build_object('value', null, 'status', 'insufficient_coverage', 'coverage', p_coverage,
      'note', 'Measured on ' || coalesce(p_coverage::text, '0') || ' % of its population; at least ' || p_min || ' % is needed before the figure is reliable.')
    else p_item || jsonb_build_object('coverage', p_coverage) end
$$;
revoke all on function private.p18_gate(jsonb, numeric, numeric) from public, anon, authenticated;

create or replace function private.p18_unavailable(p_unit text) returns jsonb
language sql immutable set search_path = pg_catalog, private as $$
  select private.kpi_item(null, null, null, p_unit, 'unavailable', 'This figure could not be read. The other figures are unaffected.')
$$;
revoke all on function private.p18_unavailable(text) from public, anon, authenticated;

-- 3. OEE availability and performance, and kg per press-hour, from press run segments and the shift calendar.
--    Run time is the segments' time less recorded press stops and breakdowns on the same press (multiranges, so
--    overlapping stops are not subtracted twice). Performance needs a standard rate on every segment of a job.
create or replace function private.p18_oee(p_company uuid, p_from date, p_to date, p_quality jsonb)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, private as $$
declare
  v_start timestamptz := p_from::timestamp at time zone 'Asia/Kolkata';
  v_end timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Kolkata';
  r record; p record; jb record; v_cov numeric; v_rate_cov numeric; a jsonb; pf jsonb; kph jsonb; o jsonb; v_weak jsonb;
begin
  -- Coverage: share of completed kg whose job has a closed run segment; for performance, also a standard rate on each.
  select coalesce(sum(j.actual_kg), 0) total,
    coalesce(sum(j.actual_kg) filter (where exists (select 1 from public.press_run_segments s
      where s.company_id = p_company and s.production_job_id = j.job_id and s.ends_at is not null)), 0) covered,
    coalesce(sum(j.actual_kg) filter (where exists (select 1 from public.press_run_segments s
      where s.company_id = p_company and s.production_job_id = j.job_id and s.ends_at is not null)
      and not exists (select 1 from public.press_run_segments s
      where s.company_id = p_company and s.production_job_id = j.job_id and (s.ends_at is null or s.standard_kg_per_hour is null))), 0) rated
    into r from private.kpi_completed_jobs(p_company, p_from, p_to) j;
  v_cov := case when r.total > 0 then round(r.covered * 100 / r.total, 1) end;
  v_rate_cov := case when r.total > 0 then round(r.rated * 100 / r.total, 1) end;

  with seg as (
    select s.machine_id, tstzrange(greatest(s.starts_at, v_start), least(s.ends_at, v_end)) span
    from public.press_run_segments s
    where s.company_id = p_company and s.ends_at is not null and s.starts_at < v_end and s.ends_at > v_start),
  stops as (
    select x.machine_id, tstzrange(greatest(x.starts_at, v_start), least(coalesce(x.ends_at, v_end), v_end)) span
    from public.press_stops x where x.company_id = p_company and x.starts_at < v_end and coalesce(x.ends_at, v_end) > v_start
    union all
    select l.machine_ref_id, tstzrange(greatest(l.start_time, v_start), least(coalesce(l.end_time, l.resolved_at, v_end), v_end))
    from public.breakdown_logs l where l.company_id = p_company and l.machine_ref_id is not null and l.start_time is not null
      and l.start_time < v_end and coalesce(l.end_time, l.resolved_at, v_end) > v_start),
  per_press as (
    select g.machine_id, range_agg(g.span) - coalesce((select range_agg(t.span) from stops t where t.machine_id = g.machine_id and not isempty(t.span)),
      '{}'::tstzmultirange) productive
    from seg g where not isempty(g.span) group by g.machine_id),
  run as (select coalesce(sum(extract(epoch from upper(x) - lower(x)) / 3600), 0) h from per_press pp cross join lateral unnest(pp.productive) x),
  presses as (select machine_id from per_press),
  days as (
    select g::date d from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g
    where not exists (select 1 from public.factory_calendar_exceptions x where x.company_id = p_company and x.removed_at is null
      and x.kind in ('holiday', 'shutdown') and g::date between x.date_from and x.date_to)),
  planned as (
    select sum(extract(epoch from (c.ends_local - c.starts_local)) / 3600 + case when c.ends_local < c.starts_local then 24 else 0 end) h
    from days join public.factory_shift_capacities c on c.company_id = p_company and c.weekday = extract(isodow from days.d)
    where c.machine_id in (select presses.machine_id from presses))
  select (select run.h from run) run_h, (select coalesce(planned.h, 0) from planned) plan_h,
    (select count(*) from presses where not exists (select 1 from public.factory_shift_capacities c
      where c.company_id = p_company and c.machine_id = presses.machine_id)) uncalendared,
    (select count(*) from presses) presses
    into p;
  a := case
    when p.presses = 0 then private.kpi_item(null, 0, null, '%', 'not_captured', 'No press run segment in the period.')
    when p.uncalendared > 0 then private.kpi_item(null, round(p.run_h, 2), null, '%', 'not_captured', p.uncalendared || ' press(es) ran without a shift calendar.')
    when p.plan_h <= 0 then private.kpi_item(null, round(p.run_h, 2), 0, '%', 'not_captured', 'No planned shift hours in the period.')
    else private.kpi_ratio(round(p.run_h, 2), round(p.plan_h, 2), '%', null) end;

  -- Per job: productive hours are its segments less stops and breakdowns on its press; only jobs whose segments are all
  -- closed and rated count toward performance and kg per press-hour.
  with jobs as (
    select j.job_id, j.actual_kg from private.kpi_completed_jobs(p_company, p_from, p_to) j
    where exists (select 1 from public.press_run_segments s where s.company_id = p_company and s.production_job_id = j.job_id)
      and not exists (select 1 from public.press_run_segments s where s.company_id = p_company and s.production_job_id = j.job_id
        and (s.ends_at is null or s.standard_kg_per_hour is null))),
  seg as (
    select s.production_job_id job_id, s.machine_id, s.standard_kg_per_hour rate, tstzrange(s.starts_at, s.ends_at) span
    from public.press_run_segments s join jobs on jobs.job_id = s.production_job_id where s.company_id = p_company),
  cut as (
    select g.job_id, g.rate, tstzmultirange(g.span) - coalesce((select range_agg(t.span) from (
        select tstzrange(x.starts_at, coalesce(x.ends_at, upper(g.span))) span from public.press_stops x
        where x.company_id = p_company and x.machine_id = g.machine_id and x.starts_at < upper(g.span) and coalesce(x.ends_at, upper(g.span)) > lower(g.span)
        union all
        select tstzrange(l.start_time, coalesce(l.end_time, l.resolved_at, upper(g.span))) from public.breakdown_logs l
        where l.company_id = p_company and l.machine_ref_id = g.machine_id and l.start_time is not null
          and l.start_time < upper(g.span) and coalesce(l.end_time, l.resolved_at, upper(g.span)) > lower(g.span)) t where not isempty(t.span)),
      '{}'::tstzmultirange) productive
    from seg g),
  hours as (
    select c.job_id, sum(extract(epoch from upper(x) - lower(x)) / 3600) h, sum(extract(epoch from upper(x) - lower(x)) / 3600 * c.rate) std_kg
    from cut c cross join lateral unnest(c.productive) x group by c.job_id)
  select coalesce(sum(j.actual_kg), 0) kg, coalesce(sum(h.std_kg), 0) std_kg, coalesce(sum(h.h), 0) h, count(*) jobs into jb
  from jobs j left join hours h on h.job_id = j.job_id;
  pf := case when jb.std_kg > 0 then private.kpi_ratio(jb.kg, round(jb.std_kg, 3), '%', null)
    else private.kpi_item(null, jb.kg, 0, '%', 'not_captured', 'No completed job with closed, rated run segments in the period.') end;
  kph := case when jb.h > 0 then private.kpi_item(round(jb.kg / jb.h, 2), jb.kg, round(jb.h, 2), 'kg/h', 'measured')
    else private.kpi_item(null, jb.kg, 0, 'kg/h', 'not_captured', 'No completed job with closed, rated run segments in the period.') end;

  a := private.p18_gate(a, v_cov, private.p18_min('oee_availability'));
  pf := private.p18_gate(pf, v_rate_cov, private.p18_min('oee_performance'));
  kph := private.p18_gate(kph, v_rate_cov, private.p18_min('kg_per_press_hour'));
  if a ->> 'status' = 'measured' and pf ->> 'status' = 'measured' and p_quality ->> 'status' = 'measured' then
    o := private.kpi_item(round((a ->> 'value')::numeric * (pf ->> 'value')::numeric * (p_quality ->> 'value')::numeric / 10000, 2), null, null, '%', 'measured',
      'Availability ' || (a ->> 'value') || ' % × performance ' || (pf ->> 'value') || ' % × quality ' || (p_quality ->> 'value') || ' %.');
  else
    v_weak := case when a ->> 'status' <> 'measured' then a when pf ->> 'status' <> 'measured' then pf else p_quality end;
    o := private.kpi_item(null, null, null, '%', coalesce(v_weak ->> 'status', 'not_captured'),
      'OEE needs availability, performance and quality all measured. ' || coalesce(v_weak ->> 'note', ''));
  end if;
  return jsonb_build_object('oee_availability', a, 'oee_performance', pf, 'oee', o || jsonb_build_object('coverage', least(v_cov, v_rate_cov)), 'kg_per_press_hour', kph);
end;
$$;
revoke all on function private.p18_oee(uuid, date, date, jsonb) from public, anon, authenticated;

-- 4. The shared KPI path, with the receivables correction (positive balances only).
create or replace function private.kpi_values_base(p_company uuid, p_from date, p_to date, p_finance boolean)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v jsonb := '{}'::jsonb;
  s record; j record; q record; f record; e record; dl record; otif jsonb;
  v_dso_from date := p_to - 89;
begin
  select coalesce(sum(net_kg), 0) shipped, count(*) filter (where expected_dispatch_date is not null) decided,
    count(*) filter (where expected_dispatch_date is not null and movement_date <= expected_dispatch_date) on_time
    into s from private.kpi_shipments(p_company, p_from, p_to);
  v := v || jsonb_build_object(
    'shipped_kg', private.kpi_item(s.shipped, null, null, 'kg', 'measured'),
    'on_time_dispatch', private.kpi_ratio(s.on_time, s.decided, '%', 'No activated shipment in the period had an expected dispatch date.'));

  v := v || jsonb_build_object(
    'production_planned_kg', private.kpi_item((select coalesce(sum(planned_quantity_kg), 0) from public.production_jobs
      where company_id = p_company and planned_date between p_from and p_to and status <> 'cancelled'), null, null, 'kg', 'measured'),
    'production_completed_kg', private.kpi_item((select coalesce(sum(actual_kg), 0) from private.kpi_completed_jobs(p_company, p_from, p_to)), null, null, 'kg', 'measured'));

  -- Recovery (= yield; one measure): good output / billet input, only when every completed job has billet input.
  select count(*) jobs, count(*) filter (where input_kg <= 0 or actual_kg - rejected_kg < 0) missing,
    coalesce(sum(actual_kg - rejected_kg) filter (where input_kg > 0 and actual_kg - rejected_kg >= 0), 0) good,
    coalesce(sum(input_kg) filter (where input_kg > 0 and actual_kg - rejected_kg >= 0), 0) input,
    coalesce(sum(actual_kg), 0) output, coalesce(sum(rejected_kg), 0) rejected,
    coalesce(sum(process_scrap_kg) filter (where input_kg > 0), 0) process_scrap
    into j from private.kpi_completed_jobs(p_company, p_from, p_to);
  v := v || jsonb_build_object(
    'recovery', case when j.jobs = 0 then private.kpi_item(null, 0, 0, '%', 'not_captured', 'No job was completed in the period.')
      when j.missing > 0 then private.kpi_item(null, j.good, j.input, '%', 'not_captured', j.missing || ' completed job(s) have no issued billet input.')
      else private.kpi_ratio(j.good, j.input, '%', 'No billet input recorded.') end || jsonb_build_object('jobs', j.jobs, 'missing_jobs', j.missing),
    'process_scrap_percent', case when j.jobs = 0 or j.input = 0 then private.kpi_item(null, j.process_scrap, j.input, '%', 'not_captured', 'No completed job with billet input in the period.')
      else private.kpi_ratio(j.process_scrap, j.input, '%', null) end,
    'qc_rejected_kg', private.kpi_item(j.rejected, null, null, 'kg', 'measured'),
    'scrap_kg', private.kpi_item((select coalesce(sum(r.weight_kg), 0) from public.scrap_records r
      where r.company_id = p_company and (r.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and not exists (select 1 from public.scrap_record_reversals x where x.company_id = p_company and x.scrap_record_id = r.id)), null, null, 'kg', 'measured'),
    -- OEE: only the quality part has data today. Availability needs press run and stop capture (FS-15); performance
    -- needs an approved ideal rate per press and profile. Neither is invented here.
    'oee_quality', case when j.output > 0 then private.kpi_ratio(j.output - j.rejected, j.output, '%', null)
      else private.kpi_item(null, 0, 0, '%', 'not_captured', 'No completed output in the period.') end,
    'oee_availability', private.kpi_item(null, null, null, '%', 'not_measurable', 'Needs press run and stop time from the press-side terminal (FS-15).'),
    'oee_performance', private.kpi_item(null, null, null, '%', 'not_measurable', 'Needs an approved ideal output rate per press and profile.'),
    'oee', private.kpi_item(null, null, null, '%', 'not_measurable', 'OEE = availability x performance x quality; availability and performance are not measurable yet.'),
    'conversion_cost_per_tonne', private.kpi_item(null, null, null, 'INR/t', 'not_measurable', 'Needs actual job costing (FS-12).'));

  -- kWh per tonne: electricity readings in the period / completed tonnes.
  select coalesce(sum(consumption), 0) kwh, count(*) n into e from public.energy_readings
    where company_id = p_company and reading_date between p_from and p_to
      and (lower(coalesce(energy_type, '')) in ('electricity', 'electric', 'power') or lower(coalesce(unit, '')) = 'kwh');
  v := v || jsonb_build_object('kwh_per_tonne', case
    when e.n = 0 then private.kpi_item(null, 0, null, 'kWh/t', 'not_captured', 'No electricity reading in the period.')
    when coalesce((v -> 'production_completed_kg' ->> 'value')::numeric, 0) <= 0 then private.kpi_item(null, e.kwh, 0, 'kWh/t', 'not_captured', 'No completed output in the period.')
    else private.kpi_item(round(e.kwh / ((v -> 'production_completed_kg' ->> 'value')::numeric / 1000), 2), e.kwh, (v -> 'production_completed_kg' ->> 'value')::numeric / 1000, 'kWh/t', 'measured') end);

  -- Quote win rate: converted / quotes past internal review, dated in the period.
  select count(*) filter (where status not in ('draft', 'internal_review')) eligible, count(*) filter (where status = 'converted_to_order') converted into q
    from public.quotes where company_id = p_company and deleted_at is null
      and coalesce(quote_date, (created_at at time zone 'Asia/Kolkata')::date) between p_from and p_to;
  v := v || jsonb_build_object('quote_win_rate', private.kpi_ratio(q.converted, q.eligible, '%', 'No quotation past internal review was dated in the period.'));

  -- Die life: median kg produced by the dies retired (status dead); the population is stated.
  select count(*) n, percentile_cont(0.5) within group (order by total_production_kg) median into dl
    from public.dies where company_id = p_company and die_status = 'dead' and coalesce(total_production_kg, 0) > 0;
  v := v || jsonb_build_object('die_life_kg', case when dl.n = 0 then private.kpi_item(null, null, 0, 'kg', 'not_captured', 'No retired die with recorded production yet.')
    else private.kpi_item(round(dl.median::numeric, 0), null, dl.n, 'kg', 'measured', 'Median of ' || dl.n || ' retired die(s).') end);

  otif := private.fs4_otif_summary(p_company, p_from, p_to);
  v := v || jsonb_build_object('otif', case when coalesce((otif ->> 'due')::int, 0) = 0
    then private.kpi_item(null, 0, 0, '%', 'not_captured', 'No order line had its first promise fall due in the period.')
    else private.kpi_ratio((otif ->> 'otif')::numeric, (otif ->> 'due')::numeric, '%', null) end);

  if p_finance then
    select
      (select coalesce(sum(order_value), 0) from public.orders where company_id = p_company and deleted_at is null and current_stage <> 'cancelled' and order_date between p_from and p_to) intake,
      (select coalesce(sum(case when payment_type = 'REFUND' then -amount else amount end), 0) from public.payments
        where company_id = p_company and payment_status = 'PAID' and payment_method <> 'credit_note' and payment_date between p_from and p_to) collected,
      (select coalesce(sum(greatest(balance_due, 0)), 0) from public.invoices where company_id = p_company and deleted_at is null and status in ('generated', 'sent', 'partially_paid', 'overdue')) receivable,
      (select coalesce(sum(balance_due), 0) from public.invoices where company_id = p_company and deleted_at is null and status in ('generated', 'sent', 'partially_paid', 'overdue') and balance_due > 0 and due_date < p_to) overdue,
      (select coalesce(sum(grand_total), 0) from public.invoices where company_id = p_company and deleted_at is null
        and status in ('generated', 'sent', 'partially_paid', 'paid', 'overdue', 'credited') and invoice_date between v_dso_from and p_to)
        - (select coalesce(sum(grand_total), 0) from public.credit_notes where company_id = p_company and status = 'issued' and credit_date between v_dso_from and p_to) invoiced90
      into f;
    v := v || jsonb_build_object(
      'order_intake', private.kpi_item(f.intake, null, null, 'INR', 'measured'),
      'collections', private.kpi_item(f.collected, null, null, 'INR', 'measured'),
      'receivables_outstanding', private.kpi_item(f.receivable, null, null, 'INR', 'measured'),
      'receivables_overdue', private.kpi_item(f.overdue, null, null, 'INR', 'measured'),
      'dso_days', case when f.invoiced90 > 0 then private.kpi_item(round(f.receivable / (f.invoiced90 / 90.0), 1), f.receivable, round(f.invoiced90 / 90.0, 2), 'days', 'measured', 'Outstanding / average daily net invoicing over the 90 days to ' || p_to || '.')
        else private.kpi_item(null, f.receivable, 0, 'days', 'not_captured', 'Nothing invoiced in the 90 days to ' || p_to || '.') end);
  end if;
  return v || jsonb_build_object('_period', jsonb_build_object('from', p_from, 'to', p_to, 'finance', p_finance));
end;
$$;
revoke all on function private.kpi_values_base(uuid, date, date, boolean) from public, anon, authenticated;

create or replace function private.kpi_values(p_company uuid, p_from date, p_to date, p_finance boolean)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v jsonb := private.kpi_values_base(p_company, p_from, p_to, p_finance); v_inv numeric; v_cn numeric;
begin
  -- Internal cost: finance roles only, like every other money figure here.
  v := v - 'conversion_cost_per_tonne';
  if p_finance then
    v := v || jsonb_build_object('conversion_cost_per_tonne', private.fs12_conversion_kpi(p_company, p_from, p_to));
    -- Net invoicing: invoices dated in the period (the analytics statuses) less credit notes issued in the period.
    select coalesce(sum(grand_total), 0) into v_inv from public.invoices where company_id = p_company and deleted_at is null
      and status in ('generated', 'sent', 'partially_paid', 'paid', 'overdue', 'credited') and invoice_date between p_from and p_to;
    select coalesce(sum(grand_total), 0) into v_cn from public.credit_notes where company_id = p_company and status = 'issued' and credit_date between p_from and p_to;
    v := v || jsonb_build_object('invoiced_value', private.kpi_item(v_inv - v_cn, v_inv, v_cn, 'INR', 'measured', 'Invoices (numerator) less credit notes (denominator) dated in the period.'));
  end if;
  -- Phase 18: OEE availability and performance are measured when the press run segments cover the output.
  v := v || (private.p18_oee(p_company, p_from, p_to, v -> 'oee_quality') - 'kg_per_press_hour');
  return v;
end;
$$;
revoke all on function private.kpi_values(uuid, date, date, boolean) from public, anon, authenticated;

-- 5. Shared helpers the KPI workspace also reads, so the two cannot disagree.
create or replace function private.p18_rework(p_company uuid, p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = pg_catalog, private as $$
  select private.kpi_item(count(*), null, null, 'count', 'measured') from public.quality_inspections q
  where q.company_id = p_company and q.status = 'rework'
    and coalesce((q.inspection_date at time zone 'Asia/Kolkata')::date, (q.created_at at time zone 'Asia/Kolkata')::date) between p_from and p_to
$$;
revoke all on function private.p18_rework(uuid, date, date) from public, anon, authenticated;

create or replace function private.p18_stockouts(p_company uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, private as $$
  select case when count(*) filter (where i.current_stock is null) > 0
    then private.kpi_item(null, count(*) filter (where i.current_stock <= 0), count(*), 'count', 'not_captured',
      count(*) filter (where i.current_stock is null) || ' active item(s) have no stock observation.')
    else private.kpi_item(count(*) filter (where i.current_stock <= 0), null, null, 'count', 'measured') end
  from public.inventory_items i where i.company_id = p_company and i.is_active
$$;
revoke all on function private.p18_stockouts(uuid) from public, anon, authenticated;

-- Job costing: contribution margin, order profitability and contribution per kg over jobs with ACTUAL cost evidence.
-- private.p11_profit counts jobs costed at standard or estimated rates as evidenced; they are excluded here, with the
-- same rule p11_profit uses to flag them, so an estimate is never reported as an actual margin.
create or replace function private.p18_profit(p_company uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, private as $$
declare f record; v_cov numeric; v_none jsonb; v_overhead numeric;
begin
  select s.overhead_per_kg into v_overhead from private.p11_settings(p_company) s;
  with j as (
    select c.*, (c.metal_basis ~* '(standard|estimate)' or c.conversion_basis ~* '(standard|estimate)' or c.finishing_basis ~* '(standard|estimate)'
        or c.packing_basis ~* '(standard|profile packing rate|estimate)' or c.die_basis ~* '(standard|estimate)') estimated
    from private.fs12_job_costs(p_company, p_from, p_to, null) c),
  actual as (select * from j where j.complete and j.revenue is not null and not j.estimated)
  select (select count(*) from j) jobs, (select count(*) from actual) evidenced, (select count(*) from j where j.complete and j.revenue is not null and j.estimated) estimated,
    (select sum(revenue) from actual) revenue,
    (select sum(revenue - (coalesce(metal_cost, 0) + coalesce(energy_cost, 0) + coalesce(finishing_cost, 0) + coalesce(packing_cost, 0) + coalesce(freight_cost, 0)
      + coalesce(other_cost, 0) - coalesce(scrap_credit, 0))) from actual) contribution,
    (select sum(revenue - (coalesce(metal_cost, 0) + coalesce(energy_cost, 0) + coalesce(finishing_cost, 0) + coalesce(packing_cost, 0) + coalesce(freight_cost, 0)
      + coalesce(other_cost, 0) - coalesce(scrap_credit, 0)) - coalesce(conversion_cost, 0) - coalesce(die_cost, 0)) from actual) gross,
    (select sum(good_kg) from actual) good_kg
    into f;
  if f.jobs = 0 then
    v_none := private.kpi_item(null, 0, 0, '%', 'not_captured', 'No job was completed in the period.');
    return jsonb_build_object('contribution_margin', v_none, 'order_profitability', v_none,
      'contribution_per_kg', v_none || jsonb_build_object('unit', 'INR/kg'));
  end if;
  v_cov := round(f.evidenced * 100.0 / f.jobs, 1);
  return jsonb_build_object(
    'contribution_margin', private.p18_gate(case when coalesce(f.revenue, 0) > 0 then private.kpi_ratio(round(f.contribution, 2), round(f.revenue, 2), '%', null)
      else private.kpi_item(null, f.contribution, f.revenue, '%', 'not_captured', 'No job with actual cost evidence and revenue in the period.') end,
      v_cov, private.p18_min('contribution_margin')) || jsonb_build_object('estimated_jobs', f.estimated),
    'order_profitability', private.p18_gate(case
      when coalesce(f.revenue, 0) <= 0 then private.kpi_item(null, null, f.revenue, '%', 'not_captured', 'No job with actual cost evidence and revenue in the period.')
      when v_overhead is null then private.kpi_item(null, null, f.revenue, '%', 'not_captured', 'No overhead rate per kg is set for job costing.')
      else private.kpi_ratio(round(f.gross - coalesce(f.good_kg, 0) * v_overhead, 2), round(f.revenue, 2), '%', null) end,
      v_cov, private.p18_min('order_profitability')) || jsonb_build_object('estimated_jobs', f.estimated),
    'contribution_per_kg', private.p18_gate(case when coalesce(f.good_kg, 0) > 0
      then private.kpi_item(round(f.contribution / f.good_kg, 2), round(f.contribution, 2), f.good_kg, 'INR/kg', 'measured')
      else private.kpi_item(null, f.contribution, 0, 'INR/kg', 'not_captured', 'No good kg with actual cost evidence in the period.') end,
      v_cov, private.p18_min('contribution_per_kg')) || jsonb_build_object('estimated_jobs', f.estimated));
end;
$$;
revoke all on function private.p18_profit(uuid, date, date) from public, anon, authenticated;

-- 6. The §53 department KPIs. Each block stands alone: a figure that cannot be read says so and the rest still show.
create or replace function private.p18_kpi_values(p_company uuid, p_from date, p_to date, p_role text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, private as $$
declare
  tz constant text := 'Asia/Kolkata';
  v_start timestamptz := p_from::timestamp at time zone 'Asia/Kolkata';
  v_end timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Kolkata';
  v_today date := private.business_today();
  v_depts text[] := private.p18_kpi_departments(p_role);
  v_finance boolean := p_role in ('owner', 'admin', 'accounts');
  k jsonb := private.kpi_values(p_company, p_from, p_to, true);
  v jsonb := '{}'::jsonb; out jsonb := '{}'::jsonb; item jsonb; x record; y record; d record; c jsonb; v_cov numeric;
begin
  -- Sales ─────────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    select count(*) n, count(*) filter (where q.status = 'converted_to_order') won into x
    from public.quote_enquiries e left join public.quotes q on q.id = e.quote_id and q.company_id = p_company and q.deleted_at is null
    where e.company_id = p_company and e.status <> 'draft' and (e.created_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('rfq_conversion', private.kpi_ratio(x.won, x.n, '%', 'No enquiry was received in the period.'));
  exception when others then v := v || jsonb_build_object('rfq_conversion', private.p18_unavailable('%'));
  end;
  begin
    select count(*) n, percentile_cont(0.5) within group (order by extract(epoch from (q.sent_at - q.created_at)) / 3600) med,
      coalesce(sum(q.total_before_gst), 0) value into x
    from public.quotes q where q.company_id = p_company and q.deleted_at is null and q.sent_at is not null and q.sent_at >= q.created_at
      and (q.sent_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object(
      'quotation_turnaround', case when x.n = 0 then private.kpi_item(null, null, 0, 'hours', 'not_captured', 'No quotation was sent in the period.')
        else private.kpi_item(round(x.med::numeric, 1), null, x.n, 'hours', 'measured', 'Median of ' || x.n || ' quotation(s).') end,
      'quotation_value', private.kpi_item(x.value, null, x.n, 'INR', 'measured'));
  exception when others then v := v || jsonb_build_object('quotation_turnaround', private.p18_unavailable('hours'), 'quotation_value', private.p18_unavailable('INR'));
  end;
  begin
    v := v || private.p18_profit(p_company, p_from, p_to);
  exception when others then v := v || jsonb_build_object('contribution_margin', private.p18_unavailable('%'),
    'order_profitability', private.p18_unavailable('%'), 'contribution_per_kg', private.p18_unavailable('INR/kg'));
  end;
  begin
    select count(*) n, count(*) filter (where s.status = 'done' and (s.done_at at time zone tz)::date <= s.due_date) on_time into x
    from public.quote_followup_steps s where s.company_id = p_company and s.status <> 'stopped' and s.due_date between p_from and least(p_to, v_today);
    v := v || jsonb_build_object('followup_compliance', private.kpi_ratio(x.on_time, x.n, '%', 'No follow-up step fell due in the period.'));
  exception when others then v := v || jsonb_build_object('followup_compliance', private.p18_unavailable('%'));
  end;
  begin
    with o as (select o.customer_id, o.order_date from public.orders o join public.customers cu on cu.id = o.customer_id and cu.company_id = p_company and cu.deleted_at is null
      where o.company_id = p_company and o.deleted_at is null and o.current_stage <> 'cancelled' and o.order_date between p_to - 729 and p_to),
    earlier as (select distinct customer_id from o where order_date <= p_to - 365)
    select count(*) n, count(*) filter (where exists (select 1 from o where o.customer_id = earlier.customer_id and o.order_date > p_to - 365)) kept into x from earlier;
    v := v || jsonb_build_object('customer_retention', private.kpi_ratio(x.kept, x.n, '%', 'No customer ordered in the earlier twelve-month window.'));
  exception when others then v := v || jsonb_build_object('customer_retention', private.p18_unavailable('%'));
  end;
  begin
    select coalesce(sum(q.total_before_gst), 0) value, count(*) n into x from public.quotes q
    where q.company_id = p_company and q.deleted_at is null and (
      (q.status = 'customer_rejected' and coalesce((q.customer_decision_at at time zone tz)::date, (q.updated_at at time zone tz)::date) between p_from and p_to)
      or (q.status = 'expired' and q.valid_until between p_from and p_to));
    v := v || jsonb_build_object('lost_business', private.kpi_item(x.value, null, x.n, 'INR', 'measured', x.n || ' quotation(s) rejected or expired.'));
  exception when others then v := v || jsonb_build_object('lost_business', private.p18_unavailable('INR'));
  end;

  -- Foundry ───────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    select count(*) n,
      count(*) filter (where r.measured_good_weight_kg is not null) weighed,
      coalesce(sum(r.measured_good_weight_kg) filter (where r.measured_good_weight_kg is not null), 0) good,
      coalesce(sum(r.charged_kg) filter (where r.measured_good_weight_kg is not null), 0) good_charge,
      count(*) filter (where r.dross_kg is not null) drossed,
      coalesce(sum(r.dross_kg) filter (where r.dross_kg is not null), 0) dross,
      coalesce(sum(r.charged_kg) filter (where r.dross_kg is not null), 0) dross_charge,
      count(*) filter (where r.unexplained_kg is not null) reconciled,
      coalesce(sum(abs(r.unexplained_kg)) filter (where r.unexplained_kg is not null), 0) unexplained,
      coalesce(sum(r.charged_kg) filter (where r.unexplained_kg is not null), 0) recon_charge
      into x from public.foundry_cast_results r
    where r.company_id = p_company and r.charged_kg > 0 and (r.recorded_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object(
      'cast_recovery', private.kpi_ratio(x.good, x.good_charge, '%', 'No cast was weighed in the period.')
        || jsonb_build_object('coverage', case when x.n > 0 then round(x.weighed * 100.0 / x.n, 1) end),
      'dross_generation', private.kpi_ratio(x.dross, x.dross_charge, '%', 'No dross was weighed in the period.')
        || jsonb_build_object('coverage', case when x.n > 0 then round(x.drossed * 100.0 / x.n, 1) end),
      'metal_reconciliation', private.kpi_ratio(x.unexplained, x.recon_charge, '%', 'No cast was reconciled in the period.')
        || jsonb_build_object('coverage', case when x.n > 0 then round(x.reconciled * 100.0 / x.n, 1) end));
  exception when others then v := v || jsonb_build_object('cast_recovery', private.p18_unavailable('%'),
    'dross_generation', private.p18_unavailable('%'), 'metal_reconciliation', private.p18_unavailable('%'));
  end;
  begin
    with firsts as (
      select distinct on (t.foundry_batch_id) t.foundry_batch_id, t.result, t.tested_at
      from public.foundry_chemistry_tests t where t.company_id = p_company and t.tested_at is not null
      order by t.foundry_batch_id, t.tested_at, t.id)
    select count(*) n, count(*) filter (where result = 'pass') passed into x from firsts
    where (tested_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('chemistry_first_pass', private.kpi_ratio(x.passed, x.n, '%', 'No heat was first tested in the period.'));
  exception when others then v := v || jsonb_build_object('chemistry_first_pass', private.p18_unavailable('%'));
  end;
  begin
    select count(*) n, count(*) filter (where m.throughput_kg > 0) with_kg,
      coalesce(sum(m.closing - m.opening) filter (where m.throughput_kg > 0), 0) kwh,
      coalesce(sum(m.throughput_kg) filter (where m.throughput_kg > 0), 0) kg into x
    from public.asset_meter_periods m where m.company_id = p_company and m.stage = 'melting' and m.energy_type = 'electricity'
      and (m.ends_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('foundry_energy_per_kg', case when x.kg > 0
      then private.kpi_item(round(x.kwh / x.kg, 3), x.kwh, x.kg, 'kWh/kg', 'measured')
      else private.kpi_item(null, x.kwh, 0, 'kWh/kg', 'not_captured', 'No melting meter period with throughput in the period.') end
      || jsonb_build_object('coverage', case when x.n > 0 then round(x.with_kg * 100.0 / x.n, 1) end));
  exception when others then v := v || jsonb_build_object('foundry_energy_per_kg', private.p18_unavailable('kWh/kg'));
  end;
  begin
    select coalesce(sum(h.net_cost), 0) cost, coalesce(sum(h.accepted_kg), 0) kg, count(*) n into x from public.foundry_heat_costs h
    where h.company_id = p_company and h.finalized_at is not null and h.accepted_kg > 0 and (h.finalized_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('billet_cost', case when x.kg > 0 then private.kpi_item(round(x.cost / x.kg, 2), x.cost, x.kg, 'INR/kg', 'measured', x.n || ' heat(s).')
      else private.kpi_item(null, 0, 0, 'INR/kg', 'not_captured', 'No heat cost was finalised in the period.') end);
  exception when others then v := v || jsonb_build_object('billet_cost', private.p18_unavailable('INR/kg'));
  end;

  -- Production ────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    v := v || jsonb_build_object('kg_per_press_hour', private.p18_oee(p_company, p_from, p_to, k -> 'oee_quality') -> 'kg_per_press_hour');
  exception when others then v := v || jsonb_build_object('kg_per_press_hour', private.p18_unavailable('kg/h'));
  end;
  begin
    select count(*) n, coalesce(sum(b.minutes), 0) / 60 hours, count(distinct b.machine_id) machines,
      avg(extract(epoch from (b.ended - b.started)) / 3600) filter (where b.ended is not null) mttr, count(b.ended) repaired,
      coalesce(sum(b.cost), 0) cost into x
    from (select l.machine_ref_id machine_id, coalesce(l.start_time, l.breakdown_date::timestamp at time zone tz) started,
        coalesce(l.end_time, l.resolved_at) ended, l.cost,
        -- Recorded start and end first; else minutes entered (the column defaults to 0, which means not entered); else open to the period end.
        coalesce(extract(epoch from (coalesce(l.end_time, l.resolved_at) - coalesce(l.start_time, l.breakdown_date::timestamp at time zone tz))) / 60,
          nullif(l.downtime_minutes, 0)::numeric,
          extract(epoch from (least(clock_timestamp(), v_end) - coalesce(l.start_time, l.breakdown_date::timestamp at time zone tz))) / 60) minutes
      from public.breakdown_logs l where l.company_id = p_company and l.machine_ref_id is not null) b
    where b.started >= v_start and b.started < v_end;
    select coalesce(sum(coalesce(w.labour_hours * w.labour_rate_per_hour, 0) + coalesce(w.external_cost, 0)), 0) cost into y
    from public.maintenance_work_orders w where w.company_id = p_company and w.status = 'done' and w.completed_at >= v_start and w.completed_at < v_end;
    v := v || jsonb_build_object(
      'breakdown_downtime_hours', private.kpi_item(round(x.hours, 2), null, x.n, 'hours', 'measured'),
      'breakdown_count', private.kpi_item(x.n, null, null, 'count', 'measured'),
      'mtbf_hours', case when x.n = 0 then private.kpi_item(null, null, 0, 'hours', 'not_captured', 'No breakdown in the period.')
        else private.kpi_item(round(greatest(x.machines * (p_to - p_from + 1) * 24 - x.hours, 0) / x.n, 1), round(greatest(x.machines * (p_to - p_from + 1) * 24 - x.hours, 0), 2), x.n, 'hours', 'measured',
          x.n || ' breakdown(s) on ' || x.machines || ' machine(s).') end,
      'mttr_hours', case when x.repaired = 0 then private.kpi_item(null, null, 0, 'hours', 'not_captured', 'No breakdown starting in the period was repaired.')
        else private.kpi_item(round(x.mttr, 2), null, x.repaired, 'hours', 'measured') end,
      'maintenance_cost', private.kpi_item(x.cost + y.cost, x.cost, y.cost, 'INR', 'measured', 'Breakdown cost (numerator) plus work-order cost (denominator).'));
  exception when others then v := v || jsonb_build_object('breakdown_downtime_hours', private.p18_unavailable('hours'), 'breakdown_count', private.p18_unavailable('count'),
    'mtbf_hours', private.p18_unavailable('hours'), 'mttr_hours', private.p18_unavailable('hours'), 'maintenance_cost', private.p18_unavailable('INR'));
  end;
  begin
    select count(*) n, count(*) filter (where j.status = 'completed' and (j.completed_at at time zone tz)::date <= j.planned_date) on_time into x
    from public.production_jobs j where j.company_id = p_company and j.status <> 'cancelled' and j.planned_date between p_from and least(p_to, v_today);
    v := v || jsonb_build_object('schedule_adherence', private.kpi_ratio(x.on_time, x.n, '%', 'No job was planned in the period.'));
  exception when others then v := v || jsonb_build_object('schedule_adherence', private.p18_unavailable('%'));
  end;
  begin
    select coalesce(sum(c.capacity_kg), 0) capacity into x
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g
    join public.factory_shift_capacities c on c.company_id = p_company and c.weekday = extract(isodow from g)
    where not exists (select 1 from public.factory_calendar_exceptions e where e.company_id = p_company and e.removed_at is null
      and e.kind in ('holiday', 'shutdown') and g::date between e.date_from and e.date_to);
    v := v || jsonb_build_object('capacity_utilisation', case when x.capacity > 0
      then private.kpi_ratio(coalesce((k -> 'production_completed_kg' ->> 'value')::numeric, 0), x.capacity, '%', null)
      else private.kpi_item(null, null, 0, '%', 'not_captured', 'No shift capacity is entered for the days of the period.') end);
  exception when others then v := v || jsonb_build_object('capacity_utilisation', private.p18_unavailable('%'));
  end;

  -- Quality ───────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    with jobs as (select job_id from private.kpi_completed_jobs(p_company, p_from, p_to)),
    firsts as (
      select distinct on (q.production_job_id) q.production_job_id, q.status from public.quality_inspections q
      where q.company_id = p_company and q.production_job_id in (select job_id from jobs) and q.status in ('approved', 'rejected', 'rework')
      order by q.production_job_id, coalesce(q.inspection_date, q.created_at), q.created_at, q.id)
    select (select count(*) from jobs) jobs, count(*) inspected, count(*) filter (where status = 'approved') passed into x from firsts;
    v := v || jsonb_build_object('first_pass_yield', private.kpi_ratio(x.passed, x.inspected, '%', 'No completed job had a QC decision in the period.')
      || jsonb_build_object('coverage', case when x.jobs > 0 then round(x.inspected * 100.0 / x.jobs, 1) end));
  exception when others then v := v || jsonb_build_object('first_pass_yield', private.p18_unavailable('%'));
  end;
  begin
    select coalesce(sum(q.quantity_checked_kg) filter (where q.status = 'rejected'), 0) rejected, coalesce(sum(q.quantity_checked_kg), 0) checked into x
    from public.quality_inspections q where q.company_id = p_company and q.status in ('approved', 'rejected', 'rework') and q.quantity_checked_kg > 0
      and coalesce((q.inspection_date at time zone tz)::date, (q.created_at at time zone tz)::date) between p_from and p_to;
    v := v || jsonb_build_object('rejection_rate', private.kpi_ratio(x.rejected, x.checked, '%', 'No inspection with checked kg in the period.'),
      'rework_decisions', private.p18_rework(p_company, p_from, p_to));
  exception when others then v := v || jsonb_build_object('rejection_rate', private.p18_unavailable('%'), 'rework_decisions', private.p18_unavailable('count'));
  end;
  begin
    v_cov := 0;
    select count(*) n into x from private.ap8_spc_keys(p_company) s where s.readings >= 25;
    select count(*) judged, count(*) filter (where cpk >= 1.33) capable into y from (
      select (private.ap8_spc_chart(p_company, s.item_id, s.subgroup) ->> 'cpk')::numeric cpk
      from private.ap8_spc_keys(p_company) s where s.readings >= 25) z where cpk is not null;
    v := v || jsonb_build_object('process_capability', private.kpi_ratio(y.capable, y.judged, '%', 'No SPC characteristic has 25 readings and both limits yet.'));
  exception when others then v := v || jsonb_build_object('process_capability', private.p18_unavailable('%'));
  end;
  begin
    select count(*) n into x from public.customer_complaints c
    where c.company_id = p_company and c.status not in ('rejected', 'withdrawn') and (c.logged_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('complaints', private.kpi_item(x.n, null, null, 'count', 'measured'));
  exception when others then v := v || jsonb_build_object('complaints', private.p18_unavailable('count'));
  end;
  begin
    select count(*) n, percentile_cont(0.5) within group (order by extract(epoch from (r.closed_at - r.created_at)) / 86400) med into x
    from public.quality_ncrs r where r.company_id = p_company and r.status = 'closed' and (r.closed_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('ncr_closure_days', case when x.n = 0 then private.kpi_item(null, null, 0, 'days', 'not_captured', 'No NCR was closed in the period.')
      else private.kpi_item(round(x.med::numeric, 1), null, x.n, 'days', 'measured', 'Median of ' || x.n || ' NCR(s).') end);
  exception when others then v := v || jsonb_build_object('ncr_closure_days', private.p18_unavailable('days'));
  end;
  begin
    select count(*) n, count(*) filter (where exists (select 1 from public.foundry_billets b join public.foundry_batches fb on fb.id = b.foundry_batch_id and fb.company_id = p_company
      where b.company_id = p_company and b.production_job_id = j.job_id and b.status in ('issued', 'consumed') and nullif(btrim(fb.heat_number), '') is not null)) traced into x
    from private.kpi_completed_jobs(p_company, p_from, p_to) j;
    v := v || jsonb_build_object('traceability_completeness', private.kpi_ratio(x.traced, x.n, '%', 'No job was completed in the period.'));
  exception when others then v := v || jsonb_build_object('traceability_completeness', private.p18_unavailable('%'));
  end;

  -- Maintenance (breakdowns above) ────────────────────────────────────────────────────────────────────────────
  begin
    select count(*) n, count(*) filter (where w.status = 'done' and w.done_at <= w.window_end) on_time into x
    from public.pm_work_orders w where w.company_id = p_company and w.status <> 'dismissed' and w.window_end >= v_start and w.window_end < least(v_end, clock_timestamp());
    v := v || jsonb_build_object('pm_compliance', private.kpi_ratio(x.on_time, x.n, '%', 'No preventive work order window ended in the period.'));
  exception when others then v := v || jsonb_build_object('pm_compliance', private.p18_unavailable('%'));
  end;

  -- Inventory ─────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    select count(*) filter (where l.status not in ('pending', 'not_counted', 'recount')) counted,
      count(*) filter (where l.status in ('matched', 'no_change')) accurate,
      coalesce(sum(abs(coalesce(o.counted_kg, 0) - coalesce(l.expected_kg, 0))) filter (where l.status = 'adjusted'), 0) variance into x
    from public.cycle_count_lines l join public.cycle_counts c on c.id = l.count_id and c.company_id = p_company
    left join lateral (select ob.counted_kg from public.cycle_count_observations ob where ob.company_id = p_company and ob.line_id = l.id
      order by ob.round desc, ob.counted_at desc limit 1) o on true
    where l.company_id = p_company and c.status = 'closed' and (c.closed_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('stock_accuracy', private.kpi_ratio(x.accurate, x.counted, '%', 'No cycle count was closed in the period.'),
      'count_variance_kg', private.kpi_item(round(x.variance, 3), null, null, 'kg', 'measured'));
  exception when others then v := v || jsonb_build_object('stock_accuracy', private.p18_unavailable('%'), 'count_variance_kg', private.p18_unavailable('kg'));
  end;
  begin
    select coalesce(sum(b.total_weight_kg), 0) stock_kg,
      coalesce(sum(b.total_weight_kg) filter (where (b.created_at at time zone tz)::date < p_to - 90), 0) aged_kg into x
    from public.profile_stock_batches b where b.company_id = p_company and b.status in ('available', 'reserved');
    select coalesce(sum(s.net_kg), 0) shipped into y from private.kpi_shipments(p_company, p_to - 89, p_to) s;
    v := v || jsonb_build_object(
      'stock_turnover', case when x.stock_kg > 0 then private.kpi_item(round(y.shipped * 365 / 90 / x.stock_kg, 2), y.shipped, x.stock_kg, 'count', 'measured')
        else private.kpi_item(null, y.shipped, 0, 'count', 'not_captured', 'No finished-profile stock is recorded.') end,
      'stock_ageing', private.kpi_ratio(x.aged_kg, x.stock_kg, '%', 'No finished-profile stock is recorded.'));
  exception when others then v := v || jsonb_build_object('stock_turnover', private.p18_unavailable('count'), 'stock_ageing', private.p18_unavailable('%'));
  end;
  begin
    v := v || jsonb_build_object('stockouts', private.p18_stockouts(p_company));
  exception when others then v := v || jsonb_build_object('stockouts', private.p18_unavailable('count'));
  end;
  begin
    select coalesce(sum(r.reserved_weight_kg), 0) kg into x from public.profile_stock_reservations r where r.company_id = p_company and r.status = 'active';
    v := v || jsonb_build_object('reserved_kg', private.kpi_item(x.kg, null, null, 'kg', 'measured'));
  exception when others then v := v || jsonb_build_object('reserved_kg', private.p18_unavailable('kg'));
  end;
  v := v || jsonb_build_object('working_capital', private.kpi_item(null, null, null, 'INR', 'not_measurable',
    'Finished profile, billet and work-in-progress stock are not valued at cost in the system.'));

  -- Finance ───────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    select coalesce(sum(greatest(i.balance_due, 0)), 0) total,
      coalesce(sum(i.balance_due) filter (where i.due_date is null or i.due_date >= p_to), 0) not_due,
      coalesce(sum(i.balance_due) filter (where p_to - i.due_date between 1 and 30), 0) d30,
      coalesce(sum(i.balance_due) filter (where p_to - i.due_date between 31 and 60), 0) d60,
      coalesce(sum(i.balance_due) filter (where p_to - i.due_date between 61 and 90), 0) d90,
      coalesce(sum(i.balance_due) filter (where p_to - i.due_date > 90), 0) over90 into x
    from public.invoices i where i.company_id = p_company and i.deleted_at is null and i.balance_due > 0
      and i.status in ('generated', 'sent', 'partially_paid', 'overdue');
    v := v || jsonb_build_object('receivables_over_90', private.kpi_ratio(x.over90, x.total, '%', 'No open receivable.')
      || jsonb_build_object('buckets', jsonb_build_object('not_due', x.not_due, '1_30', x.d30, '31_60', x.d60, '61_90', x.d90, 'over_90', x.over90)));
  exception when others then v := v || jsonb_build_object('receivables_over_90', private.p18_unavailable('%'));
  end;
  begin
    v := v || jsonb_build_object('collection_efficiency', private.kpi_ratio(coalesce((k -> 'collections' ->> 'value')::numeric, 0),
      coalesce((k -> 'collections' ->> 'value')::numeric, 0) + coalesce((k -> 'receivables_outstanding' ->> 'value')::numeric, 0), '%',
      'Nothing was collected or outstanding in the period.'));
  exception when others then v := v || jsonb_build_object('collection_efficiency', private.p18_unavailable('%'));
  end;
  begin
    with weeks as (
      select distinct on (s.week_start) s.week_start, s.expected_in from public.cash_forecast_snapshots s
      where s.company_id = p_company and s.week_start between p_from and p_to and s.captured_at < (s.week_start::timestamp at time zone tz)
      order by s.week_start, s.captured_at desc),
    actual as (
      select w.week_start, w.expected_in, coalesce((select sum(case when p.payment_type = 'REFUND' then -p.amount else p.amount end) from public.payments p
        where p.company_id = p_company and p.payment_status = 'PAID' and p.payment_method <> 'credit_note' and p.payment_date between w.week_start and w.week_start + 6), 0) received
      from weeks w where w.week_start + 6 <= v_today)
    select count(*) n, coalesce(sum(expected_in), 0) forecast, coalesce(sum(abs(received - expected_in)), 0) miss into x from actual;
    v := v || jsonb_build_object('cash_forecast_accuracy', case when x.forecast > 0
      then private.kpi_item(round(100 - x.miss * 100 / x.forecast, 2), x.miss, x.forecast, '%', 'measured', x.n || ' week(s) with a forecast captured before the week began.')
      else private.kpi_item(null, x.miss, x.forecast, '%', 'not_captured', 'No completed week in the period had a receipts forecast captured before it began.') end);
  exception when others then v := v || jsonb_build_object('cash_forecast_accuracy', private.p18_unavailable('%'));
  end;
  begin
    c := private.fs4_metal_exposure(p_company);
    v := v || jsonb_build_object('metal_exposure_kg', case when c ? 'net_kg'
      then private.kpi_item(abs((c ->> 'net_kg')::numeric), null, null, 'kg', 'measured', 'Position ' || coalesce(c ->> 'direction', 'flat')
        || case when coalesce((c ->> 'over_limit')::boolean, false) then ', over the ' || (c ->> 'limit_kg') || ' kg limit.' else '.' end)
      else private.kpi_item(null, null, null, 'kg', 'not_captured', 'The metal position has no priced lines.') end);
  exception when others then v := v || jsonb_build_object('metal_exposure_kg', private.p18_unavailable('kg'));
  end;

  -- Logistics ─────────────────────────────────────────────────────────────────────────────────────────────────
  begin
    with loads as (
      select l.id, (select count(*) from public.factory_vehicle_load_items i where i.company_id = p_company and i.load_id = l.id) items,
        (select count(distinct c.item_id) from public.load_item_confirmations c where c.company_id = p_company and c.load_id = l.id) confirmed,
        exists (select 1 from public.load_item_confirmations c where c.company_id = p_company and c.load_id = l.id and c.status <> 'loaded') exception
      from public.factory_vehicle_loads l where l.company_id = p_company and l.status = 'closed' and l.load_date between p_from and p_to)
    select count(*) n, count(*) filter (where confirmed >= items and not exception) accurate into x from loads where confirmed > 0;
    v := v || jsonb_build_object('loading_accuracy', private.kpi_ratio(x.accurate, x.n, '%', 'No closed vehicle load with confirmations in the period.'));
  exception when others then v := v || jsonb_build_object('loading_accuracy', private.p18_unavailable('%'));
  end;
  begin
    select count(*) n, count(*) filter (where f.billed_amount is not null) billed,
      coalesce(sum(coalesce(f.billed_amount, f.chosen_amount)), 0) amount, coalesce(sum(f.weight_kg), 0) kg into x
    from public.freight_decisions f where f.company_id = p_company and f.status = 'current' and f.weight_kg > 0
      and (f.decided_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('freight_per_kg', case when x.kg > 0
      then private.kpi_item(round(x.amount / x.kg, 2), x.amount, x.kg, 'INR/kg', 'measured', x.billed || ' of ' || x.n || ' decision(s) billed.')
      else private.kpi_item(null, 0, 0, 'INR/kg', 'not_captured', 'No freight decision with a weight in the period.') end
      || jsonb_build_object('coverage', case when x.n > 0 then round(x.billed * 100.0 / x.n, 1) end));
  exception when others then v := v || jsonb_build_object('freight_per_kg', private.p18_unavailable('INR/kg'));
  end;
  begin
    select count(*) n, percentile_cont(0.5) within group (order by extract(epoch from (dp.actual_dispatched_at - s.started_at)) / 3600) med into x
    from public.loading_sessions s join public.dispatches dp on dp.id = s.dispatch_id and dp.company_id = p_company
    where s.company_id = p_company and s.status = 'completed' and dp.actual_dispatched_at >= s.started_at
      and (dp.actual_dispatched_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('dispatch_turnaround', case when x.n = 0 then private.kpi_item(null, null, 0, 'hours', 'not_captured', 'No loaded dispatch moved in the period.')
      else private.kpi_item(round(x.med::numeric, 1), null, x.n, 'hours', 'measured', 'Median of ' || x.n || ' dispatch(es).') end);
  exception when others then v := v || jsonb_build_object('dispatch_turnaround', private.p18_unavailable('hours'));
  end;
  begin
    select count(*) n, count(*) filter (where coalesce(r.shortage_kg, 0) > 0 or coalesce(r.damaged_kg, 0) > 0 or r.accepted_all is false) bad into x
    from public.delivery_receipts r where r.company_id = p_company and r.status = 'current' and (r.recorded_at at time zone tz)::date between p_from and p_to;
    v := v || jsonb_build_object('delivery_discrepancies', private.kpi_ratio(x.bad, x.n, '%', 'No delivery receipt was recorded in the period.'));
  exception when others then v := v || jsonb_build_object('delivery_discrepancies', private.p18_unavailable('%'));
  end;

  -- Assemble: one entry per readable KPI the database computes, gated on coverage and stamped with its version.
  for d in select * from private.p18_kpi_dictionary() t where t.engine in ('kpi_values', 'p18') and t.department = any(v_depts) loop
    if d.financial and not v_finance then
      item := jsonb_build_object('value', null, 'status', 'restricted', 'unit', d.unit, 'note', 'Money figures are shown to owner, admin and accounts.');
    else
      item := coalesce(case d.engine when 'kpi_values' then k -> d.key else v -> d.key end, private.p18_unavailable(d.unit));
      if d.min_coverage is not null then item := private.p18_gate(item, (item ->> 'coverage')::numeric, d.min_coverage); end if;
    end if;
    out := out || jsonb_build_object(d.key, item || jsonb_build_object('version', d.version, 'engine', d.engine, 'department', d.department, 'unit', d.unit));
  end loop;
  return jsonb_build_object('from', p_from, 'to', p_to, 'generated_at', statement_timestamp(), 'items', out);
end;
$$;
revoke all on function private.p18_kpi_values(uuid, date, date, text) from public, anon, authenticated;

-- 7. Gateway: the dictionary a role may read, and its values for a period of up to 366 days ending by today.
create or replace function public.kpi_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, private as $$
declare u record; v_depts text[]; v_from date; v_to date; v_today date := private.business_today();
begin
  select a.company_id, a.role::text role into u from public.app_users a where a.id = auth.uid() and a.is_active and a.dealer_id is null;
  if u.company_id is null then raise exception 'KPI: Sign in with a staff account.' using errcode = '42501'; end if;
  v_depts := private.p18_kpi_departments(u.role);
  if coalesce(array_length(v_depts, 1), 0) = 0 then raise exception 'KPI: Your role has no KPI departments.' using errcode = '42501'; end if;
  if p_command = 'dictionary' then
    return jsonb_build_object('departments', to_jsonb(v_depts), 'finance', u.role in ('owner', 'admin', 'accounts'),
      'entries', (select coalesce(jsonb_agg(to_jsonb(d) order by d.department, d.key), '[]'::jsonb) from private.p18_kpi_dictionary() d where d.department = any(v_depts)));
  elsif p_command <> 'values' then
    raise exception 'KPI: Unknown request.' using errcode = '22023';
  end if;
  begin
    v_from := coalesce(nullif(p_payload ->> 'from', '')::date, date_trunc('month', v_today)::date);
    v_to := coalesce(nullif(p_payload ->> 'to', '')::date, v_today);
  exception when others then raise exception 'KPI: Use dates as YYYY-MM-DD.' using errcode = '22023';
  end;
  if v_to > v_today then v_to := v_today; end if;
  if v_from > v_to or v_to - v_from > 366 then raise exception 'KPI: Choose a period of up to 366 days that ends by today.' using errcode = '22023'; end if;
  return private.p18_kpi_values(u.company_id, v_from, v_to, u.role);
end;
$$;
revoke all on function public.kpi_command(text, jsonb) from public, anon;
grant execute on function public.kpi_command(text, jsonb) to authenticated;

-- 8. The KPI workspace keeps its lists, trends and live balances, and takes every shared figure from the canonical
--    computation (lib/kpi/dictionary.ts WORKSPACE_CANONICAL_OVERRIDES). A figure the workspace marks incomplete stays so.
do $$
begin
  if to_regprocedure('private.p18_workspace_base(date, date)') is null then
    alter function public.get_kpi_workspace(date, date) set schema private;
    alter function private.get_kpi_workspace(date, date) rename to p18_workspace_base;
  end if;
end $$;
revoke all on function private.p18_workspace_base(date, date) from public, anon, authenticated;

create or replace function public.get_kpi_workspace(p_from date, p_through date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, private as $$
declare
  v jsonb := private.p18_workspace_base(p_from, p_through);
  v_company uuid := (v ->> 'companyId')::uuid;
  m jsonb := v -> 'metrics';
  cur jsonb; prev jsonb; e record; base jsonb; now_item jsonb; prev_item jsonb; v_ratio boolean;
  v_map constant jsonb := '{"order_value":"order_intake","quote_conversion":"quote_win_rate","planned_kg":"production_planned_kg",
    "completed_kg":"production_completed_kg","shipped_kg":"shipped_kg","dispatch_on_time":"on_time_dispatch","invoiced_net":"invoiced_value",
    "collections_net":"collections","receivables":"receivables_outstanding","overdue_receivables":"receivables_overdue",
    "quality_rework":"rework_decisions","out_of_stock":"stockouts"}';
begin
  cur := private.kpi_values(v_company, p_from, p_through, true)
    || jsonb_build_object('rework_decisions', private.p18_rework(v_company, p_from, p_through), 'stockouts', private.p18_stockouts(v_company));
  prev := private.kpi_values(v_company, (v ->> 'previousFrom')::date, (v ->> 'previousThrough')::date, true)
    || jsonb_build_object('rework_decisions', private.p18_rework(v_company, (v ->> 'previousFrom')::date, (v ->> 'previousThrough')::date));
  for e in select key ws, value #>> '{}' canonical from jsonb_each(v_map) loop
    base := m -> e.ws;
    continue when base is null or coalesce((base ->> 'missing')::int, 0) > 0;
    now_item := cur -> e.canonical; prev_item := prev -> e.canonical;
    v_ratio := e.ws in ('quote_conversion', 'dispatch_on_time');
    m := jsonb_set(m, array[e.ws], base || jsonb_build_object(
      'value', case when now_item ->> 'status' = 'measured' then (now_item ->> 'value')::numeric end,
      'previous', case when base ->> 'previous' is null and e.ws in ('receivables', 'overdue_receivables', 'out_of_stock') then null
        when prev_item ->> 'status' = 'measured' then (prev_item ->> 'value')::numeric end,
      'numerator', case when v_ratio then (now_item ->> 'numerator')::numeric end,
      'denominator', case when v_ratio then (now_item ->> 'denominator')::numeric end));
  end loop;
  return jsonb_set(v, '{metrics}', m);
end;
$$;
revoke all on function public.get_kpi_workspace(date, date) from public, anon;
grant execute on function public.get_kpi_workspace(date, date) to authenticated;

-- 9. The control tower's order profitability reads the canonical figure, so it is never "measured" without a value.
do $$
declare f record; v_old text := 'round(v2 * 100 / nullif(v, 0), 1), case when coalesce(v, 0) > 0 then ''measured'' else ''not_captured'' end';
  v_new text := '(private.p18_profit(p_company, v_month, v_today) -> ''order_profitability'' ->> ''value'')::numeric, coalesce(private.p18_profit(p_company, v_month, v_today) -> ''order_profitability'' ->> ''status'', ''unavailable'')';
  v_def text; n integer := 0;
begin
  for f in select p.oid from pg_proc p where p.pronamespace = 'private'::regnamespace and strpos(p.prosrc, v_old) > 0 loop
    n := n + 1;
    v_def := pg_get_functiondef(f.oid);
    execute replace(v_def, v_old, v_new);
  end loop;
  if n = 0 and exists (select 1 from pg_proc p where p.pronamespace = 'private'::regnamespace and strpos(p.prosrc, 'p18_profit(p_company, v_month, v_today)') > 0) then
    return; -- already updated
  end if;
  if n <> 1 then raise exception 'Phase 18: expected one control tower function to update, found %', n; end if;
end $$;
