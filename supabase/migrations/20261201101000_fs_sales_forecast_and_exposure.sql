begin;

create function private.sales_opportunity_pipeline(p_company uuid, p_stages jsonb)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with quotes as (
    select q.id, q.status, q.total_before_gst as value, o.id as opportunity_id, o.stage as crm_stage,
      case when q.status = 'customer_approved' then 100::numeric
        when q.status = 'sent' or o.stage in ('negotiation','sampling')
          then (p_stages #>> '{1,probability_percent}')::numeric
        else (p_stages #>> '{0,probability_percent}')::numeric end as chance,
      coalesce((select sum(coalesce(i.total_weight_kg, i.quantity_kg)) from public.quote_items i
        where i.company_id = p_company and i.quote_id = q.id), 0) as kg,
      row_number() over (partition by coalesce(o.id, q.id) order by
        array_position(array['customer_approved','sent','approved_for_sending','internal_review','draft'], q.status),
        q.updated_at desc, q.id desc) as position
    from public.quotes q left join public.opportunities o on o.company_id = q.company_id and o.id = q.opportunity_id
    where q.company_id = p_company and q.deleted_at is null
      and q.status in ('draft','internal_review','approved_for_sending','sent','customer_approved')
      and (q.valid_until is null or q.valid_until >= private.ist_today())
      and (o.id is null or o.stage not in ('won','lost'))
      and not exists (select 1 from public.orders a where a.company_id = q.company_id and a.quote_id = q.id
        and a.deleted_at is null and a.current_stage <> 'cancelled')
      and not exists (select 1 from public.quote_outcomes x where x.company_id = q.company_id
        and x.quote_id = q.id and x.quote_revision = q.revision_number and x.status = 'active')
  ), bucket as (
    select case when status = 'customer_approved' then 'accepted' when status = 'sent' or crm_stage in ('negotiation','sampling') then 'sent'
        else 'unsent' end as stage, count(*) quotes, count(opportunity_id) linked, round(sum(value), 2) value,
      round(sum(kg), 1) kg, max(chance) as probability,
      round(sum(value * chance / 100), 2) weighted_value, round(sum(kg * chance / 100), 1) weighted_kg
    from quotes where position = 1 group by 1
  )
  select jsonb_agg(
    s.value || jsonb_build_object('quotes', coalesce(b.quotes, 0), 'linked_quotes', coalesce(b.linked, 0),
      'value', coalesce(b.value, 0), 'kg', coalesce(b.kg, 0),
      'weighted_value', case when s.value ->> 'probability_percent' is not null then coalesce(b.weighted_value, 0) end,
      'weighted_kg', case when s.value ->> 'probability_percent' is not null then coalesce(b.weighted_kg, 0) end)
    order by s.idx)
  from jsonb_array_elements(p_stages || jsonb_build_array(jsonb_build_object('stage', 'accepted',
    'probability_percent', 100, 'probability_source', 'accepted'))) with ordinality s(value, idx)
  left join bucket b on b.stage = s.value ->> 'stage'
  where s.value ->> 'stage' <> 'accepted' or b.quotes > 0
$$;

alter function private.fs4_order_book(uuid) rename to fs4_order_book_before_sales_demand;
create function private.fs4_order_book(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public, private as $$
declare v_report jsonb := private.fs4_order_book_before_sales_demand(p_company);
begin
  v_report := jsonb_set(v_report, '{pipeline,stages}', private.sales_opportunity_pipeline(p_company, v_report #> '{pipeline,stages}'));
  return jsonb_set(v_report, '{basis,pipeline}', to_jsonb(
    'Current open quotations. Each CRM opportunity contributes one current quote, giving priority to accepted and sent revisions. Unlinked quotations are counted independently. Accepted quotes awaiting an order count at 100%; earlier stages use measured or recorded probabilities.'::text));
end
$$;

create function private.sales_fixed_po_qty(p_company uuid)
returns table(purchase_order_id uuid, po_number text, fixed_kg numeric, outstanding_kg numeric)
language sql stable security definer set search_path = public, private as $$
  select po.id, po.po_number, sum(l.ordered_quantity),
    sum(greatest(l.ordered_quantity - coalesce(r.received, 0), 0))
  from public.procurement_supply_links k
  join public.purchase_order_lines l on l.company_id = k.company_id and l.id = k.purchase_order_line_id
  join public.purchase_orders po on po.company_id = l.company_id and po.id = l.purchase_order_id
  left join lateral (select sum(x.received_quantity) received from public.purchase_receipt_lines x
     where x.company_id = l.company_id and x.purchase_order_line_id = l.id) r on true
  where k.company_id = p_company and po.status = 'open' and l.unit = 'kg' and l.unit_rate > 0
  group by po.id, po.po_number
$$;

create function private.guard_sales_metal_booking() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare
  v_fixed numeric;
  v_other numeric;
begin
  if tg_op = 'UPDATE' and new.status = 'cancelled' then return new; end if;
  if exists (select 1 from public.order_metal_terms x
    where x.company_id = new.company_id and x.order_id = new.order_id and x.basis = 'price_linked') then
    raise exception 'Record bookings against fixed-price sales orders.';
  end if;
  if new.booked_on > private.ist_today() then raise exception 'Booking date cannot be in the future.'; end if;
  if new.purchase_order_id is null then
    perform pg_advisory_xact_lock(hashtextextended(new.company_id::text || ':metal:' || lower(btrim(new.supplier_reference)), 0));
    if exists (select 1 from public.metal_bookings b where b.company_id = new.company_id and b.status = 'open'
      and b.purchase_order_id is null and lower(btrim(b.supplier_reference)) = lower(btrim(new.supplier_reference))) then
      raise exception 'That external purchase confirmation is already booked.';
    end if;
  else
    perform 1 from public.purchase_orders p where p.company_id = new.company_id and p.id = new.purchase_order_id for update;
    select coalesce(sum(l.ordered_quantity), 0) into v_fixed
    from public.purchase_order_lines l
    join public.procurement_supply_links s on s.company_id = l.company_id and s.purchase_order_line_id = l.id
    join public.purchase_orders p on p.company_id = l.company_id and p.id = l.purchase_order_id
    where l.company_id = new.company_id and p.id = new.purchase_order_id and p.status = 'open'
      and l.unit = 'kg' and l.unit_rate = new.rate_per_kg;
    select coalesce(sum(b.quantity_kg), 0) into v_other from public.metal_bookings b
      where b.company_id = new.company_id and b.purchase_order_id = new.purchase_order_id and b.status = 'open'
        and b.rate_per_kg = new.rate_per_kg;
    if v_fixed < v_other + new.quantity_kg then
      raise exception 'This purchase order has % kg available at the selected fixed rate.', greatest(v_fixed - v_other, 0);
    end if;
  end if;
  return new;
end
$$;
create trigger sales_metal_booking_guard before insert or update on public.metal_bookings
  for each row execute function private.guard_sales_metal_booking();
create index sales_metal_bookings_company_po_idx on public.metal_bookings(company_id, purchase_order_id, rate_per_kg)
  where purchase_order_id is not null and status = 'open';

create function private.sales_metal_terms_on_order() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  insert into public.order_metal_terms(order_id, company_id, basis, note, set_by)
  select new.id, new.company_id, 'fixed',
    'Locked at order confirmation against ' || t.source_name || ' (' || t.base_rate_per_kg || ' INR/kg).',
    coalesce(new.created_by, auth.uid())
  from public.quotes q join public.quote_metal_terms t on t.company_id = q.company_id and t.quote_id = q.id
    and t.revision_number = q.revision_number
  where q.company_id = new.company_id and q.id = new.quote_id and coalesce(new.created_by, auth.uid()) is not null
  on conflict (order_id) do nothing;
  return new;
end
$$;
create trigger sales_order_metal_terms after insert on public.orders for each row execute function private.sales_metal_terms_on_order();

create or replace function private.fs4_metal_exposure(p_company uuid)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  s public.metal_exposure_settings%rowtype;
  v_sold numeric; v_booked numeric; v_external numeric; v_linked numeric; v_missing integer;
  v_billet numeric; v_unpriced numeric; v_on_order numeric; v_net numeric; v_recent jsonb; v_reference jsonb;
begin
  select * into s from public.metal_exposure_settings where company_id = p_company;
  with orders as (
    select o.*, least(o.open_kg, o.booked_kg) as applied,
      least(o.open_kg, coalesce((select sum(b.quantity_kg) from public.metal_bookings b
        where b.company_id = p_company and b.order_id = o.order_id and b.status = 'open' and b.purchase_order_id is null), 0)) as external
    from private.fs4_open_sales_metal(p_company) o
  ), recent as (select * from orders where basis = 'fixed' order by uncovered_kg desc, order_id limit 10)
  select coalesce(sum(open_kg) filter (where basis = 'fixed'), 0), coalesce(sum(applied) filter (where basis = 'fixed'), 0),
    coalesce(sum(external) filter (where basis = 'fixed'), 0), coalesce(sum(open_kg) filter (where basis = 'price_linked'), 0),
    coalesce(sum(lines_missing_quantity), 0), (select coalesce(jsonb_agg(to_jsonb(r) - 'applied' - 'external' order by r.uncovered_kg desc, r.order_id), '[]') from recent r)
    into v_sold, v_booked, v_external, v_linked, v_missing, v_recent from orders;
  select coalesce(sum(available_weight_kg) filter (where rate_per_kg > 0), 0),
    coalesce(sum(available_weight_kg) filter (where coalesce(rate_per_kg, 0) <= 0), 0)
    into v_billet, v_unpriced from public.billet_batches
    where company_id = p_company and status = 'available' and available_weight_kg > 0;
  select coalesce(sum(outstanding_kg), 0) into v_on_order from private.sales_fixed_po_qty(p_company);
  v_net := round(v_sold - v_external - v_billet - v_on_order, 3);
  v_reference := private.sales_metal_reference(p_company, private.ist_today());
  return jsonb_build_object('as_of', clock_timestamp(), 'sold_open_kg', round(v_sold, 3), 'booked_kg', round(v_booked, 3),
    'external_booking_kg', round(v_external, 3), 'po_booking_kg', round(v_booked - v_external, 3),
    'uncovered_kg', round(v_sold - v_booked, 3), 'price_linked_kg', round(v_linked, 3), 'lines_missing_quantity', v_missing,
    'stock', jsonb_build_object('billet_kg', round(v_billet, 3), 'cast_free_kg', 0, 'cast_allocated_kg', 0,
      'scrap_pool_kg', 0, 'total_kg', round(v_billet, 3), 'unpriced_billet_kg', round(v_unpriced, 3)),
    'on_order_kg', round(v_on_order, 3), 'net_kg', v_net,
    'direction', case when v_net > 0 then 'short' when v_net < 0 then 'long' else 'flat' end,
    'price_step_per_kg', coalesce(s.price_step_per_kg, 5), 'impact_of_step', round(abs(v_net) * coalesce(s.price_step_per_kg, 5), 2),
    'limit_kg', s.open_position_limit_kg, 'over_limit', s.open_position_limit_kg is not null and abs(v_net) > s.open_position_limit_kg,
    'reference_rate', v_reference -> 'rate', 'reference_name', v_reference -> 'source_name', 'reference_date', v_reference -> 'rate_date',
    'orders', v_recent,
    'basis', 'Net = fixed-price metal still to make minus external bookings, priced billet stock and undelivered fixed-price billet purchase lines. A booking against a purchase order earmarks existing supply. Unpriced metal, cast billets and scrap are outside this priced position.');
end
$$;

alter function public.fs_metal_exposure(text,jsonb) rename to fs_metal_exposure_existing;
revoke all on function public.fs_metal_exposure_existing(text,jsonb) from public, anon, authenticated;
create function public.fs_metal_exposure(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c record;
begin
  if p_command = 'purchase_orders' then
    select * into c from private.ap_ctx(array['owner','admin','accounts']);
    perform private.ap_keys(p_payload, array['search']);
    return (select coalesce(jsonb_agg(to_jsonb(r) order by r.po_number), '[]') from (
      select purchase_order_id id, po_number, outstanding_kg
      from private.sales_fixed_po_qty(c.company_id) where strpos(lower(po_number), lower(coalesce(p_payload ->> 'search', ''))) > 0
        or nullif(p_payload ->> 'search', '') is null
      order by po_number desc, purchase_order_id limit 20
    ) r);
  end if;
  return public.fs_metal_exposure_existing(p_command, p_payload);
end
$$;
revoke all on function public.fs_metal_exposure(text,jsonb) from public, anon, authenticated;
grant execute on function public.fs_metal_exposure(text,jsonb) to authenticated;
revoke all on function private.sales_opportunity_pipeline(uuid,jsonb), private.fs4_order_book(uuid), private.sales_fixed_po_qty(uuid),
  private.guard_sales_metal_booking(), private.sales_metal_terms_on_order() from public, anon, authenticated;

commit;
