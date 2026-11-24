begin;

-- Read-only reporting boundary. Roles receive only their permitted metric keys.
create function private.kpi_workspace_keys(p_role text) returns text[]
language sql immutable set search_path = pg_catalog as $$
  select
    case when p_role in ('owner','admin','sales_manager') then array['order_value','orders_created','quotes_issued','quote_conversion'] else array[]::text[] end ||
    case when p_role in ('owner','admin','sales_manager','production_manager','factory_manager','inventory_manager','dispatch_manager','accounts','quality') then array['active_orders','delayed_orders'] else array[]::text[] end ||
    case when p_role in ('owner','admin','production_manager','factory_manager') then array['planned_kg','completed_kg','plan_attainment','held_jobs'] else array[]::text[] end ||
    case when p_role in ('owner','admin','sales_manager','factory_manager','inventory_manager','dispatch_manager','accounts') then array['shipped_kg','dispatch_on_time','unbilled_dispatches','shipment_evidence_gaps'] else array[]::text[] end ||
    case when p_role in ('owner','admin','production_manager','quality') then array['quality_pass','quality_rework'] else array[]::text[] end ||
    case when p_role in ('owner','admin','production_manager','factory_manager','inventory_manager') then array['low_stock','out_of_stock'] else array[]::text[] end ||
    case when p_role in ('owner','admin','accounts') then array['invoiced_gross','invoiced_net','collections_net','receivables','overdue_receivables','overdue_invoices'] else array[]::text[] end ||
    case when p_role in ('owner','admin','production_manager','factory_manager','accounts') then array['runtime_hours','downtime_hours','energy_kwh','open_meter_runs'] else array[]::text[] end;
$$;
revoke all on function private.kpi_workspace_keys(text) from public, anon, authenticated;

create function public.get_kpi_workspace(p_from date, p_through date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, private as $$
declare
  v_company uuid;
  v_role text;
  v_keys text[];
  v_today date := (statement_timestamp() at time zone 'Asia/Kolkata')::date;
  v_previous_from date;
  v_previous_through date;
  v_result jsonb;
begin
  select company_id, role::text into v_company, v_role from public.app_users
    where id = auth.uid() and is_active and dealer_id is null;
  v_keys := private.kpi_workspace_keys(v_role);
  if auth.uid() is null or v_company is null or coalesce(array_length(v_keys, 1), 0) = 0 then
    raise exception 'KPI workspace is unavailable for this account' using errcode = '42501';
  end if;
  if p_from is null or p_through is null or p_through < p_from or p_through - p_from > 91 or p_through > v_today then
    raise exception 'Choose one to 92 reporting days through today' using errcode = '22023';
  end if;
  v_previous_through := p_from - 1;
  v_previous_from := p_from - (p_through - p_from + 1);

  with orders as materialized (
    select id, order_date, order_value, current_stage, expected_dispatch_date
    from public.orders where company_id = v_company and deleted_at is null
  ), shipments as materialized (
    select d.id, d.delivery_status, d.actual_dispatched_at, o.expected_dispatch_date,
      (d.actual_dispatched_at at time zone 'Asia/Kolkata')::date as day,
      p.weight, p.missing
    from public.dispatches d join orders o on o.id = d.order_id
    left join lateral (
      select sum(net_weight_kg) as weight, count(*) filter (where net_weight_kg is null) as missing
      from public.packing_list_items where company_id = v_company and dispatch_id = d.id
    ) p on true
    where d.company_id = v_company and d.delivery_status <> 'pending'
  ), production as materialized (
    select status, planned_date, (completed_at at time zone 'Asia/Kolkata')::date as completed,
      planned_quantity_kg as planned, actual_quantity_kg as actual
    from public.production_jobs where company_id = v_company
  ), invoices as materialized (
    select id, dispatch_id, invoice_date, due_date, status, grand_total, balance_due
    from public.invoices where company_id = v_company and deleted_at is null
  ), quality as materialized (
    select status, coalesce((inspection_date at time zone 'Asia/Kolkata')::date, (created_at at time zone 'Asia/Kolkata')::date) as day
    from public.quality_inspections where company_id = v_company
  ), stock as materialized (
    select current_stock, reorder_level from public.inventory_items where company_id = v_company and is_active
  ), runs as materialized (
    select status, (stopped_at at time zone 'Asia/Kolkata')::date as day, runtime_seconds, downtime_seconds, energy_used
    from public.machine_usage_runs where company_id = v_company
  ), facts(key, day, amount, denominator, missing, completion_day) as materialized (
    select 'order_value'::text, order_date, order_value::numeric, 0::numeric, (order_value is null)::int, null::date from orders where current_stage <> 'cancelled'
    union all select 'orders_created', order_date, 1, 0, 0, null from orders where current_stage <> 'cancelled'
    union all select 'quotes_issued', coalesce(quote_date, (created_at at time zone 'Asia/Kolkata')::date), 1, 0, 0, null
      from public.quotes where company_id = v_company and deleted_at is null and status not in ('draft','internal_review')
    union all select 'quote_conversion', coalesce(quote_date, (created_at at time zone 'Asia/Kolkata')::date), (status = 'converted_to_order')::int, 1, 0, null
      from public.quotes where company_id = v_company and deleted_at is null and status not in ('draft','internal_review')
    union all select 'planned_kg', planned_date, planned, 0, (planned is null)::int, null from production where status <> 'cancelled'
    union all select 'completed_kg', completed, actual, 0, (actual is null)::int, null from production where status = 'completed'
    union all select 'plan_attainment', planned_date, case when status = 'completed' then actual else 0 end, planned,
      ((planned is null) or (status = 'completed' and (actual is null or completed is null)))::int,
      case when status = 'completed' then completed end from production where status <> 'cancelled'
    union all select 'shipped_kg', day, weight, 0, missing::int, null from shipments
      where actual_dispatched_at is not null and weight > 0 and delivery_status not in ('returned','damaged')
    union all select 'dispatch_on_time', day, (day <= expected_dispatch_date)::int, 1, missing::int, null from shipments
      where actual_dispatched_at is not null and weight > 0 and expected_dispatch_date is not null
    union all select 'quality_pass', day, (status = 'approved')::int, 1, 0, null from quality where status in ('approved','rejected','rework')
    union all select 'quality_rework', day, 1, 0, 0, null from quality where status = 'rework'
    union all select 'invoiced_gross', invoice_date, grand_total, 0, (grand_total is null)::int, null from invoices
      where status in ('generated','sent','partially_paid','paid','overdue','credited') and 'invoiced_gross' = any(v_keys)
    union all select 'invoiced_net', invoice_date, grand_total, 0, (grand_total is null)::int, null from invoices
      where status in ('generated','sent','partially_paid','paid','overdue','credited') and 'invoiced_net' = any(v_keys)
    union all select 'invoiced_net', credit_date, -grand_total, 0, (grand_total is null)::int, null
      from public.credit_notes where company_id = v_company and status = 'issued' and 'invoiced_net' = any(v_keys)
    union all select 'collections_net', payment_date, case when payment_type = 'REFUND' then -amount else amount end, 0, (amount is null)::int, null
      from public.payments where company_id = v_company and payment_status = 'PAID' and payment_method <> 'credit_note' and 'collections_net' = any(v_keys)
    union all select 'runtime_hours', day, runtime_seconds / 3600.0, 0, (runtime_seconds is null)::int, null from runs where status = 'closed'
    union all select 'downtime_hours', day, downtime_seconds / 3600.0, 0, (downtime_seconds is null)::int, null from runs where status = 'closed'
    union all select 'energy_kwh', day, energy_used, 0, (energy_used is null)::int, null from runs where status = 'closed'
  ), flow_keys as (
    select key from unnest(v_keys) key where key not in ('active_orders','delayed_orders','held_jobs','unbilled_dispatches','shipment_evidence_gaps','low_stock','out_of_stock','receivables','overdue_receivables','overdue_invoices','open_meter_runs')
  ), periods(frame, first_day, last_day) as (
    values ('current', p_from, p_through), ('previous', v_previous_from, v_previous_through)
  ), totals as (
    select k.key, p.frame, count(f.key) as observations, coalesce(sum(f.missing), 0)::int as missing,
      coalesce(sum(case when f.key = 'plan_attainment' and f.completion_day > p.last_day then 0 else f.amount end), 0) as numerator,
      coalesce(sum(f.denominator), 0) as denominator
    from flow_keys k cross join periods p
    left join facts f on f.key = k.key and f.day between p.first_day and p.last_day
    group by k.key, p.frame
  ), values_by_period as (
    select *, case
      when missing > 0 then null
      when key in ('quote_conversion','plan_attainment','dispatch_on_time','quality_pass') then 100 * numerator / nullif(denominator, 0)
      when key in ('runtime_hours','downtime_hours','energy_kwh') and observations = 0 then null
      else numerator end as value from totals
  ), flow_metrics as (
    select c.key, jsonb_build_object('value', c.value, 'previous', p.value,
      'numerator', case when c.key in ('quote_conversion','plan_attainment','dispatch_on_time','quality_pass') then c.numerator end,
      'denominator', case when c.key in ('quote_conversion','plan_attainment','dispatch_on_time','quality_pass') then c.denominator end,
      'missing', c.missing) as metric
    from values_by_period c join values_by_period p on p.key = c.key and p.frame = 'previous' where c.frame = 'current'
  ), live_values(key, value, missing) as (
    select 'active_orders'::text, count(*)::numeric, 0::bigint from orders where current_stage not in ('delivered','closed','cancelled')
    union all select 'delayed_orders', count(*), 0 from orders where current_stage not in ('delivered','closed','cancelled') and expected_dispatch_date < v_today
    union all select 'held_jobs', count(*), 0 from production where status = 'on_hold'
    union all select 'unbilled_dispatches', count(*), 0 from shipments s
      where actual_dispatched_at is not null and weight > 0 and delivery_status not in ('returned','damaged')
        and not exists (select 1 from invoices i where i.dispatch_id = s.id and i.status in ('generated','sent','partially_paid','paid','overdue','credited'))
    union all select 'shipment_evidence_gaps', count(*), 0 from shipments where actual_dispatched_at is null or coalesce(weight,0) <= 0 or missing > 0
    union all select 'low_stock', count(*) filter (where reorder_level > 0 and current_stock <= reorder_level), count(*) filter (where current_stock is null) from stock
    union all select 'out_of_stock', count(*) filter (where current_stock <= 0), count(*) filter (where current_stock is null) from stock
    union all select 'receivables', coalesce(sum(greatest(balance_due,0)),0), count(*) filter (where balance_due is null) from invoices
      where status in ('generated','sent','partially_paid','overdue') and 'receivables' = any(v_keys)
    union all select 'overdue_receivables', coalesce(sum(greatest(balance_due,0)),0), count(*) filter (where balance_due is null) from invoices
      where status in ('generated','sent','partially_paid','overdue') and due_date < v_today and 'overdue_receivables' = any(v_keys)
    union all select 'overdue_invoices', count(*), 0 from invoices
      where status in ('generated','sent','partially_paid','overdue') and balance_due > 0 and due_date < v_today and 'overdue_invoices' = any(v_keys)
    union all select 'open_meter_runs', count(*), 0 from runs where status <> 'closed'
  ), live_metrics as (
    select key, jsonb_build_object('value', case when missing = 0 then value end, 'previous', null, 'numerator', null, 'denominator', null, 'missing', missing) as metric
    from live_values where key = any(v_keys)
  ), metric_map as (
    select jsonb_object_agg(key, metric) as metrics from (select * from flow_metrics union all select * from live_metrics) m
  ), days as (
    select generate_series(p_from::timestamp, p_through::timestamp, interval '1 day')::date as day
  ), series_totals as (
    select d.day, k.key, count(f.key) as observations, coalesce(sum(f.missing),0) as missing, coalesce(sum(f.amount),0) as amount
    from days d cross join flow_keys k left join facts f on f.key = k.key and f.day = d.day
    where k.key not in ('quote_conversion','plan_attainment','dispatch_on_time','quality_pass') group by d.day, k.key
  ), series_days as (
    select day, jsonb_object_agg(key, case when missing > 0 or (key in ('runtime_hours','downtime_hours','energy_kwh') and observations = 0) then null else amount end) as values
    from series_totals group by day
  ), series as (
    select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'values', coalesce(s.values,'{}'::jsonb)) order by d.day),'[]'::jsonb) as points
    from days d left join series_days s on s.day = d.day
  ), stages as (
    select coalesce(jsonb_agg(jsonb_build_object('stage', current_stage, 'count', n) order by n desc, current_stage),'[]'::jsonb) as rows
    from (select current_stage, count(*) as n from orders where current_stage not in ('delivered','closed','cancelled') group by current_stage) s
  )
  select jsonb_build_object('version','20261030', 'companyId', v_company, 'generatedAt', statement_timestamp(),
    'from', p_from, 'through', p_through, 'previousFrom', v_previous_from, 'previousThrough', v_previous_through, 'today', v_today,
    'metrics', metric_map.metrics, 'series', series.points, 'stages', stages.rows)
  into v_result from metric_map cross join series cross join stages;
  return v_result;
end;
$$;
revoke all on function public.get_kpi_workspace(date,date) from public, anon;
grant execute on function public.get_kpi_workspace(date,date) to authenticated;

commit;
