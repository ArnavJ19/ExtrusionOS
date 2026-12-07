-- FS-77: publish rate evidence separately so older snapshots still have numeric KPI fields.
create or replace function public.get_advanced_analytics_snapshot(
  p_as_of date default ((now() at time zone 'Asia/Kolkata')::date),
  p_months integer default 6
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_snapshot jsonb := private.fs77_analytics_base(p_as_of, p_months);
  v_user record;
  v_kpis jsonb;
  v_overlap jsonb;
begin
  select company_id, role::text as role into v_user
    from public.app_users where id = auth.uid() and is_active;
  v_kpis := private.kpi_values(v_user.company_id, date_trunc('month', p_as_of)::date, p_as_of,
    v_user.role in ('owner', 'admin', 'accounts'));
  v_overlap := jsonb_strip_nulls(jsonb_build_object(
    'dispatchWeightMtd', v_kpis -> 'shipped_kg' -> 'value',
    'dispatchOnTimeRate', v_kpis -> 'on_time_dispatch' -> 'value',
    'productionPlannedKgMtd', v_kpis -> 'production_planned_kg' -> 'value',
    'productionActualKgMtd', v_kpis -> 'production_completed_kg' -> 'value',
    'bookedRevenueMtd', v_kpis -> 'order_intake' -> 'value',
    'quoteConversionRateMtd', v_kpis -> 'quote_win_rate' -> 'value',
    'collectionsMtd', v_kpis -> 'collections' -> 'value',
    'receivableOutstanding', v_kpis -> 'receivables_outstanding' -> 'value',
    'netInvoicedMtd', v_kpis -> 'invoiced_value' -> 'value'
  ));
  v_snapshot := jsonb_set(v_snapshot, '{kpis}', coalesce(v_snapshot -> 'kpis', '{}'::jsonb) || v_overlap);
  return jsonb_set(v_snapshot, '{dataQuality}', (v_snapshot -> 'dataQuality') || jsonb_build_object(
    'kpiSource', 'private.kpi_values',
    'rateStatus', jsonb_build_object(
      'dispatchOnTime', v_kpis -> 'on_time_dispatch' -> 'status',
      'quoteWinRate', v_kpis -> 'quote_win_rate' -> 'status'
    )
  ));
end;
$$;

revoke all on function public.get_advanced_analytics_snapshot(date, integer) from public, anon;
grant execute on function public.get_advanced_analytics_snapshot(date, integer) to authenticated;
