-- Owner dashboard stock snapshot: raw billet, finished profile and consumable stock.
-- SECURITY INVOKER so existing RLS scopes every row; no money values are exposed.

create or replace function public.get_stock_snapshot()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with open_reservations as (
    select r.profile_stock_batch_id,
      sum(greatest(coalesce(r.initial_reserved_weight_kg, r.reserved_weight_kg) - coalesce(c.kg, 0), 0)) kg,
      sum(greatest(coalesce(r.initial_reserved_pieces, r.reserved_pieces, 0) - coalesce(c.pieces, 0), 0)) pieces
    from public.profile_stock_reservations r
    left join lateral (
      select sum(x.consumed_weight_kg) kg, sum(coalesce(x.consumed_pieces, 0)) pieces
      from public.profile_stock_consumptions x where x.reservation_id = r.id and x.company_id = r.company_id
    ) c on true
    where r.status = 'active'
    group by r.profile_stock_batch_id
  ), stock as (
    select b.*, coalesce(r.kg, 0) reserved_kg, coalesce(r.pieces, 0) reserved_pieces
    from public.profile_stock_batches b left join open_reservations r on r.profile_stock_batch_id = b.id
    where b.dealer_id is null
  )
  select jsonb_build_object(
    'billetKg', coalesce((select sum(available_weight_kg) from billet_batches where status = 'available' and available_weight_kg > 0), 0),
    'billetBatchCount', (select count(*) from billet_batches where status = 'available' and available_weight_kg > 0),
    'billetByAlloy', coalesce((
      select jsonb_agg(jsonb_build_object('alloy', alloy, 'kg', kg) order by kg desc)
      from (
        select coalesce(nullif(upper(btrim(alloy)), ''), 'UNSPECIFIED') as alloy, sum(available_weight_kg) as kg
        from billet_batches where status = 'available' and available_weight_kg > 0 group by 1
      ) b
    ), '[]'::jsonb),
    'finishedKg', coalesce((select sum(greatest(total_weight_kg - reserved_kg, 0)) from stock where status in ('available', 'reserved') and qc_status in ('released', 'not_required')), 0),
    'finishedPieces', coalesce((select sum(greatest(quantity_pieces - reserved_pieces, 0)) from stock where status in ('available', 'reserved') and qc_status in ('released', 'not_required')), 0),
    'reservedKg', coalesce((select sum(reserved_kg) from stock), 0),
    'holdKg', coalesce((select sum(total_weight_kg) from stock where qc_status = 'on_hold' and status in ('available', 'reserved')), 0),
    'finishedByFinish', coalesce((
      select jsonb_agg(jsonb_build_object('finish', finish, 'kg', kg) order by kg desc)
      from (
        select coalesce(nullif(btrim(finish), ''), 'Mill finish') as finish, sum(greatest(total_weight_kg - reserved_kg, 0)) as kg
        from stock where status in ('available', 'reserved') and qc_status in ('released', 'not_required') group by 1
      ) f
    ), '[]'::jsonb),
    'consumableItemCount', (select count(*) from inventory_items where is_active),
    'lowItemCount', (select count(*) from inventory_items where is_active and current_stock <= reorder_level),
    'outOfStockCount', (select count(*) from inventory_items where is_active and current_stock <= 0)
  )
$$;

revoke all on function public.get_stock_snapshot() from public, anon;
grant execute on function public.get_stock_snapshot() to authenticated;


