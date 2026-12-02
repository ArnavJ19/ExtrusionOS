begin;
set local lock_timeout = '5s';

create function private.fs_dispatch_heat_trace(p_company uuid, p_dispatch uuid)
returns table(bundle_id uuid, bundle_number text, production_job_id uuid, trace_state text)
language sql stable set search_path = pg_catalog as $$
  with bundles as (
    select p.id, p.bundle_number,
      case when p.source_kind = 'production' then p.production_job_id else s.production_job_id end job_id
    from public.packing_list_items p
    left join public.profile_stock_batches s on (s.company_id, s.id) = (p.company_id, p.profile_stock_batch_id)
    where p.company_id = p_company and p.dispatch_id = p_dispatch
  ), jobs as (
    select distinct job_id from bundles where job_id is not null
  ), lineage as (
    select j.job_id, count(i.id) counted, count(i.id) filter (where
      (b.foundry_batch_id is not null and exists (select 1 from public.foundry_chemistry_tests t
        where t.company_id = p_company and t.foundry_batch_id = b.foundry_batch_id and t.specification_id is not null
          and t.result = 'pass' and t.approved_at is not null))
      or (purchase.supplier_heat_number is not null and exists (select 1 from public.incoming_stock_releases rel
        join public.incoming_dispositions d on (d.company_id, d.receipt_line_id, d.id) = (rel.company_id, rel.receipt_line_id, rel.receipt_acceptance_id)
        where rel.company_id = p_company and rel.canonical_outsourced_batch_id = purchase.id and d.reversed_at is null
          and d.disposition in ('accept', 'concession') and nullif(btrim(d.certificate_ref), '') is not null))
    ) with_evidence
    from jobs j
    left join public.production_billet_issues i on i.company_id = p_company and i.production_job_id = j.job_id
    left join public.foundry_billets b on (b.company_id, b.id) = (i.company_id, i.billet_id)
      and b.production_job_id = j.job_id and b.status = 'consumed'
    left join public.outsourced_billet_batches purchase on (purchase.company_id, purchase.id) = (b.company_id, b.outsourced_batch_id)
    where i.id is null or b.id is not null
    group by j.job_id
  )
  select bundle.id, bundle.bundle_number, bundle.job_id,
    case when bundle.job_id is null then 'missing_production_link'
      when coalesce(l.counted, 0) = 0 then 'missing_consumed_billet'
      when l.with_evidence <> l.counted then 'missing_heat_evidence'
      else 'traced' end
  from bundles bundle left join lineage l on l.job_id = bundle.job_id;
$$;
revoke all on function private.fs_dispatch_heat_trace(uuid, uuid) from public, anon, authenticated;

create function public.get_dispatch_heat_trace(p_dispatch_id uuid, p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare company uuid := private.get_current_user_company_id();
  total bigint;
  traced bigint;
  missing jsonb;
begin
  if company is null or private.get_current_user_dealer_id() is not null or coalesce(private.get_current_user_role(), '')
    not in ('owner', 'admin', 'factory_manager', 'inventory_manager', 'dispatch_manager', 'dispatch', 'viewer') then
    raise exception 'Dispatch trace is restricted to authorized staff' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid trace page' using errcode = '22023'; end if;
  if not exists (select 1 from public.dispatches where company_id = company and id = p_dispatch_id) then
    raise exception 'Dispatch is unavailable' using errcode = 'P0002';
  end if;
  with trace as materialized (select * from private.fs_dispatch_heat_trace(company, p_dispatch_id))
  select count(*), count(*) filter (where trace_state = 'traced'), (
    select coalesce(jsonb_agg(to_jsonb(t) order by bundle_number, bundle_id), '[]')
    from (select * from trace where trace_state <> 'traced' order by bundle_number, bundle_id limit 10 offset (p_page - 1) * 10) t
  ) into total, traced, missing from trace;
  return jsonb_build_object('total', total, 'traced', traced, 'percent', round(100.0 * traced / nullif(total, 0), 1), 'rows', missing);
end;
$$;
revoke all on function public.get_dispatch_heat_trace(uuid, integer) from public, anon;
grant execute on function public.get_dispatch_heat_trace(uuid, integer) to authenticated;

create function public.get_monthly_dispatch_heat_trace() returns table(month date, dispatches bigint, scored bigint, bundles bigint, average_percent numeric)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare company uuid := private.get_current_user_company_id();
begin
  if company is null or private.get_current_user_dealer_id() is not null or coalesce(private.get_current_user_role(), '') not in ('owner', 'admin') then
    raise exception 'Monthly trace health is restricted to owner and admin' using errcode = '42501';
  end if;
  return query with scores as (
    select date_trunc('month', d.actual_dispatched_at at time zone 'Asia/Kolkata')::date as period,
      counts.total, counts.covered
    from public.dispatches d cross join lateral (
      select count(*) total, count(*) filter (where trace_state = 'traced') covered from private.fs_dispatch_heat_trace(company, d.id)
    ) counts
    where d.company_id = company and d.actual_dispatched_at >=
      (date_trunc('month', private.ist_today()::timestamp) - interval '2 months') at time zone 'Asia/Kolkata'
  ) select period, count(*), count(*) filter (where total > 0), coalesce(sum(total), 0)::bigint,
    round(avg(100.0 * covered / nullif(total, 0)), 1) from scores group by period order by period desc;
end;
$$;
revoke all on function public.get_monthly_dispatch_heat_trace() from public, anon;
grant execute on function public.get_monthly_dispatch_heat_trace() to authenticated;

commit;
