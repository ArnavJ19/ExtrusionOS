begin;

-- A quotation converted to a native dealer order appears once, even across different pages.
create view public.dealer_order_register with (security_invoker = true) as
select d.company_id, d.id, 'native'::text as kind, d.order_number, dealer.dealer_name,
    null::text as customer_name, null::text as quote_number, d.status, d.priority,
    null::numeric as order_value, d.expected_delivery_date as expected_on, d.created_at,
    d.linked_order_id is not null as linked_quote, d.status as board_status
  from public.dealer_orders d
  left join public.dealers dealer on (dealer.company_id, dealer.id) = (d.company_id, d.dealer_id)
  where d.company_id = (select private.get_current_user_company_id())
union all
select o.company_id, o.id, 'quote', o.order_number, dealer.dealer_name,
    coalesce(o.company_name, o.customer_name), o.quote_number, o.current_stage, o.priority,
    o.order_value, o.expected_dispatch_date, o.created_at, true,
    case
      when o.current_stage in ('order_confirmed','die_ready','billet_ready') then 'accepted_by_factory'
      when o.current_stage in ('extrusion_planned','billet_heating','extruded','stretching','cutting','aging','surface_treatment','finishing') then 'in_production'
      when o.current_stage = 'packing' then 'packed'
      when o.current_stage = 'dispatched' then 'dispatched'
      when o.current_stage in ('delivered','closed','payment_pending') then 'closed'
      when o.current_stage = 'cancelled' then 'cancelled'
      else 'dealer_order_submitted'
    end
  from public.orders_authorized o
  left join public.dealers dealer on (dealer.company_id, dealer.id) = (o.company_id, o.dealer_id)
  where o.company_id = (select private.get_current_user_company_id()) and o.dealer_id is not null and o.deleted_at is null
    and not exists (select 1 from public.dealer_orders d where (d.company_id, d.linked_order_id) = (o.company_id, o.id));

revoke all on public.dealer_order_register from public, anon, authenticated;
grant select on public.dealer_order_register to authenticated;

create view public.dealer_order_board with (security_invoker = true) as
select company_id, id, kind, order_number, dealer_name, quote_number, priority, board_status, created_at, status_count
from (
  select r.*,
    count(*) over (partition by company_id, board_status) as status_count,
    row_number() over (partition by company_id, board_status order by created_at desc nulls last, id, kind) as position
  from public.dealer_order_register r
) positions
where position <= 5;

revoke all on public.dealer_order_board from public, anon, authenticated;
grant select on public.dealer_order_board to authenticated;

commit;
