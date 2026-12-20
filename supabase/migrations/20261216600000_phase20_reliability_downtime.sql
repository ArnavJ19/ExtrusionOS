-- Phase 20 remediation: machine downtime in Phase 9 reliability (§28, carried into the §56 defect review).
--
-- Defect: private.p9_reliability took breakdown_logs.downtime_minutes ahead of the recorded start and end. The column
-- defaults to 0, so a breakdown whose minutes were not typed counted as no downtime: downtime hours were understated
-- and MTBF overstated on /maintenance/reliability. The Phase 18 KPI path already used the correct order.
--
-- Fix: recorded start and end first; else minutes entered (0 means not entered); else open to now. Nothing else in the
-- function changes. tests/phase9-die-sql.test.mjs covers a breakdown with times but no minutes.

begin;

create or replace function private.p9_reliability(p_company uuid, p_days integer, p_sees_cost boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare since timestamptz := clock_timestamp() - make_interval(days => p_days); hours numeric := p_days * 24;
  machines jsonb; dies jsonb; recurring jsonb; trends jsonb; intervals jsonb;
begin
  with b as (
    select l.machine_ref_id machine_id, coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') started,
      coalesce(l.end_time, l.resolved_at) ended, l.cost,
      -- Recorded start and end first; else minutes entered (the column defaults to 0, which means not entered);
      -- else still open, counted to now. Same rule as the Phase 18 KPI path (private.p18_kpi_values).
      coalesce(extract(epoch from (coalesce(l.end_time, l.resolved_at) - coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata'))) / 60,
        nullif(l.downtime_minutes, 0)::numeric,
        extract(epoch from (clock_timestamp() - coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata'))) / 60) minutes
    from public.breakdown_logs l where l.company_id = p_company and l.machine_ref_id is not null
      and coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') >= since),
  w as (select w.machine_id, sum(coalesce(w.labour_hours * w.labour_rate_per_hour, 0) + coalesce(w.external_cost, 0)) cost
    from public.maintenance_work_orders w where w.company_id = p_company and w.machine_id is not null and w.status = 'done'
      and w.completed_at >= since group by w.machine_id),
  agg as (select b.machine_id, count(*) incidents, count(b.ended) repaired,
      round(avg(extract(epoch from (b.ended - b.started)) / 3600) filter (where b.ended is not null), 2) mttr_hours,
      round(sum(b.minutes) / 60, 2) downtime_hours, sum(coalesce(b.cost, 0)) breakdown_cost from b group by b.machine_id)
  select coalesce(jsonb_agg(jsonb_build_object('machine_id', a.machine_id, 'machine', m.machine_name, 'incidents', a.incidents,
      'repaired', a.repaired, 'mttr_hours', a.mttr_hours, 'downtime_hours', a.downtime_hours,
      'mtbf_hours', round(greatest(hours - a.downtime_hours, 0) / a.incidents, 1),
      'confidence', case when a.incidents < 3 then 'insufficient' when a.incidents < 6 then 'low' else 'moderate' end,
      'maintenance_cost', case when p_sees_cost then a.breakdown_cost + coalesce(w.cost, 0) end) order by a.incidents desc, m.machine_name), '[]')
    into machines from agg a left join public.machines m on m.id = a.machine_id left join w on w.machine_id = a.machine_id;

  with f as (select f.die_id, count(*) filter (where f.occurred_at >= since) in_period, count(*) since_new,
      round(avg(extract(epoch from (f.closed_at - f.occurred_at)) / 3600) filter (where f.closed_at is not null), 2) mttr_hours
    from public.die_failures f where f.company_id = p_company group by f.die_id having count(*) filter (where f.occurred_at >= since) > 0)
  select coalesce(jsonb_agg(jsonb_build_object('die_id', f.die_id, 'die_number', d.die_number, 'failures', f.in_period,
      'failures_since_new', f.since_new, 'mttr_hours', f.mttr_hours,
      'pushes_per_failure', round(((private.p9_die_life(p_company, f.die_id))->>'pushes')::numeric / f.since_new),
      'confidence', case when f.since_new < 3 then 'insufficient' when f.since_new < 6 then 'low' else 'moderate' end)
      order by f.in_period desc, d.die_number), '[]')
    into dies from f join public.dies d on d.id = f.die_id;

  recurring := jsonb_build_object(
    'machines', coalesce((select jsonb_agg(to_jsonb(x) order by x.occurrences desc, x.machine) from (
      select l.machine_ref_id machine_id, m.machine_name machine, coalesce(l.failure_category, 'unspecified') category, count(*) occurrences,
        (array_agg(distinct left(btrim(l.root_cause), 120)) filter (where nullif(btrim(l.root_cause), '') is not null))[1:3] root_causes
      from public.breakdown_logs l left join public.machines m on m.id = l.machine_ref_id
      where l.company_id = p_company and l.machine_ref_id is not null
        and coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') >= since
      group by l.machine_ref_id, m.machine_name, coalesce(l.failure_category, 'unspecified') having count(*) >= 3) x), '[]'),
    'dies', coalesce((select jsonb_agg(to_jsonb(x) order by x.occurrences desc, x.die_number) from (
      select f.die_id, d.die_number, f.failure_mode, count(*) occurrences from public.die_failures f join public.dies d on d.id = f.die_id
      where f.company_id = p_company and f.occurred_at >= since group by f.die_id, d.die_number, f.failure_mode having count(*) >= 2) x), '[]'));

  select coalesce(jsonb_agg(to_jsonb(x) order by x.change, x.die_number), '[]') into trends from (
    select h.die_id, d.die_number, h.recent_recovery_percent recent, h.previous_recovery_percent previous,
      round(h.recent_recovery_percent - h.previous_recovery_percent, 2) change, h.recovery_trend trend
    from public.die_health_metrics h join public.dies d on d.id = h.die_id and d.company_id = h.company_id
    where h.company_id = p_company and d.deleted_at is null and h.recent_recovery_percent is not null and h.previous_recovery_percent is not null
    order by h.recent_recovery_percent - h.previous_recovery_percent, d.die_number limit 10) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.die_type nulls first), '[]') into intervals from (
    select s.die_type, s.n observations, s.median_kg, s.p25_kg,
      case when s.n >= 5 then round(s.p25_kg / 100) * 100 end recommended_warn_at_kg,
      case when s.n < 5 then 'insufficient' when s.n < 10 then 'low' else 'moderate' end confidence,
      (select t.warn_at from public.die_service_thresholds t where t.company_id = p_company and t.status = 'approved'
        and t.basis = 'kg_since_service' and t.service_event = 'nitriding' and t.die_type is not distinct from s.die_type) current_warn_at_kg
    from (select d.die_type, count(*) n,
        round((percentile_cont(0.5) within group (order by n.tons_since_last_nitriding * 1000))::numeric, 0) median_kg,
        round((percentile_cont(0.25) within group (order by n.tons_since_last_nitriding * 1000))::numeric, 0) p25_kg
      from public.die_nitriding_history n join public.dies d on d.id = n.die_id and d.company_id = n.company_id
      where n.company_id = p_company and n.tons_since_last_nitriding > 0 group by d.die_type) s) x;

  return jsonb_build_object('days', p_days, 'since', since, 'machines', machines, 'dies', dies, 'recurring', recurring,
    'recovery_trends', trends, 'intervals', intervals, 'can_see_cost', p_sees_cost,
    'mtbf_basis', 'Machines: calendar hours in the period less recorded downtime, divided by breakdowns. Dies: pushes since new divided by failures since new. Running-hour MTBF for presses is on the asset performance page.',
    'trend_basis', 'Average recovery of the last five completed jobs with billet input against the five before.',
    'interval_limitations', 'Based on how much each die had produced when it was nitrided, not on measured wear, hardness or recovery after the service. Services done early or late move it. Fewer than five services give no recommendation.',
    'interval_approval', 'A recommendation is only a proposal: a second person approves it as a die service threshold before planners see warnings.');
end $$;

revoke all on function private.p9_reliability(uuid, integer, boolean) from public, anon, authenticated;

commit;
