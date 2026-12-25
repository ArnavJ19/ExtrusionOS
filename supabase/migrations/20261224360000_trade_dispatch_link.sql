-- Dealer inventory system (7 of 7): Omalco's Dispatch is the only dispatch system.
--   * A dealer login reads no dispatch table. It sees the dispatches sent to its own dealer through trade_read, and nothing else.
--   * An order for a dealer carries the store it goes to. Everything Omalco supplies leaves on such an order, through Dispatch.
--   * When the vehicle leaves, the dealer is told. When the dealer has counted everything and it matches, Omalco's dispatch is
--     delivered. Anything else stays open until someone at Omalco has checked it.
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ whose dispatch is it
-- One Omalco customer stands for one dealer. Two dealers behind one customer would see each other's dispatches.
create unique index trade_units_one_omalco_customer on public.trade_units (company_id, (settings ->> 'omalco_customer_id')) where settings ->> 'omalco_customer_id' is not null;
create function private.trade_order_unit(p_order uuid) returns uuid language sql stable security definer set search_path = public, private as $$
  select u.id from public.orders o join public.trade_units u on u.company_id = o.company_id and u.settings ->> 'omalco_customer_id' = o.customer_id::text where o.id = p_order $$;

create table public.trade_supply_orders (
  order_id uuid primary key, company_id uuid not null, unit_id uuid not null, site_id uuid not null, request_id uuid references public.trade_docs(id),
  set_by uuid not null references public.app_users(id), created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, order_id) references public.orders(company_id, id), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (unit_id, site_id) references public.trade_sites(unit_id, id));
-- What the dealer found when it received one dispatch, and what Omalco said about it.
create table public.trade_dispatch_receipts (
  receipt_id uuid primary key references public.trade_docs(id), company_id uuid not null, unit_id uuid not null, dispatch_id uuid not null, state text not null check (state in ('matched', 'open', 'reviewed')),
  issues jsonb not null default '[]'::jsonb check (jsonb_typeof(issues) = 'array'), bundles_sent integer not null, bundles_received integer not null, sent_kg numeric(14,3) not null, received_kg numeric(14,3) not null,
  shortage_kg numeric(14,3) not null default 0, damaged_kg numeric(14,3) not null default 0, received_by uuid not null references public.app_users(id), received_at timestamptz not null default clock_timestamp(),
  reviewed_by uuid references public.app_users(id), reviewed_at timestamptz, review_note text,
  unique (company_id, dispatch_id), foreign key (company_id, dispatch_id) references public.dispatches(company_id, id), foreign key (company_id, unit_id) references public.trade_units(company_id, id),
  check ((state = 'reviewed') = (reviewed_at is not null)), check ((reviewed_at is null) = (review_note is null)));
do $$ declare t text; begin
  foreach t in array array['trade_supply_orders', 'trade_dispatch_receipts'] loop
    execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('create trigger zz_trade_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(''trade'')', t); end loop; end $$;

create function private.trade_dispatch_confirmed(p_dispatch uuid) returns boolean language sql stable security definer set search_path = public, private as $$
  select exists (select 1 from public.trade_dispatch_receipts where dispatch_id = p_dispatch and state in ('matched', 'reviewed')) $$;

-- ------------------------------------------------------------------ privacy
-- A dealer login has no row of any dispatch table, whichever policy an older migration left behind.
do $$ declare t text; begin
  foreach t in array array['dispatches', 'dispatch_status_history', 'dispatch_document_amendments', 'packing_list_items', 'credit_note_packing_lines'] loop
    execute format('create policy omalco_only_boundary on public.%I as restrictive for all to authenticated using ((select private.get_current_user_dealer_id()) is null) with check ((select private.get_current_user_dealer_id()) is null)', t); end loop; end $$;
create policy dealer_dispatch_file_boundary on storage.objects as restrictive for all to authenticated using ((select private.get_current_user_dealer_id()) is null or bucket_id <> 'dispatch-documents')
  with check ((select private.get_current_user_dealer_id()) is null or bucket_id <> 'dispatch-documents');
-- The earlier dealer order page shows the dispatches of the dealer's own order: number, day, status and weight only.
create function public.dealer_order_dispatches(p_order uuid) returns table (id uuid, dispatch_number text, dispatch_date date, delivery_status text, total_weight_kg numeric)
language sql stable security definer set search_path = public, private as $$
  select x.id, x.dispatch_number, x.dispatch_date, x.delivery_status, x.total_weight_kg from private.trade_who() w join public.orders o on o.company_id = w.company_id and o.id = p_order and (w.dealer_id is null or o.dealer_id = w.dealer_id)
    join public.dispatches x on x.company_id = o.company_id and x.order_id = o.id order by x.dispatch_date desc $$;

-- ------------------------------------------------------------------ finished stock on an order
create function private.trade_reserve_for_order(c private.trade_ctx, p_order uuid, p_picks jsonb) returns integer language plpgsql security definer set search_path = public, private as $$
declare k jsonb; i public.order_items; b public.profile_stock_batches; v_res uuid; n integer := 0; v_count integer;
begin
  for k in select value from jsonb_array_elements(p_picks) loop
    select count(*) into v_count from public.order_items x where x.company_id = c.company_id and x.order_id = p_order and x.profile_id = (k ->> 'profile_id')::uuid and coalesce(x.finishing_type, 'mill_finish') = k ->> 'finish';
    if v_count <> 1 then raise exception 'Put one length of a section on each order when it is supplied from finished stock' using errcode = '23514'; end if;
    select * into i from public.order_items x where x.company_id = c.company_id and x.order_id = p_order and x.profile_id = (k ->> 'profile_id')::uuid and coalesce(x.finishing_type, 'mill_finish') = k ->> 'finish' for update;
    for b in select x.* from public.profile_stock_batches x join jsonb_array_elements_text(k -> 'batches') y on y::uuid = x.id where x.company_id = c.company_id order by x.id for update of x loop
      insert into public.profile_stock_reservations(company_id, profile_stock_batch_id, profile_id, order_id, reserved_weight_kg, reserved_length_m, reserved_pieces, status, created_by)
      values (c.company_id, b.id, b.profile_id, p_order, b.total_weight_kg, b.length_m, b.quantity_pieces, 'active', c.actor_id) returning id into v_res;
      insert into public.order_stock_allocations(id, company_id, order_item_id, reservation_id, pieces, covered_weight_kg, physical_weight_kg, recorded_by, payload)
      values (gen_random_uuid(), c.company_id, i.id, v_res, b.quantity_pieces, round(i.quantity_kg / i.quantity_pieces * b.quantity_pieces, 3), b.total_weight_kg, c.actor_id, jsonb_build_object('order_item_id', i.id, 'batch_id', b.id, 'pieces', b.quantity_pieces, 'source', 'dealer_supply'));
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- ------------------------------------------------------------------ what the dealer sees
-- Never here: Omalco's remarks, cost, margin, stock location, job or billet numbers. Money needs the dealer's own cost or finance right.
create function private.trade_dispatch_stage(p_status text) returns text language sql immutable set search_path = pg_catalog as $$
  select case p_status when 'pending' then 'preparing' when 'dispatched' then 'on_the_way' when 'in_transit' then 'on_the_way' else p_status end $$;
create function private.trade_dispatch_rows(c private.trade_ctx, p_sites uuid[]) returns table (dispatch_id uuid, order_id uuid, site_id uuid, stage text) language sql stable security definer set search_path = public, private as $$
  select x.id, o.id, so.site_id, private.trade_dispatch_stage(x.delivery_status) from public.trade_units u join public.orders o on o.company_id = u.company_id and o.customer_id::text = u.settings ->> 'omalco_customer_id'
    join public.dispatches x on x.company_id = o.company_id and x.order_id = o.id left join public.trade_supply_orders so on so.order_id = o.id and so.unit_id = u.id
  where u.id = c.unit_id and u.company_id = c.company_id and (so.site_id is null or so.site_id = any(p_sites)) $$;
create function private.trade_dispatch_need(c private.trade_ctx) returns void language plpgsql stable security definer set search_path = public, private as $$
begin
  if not (private.trade_can(c, 'receive') or private.trade_can(c, 'replenish') or private.trade_can(c, 'procure') or private.trade_can(c, 'finance_view')) then raise exception 'Your role does not follow Omalco''s dispatches' using errcode = '42501'; end if;
end $$;
create function private.trade_dispatch_list(c private.trade_ctx, p_sites uuid[], p_page integer, p_size integer, p_stage text) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_out jsonb;
begin
  perform private.trade_dispatch_need(c);
  with a as (select z.*, x.dispatch_number, x.dispatch_date, x.actual_dispatched_at, x.delivered_at, x.number_of_bundles, x.total_weight_kg, x.vehicle_number, o.order_number from private.trade_dispatch_rows(c, p_sites) z join public.dispatches x on x.id = z.dispatch_id join public.orders o on o.id = z.order_id),
  f as (select * from a where p_stage is null or a.stage = p_stage),
  g as (select f.*, row_number() over (order by array_position(array['on_the_way', 'delayed', 'preparing'], f.stage) nulls last, f.dispatch_date desc, f.dispatch_number desc, f.dispatch_id) rn from f)
  select jsonb_build_object('total', (select count(*) from f), 'page', p_page, 'size', p_size, 'rows', coalesce(jsonb_agg(jsonb_build_object('id', g.dispatch_id, 'number', g.dispatch_number, 'order_number', g.order_number, 'day', g.dispatch_date, 'stage', g.stage, 'left_at', g.actual_dispatched_at,
    'expected_at', case when g.actual_dispatched_at is not null and g.stage in ('on_the_way', 'delayed') then private.olo_expected_delivery(c.company_id, g.dispatch_id) end, 'delivered_at', g.delivered_at, 'bundles', g.number_of_bundles, 'kg', g.total_weight_kg, 'vehicle', g.vehicle_number, 'site_id', g.site_id,
    'site', (select name from public.trade_sites where id = g.site_id), 'review', (select state from public.trade_dispatch_receipts r where r.dispatch_id = g.dispatch_id),
    'receipt_id', (select z.id from public.trade_docs z where z.unit_id = c.unit_id and z.source_id = g.dispatch_id and z.doc_type = 'receipt' and z.status not in ('cancelled', 'rejected') limit 1)) order by g.rn), '[]'::jsonb)) into v_out
  from g where g.rn > (p_page - 1) * p_size and g.rn <= p_page * p_size;
  return v_out;
end $$;
create function private.trade_dispatch_detail(c private.trade_ctx, p_sites uuid[], p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare z record; x public.dispatches; o public.orders; v_money boolean := private.trade_can(c, 'cost') or private.trade_can(c, 'finance_view');
begin
  perform private.trade_dispatch_need(c);
  select * into z from private.trade_dispatch_rows(c, p_sites) q where q.dispatch_id = p_id;
  -- The same answer for another dealer's dispatch, a customer's dispatch and a number that does not exist.
  if not found then raise exception 'This dispatch is not available to you' using errcode = '42501'; end if;
  select * into x from public.dispatches where id = z.dispatch_id; select * into o from public.orders where id = z.order_id;
  return jsonb_build_object('id', x.id, 'number', x.dispatch_number, 'stage', z.stage, 'day', x.dispatch_date, 'left_at', x.actual_dispatched_at, 'delivered_at', x.delivered_at,
    'expected_at', case when x.actual_dispatched_at is not null and z.stage in ('on_the_way', 'delayed') then private.olo_expected_delivery(c.company_id, x.id) end,
    'vehicle', x.vehicle_number, 'driver', x.driver_name, 'driver_phone', x.driver_phone, 'transporter', x.transporter_name, 'lr', x.lr_number, 'eway_bill', x.eway_bill_number, 'bundles', x.number_of_bundles, 'kg', x.total_weight_kg,
    'order_number', o.order_number, 'order_date', o.order_date, 'site_id', z.site_id, 'site', (select name from public.trade_sites where id = z.site_id),
    'request', (select jsonb_build_object('id', d.id, 'doc_no', d.doc_no) from public.trade_supply_orders so join public.trade_docs d on d.id = so.request_id and d.unit_id = c.unit_id where so.order_id = o.id),
    'invoices', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('number', i.invoice_number, 'day', i.invoice_date, 'total', case when v_money then i.grand_total end)) order by i.invoice_number), '[]'::jsonb) from public.invoices i
      where i.company_id = c.company_id and i.dispatch_id = x.id and i.deleted_at is null and i.issued_at is not null and i.status not in ('draft', 'cancelled')),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'bundle', k.bundle_number, 'section', a.profile_code, 'name', a.profile_name, 'finish', coalesce(b.finish, k.finishing_type), 'pieces', k.number_of_pieces,
      'length_mm', round(coalesce(b.piece_length_m, k.cut_length, k.net_length_m / nullif(k.number_of_pieces, 0)) * 1000, 1), 'kg', coalesce(k.net_weight_kg, k.gross_weight_kg - k.tare_weight_kg)) order by k.bundle_number, k.id), '[]'::jsonb)
      from public.packing_list_items k left join public.aluminium_profiles a on a.id = k.profile_id left join public.profile_stock_batches b on b.id = k.profile_stock_batch_id where k.company_id = c.company_id and k.dispatch_id = x.id),
    'tracking', (select coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'location', t.location, 'revised_eta', t.revised_eta, 'at', t.recorded_at) order by t.recorded_at desc), '[]'::jsonb) from public.dispatch_tracking_updates t where t.company_id = c.company_id and t.dispatch_id = x.id),
    'receipt', (select jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'status', d.status) from public.trade_docs d where d.unit_id = c.unit_id and d.source_id = x.id and d.doc_type = 'receipt' and d.status not in ('cancelled', 'rejected') limit 1),
    'review', (select jsonb_build_object('state', r.state, 'issues', r.issues, 'note', r.review_note, 'reviewed_at', r.reviewed_at) from public.trade_dispatch_receipts r where r.dispatch_id = x.id));
end $$;

-- ------------------------------------------------------------------ the vehicle leaves
create function private.trade_dispatch_left() returns trigger language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx; o public.orders; v_site uuid; v_eta timestamptz;
begin
  begin
    c.unit_id := private.trade_order_unit(new.order_id);
    if c.unit_id is null or not (select is_active from public.trade_units where id = c.unit_id) then return null; end if;
    if new.delivery_status in ('dispatched', 'in_transit') and (tg_op = 'INSERT' or old.delivery_status = 'pending') then
      c.company_id := new.company_id; c.actor_id := auth.uid(); select * into o from public.orders where id = new.order_id; select site_id into v_site from public.trade_supply_orders where order_id = new.order_id; v_eta := private.olo_expected_delivery(new.company_id, new.id);
      perform private.trade_alert(c, 'omalco_dispatched', v_site, null, coalesce(new.dispatch_number, 'A dispatch') || ' has left Omalco',
        concat_ws(' · ', new.number_of_bundles || case when new.number_of_bundles = 1 then ' bundle, ' else ' bundles, ' end || trim_scale(new.total_weight_kg) || ' kg', 'Order ' || o.order_number, 'Vehicle ' || new.vehicle_number, 'Driver ' || new.driver_name || coalesce(' ' || new.driver_phone, ''),
          'Expected ' || to_char(v_eta at time zone 'Asia/Kolkata', 'DD Mon YYYY')), 'omalco_dispatch:' || new.id);
    elsif tg_op = 'UPDATE' and new.delivery_status in ('delivered', 'returned') then perform private.trade_alert_clear(c.unit_id, 'omalco_dispatch:' || new.id);
    end if;
  exception when others then   -- telling the dealer never holds a vehicle at Omalco's gate
    insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'dealer:dispatch', left(sqlerrm, 500));
  end;
  return null;
end $$;
create trigger zzzz_trade_dispatch_left after insert or update of delivery_status on public.dispatches for each row execute function private.trade_dispatch_left();

-- ------------------------------------------------------------------ the dealer receives
alter table public.delivery_receipts drop constraint delivery_receipts_acknowledgement_check;
alter table public.delivery_receipts add constraint delivery_receipts_acknowledgement_check check (acknowledgement in ('signed_challan', 'stamped_lr', 'signed_invoice', 'email', 'whatsapp', 'photo', 'phone_call', 'dealer_system'));

-- Delivers Omalco's dispatch on the strength of the dealer's own count. The caller has already set the state that allows it.
create function private.trade_dispatch_deliver(p_receipt uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare t public.trade_dispatch_receipts; x public.dispatches; v_name text; v_unit text; v_claims text; v_sub text;
begin
  select * into t from public.trade_dispatch_receipts where receipt_id = p_receipt; select * into x from public.dispatches where company_id = t.company_id and id = t.dispatch_id for update;
  if x.delivery_status not in ('dispatched', 'in_transit', 'delayed', 'delivered') then return; end if;
  if x.delivery_status <> 'delivered' then
    -- Omalco's order moves on as a system step. In a dealer's session an older rule would stamp that dealer on Omalco's order.
    -- The person who counted stays on the delivery receipt below.
    if private.get_current_user_dealer_id() is not null then
      v_claims := current_setting('request.jwt.claims', true); v_sub := current_setting('request.jwt.claim.sub', true);
      perform set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
    end if;
    update public.dispatches set delivery_status = 'delivered', delivered_at = t.received_at, updated_at = now() where id = x.id;
    -- Omalco's checks that normally wait for the end of the transaction run here, so a refusal is caught by the caller and cannot undo the dealer's receipt.
    set constraints public.check_dispatch_metal_balance, public.validate_dispatch_readiness, public.zz_ap3_dispatch_billing immediate;
    set constraints public.check_dispatch_metal_balance, public.validate_dispatch_readiness, public.zz_ap3_dispatch_billing deferred;
    if v_claims is not null or v_sub is not null then perform set_config('request.jwt.claims', coalesce(v_claims, ''), true), set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true); end if;
  end if;
  select name into v_unit from public.trade_units where id = t.unit_id; select coalesce(nullif(btrim(full_name), ''), username, 'Receiver') into v_name from public.app_users where id = t.received_by;
  if not exists (select 1 from public.delivery_receipts where company_id = t.company_id and dispatch_id = x.id and status = 'current') then
    insert into public.delivery_receipts(id, company_id, dispatch_id, order_id, delivered_at, receiving_company, receiver_name, dispatched_bundles, dispatched_kg, received_bundles, received_kg, shortage_kg, damaged_kg, acknowledgement, note, accepted_all, recorded_by)
    values (gen_random_uuid(), t.company_id, x.id, x.order_id, t.received_at, v_unit, left(v_name, 120), t.bundles_sent, t.sent_kg, least(t.bundles_received, t.bundles_sent), t.received_kg, t.shortage_kg, t.damaged_kg, 'dealer_system',
      left(concat_ws('. ', 'Counted at the dealer on ' || (select doc_no from public.trade_docs where id = p_receipt), t.review_note), 1000), t.state = 'matched', coalesce(t.reviewed_by, t.received_by));
  end if;
  if t.state = 'matched' then
    insert into public.delivery_dispositions(company_id, dispatch_id, packing_list_item_id, disposition, quantity_kg, receiver_name, evidence, owner_id, recorded_by)
    select t.company_id, x.id, k.id, 'accepted', coalesce(k.net_weight_kg, k.gross_weight_kg - k.tare_weight_kg), left(v_name, 120), 'Counted and accepted in full by ' || v_unit || ' on ' || (select doc_no from public.trade_docs where id = p_receipt), t.received_by, t.received_by
    from public.packing_list_items k where k.company_id = t.company_id and k.dispatch_id = x.id and coalesce(k.net_weight_kg, k.gross_weight_kg - k.tare_weight_kg) > 0
      and not exists (select 1 from public.delivery_dispositions y where y.company_id = t.company_id and y.packing_list_item_id = k.id and y.reversed_at is null);
  end if;
  perform private.olo_p7_refresh(t.company_id, x.order_id);
end $$;

-- Called while the receipt is posted. The dealer's stock is posted either way; only a full, undamaged count delivers the dispatch.
create function private.trade_dispatch_settle(c private.trade_ctx, p_receipt uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; x public.dispatches; r record; v_issues jsonb := '[]'::jsonb; v_sent integer := 0; v_got integer := 0; v_sent_kg numeric := 0; v_got_kg numeric := 0; v_short numeric := 0; v_dam numeric := 0; v_here numeric; v_what jsonb; v_unit text;
begin
  select * into d from public.trade_docs where id = p_receipt; select * into x from public.dispatches where company_id = d.company_id and id = d.source_id for update; select name into v_unit from public.trade_units where id = d.unit_id;
  for r in select y.*, q.sku, coalesce((y.data #>> '{expected,qty}')::numeric, 0) eq, coalesce((y.data #>> '{expected,kg}')::numeric, 0) ek, y.data ? 'packing_item_id' sent from public.trade_doc_lines y left join public.trade_products q on q.id = y.product_id where y.doc_id = d.id order by y.line_no loop
    v_what := coalesce(r.data -> 'discrepancies', '[]'::jsonb);
    if coalesce(r.qty, 0) = 0 then v_what := '["missing"]'::jsonb; elsif r.disposition = 'reject' then v_what := v_what || '["refused"]'::jsonb; elsif r.disposition <> 'accept' then v_what := v_what || '["held"]'::jsonb; end if;
    v_here := case when coalesce(r.qty, 0) = 0 then 0 when jsonb_array_length(v_what) = 0 then r.ek else coalesce(r.kg, r.ek * r.qty / nullif(r.eq, 0), 0) end;
    if r.sent then v_sent := v_sent + 1; v_sent_kg := v_sent_kg + r.ek; if coalesce(r.qty, 0) > 0 then v_got := v_got + 1; end if; v_short := v_short + case when r.eq > coalesce(r.qty, 0) then round(r.ek * (r.eq - coalesce(r.qty, 0)) / r.eq, 3) else 0 end; end if;
    v_got_kg := v_got_kg + v_here; if v_what ?| array['damaged', 'refused'] then v_dam := v_dam + v_here; end if;
    if jsonb_array_length(v_what) > 0 then v_issues := v_issues || jsonb_strip_nulls(jsonb_build_object('bundle', coalesce(r.data ->> 'omalco_bundle', 'Not on the dispatch'), 'product', r.sku, 'what', v_what, 'sent_pieces', r.eq, 'received_pieces', coalesce(r.qty, 0), 'sent_kg', r.ek, 'received_kg', round(v_here, 3), 'condition', r.condition, 'note', r.description)); end if;
  end loop;
  -- A bundle that is on the dispatch but not on the receipt was never counted.
  for r in select k.bundle_number from public.packing_list_items k where k.company_id = d.company_id and k.dispatch_id = x.id and not exists (select 1 from public.trade_doc_lines y where y.doc_id = d.id and y.data ->> 'packing_item_id' = k.id::text) loop v_issues := v_issues || jsonb_build_object('bundle', r.bundle_number, 'what', '["missing"]'::jsonb); end loop;
  insert into public.trade_dispatch_receipts(receipt_id, company_id, unit_id, dispatch_id, state, issues, bundles_sent, bundles_received, sent_kg, received_kg, shortage_kg, damaged_kg, received_by)
  values (d.id, d.company_id, d.unit_id, x.id, case when jsonb_array_length(v_issues) = 0 then 'matched' else 'open' end, v_issues, v_sent, v_got, round(v_sent_kg, 3), round(v_got_kg, 3), v_short, round(v_dam, 3), coalesce((d.data ->> 'submitted_by')::uuid, c.actor_id));
  perform private.trade_alert_clear(d.unit_id, 'omalco_dispatch:' || x.id);
  if jsonb_array_length(v_issues) = 0 then
    begin perform private.trade_dispatch_deliver(d.id);
    exception when others then   -- Omalco's own hold must not undo the dealer's receipt: it is shown to Omalco instead
      v_issues := jsonb_build_array(jsonb_build_object('what', '["not_closed"]'::jsonb, 'note', left(sqlerrm, 300))); update public.trade_dispatch_receipts set state = 'open', issues = v_issues where receipt_id = d.id;
    end;
  end if;
  if jsonb_array_length(v_issues) > 0 then
    perform private.ap3_notify_roles(d.company_id, array['owner', 'admin', 'factory_manager', 'dispatch_manager'], 'dealer_receipt_issue', 'warning', x.dispatch_number || ': ' || v_unit || ' reported a problem',
      v_got || ' of ' || v_sent || ' bundles arrived. Check what was reported, then close the delivery.', 'dispatch', x.id, '/dispatches/' || x.id, 'dealer_receipt:' || d.id, c.actor_id);
  end if;
end $$;

-- Nobody marks a dispatch delivered over an unanswered problem.
create function private.trade_guard_open_receipt() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.delivery_status = 'delivered' and old.delivery_status is distinct from 'delivered' and exists (select 1 from public.trade_dispatch_receipts where dispatch_id = new.id and state = 'open') then
    raise exception 'The dealer reported a problem with this dispatch. Check it under Dealer supply on the dispatch first.' using errcode = '23514'; end if;
  return new;
end $$;
create trigger b_trade_guard_open_receipt before update of delivery_status on public.dispatches for each row execute function private.trade_guard_open_receipt();

-- ------------------------------------------------------------------ Omalco's side: order and dispatch pages
create function public.dealer_supply_info(p_order uuid) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare a record; u public.trade_units; v_left boolean;
begin
  select * into a from private.ap_ctx(null); select * into u from public.trade_units where company_id = a.company_id and id = private.trade_order_unit(p_order); if not found then return null; end if;
  v_left := exists (select 1 from public.dispatches where company_id = a.company_id and order_id = p_order and delivery_status <> 'pending');
  return jsonb_build_object('dealer', jsonb_build_object('id', u.id, 'name', u.name, 'code', u.code, 'is_active', u.is_active), 'site', (select jsonb_build_object('id', s.id, 'name', s.name) from public.trade_supply_orders so join public.trade_sites s on s.id = so.site_id where so.order_id = p_order),
    'request', (select d.doc_no from public.trade_supply_orders so join public.trade_docs d on d.id = so.request_id where so.order_id = p_order), 'left', v_left,
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name), '[]'::jsonb) from public.trade_sites s where s.unit_id = u.id and s.is_active),
    'can_set', not v_left and u.is_active and a.role in ('owner', 'admin', 'sales_manager', 'sales', 'factory_manager', 'dispatch_manager'), 'can_review', a.role in ('owner', 'admin', 'factory_manager', 'dispatch_manager'),
    'receipts', (select coalesce(jsonb_agg(jsonb_build_object('receipt_id', t.receipt_id, 'dispatch_id', t.dispatch_id, 'dispatch_number', x.dispatch_number, 'receipt_no', d.doc_no, 'state', t.state, 'issues', t.issues, 'bundles_sent', t.bundles_sent, 'bundles_received', t.bundles_received, 'sent_kg', t.sent_kg, 'received_kg', t.received_kg,
      'shortage_kg', t.shortage_kg, 'damaged_kg', t.damaged_kg, 'received_by', p.full_name, 'received_at', t.received_at, 'reviewed_by', q.full_name, 'reviewed_at', t.reviewed_at, 'note', t.review_note) order by t.received_at desc), '[]'::jsonb)
      from public.trade_dispatch_receipts t join public.dispatches x on x.id = t.dispatch_id and x.order_id = p_order join public.trade_docs d on d.id = t.receipt_id left join public.app_users p on p.id = t.received_by left join public.app_users q on q.id = t.reviewed_by where t.company_id = a.company_id));
end $$;
create function public.dealer_supply_command(p_command text, p_payload jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare a record; p jsonb := coalesce(p_payload, '{}'::jsonb); v_order uuid; v_unit uuid; s public.trade_sites; t public.trade_dispatch_receipts; v_note text;
begin
  if p_command = 'destination' then
    select * into a from private.ap_ctx(array['owner', 'admin', 'sales_manager', 'sales', 'factory_manager', 'dispatch_manager']);
    select id into v_order from public.orders where company_id = a.company_id and id = private.trade_uid(p, 'order_id', 'an order') for update; v_unit := private.trade_order_unit(v_order); if v_unit is null then raise exception 'This order is not for a dealer' using errcode = '23514'; end if;
    select * into s from public.trade_sites where unit_id = v_unit and id = private.trade_uid(p, 'site_id', 'a store') and is_active; if not found then raise exception 'Choose a store of this dealer' using errcode = '42501'; end if;
    if exists (select 1 from public.dispatches where company_id = a.company_id and order_id = v_order and delivery_status <> 'pending') then raise exception 'Material of this order has already left; the store cannot change' using errcode = '23514'; end if;
    insert into public.trade_supply_orders(order_id, company_id, unit_id, site_id, set_by) values (v_order, a.company_id, v_unit, s.id, a.actor_id)
    on conflict (order_id) do update set unit_id = excluded.unit_id, site_id = excluded.site_id, set_by = excluded.set_by, updated_at = clock_timestamp();
    return jsonb_build_object('message', 'This order goes to ' || s.name);
  elsif p_command = 'review' then
    select * into a from private.ap_ctx(array['owner', 'admin', 'factory_manager', 'dispatch_manager']);
    select * into t from public.trade_dispatch_receipts where company_id = a.company_id and receipt_id = private.trade_uid(p, 'receipt_id', 'a dealer receipt') for update; if not found then raise exception 'Choose a dealer receipt' using errcode = '42501'; end if;
    if t.state <> 'open' then raise exception 'This receipt has already been checked' using errcode = '23514'; end if;
    v_note := private.trade_txt(p, 'note', 'What you found and agreed', 5, 500);
    update public.trade_dispatch_receipts set state = 'reviewed', reviewed_by = a.actor_id, reviewed_at = clock_timestamp(), review_note = v_note where receipt_id = t.receipt_id;
    perform private.trade_dispatch_deliver(t.receipt_id);
    update public.notifications set resolved_at = clock_timestamp(), resolution = 'Checked' where company_id = a.company_id and condition_key = 'dealer_receipt:' || t.receipt_id and resolved_at is null;
    return jsonb_build_object('message', 'Checked. The dispatch is closed as delivered and the difference is on record.');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ a dealer's count is proof of delivery
-- Older rules accept a file or a customer's code. Each is changed at one exact place; a function that reads differently stops the migration.
do $$
declare x text[]; v_def text; v_hits integer;
begin
  foreach x slice 1 in array array[
    ['public.validate_dispatch_transition()', 'c.confirmed_at is not null and c.revoked_at is null) then', 'c.confirmed_at is not null and c.revoked_at is null) and not private.trade_dispatch_confirmed(new.id) then', '1'],
    ['private.olo_order_core_b1', 'and nullif(d.proof_of_delivery_url, '''') is null;', 'and nullif(d.proof_of_delivery_url, '''') is null and not private.trade_dispatch_confirmed(d.id);', '1'],
    ['private.p13_attention', 'and d.proof_of_delivery_url is null', 'and d.proof_of_delivery_url is null and not private.trade_dispatch_confirmed(d.id)', '2'],
    ['private.fs4_otif_lines', 'and nullif(btrim(d.proof_of_delivery_url),'''') is not null', 'and (nullif(btrim(d.proof_of_delivery_url),'''') is not null or private.trade_dispatch_confirmed(d.id))', '1']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = split_part(x[1], '(', 1);
    v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> x[4]::integer then raise exception 'The delivery rule in % is not the expected one (% of %)', x[1], v_hits, x[4]; end if;
    execute replace(v_def, x[2], x[3]);
  end loop;
end $$;

-- ------------------------------------------------------------------ rights and indexes
do $$ declare f record; r record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('dealer_order_dispatches', 'dealer_supply_info', 'dealer_supply_command') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); execute format('grant execute on function %s to authenticated', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name in ('trade_supply_orders', 'trade_dispatch_receipts') order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
