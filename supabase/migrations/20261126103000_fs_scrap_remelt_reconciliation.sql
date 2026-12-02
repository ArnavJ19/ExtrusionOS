begin;
set local lock_timeout = '5s';

create function private.fs_scrap_bridge_lots(p_company uuid, p_month date, p_cutoff date)
returns table(alloy text, category text, opening_kg numeric, observed_kg numeric, generated_kg numeric, received_kg numeric,
  remelted_kg numeric, furnace_return_kg numeric, sold_kg numeric, reworked_kg numeric, supplier_return_kg numeric,
  other_net_kg numeric, closing_kg numeric, yard_projection_kg numeric)
language sql stable set search_path = pg_catalog as $$
  with lots as materialized (
    select l.company_id, l.id, nullif(btrim(l.alloy), '') alloy, nullif(btrim(l.scrap_category), '') category, l.scrap_source,
      a.id account_id, a.observed_opening_quantity observed, (a.observed_at at time zone 'Asia/Kolkata')::date observed_on,
      coalesce(l.available_weight_kg, l.weight_kg) projected
    from public.foundry_aluminium_scrap l left join public.stock_ledger_accounts a on (a.company_id, a.foundry_scrap_id) = (l.company_id, l.id)
    where l.company_id = p_company and l.received_date < p_cutoff
  ), ledger as (
    select a.id,
      coalesce(sum(m.quantity) filter (where m.occurred_on < p_month), 0) opening_movements,
      coalesce(sum(m.quantity) filter (where m.occurred_on >= p_month), 0) month_movements,
      coalesce(sum(m.quantity) filter (where m.occurred_on >= p_month and m.movement_type = 'scrap_receipt'), 0) receipts,
      coalesce(-sum(m.quantity) filter (where m.occurred_on >= p_month and m.movement_type = 'remelt_issue'), 0) remelted,
      coalesce(sum(m.quantity) filter (where m.occurred_on >= p_month and m.movement_type = 'remelt_return'), 0) furnace_return,
      coalesce(-sum(m.quantity) filter (where m.occurred_on >= p_month and m.movement_type = 'scrap_sale'), 0) sold,
      coalesce(-sum(m.quantity) filter (where m.occurred_on >= p_month and m.movement_type = 'scrap_rework'), 0) reworked,
      coalesce(-sum(m.quantity) filter (where m.occurred_on >= p_month and m.movement_type = 'scrap_supplier_return'), 0) supplier_return
    from lots a left join public.stock_movements m on (m.company_id, m.account_id) = (a.company_id, a.account_id) and m.occurred_on < p_cutoff
    group by a.id
  ), movements as (
    select a.*, x.*,
      x.opening_movements + coalesce(case when a.observed_on < p_month then a.observed end, 0) opening,
      coalesce(case when a.observed_on >= p_month and a.observed_on < p_cutoff then a.observed end, 0) observed_in_period
    from lots a join ledger x on x.id = a.id
  )
  select upper(m.alloy), lower(m.category), m.opening, m.observed_in_period,
    case when m.scrap_source = 'in_house' then m.receipts else 0 end,
    case when m.scrap_source = 'incoming' then m.receipts else 0 end,
    m.remelted, m.furnace_return, m.sold, m.reworked, m.supplier_return,
    m.month_movements - m.receipts + m.remelted - m.furnace_return + m.sold + m.reworked + m.supplier_return,
    m.opening + m.observed_in_period + m.month_movements,
    case when p_cutoff = private.business_today() + 1 then m.projected end
  from movements m
  where m.opening <> 0 or m.observed_in_period <> 0 or m.month_movements <> 0 or m.remelted <> 0 or m.furnace_return <> 0
    or m.receipts <> 0 or m.sold <> 0 or m.reworked <> 0 or m.supplier_return <> 0
    or (p_cutoff = private.business_today() + 1 and m.projected <> 0);
$$;

create function private.fs_foundry_charge_scrap(p_company uuid, p_heat uuid default null)
returns table(id uuid, label text, record_date date, charge_scrap_kg numeric, posted_scrap_kg numeric, difference_kg numeric)
language sql stable set search_path = pg_catalog as $$
  select b.id, b.batch_number, b.production_date, coalesce(b.scrap_aluminium_kg, 0), m.posted_kg,
    round(coalesce(b.scrap_aluminium_kg, 0) - m.posted_kg, 3)
  from public.foundry_batches b
  cross join lateral (
    select coalesce(-sum(s.quantity), 0) posted_kg from public.stock_movements s
    join public.stock_ledger_accounts a on (a.company_id, a.id) = (s.company_id, s.account_id) and a.material_kind = 'foundry_scrap'
    where (s.company_id, s.source_type, s.source_id) = (b.company_id, 'foundry_batch', b.id)
      and s.movement_type in ('remelt_issue', 'remelt_return')
  ) m
  where b.company_id = p_company and (p_heat is null or b.id = p_heat)
    and (m.posted_kg <> 0 or (b.status not in ('planned', 'cancelled') and coalesce(b.scrap_aluminium_kg, 0) <> 0));
$$;

create function public.get_foundry_scrap_reconciliation(p_month date, p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','factory_manager','production_manager','production',
  'inventory_manager','quality','accounts','dispatch_manager','dispatch','viewer']);
  cutoff date;
begin
  if p_month is null or not isfinite(p_month) or p_month <> date_trunc('month', p_month::timestamp)::date
    or p_month > private.business_today() or p_page is null or p_page not between 1 and 100000 then
    raise exception 'Choose a past or current calendar month and a valid page' using errcode = '22023';
  end if;
  cutoff := least((p_month + interval '1 month')::date, private.business_today() + 1);
  return (with lot_totals as materialized (select * from private.fs_scrap_bridge_lots(c, p_month, cutoff)),
    grouped as (
      select alloy, category, coalesce(sum(opening_kg), 0) opening_kg, coalesce(sum(observed_kg), 0) observed_kg,
        coalesce(sum(generated_kg), 0) generated_kg, coalesce(sum(received_kg), 0) received_kg,
        coalesce(sum(remelted_kg), 0) remelted_kg, coalesce(sum(furnace_return_kg), 0) furnace_return_kg,
        coalesce(sum(sold_kg), 0) sold_kg, coalesce(sum(reworked_kg), 0) reworked_kg,
        coalesce(sum(supplier_return_kg), 0) supplier_return_kg, coalesce(sum(other_net_kg), 0) other_net_kg,
        coalesce(sum(closing_kg), 0) closing_kg, case when cutoff = private.business_today() + 1 then coalesce(sum(yard_projection_kg), 0) end yard_projection_kg,
        grouping(alloy, category) grand_total
      from lot_totals group by grouping sets ((alloy, category), ())
    ), charges as materialized (select * from private.fs_foundry_charge_scrap(c) where record_date >= p_month and record_date < cutoff)
    select jsonb_build_object(
      'month', p_month, 'through', cutoff - 1, 'is_current', cutoff = private.business_today() + 1,
      'total', (select count(*) from grouped where grand_total = 0),
      'totals', (select to_jsonb(g) - 'grand_total' from grouped g where grand_total = 3),
      'rows', (select coalesce(jsonb_agg(to_jsonb(x) - 'grand_total' order by x.alloy nulls last, x.category nulls last), '[]'::jsonb)
        from (select * from grouped where grand_total = 0 order by alloy nulls last, category nulls last limit 10 offset (p_page - 1) * 10) x),
      'charge_checks', (select jsonb_build_object('heats', count(*), 'charge_kg', coalesce(sum(charge_scrap_kg), 0),
        'posted_kg', coalesce(sum(posted_scrap_kg), 0), 'mismatches', count(*) filter (where difference_kg <> 0),
        'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.record_date desc, x.id), '[]'::jsonb)
          from (select * from charges where difference_kg <> 0 order by record_date desc, id limit 10 offset (p_page - 1) * 10) x)) from charges),
      'cast_dross_kg', (select sum(r.dross_kg) from public.foundry_cast_results r join public.foundry_batches b
        on (b.company_id, b.id) = (r.company_id, r.foundry_batch_id) where b.company_id = c and b.production_date >= p_month and b.production_date < cutoff),
      'observed_openings', (select count(*) from public.stock_ledger_accounts a where a.company_id = c and a.material_kind = 'foundry_scrap'
        and a.observed_opening_quantity > 0 and (a.observed_at at time zone 'Asia/Kolkata')::date < cutoff)
    ));
end;
$$;

alter function private.fs_connection_issues(uuid) rename to fs_connection_issues_before_scrap_reconciliation;
create function private.fs_connection_issues(p_company uuid) returns table(issue text, entity_type text, entity_id uuid)
language sql stable set search_path = pg_catalog as $$
  select * from private.fs_connection_issues_before_scrap_reconciliation(p_company)
  union all
  select 'foundry_charge_scrap_mismatch', 'foundry_batch', c.id from private.fs_foundry_charge_scrap(p_company) c where c.difference_kg <> 0;
$$;

revoke all on function private.fs_scrap_bridge_lots(uuid, date, date), private.fs_foundry_charge_scrap(uuid, uuid),
  private.fs_connection_issues(uuid), public.get_foundry_scrap_reconciliation(date, integer) from public, anon, authenticated, service_role;
grant execute on function public.get_foundry_scrap_reconciliation(date, integer) to authenticated;

commit;
