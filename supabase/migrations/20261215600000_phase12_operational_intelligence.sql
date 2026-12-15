-- Phase 12 (§37–39) autopilot and manufacturing intelligence.
--
-- Re-audit first: 36 scheduled autopilot jobs (private.ap_job_registry, run by pg_cron through ap_jobs_run, every run in
-- system_job_runs), 14 proposal types (public.proposals: Detect -> Propose -> Confirm, decided only by a person), 29 typed
-- operational exceptions with owner department, approval, due time and escalation (olo_exceptions), alerts, owner digests,
-- the morning intelligence brief, customer health scores, profitability alerts, and the factory and quotation assistants
-- (role-gated, feature-flagged, every request logged). No second engine is added here. This migration adds:
--   §37  one framework read that places every existing job, proposal type and exception family in one of 15 intelligence
--        domains, with each job's last run and whether it is fresh.
--   §38  18 deterministic detectors computed on read from current records. Every recommendation carries the detected
--        condition, its source records, severity, impact, recommended action, responsible department, response time,
--        authorization requirement, confidence and uncertainty, and the verification that closes it. Thresholds are
--        owner settings with conservative defaults.
--   §39  a governance read: assistant configuration and audit history, human review of proposals, and the decisions no
--        model may take with the deterministic control that enforces each one.
-- Detectors only read. Acting on a recommendation happens in the existing workflow it links to, under its own checks.
begin;

-- ---------------------------------------------------------------- thresholds
create table public.intelligence_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  delay_horizon_days integer not null default 3 check (delay_horizon_days between 0 and 14),
  recovery_drop_points numeric(5, 2) not null default 5 check (recovery_drop_points between 1 and 30),
  rejection_percent numeric(5, 2) not null default 5 check (rejection_percent between 1 and 50),
  energy_ratio numeric(5, 2) not null default 1.25 check (energy_ratio between 1.05 and 5),
  downtime_ratio numeric(5, 2) not null default 2 check (downtime_ratio between 1.1 and 10),
  downtime_min_minutes integer not null default 120 check (downtime_min_minutes between 15 and 10080),
  die_failures_90d integer not null default 2 check (die_failures_90d between 1 and 20),
  ncr_repeat integer not null default 2 check (ncr_repeat between 2 and 20),
  stagnant_days integer not null default 90 check (stagnant_days between 15 and 720),
  supplier_open_days integer not null default 14 check (supplier_open_days between 1 and 120),
  idle_horizon_days integer not null default 2 check (idle_horizon_days between 1 and 14),
  overdue_grace_days integer not null default 0 check (overdue_grace_days between 0 and 90),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  foreign key (company_id, updated_by) references public.app_users(company_id, id)
);
alter table public.intelligence_settings enable row level security;
revoke all on public.intelligence_settings from public, anon, authenticated;

create function private.p12_settings(p_company uuid)
returns table(delay_horizon_days integer, recovery_drop_points numeric, rejection_percent numeric, energy_ratio numeric, downtime_ratio numeric,
  downtime_min_minutes integer, die_failures_90d integer, ncr_repeat integer, stagnant_days integer, supplier_open_days integer, idle_horizon_days integer,
  overdue_grace_days integer, configured boolean)
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(s.delay_horizon_days, 3), coalesce(s.recovery_drop_points, 5), coalesce(s.rejection_percent, 5), coalesce(s.energy_ratio, 1.25),
    coalesce(s.downtime_ratio, 2), coalesce(s.downtime_min_minutes, 120), coalesce(s.die_failures_90d, 2), coalesce(s.ncr_repeat, 2),
    coalesce(s.stagnant_days, 90), coalesce(s.supplier_open_days, 14), coalesce(s.idle_horizon_days, 2), coalesce(s.overdue_grace_days, 0), s.company_id is not null
  from (select 1) x left join public.intelligence_settings s on s.company_id = p_company;
$$;

-- ---------------------------------------------------------------- §37 one framework: 15 domains over what exists
create function private.p12_domains()
returns table(domain text, seq integer, label text, jobs text[], proposal_types text[], exception_families text[])
language sql immutable set search_path = pg_catalog as $$
  values
    ('sales', 1, 'Sales', array['quotes.followups', 'quotes.expire'], array[]::text[], array['order']),
    ('customer', 2, 'Customer', array['crm.customer_health'], array[]::text[], array['delivery']),
    ('commercial', 3, 'Commercial', array['quotes.reprice_check'], array['quote.reprice', 'freight.estimate'], array['commercial']),
    ('metal', 4, 'Metal', array[]::text[], array[]::text[], array[]::text[]),
    ('planning', 5, 'Planning', array['orders.predict_late', 'press.plan_draft', 'calendar.check', 'orchestration.hourly'], array[]::text[], array[]::text[]),
    ('foundry', 6, 'Foundry', array['billets.forecast'], array['billet.shortage'], array[]::text[]),
    ('production', 7, 'Production', array['press.idle_reconcile'], array['production.expected_output'], array['production']),
    ('quality', 8, 'Quality', array['quality.ncr_detect', 'quality.sample_windows', 'quality.spc_check'], array[]::text[], array['quality']),
    ('die', 9, 'Die', array['dies.availability', 'dies.predict_service', 'dies.weight_drift'], array['die.service_due', 'die.weight_drift', 'profile.geometry'], array['die']),
    ('inventory', 10, 'Inventory', array['stock.reconcile', 'stock.arrival_reservations', 'stock.make_to_stock'], array['stock.reservation'], array['material', 'packaging']),
    ('procurement', 11, 'Procurement', array['stock.reorder'], array['stock.reorder'], array[]::text[]),
    ('financial', 12, 'Financial', array['receivables.reminders', 'receivables.statements', 'bank.rematch', 'billing.prepare_drafts', 'cash.forecast_snapshot',
      'periods.propose_close', 'series.propose'], array['bank.receipt_match', 'period.close_month', 'series.adopt'], array['finance']),
    ('maintenance', 13, 'Maintenance', array['maintenance.propose_pm'], array['maintenance.pm_due'], array[]::text[]),
    ('energy', 14, 'Energy', array[]::text[], array[]::text[], array[]::text[]),
    ('management', 15, 'Management', array['owner.digest', 'intelligence.morning', 'mis.monthly_pack', 'alerts.reevaluate', 'navigation.propose',
      'compliance.renewals', 'connections.health'], array['navigation.role_layout'], array['dispatch'])
$$;

-- Each §38 detector once: where it belongs, who answers, how fast, who must authorize the response, and what closes it.
create function private.p12_catalog()
returns table(kind text, domain text, title text, department text, respond_hours integer, authorization_rule text, action text, verification text, money boolean)
language sql immutable set search_path = pg_catalog as $$
  values
    ('orders_likely_delayed', 'planning', 'Order likely to miss its dispatch date', 'production_planning', 24,
      'None to replan. A new promised date to the customer goes through the order change rules.',
      'Confirm the plan for the order; if the date cannot be met, agree a new date with the customer through the delay notice.',
      'Order dispatched, or a revised dispatch date recorded and the customer informed.', false),
    ('material_shortages', 'foundry', 'Billets short for an open order', 'billet_inventory', 24,
      'None to plan a cast or purchase; purchase orders follow the purchase-order authority rules.',
      'Allocate billets, plan a cast, or raise a purchase requisition for the shortfall.',
      'Billets short on the order is zero.', false),
    ('unprotected_metal_exposure', 'metal', 'Fixed-price metal not protected', 'finance', 24,
      'Owner or accounts decide whether to book metal; bookings are recorded against the order.',
      'Book metal against the order, or agree a metal clause with the customer.',
      'Uncovered fixed-price kg on the order is zero, or the order basis is changed.', true),
    ('low_margin_quotations', 'commercial', 'Quotation below the minimum margin', 'sales', 24,
      'Low-margin quotation approval under the authority rules (a second person above the band).',
      'Reprice the quotation or route it for low-margin approval with a reason.',
      'Estimated margin at or above the minimum, or a recorded low-margin approval.', true),
    ('abnormal_recovery', 'production', 'Press recovery below its usual level', 'production', 48,
      'None to investigate. A change to a process recipe needs its engineering approval.',
      'Review billet length, butt and crop settings and die condition on the press; compare the jobs listed.',
      'Recovery over the next 14 days back within the set points of the press baseline.', false),
    ('excessive_scrap', 'production', 'Rejected weight above the limit on a job', 'quality', 24,
      'Quality decides disposition; a concession follows the concession rules.',
      'Inspect the rejected material, record the cause and contain any open bundles from the same job.',
      'Cause recorded on the job or an NCR raised.', false),
    ('abnormal_energy', 'energy', 'Energy per kg above its usual level', 'maintenance', 72,
      'None to investigate.',
      'Check the meter reading, heater and furnace settings and idle running on the source.',
      'Energy per kg over the next 7 days back within the ratio of the baseline.', false),
    ('die_failure_rate', 'die', 'Die failures increasing', 'tool_room', 48,
      'Die fitness and retirement decisions follow the die approval rules.',
      'Inspect the die, review its correction and nitriding history, and decide repair, re-nitride or replacement.',
      'No new failure on the die for 45 days, or the die retired.', false),
    ('unusual_downtime', 'maintenance', 'Downtime above the usual level', 'maintenance', 24,
      'Breakdown closure by the production manager.',
      'Find the stops behind the increase, close open breakdowns and plan preventive maintenance.',
      'Weekly downtime back within the ratio of the 4-week baseline.', false),
    ('repeated_quality_failures', 'quality', 'Repeated NCRs on a profile', 'quality', 48,
      'Quality closes NCRs; a concession follows the concession rules.',
      'Run a cause analysis across the NCRs and fix the process, die or inspection plan.',
      'NCRs closed with a cause and action, and no new NCR on the profile for 60 days.', false),
    ('stock_discrepancies', 'inventory', 'Stock records disagree', 'billet_inventory', 48,
      'Stock adjustments follow the adjustment approval rules.',
      'Count the affected stock and correct it through a stock adjustment or the owning workflow.',
      'The integrity scan no longer reports the finding.', false),
    ('idle_capacity', 'planning', 'Press with nothing planned', 'production_planning', 24,
      'None.',
      'Plan open orders or make-to-stock work on the press, or record planned maintenance.',
      'A job planned on the press within the horizon.', false),
    ('stagnant_inventory', 'inventory', 'Finished stock not moving', 'sales', 168,
      'Price changes follow the price floor rules; a write-off follows the write-off authority rules.',
      'Offer the stock to customers or dealers, reserve it against an order, or review it for rework.',
      'Bundles reserved, dispatched or transformed.', false),
    ('overdue_receivables', 'financial', 'Customer payment overdue', 'finance', 24,
      'Write-offs under the write-off authority rules; credit holds under the credit limit rules.',
      'Call the customer, record a payment promise, and review the credit limit and open orders.',
      'Overdue balance paid, or a payment promise recorded.', true),
    ('broken_payment_promises', 'financial', 'Payment promise broken', 'finance', 24,
      'Credit hold or limit changes under the credit limit rules.',
      'Escalate to the account owner and decide on a credit hold for new orders.',
      'Promised amount received, or a revised promise recorded.', true),
    ('supplier_delivery_risk', 'procurement', 'Purchase order not fully received', 'procurement', 48,
      'None to chase; changes to the order follow the purchase-order authority rules.',
      'Confirm a delivery date with the supplier and plan around the shortfall.',
      'Purchase order fully received, or closed.', false),
    ('customer_dissatisfaction', 'customer', 'Customer at risk', 'sales', 48,
      'Claims and credit notes follow the complaint and credit-note rules.',
      'Call the customer, resolve open complaints and agree corrective action.',
      'Complaints resolved and the next health score not at risk.', false),
    ('unresolved_handoffs', 'management', 'Handoff or exception past its due time', 'factory_management', 8,
      'As set on the exception type or task.',
      'Escalate to the responsible department head and record the resolution.',
      'Exception resolved or task completed.', false)
$$;

-- ---------------------------------------------------------------- §38 detectors, computed on read
create function private.p12_signals(p_company uuid)
returns table(kind text, severity text, subject text, condition text, sources jsonb, impact text, impact_value numeric, confidence text, uncertainty text,
  href text, observed_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare s record; v_today date := private.business_today(); v_min_margin numeric;
begin
  select * into s from private.p12_settings(p_company);
  select minimum_margin_percent into v_min_margin from public.company_settings_authorized where company_id = p_company;

  -- Orders likely to be delayed
  return query
  select 'orders_likely_delayed', case when o.expected_dispatch_date < v_today - 3 then 'critical' when o.expected_dispatch_date < v_today then 'high' else 'medium' end,
    coalesce(o.order_number, 'Order'),
    format('Promised dispatch %s; still at %s%s.', to_char(o.expected_dispatch_date, 'DD Mon YYYY'), replace(o.current_stage, '_', ' '),
      case when coalesce(o.billets_short, 0) > 0 then format('; %s billets short', o.billets_short) else '' end),
    jsonb_build_array(jsonb_build_object('type', 'order', 'id', o.id, 'label', coalesce(o.order_number, 'Order'), 'href', '/orders/' || o.id)),
    case when o.expected_dispatch_date < v_today then format('%s day(s) late', v_today - o.expected_dispatch_date) else format('Due in %s day(s)', o.expected_dispatch_date - v_today) end,
    o.order_value,
    case when o.expected_dispatch_date < v_today then 'high' else 'medium' end,
    case when o.expected_dispatch_date < v_today then 'The promised date has passed and the order is not dispatched.'
      else 'Inferred from the date and the current stage; the plan may still recover it.' end,
    '/orders/' || o.id, o.updated_at
  from public.orders o
  where o.company_id = p_company and o.deleted_at is null and o.expected_dispatch_date is not null
    and o.current_stage not in ('dispatched', 'delivered', 'payment_pending', 'closed', 'cancelled')
    and o.expected_dispatch_date <= v_today + s.delay_horizon_days;

  -- Material shortages
  return query
  select 'material_shortages', case when o.expected_dispatch_date is not null and o.expected_dispatch_date <= v_today + 7 then 'high' else 'medium' end,
    coalesce(o.order_number, 'Order'),
    format('%s of %s billets short (%s).', o.billets_short, coalesce(o.billets_required, o.billets_short), replace(coalesce(o.billet_allocation_status, 'not allocated'), '_', ' ')),
    jsonb_build_array(jsonb_build_object('type', 'order', 'id', o.id, 'label', coalesce(o.order_number, 'Order'), 'href', '/orders/' || o.id)),
    case when o.expected_dispatch_date is null then 'No dispatch date' else format('Dispatch %s', to_char(o.expected_dispatch_date, 'DD Mon YYYY')) end,
    null::numeric, 'high', 'From the order''s billet allocation.', '/production/billet-forecast', o.updated_at
  from public.orders o
  where o.company_id = p_company and o.deleted_at is null and coalesce(o.billets_short, 0) > 0
    and o.current_stage not in ('dispatched', 'delivered', 'payment_pending', 'closed', 'cancelled');

  -- Unprotected metal exposure
  return query
  select 'unprotected_metal_exposure', case when m.exposure >= 50000 then 'high' else 'medium' end, coalesce(m.order_number, 'Order'),
    format('%s kg on a fixed metal price is not protected; the reference rate has moved %s per kg since the quotation.', round(m.uncovered_kg, 1), round(m.movement_per_kg, 2)),
    jsonb_build_array(jsonb_build_object('type', 'order', 'id', m.order_id, 'label', coalesce(m.order_number, 'Order'), 'href', '/orders/' || m.order_id)),
    'Contribution at risk at today''s reference rate', m.exposure,
    case when m.basis_recorded then 'medium' else 'low' end,
    case when m.basis_recorded then 'Uses today''s reference rate, which may move again.' else 'No metal basis is recorded on the order, so it is treated as fixed price.' end,
    '/insights/metal-exposure/register', now()
  from private.p11_metal_register(p_company) m
  where m.exposure > 0;

  -- Low-margin quotations
  if v_min_margin is not null then
    return query
    select 'low_margin_quotations', case when q.estimated_profit_percent < 0 then 'high' else 'medium' end, coalesce(q.quote_number, 'Quotation'),
      format('Estimated margin %s %% is below the minimum %s %%.', round(q.estimated_profit_percent, 1), round(v_min_margin, 1)),
      jsonb_build_array(jsonb_build_object('type', 'quote', 'id', q.id, 'label', coalesce(q.quote_number, 'Quotation'), 'href', '/quotes/' || q.id)),
      'Quotation value', q.grand_total, 'high', 'From the quotation''s own costing.', '/quotes/' || q.id, q.updated_at
    from public.quotes q
    where q.company_id = p_company and q.deleted_at is null and q.status in ('draft', 'internal_review', 'approved_for_sending', 'sent')
      and q.estimated_profit_percent is not null and q.estimated_profit_percent < v_min_margin;
  end if;

  -- Abnormal production recovery, by press: last 14 days against the 15-90 days before
  return query
  with j as (
    select pj.machine_id, pj.id, pj.job_number, pj.completed_at, pj.input_billet_weight inp, pj.output_good_weight good
    from public.production_jobs pj
    where pj.company_id = p_company and pj.status = 'completed' and pj.machine_id is not null and coalesce(pj.input_billet_weight, 0) > 0
      and pj.output_good_weight is not null and pj.completed_at >= now() - interval '90 days'
  ), w as (
    select j.machine_id,
      sum(j.good) filter (where j.completed_at >= now() - interval '14 days') * 100 / nullif(sum(j.inp) filter (where j.completed_at >= now() - interval '14 days'), 0) recent,
      count(*) filter (where j.completed_at >= now() - interval '14 days') recent_jobs,
      sum(j.good) filter (where j.completed_at < now() - interval '14 days') * 100 / nullif(sum(j.inp) filter (where j.completed_at < now() - interval '14 days'), 0) base,
      count(*) filter (where j.completed_at < now() - interval '14 days') base_jobs,
      jsonb_agg(jsonb_build_object('type', 'production_job', 'id', j.id, 'label', coalesce(j.job_number, 'Job'), 'href', '/production/' || j.id)
        order by j.completed_at desc) filter (where j.completed_at >= now() - interval '14 days') recent_sources
    from j group by j.machine_id
  )
  select 'abnormal_recovery', case when w.base - w.recent >= 2 * s.recovery_drop_points then 'high' else 'medium' end, coalesce(mc.machine_name, 'Press'),
    format('Recovery %s %% over the last 14 days against %s %% before (%s and %s jobs).', round(w.recent, 1), round(w.base, 1), w.recent_jobs, w.base_jobs),
    (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(w.recent_sources) e limit 5) x),
    format('%s points lower', round(w.base - w.recent, 1)), null::numeric,
    case when w.recent_jobs >= 5 and w.base_jobs >= 10 then 'high' else 'medium' end,
    'Recovery = good output / billet input on completed jobs. Few jobs make the comparison less certain; a product mix change can also move it.',
    '/production', now()
  from w left join public.machines mc on mc.id = w.machine_id and mc.company_id = p_company
  where w.recent_jobs >= 2 and w.base_jobs >= 3 and w.recent < w.base - s.recovery_drop_points;

  -- Excessive scrap: QC-rejected weight share on recently completed jobs
  return query
  select 'excessive_scrap', case when pj.rejected_weight * 100 / (pj.output_good_weight + pj.rejected_weight) >= 2 * s.rejection_percent then 'high' else 'medium' end,
    coalesce(pj.job_number, 'Job'),
    format('%s kg rejected of %s kg produced (%s %%).', round(pj.rejected_weight, 1), round(pj.output_good_weight + pj.rejected_weight, 1),
      round(pj.rejected_weight * 100 / (pj.output_good_weight + pj.rejected_weight), 1)),
    jsonb_build_array(jsonb_build_object('type', 'production_job', 'id', pj.id, 'label', coalesce(pj.job_number, 'Job'), 'href', '/production/' || pj.id)),
    format('%s kg rejected', round(pj.rejected_weight, 1)), null::numeric, 'high', 'From the job''s recorded rejected weight.', '/production/' || pj.id, pj.completed_at
  from public.production_jobs pj
  where pj.company_id = p_company and pj.status = 'completed' and pj.completed_at >= now() - interval '14 days' and coalesce(pj.rejected_weight, 0) > 0
    and coalesce(pj.output_good_weight, 0) + pj.rejected_weight > 0
    and pj.rejected_weight * 100 / (coalesce(pj.output_good_weight, 0) + pj.rejected_weight) > s.rejection_percent;

  -- Abnormal energy per kg, by source: last 7 days against the 8-60 days before
  return query
  with e as (
    select coalesce(er.machine_id, er.source_name, er.energy_type) src, er.energy_type, er.unit, er.reading_date, er.consumption, er.production_kg, er.id
    from public.energy_readings er
    where er.company_id = p_company and er.reading_date >= v_today - 60 and coalesce(er.production_kg, 0) > 0 and er.consumption is not null
  ), w as (
    select e.src, e.energy_type, e.unit,
      sum(e.consumption) filter (where e.reading_date > v_today - 7) / nullif(sum(e.production_kg) filter (where e.reading_date > v_today - 7), 0) recent,
      count(*) filter (where e.reading_date > v_today - 7) recent_n,
      sum(e.consumption) filter (where e.reading_date <= v_today - 7) / nullif(sum(e.production_kg) filter (where e.reading_date <= v_today - 7), 0) base,
      count(*) filter (where e.reading_date <= v_today - 7) base_n,
      jsonb_agg(jsonb_build_object('type', 'energy_reading', 'id', e.id, 'label', to_char(e.reading_date, 'DD Mon'), 'href', '/energy') order by e.reading_date desc)
        filter (where e.reading_date > v_today - 7) srcs
    from e group by e.src, e.energy_type, e.unit
  )
  select 'abnormal_energy', case when w.recent >= 1.5 * w.base * s.energy_ratio / 1.25 then 'high' else 'medium' end,
    format('%s (%s)', w.src, replace(w.energy_type, '_', ' ')),
    format('%s %s per kg over the last 7 days against %s before.', round(w.recent, 3), w.unit, round(w.base, 3)),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(w.srcs) x limit 5) y),
    format('%s x the usual level', round(w.recent / w.base, 2)), null::numeric,
    case when w.base_n >= 10 then 'medium' else 'low' end,
    'Readings depend on recorded production kg for the same days; a missing or late reading distorts the ratio.', '/energy', now()
  from w
  where w.recent_n >= 1 and w.base_n >= 3 and w.base > 0 and w.recent >= w.base * s.energy_ratio;

  -- Increasing die failure rates
  return query
  with f as (
    select df.die_id, count(*) filter (where df.occurred_at >= now() - interval '45 days') recent,
      count(*) filter (where df.occurred_at < now() - interval '45 days') before, count(*) total,
      jsonb_agg(jsonb_build_object('type', 'die_failure', 'id', df.id, 'label', replace(df.failure_mode, '_', ' ') || ' ' || to_char(df.occurred_at, 'DD Mon'),
        'href', '/dies/' || df.die_id) order by df.occurred_at desc) srcs
    from public.die_failures df
    where df.company_id = p_company and df.occurred_at >= now() - interval '90 days'
    group by df.die_id
  )
  select 'die_failure_rate', case when f.recent >= 3 then 'high' else 'medium' end, coalesce(d.die_number, 'Die'),
    format('%s failure(s) in the last 45 days against %s in the 45 days before.', f.recent, f.before),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(f.srcs) x limit 5) y),
    format('%s failures in 90 days', f.total), null::numeric, case when f.total >= 4 then 'high' else 'medium' end,
    'Counts recorded die failures; unrecorded failures are not seen.', '/dies/' || f.die_id, now()
  from f left join public.dies d on d.id = f.die_id and d.company_id = p_company
  where f.total >= s.die_failures_90d and f.recent > f.before;

  -- Unusual downtime by machine: last 7 days against the weekly average of the 4 weeks before
  return query
  with stops as (
    select ps.machine_id, ps.id, 'press_stop' t, ps.starts_at at_, extract(epoch from (coalesce(ps.ends_at, now()) - ps.starts_at)) / 60 mins
    from public.press_stops ps where ps.company_id = p_company and ps.starts_at >= now() - interval '35 days'
    union all
    select bl.machine_ref_id, bl.id, 'breakdown', coalesce(bl.start_time, bl.breakdown_date::timestamptz),
      coalesce(bl.downtime_minutes::numeric, extract(epoch from (coalesce(bl.end_time, now()) - bl.start_time)) / 60, 0)
    from public.breakdown_logs bl where bl.company_id = p_company and bl.machine_ref_id is not null and coalesce(bl.start_time, bl.breakdown_date::timestamptz) >= now() - interval '35 days'
  ), w as (
    select st.machine_id, sum(st.mins) filter (where st.at_ >= now() - interval '7 days') recent, sum(st.mins) filter (where st.at_ < now() - interval '7 days') / 4 base,
      jsonb_agg(jsonb_build_object('type', st.t, 'id', st.id, 'label', replace(st.t, '_', ' ') || ' ' || to_char(st.at_, 'DD Mon'), 'href', '/production/floor')
        order by st.mins desc) filter (where st.at_ >= now() - interval '7 days') srcs
    from stops st group by st.machine_id
  )
  select 'unusual_downtime', case when w.recent >= 2 * s.downtime_ratio * greatest(w.base, s.downtime_min_minutes / s.downtime_ratio) then 'high' else 'medium' end,
    coalesce(mc.machine_name, 'Machine'),
    format('%s minutes stopped in the last 7 days against a weekly average of %s.', round(w.recent), round(coalesce(w.base, 0))),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(w.srcs) x limit 5) y),
    format('%s hours lost this week', round(w.recent / 60, 1)), null::numeric,
    case when coalesce(w.base, 0) > 0 then 'medium' else 'low' end,
    case when coalesce(w.base, 0) > 0 then 'Uses recorded stops and breakdowns; unrecorded stops are not seen.' else 'No stops were recorded in the 4 weeks before, so there is no baseline.' end,
    '/production/floor', now()
  from w left join public.machines mc on mc.id = w.machine_id and mc.company_id = p_company
  where w.recent >= s.downtime_min_minutes and w.recent > s.downtime_ratio * coalesce(w.base, 0);

  -- Repeated quality failures on a profile
  return query
  with n as (
    select qn.profile_id, count(*) c,
      jsonb_agg(jsonb_build_object('type', 'ncr', 'id', qn.id, 'label', coalesce(qn.ncr_number, 'NCR'), 'href', '/quality/ncrs/' || qn.id) order by qn.created_at desc) srcs
    from public.quality_ncrs qn
    where qn.company_id = p_company and qn.profile_id is not null and qn.status <> 'dismissed' and qn.created_at >= now() - interval '60 days'
    group by qn.profile_id
  )
  select 'repeated_quality_failures', case when n.c >= 2 * s.ncr_repeat then 'high' else 'medium' end, coalesce(pr.profile_code, pr.profile_name, 'Profile'),
    format('%s NCRs on this profile in the last 60 days.', n.c),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(n.srcs) x limit 5) y),
    format('%s NCRs', n.c), null::numeric, 'high', 'From recorded NCRs that were not dismissed.', '/quality/ncrs', now()
  from n left join public.aluminium_profiles pr on pr.id = n.profile_id and pr.company_id = p_company
  where n.c >= s.ncr_repeat;

  -- Stock discrepancies from the Phase 10 integrity scan, one recommendation per finding type
  return query
  select 'stock_discrepancies', max(case g.severity when 'critical' then 'critical' when 'high' then 'high' when 'medium' then 'medium' else 'low' end),
    replace(g.code, '_', ' '), format('%s finding(s) of this type in the stock integrity scan.', count(*)),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select jsonb_build_object('type', g2.record_type, 'id', g2.record_id, 'label', g2.label,
      'href', '/inventory/authority/integrity?code=' || g2.code) x from private.p10_integrity(p_company) g2 where g2.code = g.code limit 5) y),
    format('%s record(s)', count(*)), null::numeric, 'high', 'From the integrity scan of the stock ledger at the time of reading.',
    '/inventory/authority/integrity?code=' || g.code, now()
  from private.p10_integrity(p_company) g group by g.code;

  -- Idle capacity: presses with nothing planned in the horizon
  return query
  select 'idle_capacity', case when waiting.n > 0 then 'medium' else 'low' end, coalesce(mc.machine_name, 'Press'),
    format('Nothing planned from %s to %s%s.', to_char(v_today, 'DD Mon'), to_char(v_today + s.idle_horizon_days, 'DD Mon'),
      case when waiting.n > 0 then format('; %s open order(s) have no production job', waiting.n) else '' end),
    jsonb_build_array(jsonb_build_object('type', 'machine', 'id', mc.id, 'label', coalesce(mc.machine_name, 'Press'), 'href', '/production/press-planning')),
    format('%s day(s) of press time', s.idle_horizon_days + 1), null::numeric, 'medium',
    'Planned dates may not be recorded for every job; a job planned without a press is not counted.', '/production/press-planning', now()
  from public.machines mc
  cross join lateral (select count(*) n from public.orders o where o.company_id = p_company and o.deleted_at is null
    and o.current_stage in ('order_confirmed', 'die_ready', 'billet_ready')
    and not exists (select 1 from public.production_jobs pj where pj.company_id = p_company and pj.order_id = o.id and pj.status <> 'cancelled')) waiting
  where mc.company_id = p_company and coalesce(mc.is_active, true) and coalesce(mc.status, 'active') not in ('inactive', 'retired', 'decommissioned')
    and (mc.machine_type ilike '%press%' or mc.press_capacity_ton is not null)
    and not exists (select 1 from public.production_jobs pj where pj.company_id = p_company and pj.machine_id = mc.id
      and pj.status in ('planned', 'ready', 'in_progress') and pj.planned_date between v_today and v_today + s.idle_horizon_days);

  -- Stagnant finished stock by profile
  return query
  with b as (
    select psb.profile_id, count(*) n, sum(psb.total_weight_kg) kg, min(psb.created_at) oldest,
      jsonb_agg(jsonb_build_object('type', 'bundle', 'id', psb.id, 'label', coalesce(psb.bundle_number, 'Bundle'), 'href', '/inventory/authority/bundles') order by psb.created_at) srcs
    from public.profile_stock_batches psb
    where psb.company_id = p_company and psb.status = 'available' and psb.dealer_id is null and psb.created_at < now() - make_interval(days => s.stagnant_days)
    group by psb.profile_id
  )
  select 'stagnant_inventory', case when b.kg >= 1000 then 'medium' else 'low' end, coalesce(pr.profile_code, pr.profile_name, 'Profile'),
    format('%s bundle(s), %s kg available for more than %s days; oldest from %s.', b.n, round(coalesce(b.kg, 0), 1), s.stagnant_days, to_char(b.oldest, 'DD Mon YYYY')),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(b.srcs) x limit 5) y),
    format('%s kg idle', round(coalesce(b.kg, 0))), null::numeric, 'high', 'Age is counted from when the bundle was recorded.', '/inventory/authority/bundles', now()
  from b left join public.aluminium_profiles pr on pr.id = b.profile_id and pr.company_id = p_company;

  -- Overdue receivables by customer
  return query
  with inv as (
    select i.customer_id, sum(i.balance_due) due, max(v_today - i.due_date) days, count(*) n,
      jsonb_agg(jsonb_build_object('type', 'invoice', 'id', i.id, 'label', coalesce(i.invoice_number, 'Invoice'), 'href', '/invoices/' || i.id) order by i.due_date) srcs
    from public.invoices i
    where i.company_id = p_company and i.deleted_at is null and i.status not in ('draft', 'paid', 'cancelled', 'credited') and coalesce(i.balance_due, 0) > 0
      and i.due_date < v_today - s.overdue_grace_days
    group by i.customer_id
  )
  select 'overdue_receivables', case when inv.days > 90 then 'critical' when inv.days > 30 then 'high' else 'medium' end, coalesce(c.company_name, c.customer_name, 'Customer'),
    format('%s invoice(s) overdue, the oldest by %s days.', inv.n, inv.days),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(inv.srcs) x limit 5) y),
    'Overdue balance', inv.due, 'high', 'From invoice balances; receipts not yet recorded are not seen.', '/customers/' || inv.customer_id, now()
  from inv left join public.customers c on c.id = inv.customer_id and c.company_id = p_company;

  -- Broken payment promises: cash received since the promise, as the collections workflow counts it (credits and non-cash
  -- adjustments do not fulfil a promise; a disputed promise is handled as a dispute, not as broken).
  return query
  select 'broken_payment_promises', 'high', coalesce(i.invoice_number, 'Invoice'),
    format('Promised %s by %s; %s cash received since the promise.', round(cp.amount, 2), to_char(cp.due_date, 'DD Mon YYYY'), round(greatest(cash.received - cp.baseline_cash, 0), 2)),
    jsonb_build_array(jsonb_build_object('type', 'invoice', 'id', i.id, 'label', coalesce(i.invoice_number, 'Invoice'), 'href', '/invoices/' || i.id)),
    'Promised amount not received', greatest(cp.amount - greatest(cash.received - cp.baseline_cash, 0), 0),
    'high', 'Counts cash receipts on the invoice since the promise; credits and adjustments are not counted as payment.', '/invoices/' || i.id, cp.created_at
  from public.collection_promises cp join public.invoices i on i.id = cp.invoice_id and i.company_id = p_company
  cross join lateral (select private.coordination_invoice_cash(cp.company_id, cp.invoice_id) received) cash
  where cp.company_id = p_company and cp.withdrawn_at is null and cp.due_date < v_today and coalesce(cp.disputed_amount, 0) = 0
    and i.deleted_at is null and i.status <> 'cancelled' and coalesce(i.balance_due, 0) > 0
    and greatest(cash.received - cp.baseline_cash, 0) < cp.amount;

  -- Supplier delivery risk: open purchase orders not fully received after the set number of days
  return query
  with po as (
    select p.id, p.po_number, p.vendor_name_snapshot, p.order_date,
      (select coalesce(sum(l.ordered_quantity), 0) from public.purchase_order_lines l where l.company_id = p_company and l.purchase_order_id = p.id) ordered,
      (select coalesce(sum(r.accepted_quantity), 0) from public.purchase_receipt_lines r where r.company_id = p_company and r.purchase_order_id = p.id) received
    from public.purchase_orders p
    where p.company_id = p_company and p.status = 'open' and p.order_date < v_today - s.supplier_open_days
  )
  select 'supplier_delivery_risk', case when po.order_date < v_today - 2 * s.supplier_open_days then 'high' else 'medium' end,
    coalesce(po.po_number, 'Purchase order'),
    format('%s: %s of %s received, %s days after the order.', coalesce(po.vendor_name_snapshot, 'Supplier'), round(po.received, 2), round(po.ordered, 2), v_today - po.order_date),
    jsonb_build_array(jsonb_build_object('type', 'purchase_order', 'id', po.id, 'label', coalesce(po.po_number, 'Purchase order'), 'href', '/vendors/purchasing')),
    format('%s %% outstanding', round((po.ordered - po.received) * 100 / nullif(po.ordered, 0))), null::numeric, 'medium',
    'No promised delivery date is recorded on purchase orders, so age since the order date is used.', '/vendors/purchasing', now()
  from po where po.ordered > po.received;

  -- Customer dissatisfaction: at-risk health score or open complaints
  return query
  with h as (
    select distinct on (chs.customer_id) chs.customer_id, chs.band, chs.score, chs.reasons, chs.scored_on
    from public.customer_health_scores chs where chs.company_id = p_company order by chs.customer_id, chs.scored_on desc, chs.created_at desc
  ), cc as (
    select c.customer_id, count(*) n, bool_or(c.severity in ('critical', 'high')) serious,
      jsonb_agg(jsonb_build_object('type', 'complaint', 'id', c.id, 'label', coalesce(c.complaint_number, 'Complaint'), 'href', '/quality/complaints/' || c.id) order by c.logged_at desc) srcs
    from public.customer_complaints c where c.company_id = p_company and c.status in ('open', 'investigating', 'action') group by c.customer_id
  ), k as (
    select coalesce(h.customer_id, cc.customer_id) customer_id, h.band, h.score, h.reasons, cc.n, cc.serious, cc.srcs
    from h full join cc on cc.customer_id = h.customer_id
    where h.band = 'at_risk' or cc.n > 0
  )
  select 'customer_dissatisfaction', case when coalesce(k.serious, false) or (k.band = 'at_risk' and coalesce(k.n, 0) > 0) then 'high' else 'medium' end,
    coalesce(cu.company_name, cu.customer_name, 'Customer'),
    concat_ws('; ', case when k.band = 'at_risk' then format('Health score %s (at risk)', k.score) end,
      case when coalesce(k.n, 0) > 0 then format('%s open complaint(s)', k.n) end) || '.',
    coalesce((select jsonb_agg(x) from (select x from jsonb_array_elements(k.srcs) x limit 5) y), '[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('type', 'customer', 'id', k.customer_id, 'label', coalesce(cu.company_name, cu.customer_name, 'Customer'), 'href', '/customers/' || k.customer_id)),
    coalesce(array_to_string(k.reasons[1:2], '; '), 'Open complaints'), null::numeric,
    case when k.band = 'at_risk' and coalesce(k.n, 0) > 0 then 'high' else 'medium' end,
    'The health score is computed nightly; complaints are current.', '/customers/' || k.customer_id, now()
  from k left join public.customers cu on cu.id = k.customer_id and cu.company_id = p_company;

  -- Unresolved operational handoffs: exceptions and handoff tasks past their due time
  return query
  select 'unresolved_handoffs', case when x.severity = 'critical' or x.due_at < now() - interval '24 hours' then 'high' else 'medium' end,
    coalesce(x.exception_number, 'Exception'),
    format('%s: due %s, owned by %s.', x.title, to_char(x.due_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), replace(x.owner_department, '_', ' ')),
    jsonb_build_array(jsonb_build_object('type', 'exception', 'id', x.id, 'label', coalesce(x.exception_number, 'Exception'), 'href', '/orders/exceptions/' || x.id)),
    format('%s hour(s) overdue', round(extract(epoch from (now() - x.due_at)) / 3600)), null::numeric, 'high', 'From the exception register.', '/orders/exceptions/' || x.id, x.updated_at
  from public.olo_exceptions x
  where x.company_id = p_company and x.status in ('open', 'acknowledged') and x.due_at < now();
  return query
  with t as (
    select tk.*, coalesce(tk.workflow_due_at, ((tk.due_date + 1)::timestamp at time zone 'Asia/Kolkata')) due
    from public.tasks tk
    where tk.company_id = p_company and tk.status in ('open', 'in_progress') and (tk.handoff_key is not null or tk.workflow_key is not null)
      and coalesce(tk.workflow_due_at, ((tk.due_date + 1)::timestamp at time zone 'Asia/Kolkata')) < now()
  )
  select 'unresolved_handoffs', case when t.due < now() - interval '24 hours' then 'high' else 'medium' end, left(t.title, 120),
    format('Handoff to %s due %s is not complete.', replace(coalesce(t.handoff_team, t.workflow_department, 'a team'), '_', ' '),
      to_char(t.due at time zone 'Asia/Kolkata', 'DD Mon HH24:MI')),
    jsonb_build_array(jsonb_build_object('type', 'task', 'id', t.id, 'label', left(t.title, 80), 'href', '/tasks/' || t.id)),
    format('%s hour(s) overdue', round(extract(epoch from (now() - t.due)) / 3600)), null::numeric, 'high',
    'From the task''s due time; a task with only a due date is counted overdue from the end of that day.', '/tasks/' || t.id, t.updated_at
  from t;
end $$;

-- ---------------------------------------------------------------- §39 governance
create function private.p12_governance(p_company uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object(
    'provider', (select jsonb_build_object('ai_enabled', coalesce(cs.ai_enabled, false), 'allow_external_ai', coalesce(cs.allow_external_ai, false),
        'ai_provider', cs.ai_provider) from (select 1) x left join public.company_settings cs on cs.company_id = p_company),
    'assistant', jsonb_build_object(
      'requests_30d', (select count(*) from public.factory_assistant_interactions fa where fa.company_id = p_company and fa.created_at >= now() - interval '30 days'),
      'failed_30d', (select count(*) from public.factory_assistant_interactions fa where fa.company_id = p_company and fa.created_at >= now() - interval '30 days' and fa.status = 'failed'),
      'external_30d', (select count(*) from public.factory_assistant_interactions fa where fa.company_id = p_company and fa.created_at >= now() - interval '30 days' and fa.provider <> 'local'),
      'quotation_assistant_30d', (select count(*) from public.ai_interactions ai where ai.company_id = p_company and ai.created_at >= now() - interval '30 days'),
      'last_at', greatest((select max(fa.created_at) from public.factory_assistant_interactions fa where fa.company_id = p_company),
        (select max(ai.created_at) from public.ai_interactions ai where ai.company_id = p_company)),
      'by_mode', coalesce((select jsonb_agg(jsonb_build_object('mode', m.mode, 'provider', m.provider, 'status', m.status, 'count', m.n) order by m.n desc)
        from (select fa.mode, fa.provider, fa.status, count(*) n from public.factory_assistant_interactions fa where fa.company_id = p_company
          and fa.created_at >= now() - interval '30 days' group by 1, 2, 3) m), '[]'::jsonb)),
    'proposals', (select jsonb_build_object('open', count(*) filter (where pr.status = 'open'),
        'accepted_30d', count(*) filter (where pr.status in ('accepted', 'edited') and pr.decided_at >= now() - interval '30 days'),
        'rejected_30d', count(*) filter (where pr.status = 'rejected' and pr.decided_at >= now() - interval '30 days'),
        'expired_or_stale_30d', count(*) filter (where pr.status in ('expired', 'stale') and pr.created_at >= now() - interval '30 days'),
        'decided_without_person', count(*) filter (where pr.status in ('accepted', 'edited', 'rejected') and pr.decided_by is null))
      from public.proposals pr where pr.company_id = p_company),
    'jobs', (select jsonb_build_object('runs_7d', count(*), 'failed_7d', count(*) filter (where r.status <> 'succeeded'), 'last_at', max(r.finished_at))
      from public.system_job_runs r where r.company_id = p_company and r.started_at >= now() - interval '7 days'),
    -- Decisions no model may take, and the deterministic control that holds each to a signed-in person.
    'protected_decisions', jsonb_build_array(
      jsonb_build_object('decision', 'Payments', 'control', 'Supplier payments are recorded by accounts; with a payment rule each needs an approved release from a different person.',
        'in_place', to_regprocedure('private.p11_payment_guard()') is not null),
      jsonb_build_object('decision', 'Financial write-offs', 'control', 'Write-offs pass the write-off authority rules with a named approver.',
        'in_place', to_regprocedure('private.authority_enforce(uuid,text,text,uuid,text,text,numeric,uuid)') is not null),
      jsonb_build_object('decision', 'Material release', 'control', 'The material release authority decides every release from QC, restrictions and concessions.',
        'in_place', to_regclass('public.quality_material_restrictions') is not null or to_regclass('public.wip_release_decisions') is not null),
      jsonb_build_object('decision', 'Failed chemistry', 'control', 'Cast chemistry outside specification blocks billet release until QA records a decision.',
        'in_place', to_regclass('public.foundry_chemistry_tests') is not null),
      jsonb_build_object('decision', 'Quality concessions', 'control', 'Concessions are approved by quality, owner or admin under the concession rules.',
        'in_place', to_regclass('public.quality_concessions') is not null),
      jsonb_build_object('decision', 'Safety overrides', 'control', 'Permits and lockouts are signed by named people; no override path exists in the assistant.',
        'in_place', to_regclass('public.safety_permits') is not null),
      jsonb_build_object('decision', 'Engineering parameter changes', 'control', 'Process recipe revisions are approved by engineering before a press can use them.',
        'in_place', to_regclass('public.press_recipe_revisions') is not null)),
    'safeguards', jsonb_build_array(
      'The assistant answers from records read with the person''s own role; it has no approval, payment, release or write command.',
      'Every assistant request is logged with its request hash, provider and outcome; a repeated request id is refused.',
      'Only an uploaded photograph is sent to an external model, only for owner, admin or accounts, only when the company allows external AI, and the result is a proposal the person reviews.',
      'Recommendations are computed by fixed rules from current records and show their source records, confidence and the time they were read.',
      'Proposals are accepted or rejected only by a signed-in person; the database re-runs the action with its own checks on acceptance.'));
$$;

-- ---------------------------------------------------------------- one command
create function public.intelligence_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; v_role text; p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1)));
  v_money boolean; v_counts jsonb; v_domain text; v_severity text; v_kind text; v_rows jsonb; v_total integer; v_reason text; v_now timestamptz := clock_timestamp();
begin
  if p_command in ('framework', 'signals') then
    a := private.olo_actor(private.olo_reader_roles());
  elsif p_command in ('governance', 'settings') then
    a := private.olo_actor(array['owner', 'admin']);
  elsif p_command = 'settings.save' then
    a := private.olo_actor(array['owner']);
  else
    raise exception 'Unknown intelligence command %', p_command using errcode = '22023';
  end if;
  company := (a ->> 'company')::uuid; actor := (a ->> 'actor')::uuid; v_role := a ->> 'role';
  v_money := v_role = any(private.p6_cost_roles());

  if p_command = 'framework' then
    select coalesce(jsonb_object_agg(z.kind, z.n), '{}'::jsonb) into v_counts from (select sg.kind, count(*) n from private.p12_signals(company) sg group by sg.kind) z;
    return jsonb_build_object('read_at', v_now, 'domains', (
      select jsonb_agg(jsonb_build_object('domain', d.domain, 'label', d.label,
        'detectors', (select coalesce(jsonb_agg(jsonb_build_object('kind', c.kind, 'title', c.title, 'restricted', c.money and not v_money,
            'count', case when c.money and not v_money then null else coalesce((v_counts ->> c.kind)::integer, 0) end) order by c.title), '[]'::jsonb)
          from private.p12_catalog() c where c.domain = d.domain),
        'jobs', (select coalesce(jsonb_agg(jsonb_build_object('job_key', r.job_key, 'label', r.label, 'schedule', r.schedule, 'last_status', lr.status,
            'last_finished_at', lr.finished_at, 'fresh', lr.status = 'succeeded' and lr.finished_at >= now() - case r.schedule when 'hourly' then interval '3 hours' else interval '30 hours' end)
            order by r.job_key), '[]'::jsonb)
          from private.ap_job_registry() r
          left join lateral (select x.status, x.finished_at from public.system_job_runs x where x.company_id = company and x.job_key = r.job_key order by x.started_at desc limit 1) lr on true
          where r.job_key = any(d.jobs) or (d.domain = 'management' and not exists (select 1 from private.p12_domains() d2 where r.job_key = any(d2.jobs)))),
        'open_proposals', (select count(*) from public.proposals pr where pr.company_id = company and pr.status = 'open' and pr.proposal_type = any(d.proposal_types)),
        'open_exceptions', (select count(*) from public.olo_exceptions x join public.olo_exception_types t on t.code = x.code
          where x.company_id = company and x.status in ('open', 'acknowledged') and t.family = any(d.exception_families)))
        order by d.seq)
      from private.p12_domains() d));

  elsif p_command = 'signals' then
    v_domain := nullif(p ->> 'domain', ''); v_severity := nullif(p ->> 'severity', ''); v_kind := nullif(p ->> 'kind', '');
    if v_domain is not null and not exists (select 1 from private.p12_domains() d where d.domain = v_domain) then raise exception 'Unknown domain' using errcode = '22023'; end if;
    if v_severity is not null and v_severity not in ('critical', 'high', 'medium', 'low') then raise exception 'Unknown severity' using errcode = '22023'; end if;
    if v_kind is not null and not exists (select 1 from private.p12_catalog() c where c.kind = v_kind) then raise exception 'Unknown recommendation kind' using errcode = '22023'; end if;
    with all_rows as (
      select sg.*, c.domain, c.title, c.department, c.respond_hours, c.authorization_rule, c.action, c.verification, c.money,
        case sg.severity when 'critical' then 1 when 'high' then 2 when 'medium' then 3 else 4 end rank
      from private.p12_signals(company) sg join private.p12_catalog() c on c.kind = sg.kind
      where (not c.money or v_money) and (v_domain is null or c.domain = v_domain) and (v_severity is null or sg.severity = v_severity) and (v_kind is null or sg.kind = v_kind)
    ), counted as (select r.*, count(*) over () total from all_rows r order by r.rank, r.observed_at desc nulls last, r.subject, r.kind, r.sources::text offset (v_page - 1) * 10 limit 10)
    select coalesce(jsonb_agg(jsonb_build_object(
        'kind', x.kind, 'domain', x.domain, 'title', x.title, 'subject', x.subject, 'severity', x.severity,
        'condition', x.condition, 'sources', x.sources, 'impact', x.impact,
        -- amounts (order value, balances, exposure) only for the roles that read money, whatever the kind
        'impact_value', case when v_money then x.impact_value end,
        'action', x.action, 'department', x.department, 'respond_within_hours', x.respond_hours,
        'respond_by', coalesce(x.observed_at, v_now) + make_interval(hours => x.respond_hours),
        'authorization', x.authorization_rule, 'confidence', x.confidence, 'uncertainty', x.uncertainty, 'verification', x.verification,
        'href', x.href, 'observed_at', x.observed_at) order by x.rank, x.observed_at desc nulls last, x.subject, x.kind, x.sources::text), '[]'::jsonb), coalesce(max(x.total), 0)
      into v_rows, v_total from counted x;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'read_at', v_now,
      'severity_counts', (select coalesce(jsonb_object_agg(z.severity, z.n), '{}'::jsonb) from (select sg.severity, count(*) n from private.p12_signals(company) sg
        join private.p12_catalog() c on c.kind = sg.kind where (not c.money or v_money) and (v_domain is null or c.domain = v_domain) group by sg.severity) z),
      'restricted', not v_money,
      'basis', 'Computed by fixed rules from current records at the time shown. Nothing here changes a record; each recommendation links to the workflow where it is handled, under that workflow''s own checks.');

  elsif p_command = 'governance' then
    return private.p12_governance(company) || jsonb_build_object('read_at', v_now);

  elsif p_command = 'settings' then
    return (select to_jsonb(s) from private.p12_settings(company) s);

  elsif p_command = 'settings.save' then
    v_reason := btrim(coalesce(p ->> 'reason', ''));
    if length(v_reason) not between 5 and 300 then raise exception 'Give a reason of 5 to 300 characters' using errcode = '22023'; end if;
    insert into public.intelligence_settings(company_id, delay_horizon_days, recovery_drop_points, rejection_percent, energy_ratio, downtime_ratio, downtime_min_minutes,
      die_failures_90d, ncr_repeat, stagnant_days, supplier_open_days, idle_horizon_days, overdue_grace_days, reason, updated_by, updated_at)
    values (company, (p ->> 'delay_horizon_days')::integer, (p ->> 'recovery_drop_points')::numeric, (p ->> 'rejection_percent')::numeric, (p ->> 'energy_ratio')::numeric,
      (p ->> 'downtime_ratio')::numeric, (p ->> 'downtime_min_minutes')::integer, (p ->> 'die_failures_90d')::integer, (p ->> 'ncr_repeat')::integer,
      (p ->> 'stagnant_days')::integer, (p ->> 'supplier_open_days')::integer, (p ->> 'idle_horizon_days')::integer, (p ->> 'overdue_grace_days')::integer,
      v_reason, actor, v_now)
    on conflict (company_id) do update set delay_horizon_days = excluded.delay_horizon_days, recovery_drop_points = excluded.recovery_drop_points,
      rejection_percent = excluded.rejection_percent, energy_ratio = excluded.energy_ratio, downtime_ratio = excluded.downtime_ratio,
      downtime_min_minutes = excluded.downtime_min_minutes, die_failures_90d = excluded.die_failures_90d, ncr_repeat = excluded.ncr_repeat,
      stagnant_days = excluded.stagnant_days, supplier_open_days = excluded.supplier_open_days, idle_horizon_days = excluded.idle_horizon_days,
      overdue_grace_days = excluded.overdue_grace_days, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'intelligence.settings_saved', 'intelligence_settings', company, p - 'command');
    return (select to_jsonb(s) from private.p12_settings(company) s);
  end if;
  raise exception 'Unhandled command %', p_command using errcode = '22023';
end $$;
revoke all on function public.intelligence_command(text, jsonb) from public, anon;
grant execute on function public.intelligence_command(text, jsonb) to authenticated;

revoke all on function private.p12_settings(uuid), private.p12_signals(uuid), private.p12_governance(uuid) from public, anon, authenticated;

comment on table public.intelligence_settings is 'Phase 12 §38: owner thresholds for the deterministic operational detectors.';

commit;
