-- Dealer inventory system (2 of 7): the posting engine and every stock operation.
-- private.trade_post is the only writer of a lot balance. It locks the lot, checks the day, the count freeze, reservations and
-- the balance, writes the business header (trade_movements) and the ledger legs (stock_movements) in the same transaction.
begin;
set local lock_timeout = '5s';

create function private.trade_position(p_site uuid, p_location uuid, p_transit uuid) returns text language sql immutable set search_path = pg_catalog as $$
  select case when p_transit is not null then 'trade:transit:' || p_transit else 'trade:site:' || p_site || ':' || coalesce(p_location::text, 'floor') end $$;

create function private.trade_check_day(p_site uuid) returns void language plpgsql stable security definer set search_path = public, private as $$
begin
  if exists (select 1 from public.trade_day_closes d where d.site_id = p_site and d.business_date = private.business_today() and d.status = 'closed') then
    raise exception 'Today is closed for this site. Ask for the day to be reopened before posting.' using errcode = '23514';
  end if;
end $$;

create function private.trade_area(p_site uuid, p_purpose text) returns uuid language sql stable security definer set search_path = public, private as $$
  select id from public.trade_locations where site_id = p_site and purpose = p_purpose and kind = 'area' and status = 'active' order by created_at, code limit 1 $$;

create function private.trade_frozen(p_location uuid) returns boolean language sql stable security definer set search_path = public, private as $$
  select p_location is not null and exists (select 1 from public.trade_docs d join public.trade_locations l on l.id = p_location and l.site_id = d.site_id
    where d.doc_type = 'count' and d.status in ('counting', 'recount', 'review') and d.data -> 'frozen' ? p_location::text) $$;

create function private.trade_check_location(p_product public.trade_products, p_length numeric, p_location uuid, p_site uuid, p_kg numeric, p_lot uuid) returns void
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_locations; n integer; k numeric;
begin
  select * into l from public.trade_locations where id = p_location for update;   -- two people cannot fill the last place
  if not found or l.site_id <> p_site then raise exception 'Choose a location at the site that holds the bundle' using errcode = '23514'; end if;
  if l.status <> 'active' or not l.stores_stock then raise exception 'Location % cannot take stock', l.code using errcode = '23514'; end if;
  if private.trade_frozen(l.id) then raise exception 'Location % is frozen by an open count', l.code using errcode = '23514'; end if;
  if l.only_product_id is not null and l.only_product_id <> p_product.id then raise exception 'Location % is kept for another product', l.code using errcode = '23514'; end if;
  if l.max_length_mm is not null and p_length > l.max_length_mm then raise exception 'Location % takes lengths up to % mm', l.code, l.max_length_mm using errcode = '23514'; end if;
  if l.only_finish is not null and lower(l.only_finish) <> lower(coalesce(p_product.finish, '')) then raise exception 'Location % is kept for % finish', l.code, l.only_finish using errcode = '23514'; end if;
  select count(*), coalesce(sum(x.kg), 0) into n, k from public.trade_lots x where x.location_id = l.id and x.qty > 0 and x.id is distinct from p_lot;
  if l.capacity_bundles is not null and n + 1 > l.capacity_bundles then raise exception 'Location % is full (% bundles)', l.code, l.capacity_bundles using errcode = '23514'; end if;
  if l.capacity_kg is not null and k + coalesce(p_kg, 0) > l.capacity_kg then raise exception 'Location % would exceed % kg', l.code, l.capacity_kg using errcode = '23514'; end if;
end $$;

-- p_opts: status, site_id, location_id (key present = set), transit_doc_id (key present = set), doc_id, line_id, approval_id, attachment_ref, reverses_id, held_qty, counted
create function private.trade_post(c private.trade_ctx, p_type text, p_lot uuid, p_qty numeric, p_kg numeric, p_reason text, p_opts jsonb default '{}'::jsonb) returns uuid
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; pr public.trade_products; a public.stock_ledger_accounts; u public.trade_units;
  v_qty numeric; v_kg numeric; v_dkg numeric; v_status text; v_site uuid; v_loc uuid; v_transit uuid; v_from text; v_to text; v_id uuid := gen_random_uuid();
  v_reserved numeric; v_day date := private.business_today(); v_owner text; v_prev text := current_setting('extrusionos.trade_posting', true); leg record;
begin
  select * into l from public.trade_lots where company_id = c.company_id and unit_id = c.unit_id and id = p_lot for update;
  if not found then raise exception 'Choose a bundle of this dealer' using errcode = '42501'; end if;
  select * into pr from public.trade_products where id = l.product_id;
  select * into u from public.trade_units where id = c.unit_id;
  v_site := coalesce((p_opts ->> 'site_id')::uuid, l.site_id);
  perform private.trade_check_day(l.site_id);
  if v_site <> l.site_id then perform private.trade_check_day(v_site); end if;
  v_loc := case when p_opts ? 'location_id' then (p_opts ->> 'location_id')::uuid else l.location_id end;
  v_transit := case when p_opts ? 'transit_doc_id' then (p_opts ->> 'transit_doc_id')::uuid else l.transit_doc_id end;
  if v_transit is not null then v_loc := null; end if;
  v_qty := l.qty + p_qty;
  if v_qty < 0 then raise exception 'Bundle % holds only %', l.lot_code, trim_scale(l.qty) using errcode = '23514'; end if;
  if pr.kind = 'profile' and v_qty <> trunc(v_qty) then raise exception 'Profiles are counted in whole pieces' using errcode = '23514'; end if;
  v_dkg := case when pr.kind <> 'profile' then 0 when v_qty = 0 then -l.kg when p_kg is not null then p_kg when p_qty = 0 then 0
    when l.qty > 0 then round(l.kg * p_qty / l.qty, 3) else 0 end;
  v_kg := l.kg + v_dkg;
  if v_kg < 0 or (pr.kind = 'profile' and v_qty > 0 and v_kg <= 0) then raise exception 'The weight entered leaves bundle % without weight', l.lot_code using errcode = '23514'; end if;
  v_status := case when v_qty = 0 then 'depleted' else coalesce(p_opts ->> 'status', nullif(l.status, 'depleted')) end;
  if v_status is null then raise exception 'State the stock condition of bundle %', l.lot_code using errcode = '23514'; end if;
  if v_qty = 0 then v_transit := null; end if;
  if v_status = 'in_transit' and v_transit is null then raise exception 'Stock in transit needs its transfer' using errcode = '23514'; end if;
  if v_status <> 'in_transit' then v_transit := null; end if;
  if not coalesce((p_opts ->> 'counted')::boolean, false) and (private.trade_frozen(l.location_id) or (v_loc is distinct from l.location_id and private.trade_frozen(v_loc))) then
    raise exception 'This location is frozen by an open stock count' using errcode = '23514';
  end if;
  v_reserved := private.trade_open_reserved(l.id);
  if v_reserved > 0 and (v_qty < v_reserved or v_status not in ('available') or v_site <> l.site_id) then
    raise exception 'Bundle % has % reserved; release the reservation first', l.lot_code, trim_scale(v_reserved) using errcode = '23514';
  end if;

  select * into a from public.stock_ledger_accounts where company_id = c.company_id and material_kind = 'trade_stock' and material_id = l.id for update;
  if not found then raise exception 'Bundle % has no ledger account', l.lot_code using errcode = '23514'; end if;
  insert into public.trade_movements(id, company_id, unit_id, site_id, movement_type, lot_id, product_id, batch_no, from_site_id, to_site_id, from_location_id, to_location_id,
    qty_before, qty_delta, qty_after, kg_before, kg_delta, kg_after, held_qty, length_mm, from_status, to_status, doc_id, line_id, reason, approval_id, attachment_ref, reverses_id, actor_id, actor_name, business_date)
  values (v_id, c.company_id, c.unit_id, v_site, p_type, l.id, l.product_id, l.batch_no, l.site_id, v_site, l.location_id, case when v_qty > 0 then v_loc end,
    l.qty, p_qty, v_qty, l.kg, v_dkg, v_kg, (p_opts ->> 'held_qty')::numeric, l.length_mm, l.status, v_status, (p_opts ->> 'doc_id')::uuid, (p_opts ->> 'line_id')::uuid, p_reason,
    (p_opts ->> 'approval_id')::uuid, p_opts ->> 'attachment_ref', (p_opts ->> 'reverses_id')::uuid, c.actor_id, c.actor_name, v_day);

  v_from := private.trade_position(l.site_id, l.location_id, l.transit_doc_id);
  v_to := private.trade_position(v_site, v_loc, v_transit);
  v_owner := case when u.entity_relation = 'same_entity' then 'company' else 'unverified' end;
  for leg in
    select v_to pos, v_qty - l.qty q, v_kg - l.kg k where v_from = v_to or v_qty = 0 or l.qty = 0
    union all select v_from, -l.qty, -l.kg where v_from <> v_to and v_qty > 0 and l.qty > 0
    union all select v_to, v_qty, v_kg where v_from <> v_to and v_qty > 0 and l.qty > 0
  loop
    if v_qty = 0 then leg.pos := v_from; end if;
    if leg.q = 0 and leg.k = 0 then continue; end if;
    insert into public.stock_movements(company_id, account_id, custody, quantity, quantity_pieces, pieces, length_m, unit, movement_type, source_type, source_id, owner_type, occurred_on, recorded_at, actor_id, location_label, note)
    values (c.company_id, a.id, leg.pos, case when pr.kind = 'profile' then leg.k else leg.q end, case when pr.kind = 'profile' then leg.q::bigint else 0 end,
      case when pr.kind = 'profile' then leg.q::integer else 0 end, case when pr.kind = 'profile' then round(leg.q * coalesce(l.length_mm, 0) / 1000, 3) else 0 end,
      a.unit, 'trade_' || p_type, 'trade_movement', v_id, v_owner, v_day, clock_timestamp(), c.actor_id, left(u.code || ' ' || l.lot_code, 120), left(p_reason, 200));
  end loop;

  perform set_config('extrusionos.trade_posting', 'on', true);
  update public.trade_lots set qty = v_qty, kg = v_kg, status = v_status, site_id = v_site, location_id = case when v_qty > 0 then v_loc end, transit_doc_id = v_transit where id = l.id;
  perform set_config('extrusionos.trade_posting', coalesce(v_prev, ''), true);
  return v_id;
end $$;

-- p_o: length_mm, location_id, status, parent_id, batch_no, vendor_id, receipt_line_id, omalco_batch_id, movement, doc_id, line_id, reason, received_on, condition,
--      weight_basis, gross_kg, packaging_kg, legacy_id, lot_code, qr_token, transit_doc_id, approval_id
create function private.trade_lot_new(c private.trade_ctx, p_product uuid, p_site uuid, p_origin text, p_qty numeric, p_kg numeric, p_o jsonb) returns public.trade_lots
language plpgsql security definer set search_path = public, private as $$
declare pr public.trade_products; l public.trade_lots; par public.trade_lots; v_id uuid := gen_random_uuid(); v_kg numeric := p_kg; v_basis text := p_o ->> 'weight_basis';
  v_len numeric := (p_o ->> 'length_mm')::numeric; v_perm numeric; v_loc uuid := (p_o ->> 'location_id')::uuid; v_transit uuid := (p_o ->> 'transit_doc_id')::uuid;
begin
  select * into pr from public.trade_products where company_id = c.company_id and unit_id = c.unit_id and id = p_product;
  if not found then raise exception 'Choose a product of this dealer' using errcode = '42501'; end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Enter a quantity above zero' using errcode = '22023'; end if;
  if pr.kind = 'profile' then
    if v_len is null then raise exception 'Enter the piece length of %', pr.sku using errcode = '22023'; end if;
    if v_kg is null then
      v_perm := private.trade_kg_per_m(pr);
      if v_perm is null then raise exception 'Section % has no kg/m; weigh the bundle', pr.sku using errcode = '23514'; end if;
      v_kg := private.trade_kg(v_perm, v_len, p_qty); v_basis := 'theoretical';
    end if;
    v_basis := coalesce(v_basis, 'measured');
  else v_kg := 0; v_basis := 'none'; v_len := null; end if;
  if p_o ->> 'parent_id' is not null then select * into par from public.trade_lots where id = (p_o ->> 'parent_id')::uuid; end if;
  perform set_config('extrusionos.trade_posting', 'on', true);
  insert into public.trade_lots(id, company_id, unit_id, site_id, product_id, lot_code, parent_lot_id, root_lot_id, origin, receipt_line_id, omalco_batch_id, vendor_id, batch_no, length_mm,
    qty_original, kg_original, weight_basis, gross_kg, packaging_kg, condition, status, received_on, legacy_id, created_by)
  values (v_id, c.company_id, c.unit_id, p_site, pr.id, coalesce(p_o ->> 'lot_code', private.trade_next_no(c.unit_id, 'lot', private.business_today())), par.id, coalesce(par.root_lot_id, v_id), p_origin,
    (p_o ->> 'receipt_line_id')::uuid, coalesce((p_o ->> 'omalco_batch_id')::uuid, par.omalco_batch_id), coalesce((p_o ->> 'vendor_id')::uuid, par.vendor_id), coalesce(p_o ->> 'batch_no', par.batch_no), v_len,
    p_qty, v_kg, v_basis, (p_o ->> 'gross_kg')::numeric, (p_o ->> 'packaging_kg')::numeric, coalesce(p_o ->> 'condition', par.condition, 'good'), 'depleted',
    coalesce((p_o ->> 'received_on')::date, par.received_on, private.business_today()), p_o ->> 'legacy_id', c.actor_id);
  perform set_config('extrusionos.trade_posting', '', true);
  insert into public.stock_ledger_accounts(company_id, material_kind, material_id, unit, observed_opening_quantity, opening_custody, opening_snapshot, opened_with_source)
  values (c.company_id, 'trade_stock', v_id, case when pr.kind = 'profile' then 'kg' else pr.uom end, 0, private.trade_position(p_site, v_loc, v_transit), jsonb_build_object('basis', 'created_with_ledger', 'unit_id', c.unit_id), true);
  insert into public.trade_qr_tokens(token, company_id, unit_id, kind, ref_id, legacy)
  values (coalesce(p_o ->> 'qr_token', replace(gen_random_uuid()::text, '-', '')), c.company_id, c.unit_id, 'lot', v_id, p_o ->> 'qr_token' is not null);
  perform private.trade_post(c, coalesce(p_o ->> 'movement', 'manual_receipt'), v_id, p_qty, v_kg, coalesce(p_o ->> 'reason', 'Stock received'),
    jsonb_strip_nulls(jsonb_build_object('status', coalesce(p_o ->> 'status', 'available'), 'location_id', v_loc, 'transit_doc_id', v_transit, 'doc_id', p_o ->> 'doc_id', 'line_id', p_o ->> 'line_id',
      'approval_id', p_o ->> 'approval_id', 'attachment_ref', p_o ->> 'attachment_ref', 'counted', p_o -> 'counted')));
  select * into l from public.trade_lots where id = v_id;
  return l;
end $$;

-- Takes p_qty out of a lot into a new child lot that keeps the parent, the root, the batch and the Omalco bundle.
create function private.trade_split(c private.trade_ctx, p_lot uuid, p_qty numeric, p_kg numeric, p_origin text, p_relation text, p_type text, p_reason text, p_o jsonb default '{}'::jsonb) returns public.trade_lots
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; k public.trade_lots; v_kg numeric;
begin
  select * into l from public.trade_lots where company_id = c.company_id and unit_id = c.unit_id and id = p_lot for update;
  if not found then raise exception 'Choose a bundle of this dealer' using errcode = '42501'; end if;
  if p_qty <= 0 or p_qty >= l.qty then raise exception 'Split off less than the % in bundle %', trim_scale(l.qty), l.lot_code using errcode = '23514'; end if;
  v_kg := coalesce(p_kg, round(l.kg * p_qty / l.qty, 3));
  perform private.trade_post(c, p_type, l.id, -p_qty, -v_kg, p_reason, jsonb_strip_nulls(jsonb_build_object('doc_id', p_o ->> 'doc_id', 'line_id', p_o ->> 'line_id', 'approval_id', p_o ->> 'approval_id', 'attachment_ref', p_o ->> 'attachment_ref')));
  k := private.trade_lot_new(c, l.product_id, l.site_id, p_origin, p_qty, v_kg, jsonb_strip_nulls(jsonb_build_object('length_mm', l.length_mm, 'parent_id', l.id, 'movement', p_type, 'reason', p_reason,
    'weight_basis', case when p_kg is not null then 'measured' else l.weight_basis end, 'status', coalesce(p_o ->> 'status', l.status),
    'location_id', case when p_o ? 'location_id' then p_o ->> 'location_id' else l.location_id::text end, 'transit_doc_id', case when coalesce(p_o ->> 'status', l.status) = 'in_transit' then coalesce(p_o ->> 'transit_doc_id', l.transit_doc_id::text) end,
    'doc_id', p_o ->> 'doc_id', 'line_id', p_o ->> 'line_id', 'approval_id', p_o ->> 'approval_id', 'attachment_ref', p_o ->> 'attachment_ref', 'condition', p_o ->> 'condition')));
  insert into public.trade_lot_links(company_id, from_lot_id, to_lot_id, relation, qty, kg) values (c.company_id, l.id, k.id, p_relation, p_qty, v_kg);
  return k;
end $$;

-- ------------------------------------------------------------------ valuation layers (kg for sections, units for accessories)
create function private.trade_cost_in(c private.trade_ctx, p_product uuid, p_qty numeric, p_value numeric, p_doc uuid) returns void
language plpgsql security definer set search_path = public, private as $$
declare v_method text; v_id uuid;
begin
  if coalesce(p_qty, 0) <= 0 then return; end if;
  select valuation_method into v_method from public.trade_units where id = c.unit_id;
  perform pg_advisory_xact_lock(hashtextextended('trade_cost:' || p_product, 0));
  if v_method = 'weighted_average' then
    select id into v_id from public.trade_cost_layers where unit_id = c.unit_id and product_id = p_product and qty_left > 0 and (value_left is null) = (p_value is null) order by seq limit 1 for update;
    if found then
      update public.trade_cost_layers set qty_in = qty_in + p_qty, qty_left = qty_left + p_qty, value_left = value_left + p_value where id = v_id;
      return;
    end if;
  end if;
  insert into public.trade_cost_layers(company_id, unit_id, product_id, qty_in, qty_left, value_left, doc_id) values (c.company_id, c.unit_id, p_product, p_qty, p_qty, p_value, p_doc);
end $$;

-- Returns {value, complete}; complete = false when some of the quantity never had a cost recorded.
create function private.trade_cost_out(c private.trade_ctx, p_product uuid, p_qty numeric) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare v_method text; r record; v_need numeric := p_qty; v_take numeric; v_value numeric := 0; v_complete boolean := true; v_part numeric;
begin
  select valuation_method into v_method from public.trade_units where id = c.unit_id;
  perform pg_advisory_xact_lock(hashtextextended('trade_cost:' || p_product, 0));
  for r in select * from public.trade_cost_layers where unit_id = c.unit_id and product_id = p_product and qty_left > 0
    order by case when v_method = 'weighted_average' and value_left is null then 1 else 0 end, seq for update loop
    exit when v_need <= 0;
    v_take := least(v_need, r.qty_left);
    if r.value_left is null then v_complete := false; v_part := null;
    else v_part := case when v_take = r.qty_left then r.value_left else round(r.value_left * v_take / r.qty_left, 4) end; v_value := v_value + v_part; end if;
    update public.trade_cost_layers set qty_left = qty_left - v_take, value_left = value_left - v_part where id = r.id;
    v_need := v_need - v_take;
  end loop;
  if v_need > 0 then v_complete := false; end if;
  return jsonb_build_object('value', round(v_value, 2), 'complete', v_complete);
end $$;

create function private.trade_unit_cost(p_unit uuid, p_product uuid) returns numeric language sql stable security definer set search_path = public, private as $$
  select case when sum(qty_left) > 0 then sum(value_left) / sum(qty_left) end from public.trade_cost_layers where unit_id = p_unit and product_id = p_product and qty_left > 0 and value_left is not null $$;

create function private.trade_basis_qty(pr public.trade_products, p_qty numeric, p_kg numeric) returns numeric language sql immutable set search_path = pg_catalog as $$
  select case when pr.kind = 'profile' then p_kg else p_qty end $$;

-- ------------------------------------------------------------------ approvals
create function private.trade_ask(c private.trade_ctx, p_kind text, p_site uuid, p_doc uuid, p_line uuid, p_subject text, p_reason text, p_amount numeric, p_detail jsonb, p_fingerprint text default null, p_hours integer default null) returns uuid
language plpgsql security definer set search_path = public, private as $$
declare v_id uuid;
begin
  select id into v_id from public.trade_approvals where company_id = c.company_id and kind = p_kind and status = 'pending' and doc_id is not distinct from p_doc
    and line_id is not distinct from p_line and fingerprint is not distinct from p_fingerprint and detail = coalesce(p_detail, '{}'::jsonb) limit 1;
  if found then return v_id; end if;
  insert into public.trade_approvals(company_id, unit_id, site_id, kind, doc_id, line_id, subject, fingerprint, amount, detail, reason, requested_by, expires_at)
  values (c.company_id, c.unit_id, p_site, p_kind, p_doc, p_line, left(p_subject, 200), p_fingerprint, p_amount, coalesce(p_detail, '{}'::jsonb), p_reason, c.actor_id, case when p_hours is not null then clock_timestamp() + make_interval(hours => p_hours) end)
  returning id into v_id;
  return v_id;
end $$;

-- ------------------------------------------------------------------ receiving
create function private.trade_receipt_line_check(p_unit uuid, p_line public.trade_doc_lines) returns jsonb
language plpgsql stable security definer set search_path = public, private as $$
declare x jsonb := '[]'::jsonb; e jsonb := p_line.data -> 'expected'; ep public.trade_products; ap public.trade_products; v_kg numeric; v_tol numeric; v_theory numeric;
begin
  select * into ap from public.trade_products where id = p_line.product_id;
  if e is null then x := x || '["unexpected"]'::jsonb;
  else
    select * into ep from public.trade_products where id = (e ->> 'product_id')::uuid;
    if ep.id is distinct from ap.id then
      x := x || case when ep.profile_id is not null and ep.profile_id = ap.profile_id then '["wrong_finish"]'::jsonb else '["wrong_section"]'::jsonb end;
    end if;
    if (e ->> 'length_mm')::numeric is distinct from p_line.length_mm and ap.kind = 'profile' then x := x || '["wrong_length"]'::jsonb; end if;
    if p_line.qty < (e ->> 'qty')::numeric then x := x || '["short"]'::jsonb; elsif p_line.qty > (e ->> 'qty')::numeric then x := x || '["excess"]'::jsonb; end if;
  end if;
  if coalesce(p_line.condition, 'good') <> 'good' then x := x || '["damaged"]'::jsonb; end if;
  if ap.kind = 'profile' and p_line.weight_basis = 'measured' and p_line.qty > 0 then
    v_theory := coalesce((e ->> 'kg')::numeric * p_line.qty / nullif((e ->> 'qty')::numeric, 0), private.trade_kg(private.trade_kg_per_m(ap), p_line.length_mm, p_line.qty));
    v_tol := greatest(coalesce((private.trade_setting(p_unit, 'weight_tolerance_kg'))::text::numeric, 0.5),
      v_theory * coalesce(ap.weight_tolerance_pct, (private.trade_setting(p_unit, 'weight_tolerance_pct'))::text::numeric, 2.5) / 100);
    if abs(p_line.kg - v_theory) > v_tol then x := x || '["weight"]'::jsonb; end if;
  end if;
  return x;
end $$;

create function private.trade_receipt_post(c private.trade_ctx, d public.trade_docs, p_approval uuid) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare r public.trade_doc_lines; pr public.trade_products; b jsonb; l public.trade_lots; v_status text; v_loc uuid; v_origin text; v_move text; v_value numeric; v_total numeric := 0; v_complete boolean := true;
  v_lots jsonb := '[]'::jsonb; v_kg numeric; v_q numeric; v_basis numeric; u public.trade_units; po public.trade_docs; v_any boolean := false;
begin
  select * into u from public.trade_units where id = c.unit_id;
  v_origin := case d.source_kind when 'purchase' then 'purchase' when 'opening' then 'opening' when 'manual' then 'manual' else 'omalco' end;
  v_move := case d.source_kind when 'purchase' then 'purchase_receipt' when 'opening' then 'opening_stock' when 'manual' then 'manual_receipt' else 'manufacturing_receipt' end;
  if v_origin = 'omalco' then
    if u.entity_relation is null then raise exception 'Record whether % and Omalco are one legal entity before receiving Omalco material', u.name using errcode = '23514'; end if;
    perform private.trade_omalco_settle(c, d);
  end if;
  for r in select * from public.trade_doc_lines where doc_id = d.id order by line_no loop
    if coalesce(r.qty, 0) = 0 or r.disposition = 'reject' then
      update public.trade_doc_lines set status = case when coalesce(r.qty, 0) = 0 then 'missing' else 'rejected' end where id = r.id; continue;
    end if;
    select * into pr from public.trade_products where id = r.product_id;
    v_status := case when r.disposition = 'accept' then 'available' when r.condition is not null and r.condition <> 'good' then 'damaged' else 'quarantined' end;
    v_loc := private.trade_area(d.site_id, case v_status when 'available' then 'receiving' when 'damaged' then 'damaged' else 'quarantine' end);
    for b in select value from jsonb_array_elements(coalesce(r.data -> 'bundles', '[]'::jsonb)) loop
      v_q := (b ->> 'qty')::numeric; v_kg := (b ->> 'kg')::numeric;
      l := private.trade_lot_new(c, r.product_id, d.site_id, v_origin, v_q, v_kg, jsonb_strip_nulls(jsonb_build_object('length_mm', r.length_mm, 'location_id', v_loc, 'status', v_status, 'batch_no', coalesce(b ->> 'batch', r.data ->> 'batch'),
        'vendor_id', d.vendor_id, 'receipt_line_id', r.id, 'omalco_batch_id', b ->> 'omalco_batch_id', 'movement', v_move, 'doc_id', d.id, 'line_id', r.id, 'reason', d.doc_no || ' received', 'condition', coalesce(r.condition, 'good'),
        'gross_kg', b ->> 'gross_kg', 'packaging_kg', b ->> 'packaging_kg', 'approval_id', p_approval)));
      v_lots := v_lots || jsonb_build_object('id', l.id, 'lot_code', l.lot_code, 'status', l.status);
      v_any := true;
    end loop;
    v_basis := private.trade_basis_qty(pr, r.qty, (select sum(x.kg_original) from public.trade_lots x where x.receipt_line_id = r.id and x.parent_lot_id is null));
    v_value := case when r.rate is null then null when r.rate_basis = 'piece' then round(r.rate * r.qty, 2) else round(r.rate * v_basis, 2) end;
    perform private.trade_cost_in(c, r.product_id, v_basis, v_value, d.id);
    if v_value is null then v_complete := false; else v_total := v_total + v_value; end if;
    update public.trade_doc_lines set status = v_status, taxable = coalesce(v_value, 0), cost_amount = v_value where id = r.id;
    if r.parent_line_id is not null then update public.trade_doc_lines set qty_received = qty_received + r.qty where id = r.parent_line_id; end if;
  end loop;
  if not v_any and v_origin <> 'omalco' then raise exception 'Nothing was accepted on %; reject the receipt instead', d.doc_no using errcode = '23514'; end if;
  update public.trade_docs set status = 'posted', posted_by = c.actor_id, posted_at = clock_timestamp(), approved_by = case when p_approval is not null then c.actor_id end,
    approved_at = case when p_approval is not null then clock_timestamp() end, cost_total = case when v_complete then v_total end, cost_complete = v_complete, subtotal = v_total where id = d.id;
  if d.parent_id is not null then
    select * into po from public.trade_docs where id = d.parent_id for update;
    if po.doc_type = 'purchase_order' then
      update public.trade_docs set status = case when exists (select 1 from public.trade_doc_lines x where x.doc_id = po.id and x.qty_received < x.qty) then 'partly_received' else 'received' end where id = po.id and status in ('sent', 'partly_received');
    elsif po.doc_type = 'replenishment' then
      update public.trade_docs set status = case when exists (select 1 from public.trade_doc_lines x where x.doc_id = po.id and x.qty_received < x.qty) then 'partly_received' else 'received' end where id = po.id and status in ('in_progress', 'partly_received');
    end if;
  end if;
  if v_total > 0 then perform private.trade_finpost(c, d.id, case v_origin when 'opening' then 'opening_stock' when 'omalco' then 'inter_unit_receipt' else 'purchase_receipt' end, v_total,
    jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', v_total), jsonb_build_object('ledger', case v_origin when 'opening' then 'Opening stock' when 'omalco' then 'Omalco inter-unit account' else 'Goods received, bill pending' end, 'cr', v_total))); end if;
  perform private.trade_alert_clear(c.unit_id, 'receipt:' || d.id);
  if d.source_kind = 'omalco_dispatch' then perform private.trade_dispatch_settle(c, d.id); end if;
  if exists (select 1 from public.trade_doc_lines x where x.doc_id = d.id and jsonb_array_length(coalesce(x.data -> 'discrepancies', '[]'::jsonb)) > 0) then
    perform private.trade_alert(c, 'stock_discrepancy', d.site_id, d.id, d.doc_no || ' received with a discrepancy', 'Raise a supplier or factory dispute, or record why it is accepted.', 'discrepancy:' || d.id);
  end if;
  return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'lots', v_lots, 'message', d.doc_no || ' posted. Print the bundle labels and put the bundles away.');
end $$;

create function private.trade_cmd_receipt(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; po public.trade_docs; s public.trade_sites; e jsonb; r public.trade_doc_lines; pr public.trade_products; n integer := 0; v_src text; v_x jsonb; v_all jsonb := '[]'::jsonb; v_id uuid;
  v_q numeric; v_k numeric; v_measured boolean; b jsonb; v_bundles jsonb;
begin
  if p_command = 'receipt.create' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the receiving site')); perform private.trade_need(c, 'receive', s.id);
    v_src := private.trade_txt(p, 'source_kind', 'Source', 3, 20);
    if v_src not in ('purchase', 'manual', 'opening', 'omalco_transfer', 'omalco_dispatch') then raise exception 'Choose where the material comes from' using errcode = '22023'; end if;
    if v_src in ('omalco_transfer', 'omalco_dispatch') then return private.trade_omalco_receipt(c, s, v_src, p); end if;
    if v_src = 'purchase' then
      if p ->> 'purchase_order_id' is not null then
        po := private.trade_doc_row(c, private.trade_uid(p, 'purchase_order_id', 'a purchase order'), array['purchase_order']);
        if po.status not in ('sent', 'partly_received') then raise exception '% is not open for receiving', po.doc_no using errcode = '23514'; end if;
      end if;
      if coalesce(po.vendor_id, private.trade_uid(p, 'vendor_id', 'a supplier', po.id is null)) is null or not exists (select 1 from public.trade_vendors v where v.unit_id = c.unit_id and v.id = coalesce(po.vendor_id, (p ->> 'vendor_id')::uuid)) then
        raise exception 'Choose a supplier' using errcode = '22023'; end if;
    end if;
    d := private.trade_doc_new(c, 'receipt', s.id, 'expected', jsonb_strip_nulls(jsonb_build_object('vendor_id', case when v_src = 'purchase' then coalesce(po.vendor_id, (p ->> 'vendor_id')::uuid) end, 'parent_id', po.id, 'source_kind', v_src,
      'source_ref', private.trade_txt(p, 'invoice_ref', 'Supplier invoice', 1, 80, false), 'note', private.trade_txt(p, 'note', 'Note', 2, 1000, v_src in ('manual', 'opening')),
      'due_at', p ->> 'arrival_at', 'data', jsonb_strip_nulls(jsonb_build_object('challan_ref', private.trade_txt(p, 'challan_ref', 'Delivery challan', 1, 80, false), 'vehicle', private.trade_txt(p, 'vehicle', 'Vehicle', 4, 20, false),
        'driver', private.trade_txt(p, 'driver', 'Driver', 2, 80, false))))));
    if po.id is not null then
      for r in select * from public.trade_doc_lines where doc_id = po.id and qty_received < qty order by line_no loop
        n := n + 1;
        insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, uom, rate, rate_basis, status, data)
        values (c.company_id, d.id, n, r.product_id, r.id, r.length_mm, 0, r.uom, r.rate, r.rate_basis, 'expected', jsonb_build_object('expected', jsonb_build_object('product_id', r.product_id, 'length_mm', r.length_mm, 'qty', r.qty - r.qty_received)));
      end loop;
    else
      if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 200 then raise exception 'Enter 1 to 200 expected lines' using errcode = '22023'; end if;
      for e in select value from jsonb_array_elements(p -> 'lines') loop
        n := n + 1; pr := private.trade_product_row(c, private.trade_uid(e, 'product_id', 'a product'));
        insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, uom, rate, rate_basis, status, data)
        values (c.company_id, d.id, n, pr.id, case when pr.kind = 'profile' then private.trade_num(e, 'length_mm', 'Length in mm', 1, 20000) end, 0, pr.uom,
          case when private.trade_can(c, 'cost', s.id) or private.trade_can(c, 'procure', s.id) then private.trade_num(e, 'rate', 'Rate', 0, 10000000, false) end, case when pr.kind = 'profile' then 'kg' else 'unit' end, 'expected',
          jsonb_build_object('expected', jsonb_strip_nulls(jsonb_build_object('product_id', pr.id, 'length_mm', case when pr.kind = 'profile' then (e ->> 'length_mm')::numeric end, 'qty', private.trade_num(e, 'qty', 'Quantity', 0.001, 1000000), 'kg', private.trade_num(e, 'kg', 'Weight', 0.001, 1000000, false)))));
      end loop;
    end if;
    perform private.trade_alert(c, 'incoming_verification', s.id, d.id, d.doc_no || ' is awaiting verification', 'Count, measure and weigh the material before it is posted.', 'receipt:' || d.id);
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' opened. Verify the material on arrival.');
  end if;

  d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a receipt'), array['receipt']);
  if p_command = 'receipt.verify' then
    perform private.trade_need(c, 'receive', d.site_id);
    if d.status not in ('expected', 'verifying') then raise exception '% is %', d.doc_no, d.status using errcode = '23514'; end if;
    if d.status = 'expected' then update public.trade_docs set status = 'verifying' where id = d.id; end if;
    if p ->> 'line_id' is not null then
      select * into r from public.trade_doc_lines where doc_id = d.id and id = private.trade_uid(p, 'line_id', 'a line');
      if not found then raise exception 'Choose a line of this receipt' using errcode = '42501'; end if;
    else
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, qty, status) values (c.company_id, d.id, (select coalesce(max(line_no), 0) + 1 from public.trade_doc_lines where doc_id = d.id), private.trade_uid(p, 'product_id', 'a product'), 0, 'expected') returning * into r;
    end if;
    pr := private.trade_product_row(c, coalesce(private.trade_uid(p, 'product_id', 'a product', false), r.product_id));
    v_bundles := coalesce(p -> 'bundles', '[]'::jsonb);
    if jsonb_typeof(v_bundles) <> 'array' or jsonb_array_length(v_bundles) > 300 then raise exception 'Enter the bundles as a list of at most 300' using errcode = '22023'; end if;
    v_q := 0; v_k := 0; v_measured := jsonb_array_length(v_bundles) > 0; v_x := '[]'::jsonb;
    for b in select value from jsonb_array_elements(v_bundles) loop
      v_x := v_x || jsonb_strip_nulls(jsonb_build_object('qty', private.trade_num(b, 'qty', 'Bundle quantity', 0.001, 1000000), 'kg', private.trade_num(b, 'kg', 'Bundle weight', 0.001, 100000, false), 'batch', private.trade_txt(b, 'batch', 'Batch', 1, 80, false),
        'gross_kg', private.trade_num(b, 'gross_kg', 'Gross weight', 0.001, 100000, false), 'packaging_kg', private.trade_num(b, 'packaging_kg', 'Packaging weight', 0, 10000, false), 'omalco_batch_id', r.data ->> 'omalco_batch_id'));
      if pr.kind = 'profile' and (b ->> 'qty')::numeric <> trunc((b ->> 'qty')::numeric) then raise exception 'Count profiles in whole pieces' using errcode = '22023'; end if;
      v_q := v_q + (b ->> 'qty')::numeric;
      if b ->> 'kg' is null then v_measured := false; else v_k := v_k + (b ->> 'kg')::numeric; end if;
    end loop;
    if r.data ->> 'omalco_batch_id' is not null and jsonb_array_length(v_x) > 1 then raise exception 'Receive the Omalco bundle as one bundle, then split it' using errcode = '23514'; end if;
    update public.trade_doc_lines set product_id = pr.id, length_mm = case when pr.kind = 'profile' then coalesce(private.trade_num(p, 'length_mm', 'Length in mm', 1, 20000, false), r.length_mm) end, qty = v_q, uom = pr.uom,
      kg = case when v_measured then v_k end, weight_basis = case when pr.kind <> 'profile' then 'none' when v_measured then 'measured' else 'theoretical' end,
      condition = coalesce(private.trade_txt(p, 'condition', 'Condition', 3, 20, false), 'good'), disposition = coalesce(private.trade_txt(p, 'disposition', 'Decision', 3, 20, false), 'accept'), description = private.trade_txt(p, 'note', 'Note', 2, 600, false),
      rate = coalesce(case when private.trade_can(c, 'cost', d.site_id) or private.trade_can(c, 'procure', d.site_id) then private.trade_num(p, 'rate', 'Rate', 0, 10000000, false) end, r.rate), rate_basis = coalesce(r.rate_basis, case when pr.kind = 'profile' then 'kg' else 'unit' end),
      status = 'verified', data = r.data || jsonb_build_object('bundles', v_x, 'verified_by', c.actor_id, 'verified_at', clock_timestamp(), 'photo_ref', private.trade_txt(p, 'photo_ref', 'Photo', 3, 300, false)) where id = r.id returning * into r;
    if r.condition not in ('good', 'scratched', 'bent', 'damaged', 'mixed') or r.disposition not in ('accept', 'quarantine', 'reject') then raise exception 'Choose the condition and the decision' using errcode = '22023'; end if;
    if pr.kind = 'profile' and v_q > 0 and r.length_mm is null then raise exception 'Enter the measured length' using errcode = '22023'; end if;
    v_x := private.trade_receipt_line_check(c.unit_id, r);
    update public.trade_doc_lines set data = data || jsonb_build_object('discrepancies', v_x) where id = r.id;
    return jsonb_build_object('id', d.id, 'line_id', r.id, 'discrepancies', v_x, 'message', case when jsonb_array_length(v_x) = 0 then 'Line verified' else 'Line verified with a discrepancy' end);
  elsif p_command = 'receipt.submit' then
    perform private.trade_need(c, 'receive', d.site_id);
    if d.status <> 'verifying' then raise exception '% has nothing verified yet', d.doc_no using errcode = '23514'; end if;
    if exists (select 1 from public.trade_doc_lines where doc_id = d.id and status = 'expected') then raise exception 'Verify every line first; enter no bundles for a line that did not arrive' using errcode = '23514'; end if;
    select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into v_all from public.trade_doc_lines r2 cross join lateral jsonb_array_elements_text(coalesce(r2.data -> 'discrepancies', '[]'::jsonb)) x where r2.doc_id = d.id;
    if d.source_kind = 'purchase' and d.source_ref is null then v_all := v_all || '["missing_document"]'::jsonb; end if;
    perform private.trade_sop(c, 'material_receiving', d.id, p);
    update public.trade_docs set data = data || jsonb_build_object('discrepancies', v_all, 'submitted_by', c.actor_id) where id = d.id returning * into d;
    if jsonb_array_length(v_all) = 0 and d.source_kind not in ('manual', 'opening') and private.trade_can(c, 'receipt_approve', d.site_id) then
      return private.trade_receipt_post(c, d, null);
    end if;
    update public.trade_docs set status = 'approval' where id = d.id;
    v_id := private.trade_ask(c, 'receipt', d.site_id, d.id, null, d.doc_no || ' goods receipt', coalesce(private.trade_txt(p, 'reason', 'Reason', 3, 500, false), case when jsonb_array_length(v_all) > 0 then 'Discrepancies: ' || replace(btrim(v_all::text, '[]'), '"', '') else 'Receipt needs a second person' end), null,
      jsonb_build_object('discrepancies', v_all));
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'message', d.doc_no || ' sent for approval. The stock is not available until it is approved.');
  elsif p_command = 'receipt.cancel' then
    perform private.trade_need(c, 'receive', d.site_id);
    update public.trade_docs set status = 'cancelled', note = private.trade_txt(p, 'reason', 'Reason', 5, 500), closed_at = clock_timestamp() where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'receipt:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' cancelled');
  end if;
  raise exception 'Unknown receipt command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ bundles, locations, damage, labels, cutting, issues, adjustments
create function private.trade_lot_row(c private.trade_ctx, p_id uuid, p_cap text) returns public.trade_lots
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots;
begin
  select * into l from public.trade_lots where company_id = c.company_id and unit_id = c.unit_id and id = p_id for update;
  if not found then raise exception 'Choose a bundle of this dealer' using errcode = '42501'; end if;
  perform private.trade_need(c, p_cap, l.site_id);
  if l.qty <= 0 then raise exception 'Bundle % is empty', l.lot_code using errcode = '23514'; end if;
  if l.status = 'in_transit' then raise exception 'Bundle % is in transit', l.lot_code using errcode = '23514'; end if;
  return l;
end $$;

create function private.trade_location_ref(c private.trade_ctx, p_site uuid, p jsonb) returns uuid
language plpgsql stable security definer set search_path = public, private as $$
declare v_id uuid; v_text text;
begin
  v_id := private.trade_uid(p, 'location_id', 'a location', false);
  if v_id is null then
    v_text := private.trade_txt(p, 'location', 'Location', 1, 200);
    v_text := regexp_replace(v_text, '^.*/', '');
    select ref_id into v_id from public.trade_qr_tokens where token = v_text and kind = 'location' and company_id = c.company_id;
    if v_id is null then select id into v_id from public.trade_locations where site_id = p_site and code = upper(v_text); end if;
  end if;
  if not exists (select 1 from public.trade_locations where company_id = c.company_id and id = v_id and site_id = p_site) then raise exception 'That location is not at this site' using errcode = '23514'; end if;
  return v_id;
end $$;

create function private.trade_cut(c private.trade_ctx, p jsonb, p_parent uuid default null) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; pr public.trade_products; d public.trade_docs; v_n numeric; v_kerf numeric; v_min numeric; e jsonb; v_used numeric := 0; v_pieces integer := 0; v_rem numeric; v_kg numeric; v_permm numeric; v_outkg numeric := 0; v_k numeric;
  o public.trade_lots; v_out jsonb := '[]'::jsonb; v_len numeric; v_q integer; v_ln integer := 1; v_loss numeric; v_cost jsonb; v_line uuid;
begin
  l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'the source bundle'), 'cut');
  select * into pr from public.trade_products where id = l.product_id;
  if pr.kind <> 'profile' then raise exception 'Only profiles are cut' using errcode = '23514'; end if;
  if l.status <> 'available' then raise exception 'Bundle % is not available stock', l.lot_code using errcode = '23514'; end if;
  v_kerf := (private.trade_setting(c.unit_id, 'kerf_mm'))::text::numeric;
  if v_kerf is null then raise exception 'Set the saw kerf in Module settings before cutting' using errcode = '23514'; end if;
  v_min := coalesce(private.trade_setting(c.unit_id, 'remnant_min_mm') ->> coalesce(pr.category, ''), private.trade_setting(c.unit_id, 'remnant_min_mm') ->> 'default')::numeric;
  if v_min is null then raise exception 'Set the smallest usable remnant length in Module settings before cutting' using errcode = '23514'; end if;
  v_n := private.trade_num(p, 'stock_pieces', 'Number of stock pieces', 1, 10000);
  if v_n <> trunc(v_n) then raise exception 'Enter whole stock pieces' using errcode = '22023'; end if;
  if jsonb_typeof(p -> 'cuts') is distinct from 'array' or jsonb_array_length(p -> 'cuts') not between 1 and 30 then raise exception 'Enter the lengths to cut' using errcode = '22023'; end if;
  for e in select value from jsonb_array_elements(p -> 'cuts') loop
    v_len := private.trade_num(e, 'length_mm', 'Cut length', 10, 20000); v_q := private.trade_num(e, 'qty', 'Pieces per stock length', 1, 500)::integer;
    v_used := v_used + v_len * v_q; v_pieces := v_pieces + v_q;
  end loop;
  -- One saw cut per piece; the last cut is not needed when nothing usable is left behind it.
  v_rem := l.length_mm - v_used - v_kerf * v_pieces;
  if v_rem < 0 then
    if l.length_mm - v_used - v_kerf * (v_pieces - 1) < 0 then raise exception 'These cuts need % mm with a % mm kerf; the piece is % mm', trim_scale(v_used + v_kerf * (v_pieces - 1)), trim_scale(v_kerf), trim_scale(l.length_mm) using errcode = '23514'; end if;
    v_rem := 0;
  end if;
  perform private.trade_sop(c, 'cutting', null, p);
  d := private.trade_doc_new(c, 'cut', l.site_id, 'posted', jsonb_strip_nulls(jsonb_build_object('parent_id', p_parent, 'note', private.trade_txt(p, 'reason', 'Reason', 3, 500, false),
    'data', jsonb_build_object('lot_code', l.lot_code, 'stock_length_mm', l.length_mm, 'stock_pieces', v_n, 'kerf_mm', v_kerf, 'min_remnant_mm', v_min, 'remainder_mm', v_rem, 'cuts', p -> 'cuts'))));
  v_kg := round(l.kg * v_n / l.qty, 3); v_permm := v_kg / (v_n * l.length_mm);
  insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, 1, pr.id, l.id, l.length_mm, v_n, 'piece', v_kg, 'source') returning id into v_line;
  perform private.trade_post(c, 'cutting', l.id, -v_n, -v_kg, d.doc_no || ' cut', jsonb_build_object('doc_id', d.id, 'line_id', v_line));
  for e in select value from jsonb_array_elements(p -> 'cuts') loop
    v_ln := v_ln + 1; v_len := (e ->> 'length_mm')::numeric; v_q := (e ->> 'qty')::integer * v_n::integer; v_k := round(v_permm * v_len * v_q, 3);
    insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, v_ln, pr.id, v_len, v_q, 'piece', v_k, 'cut_piece') returning id into v_line;
    o := private.trade_lot_new(c, pr.id, l.site_id, 'cut_piece', v_q, v_k, jsonb_build_object('length_mm', v_len, 'parent_id', l.id, 'weight_basis', 'theoretical', 'location_id', coalesce(private.trade_area(l.site_id, 'staging'), l.location_id), 'movement', 'cutting', 'doc_id', d.id, 'line_id', v_line, 'reason', d.doc_no || ' cut piece'));
    insert into public.trade_lot_links(company_id, from_lot_id, to_lot_id, relation, qty, kg) values (c.company_id, l.id, o.id, 'cut', v_q, v_k);
    v_out := v_out || jsonb_build_object('id', o.id, 'lot_code', o.lot_code, 'kind', 'cut_piece', 'length_mm', v_len, 'qty', v_q); v_outkg := v_outkg + v_k;
  end loop;
  if v_rem > 0 then
    v_k := round(v_permm * v_rem * v_n, 3);
    if v_k > 0 then
      v_ln := v_ln + 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, v_ln, pr.id, v_rem, v_n, 'piece', v_k, case when v_rem >= v_min then 'remnant' else 'scrap' end) returning id into v_line;
      o := private.trade_lot_new(c, pr.id, l.site_id, case when v_rem >= v_min then 'remnant' else 'scrap' end, v_n, v_k, jsonb_build_object('length_mm', v_rem, 'parent_id', l.id, 'weight_basis', 'theoretical', 'status', case when v_rem >= v_min then 'available' else 'scrap' end,
        'location_id', coalesce(private.trade_area(l.site_id, case when v_rem >= v_min then 'remnant' else 'scrap' end), l.location_id), 'movement', case when v_rem >= v_min then 'remnant' else 'scrap' end, 'doc_id', d.id, 'line_id', v_line, 'reason', d.doc_no || case when v_rem >= v_min then ' usable remnant' else ' short end below the usable length' end));
      insert into public.trade_lot_links(company_id, from_lot_id, to_lot_id, relation, qty, kg) values (c.company_id, l.id, o.id, case when v_rem >= v_min then 'remnant' else 'scrap' end, v_n, v_k);
      v_out := v_out || jsonb_build_object('id', o.id, 'lot_code', o.lot_code, 'kind', case when v_rem >= v_min then 'remnant' else 'scrap' end, 'length_mm', v_rem, 'qty', v_n); v_outkg := v_outkg + v_k;
    end if;
  end if;
  v_loss := round(v_kg - v_outkg, 3);
  if v_loss > 0 then
    v_cost := private.trade_cost_out(c, pr.id, v_loss);
    if (v_cost ->> 'value')::numeric > 0 then perform private.trade_finpost(c, d.id, 'cutting_loss', (v_cost ->> 'value')::numeric, jsonb_build_array(jsonb_build_object('ledger', 'Cutting loss', 'dr', v_cost -> 'value'), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', v_cost -> 'value'))); end if;
  end if;
  update public.trade_docs set posted_at = clock_timestamp(), posted_by = c.actor_id, data = data || jsonb_build_object('source_kg', v_kg, 'output_kg', v_outkg, 'saw_loss_kg', v_loss, 'loss_value', v_cost -> 'value', 'outputs', v_out) where id = d.id;
  return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'outputs', v_out, 'remainder_mm', v_rem, 'saw_loss_kg', v_loss, 'message', d.doc_no || ' posted. Label the cut pieces' || case when v_rem >= v_min then ' and the remnant.' else '.' end);
end $$;

create function private.trade_cmd_lot(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; k public.trade_lots; pr public.trade_products; d public.trade_docs; e jsonb; v_loc uuid; v_out jsonb := '[]'::jsonb; v_reason text; v_ids uuid[]; v_q numeric; v_kg numeric; v_id uuid; v_status text; v_token text; m record; v_cost jsonb; v_line uuid; v_value numeric;
begin
  if p_command = 'lot.move' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'move');
    v_loc := private.trade_location_ref(c, l.site_id, p);
    if v_loc = l.location_id then raise exception 'Bundle % is already there', l.lot_code using errcode = '23514'; end if;
    select * into pr from public.trade_products where id = l.product_id;
    perform private.trade_check_location(pr, l.length_mm, v_loc, l.site_id, l.kg, l.id);
    if l.status = 'available' and (select purpose from public.trade_locations where id = v_loc) in ('quarantine', 'damaged', 'scrap') then raise exception 'Hold or classify the bundle before moving it to that area' using errcode = '23514'; end if;
    if l.status <> 'available' and (select purpose from public.trade_locations where id = v_loc) in ('storage', 'staging', 'remnant') then raise exception 'Bundle % is % and stays out of saleable racks', l.lot_code, l.status using errcode = '23514'; end if;
    perform private.trade_post(c, 'relocation', l.id, 0, 0, coalesce(private.trade_txt(p, 'reason', 'Reason', 2, 300, false), 'Put away'), jsonb_build_object('location_id', v_loc));
    return jsonb_build_object('id', l.id, 'message', l.lot_code || ' moved to ' || (select code from public.trade_locations where id = v_loc));
  elsif p_command = 'lot.split' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'move');
    v_reason := private.trade_txt(p, 'reason', 'Reason', 3, 300);
    if jsonb_typeof(p -> 'parts') is distinct from 'array' or jsonb_array_length(p -> 'parts') not between 1 and 50 then raise exception 'Enter the quantities to split off' using errcode = '22023'; end if;
    perform private.trade_sop(c, 'bundle_split', null, p);
    for e in select value from jsonb_array_elements(p -> 'parts') loop
      k := private.trade_split(c, l.id, private.trade_num(e, 'qty', 'Quantity', 0.001, 1000000), private.trade_num(e, 'kg', 'Weight', 0.001, 100000, false), 'split', 'split', 'bundle_split', v_reason);
      v_out := v_out || jsonb_build_object('id', k.id, 'lot_code', k.lot_code, 'qty', k.qty, 'kg', k.kg);
    end loop;
    return jsonb_build_object('id', l.id, 'lots', v_out, 'message', 'Split recorded. Print a label for each new bundle.');
  elsif p_command = 'lot.merge' then
    select array_agg(distinct x::uuid) into v_ids from jsonb_array_elements_text(coalesce(p -> 'lot_ids', '[]'::jsonb)) x;
    if coalesce(cardinality(v_ids), 0) not between 2 and 20 then raise exception 'Choose 2 to 20 bundles to merge' using errcode = '22023'; end if;
    v_reason := private.trade_txt(p, 'reason', 'Reason', 3, 300);
    perform private.trade_sop(c, 'bundle_merge', null, p);
    v_q := 0; v_kg := 0;
    foreach v_id in array (select array_agg(x order by x) from unnest(v_ids) x) loop
      k := private.trade_lot_row(c, v_id, 'move');
      if l.id is null then l := k;
      elsif row(k.product_id, k.length_mm, k.site_id, k.status, k.location_id) is distinct from row(l.product_id, l.length_mm, l.site_id, l.status, l.location_id) then raise exception 'Merge only bundles of one product, length and condition held at one location' using errcode = '23514'; end if;
      if private.trade_open_reserved(k.id) > 0 then raise exception 'Bundle % is reserved', k.lot_code using errcode = '23514'; end if;
      v_q := v_q + k.qty; v_kg := v_kg + k.kg;
      v_out := v_out || jsonb_build_object('id', k.id, 'qty', k.qty, 'kg', k.kg, 'basis', k.weight_basis);
      perform private.trade_post(c, 'bundle_merge', k.id, -k.qty, -k.kg, v_reason);
    end loop;
    k := private.trade_lot_new(c, l.product_id, l.site_id, 'merge', v_q, v_kg, jsonb_strip_nulls(jsonb_build_object('length_mm', l.length_mm, 'location_id', l.location_id, 'status', l.status, 'movement', 'bundle_merge', 'reason', v_reason, 'received_on', (select min(received_on) from public.trade_lots where id = any(v_ids)),
      'weight_basis', case when exists (select 1 from jsonb_array_elements(v_out) x where x ->> 'basis' = 'theoretical') then 'theoretical' else l.weight_basis end, 'batch_no', (select case when count(distinct batch_no) = 1 then min(batch_no) end from public.trade_lots where id = any(v_ids)))));
    insert into public.trade_lot_links(company_id, from_lot_id, to_lot_id, relation, qty, kg) select c.company_id, (x ->> 'id')::uuid, k.id, 'merge', (x ->> 'qty')::numeric, (x ->> 'kg')::numeric from jsonb_array_elements(v_out) x;
    return jsonb_build_object('id', k.id, 'lot_code', k.lot_code, 'message', 'Merged into ' || k.lot_code || '. Print its label and remove the old ones.');
  elsif p_command in ('lot.hold', 'lot.damage', 'lot.scrap') then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), case p_command when 'lot.scrap' then 'adjust' else 'damage' end);
    v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300); v_q := coalesce(private.trade_num(p, 'qty', 'Quantity', 0.001, 1000000, false), l.qty);
    v_status := case p_command when 'lot.hold' then 'quarantined' when 'lot.damage' then 'damaged' else 'scrap' end;
    if p_command = 'lot.scrap' then
      if l.status not in ('damaged', 'quarantined', 'hold') and l.origin <> 'scrap' then raise exception 'Classify the material as damaged or quarantined before scrapping it' using errcode = '23514'; end if;
      perform private.trade_sop(c, 'scrap_handling', null, p);
    elsif p_command = 'lot.damage' then perform private.trade_sop(c, 'damaged_stock', null, p); end if;
    v_loc := private.trade_area(l.site_id, case v_status when 'quarantined' then 'quarantine' else v_status end);
    if v_q < l.qty then
      k := private.trade_split(c, l.id, v_q, null, case p_command when 'lot.scrap' then 'scrap' when 'lot.damage' then 'damage' else 'split' end, case p_command when 'lot.scrap' then 'scrap' when 'lot.damage' then 'damage' else 'split' end,
        case p_command when 'lot.hold' then 'quality_hold' when 'lot.damage' then 'damage' else 'scrap' end, v_reason, jsonb_strip_nulls(jsonb_build_object('status', v_status, 'location_id', v_loc, 'attachment_ref', private.trade_txt(p, 'photo_ref', 'Photo', 3, 300, false))));
    else
      perform private.trade_post(c, case p_command when 'lot.hold' then 'quality_hold' when 'lot.damage' then 'damage' else 'scrap' end, l.id, 0, 0, v_reason, jsonb_strip_nulls(jsonb_build_object('status', v_status, 'location_id', v_loc, 'attachment_ref', private.trade_txt(p, 'photo_ref', 'Photo', 3, 300, false))));
      k := l;
    end if;
    if p_command = 'lot.damage' then perform private.trade_alert(c, 'damaged_stock', l.site_id, null, k.lot_code || ' is damaged', v_reason, 'damage:' || k.id); end if;
    return jsonb_build_object('id', k.id, 'lot_code', k.lot_code, 'message', k.lot_code || ' is now ' || v_status || ' and cannot be sold.');
  elsif p_command = 'lot.release' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'return_inspect');
    if l.status not in ('quarantined', 'hold') then raise exception 'Bundle % is not on hold', l.lot_code using errcode = '23514'; end if;
    if exists (select 1 from public.trade_movements x where x.lot_id = l.id and x.to_status = l.status and x.actor_id = c.actor_id and x.posted_at = (select max(posted_at) from public.trade_movements y where y.lot_id = l.id and y.to_status = l.status and y.from_status is distinct from l.status)) then
      raise exception 'A different person must release material you put on hold' using errcode = '23514'; end if;
    perform private.trade_post(c, 'quality_release', l.id, 0, 0, private.trade_txt(p, 'reason', 'Inspection result', 5, 300), jsonb_strip_nulls(jsonb_build_object('status', 'available', 'location_id', private.trade_area(l.site_id, 'receiving'))));
    return jsonb_build_object('id', l.id, 'message', l.lot_code || ' released to saleable stock. Put it away.');
  elsif p_command = 'lot.label' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'labels');
    v_reason := private.trade_txt(p, 'reason', 'Reason', 3, 200);
    select token into v_token from public.trade_qr_tokens where kind = 'lot' and ref_id = l.id and status = 'active' order by created_at desc limit 1;
    if coalesce((p ->> 'replace')::boolean, false) then
      update public.trade_qr_tokens set status = 'retired', retired_at = clock_timestamp(), retired_reason = v_reason where kind = 'lot' and ref_id = l.id and status = 'active';
      v_token := replace(gen_random_uuid()::text, '-', '');
      insert into public.trade_qr_tokens(token, company_id, unit_id, kind, ref_id) values (v_token, c.company_id, c.unit_id, 'lot', l.id);
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, case when (p ->> 'replace')::boolean then 'trade_label.replaced' else 'trade_label.printed' end, 'trade_lot', l.id, jsonb_build_object('reason', v_reason, 'lot_code', l.lot_code));
    return jsonb_build_object('id', l.id, 'token', v_token, 'message', 'Label ready to print');
  elsif p_command = 'cut.post' then return private.trade_cut(c, p);
  elsif p_command = 'cut.reverse' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a cutting record'), array['cut']); perform private.trade_need(c, 'reverse', d.site_id);
    v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    if d.status <> 'posted' then raise exception '% is already reversed', d.doc_no using errcode = '23514'; end if;
    for m in select x.* from public.trade_movements x join public.trade_lots y on y.id = x.lot_id where x.doc_id = d.id order by x.qty_delta desc loop
      if m.qty_delta > 0 then
        select * into k from public.trade_lots where id = m.lot_id for update;
        if k.qty <> m.qty_after or k.kg <> m.kg_after then raise exception 'Bundle % from this cut has already been used', k.lot_code using errcode = '23514'; end if;
      end if;
      perform private.trade_post(c, 'reversal', m.lot_id, -m.qty_delta, -m.kg_delta, v_reason, jsonb_strip_nulls(jsonb_build_object('doc_id', d.id, 'reverses_id', m.id, 'status', case when m.qty_delta < 0 then 'available' end)) || case when m.qty_delta < 0 then jsonb_build_object('location_id', m.from_location_id) else '{}'::jsonb end);
      if m.qty_delta < 0 then v_id := m.product_id; end if;
    end loop;
    if (d.data ->> 'saw_loss_kg')::numeric > 0 then perform private.trade_cost_in(c, v_id, (d.data ->> 'saw_loss_kg')::numeric, (d.data ->> 'loss_value')::numeric, d.id); end if;
    if (d.data ->> 'loss_value')::numeric > 0 then perform private.trade_finpost(c, d.id, 'cutting_loss_reversed', (d.data ->> 'loss_value')::numeric, jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', d.data -> 'loss_value'), jsonb_build_object('ledger', 'Cutting loss', 'cr', d.data -> 'loss_value'))); end if;
    update public.trade_docs set status = 'reversed', closed_at = clock_timestamp(), note = v_reason where id = d.id;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' reversed');
  elsif p_command = 'issue.post' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'issue'); select * into pr from public.trade_products where id = l.product_id;
    v_status := private.trade_txt(p, 'purpose', 'Purpose', 3, 30); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    if v_status not in ('internal_use', 'sample', 'scrap_to_foundry', 'other') then raise exception 'Choose the purpose of the issue' using errcode = '22023'; end if;
    if v_status = 'scrap_to_foundry' and l.status not in ('scrap') then raise exception 'Only material classified as scrap goes to the Omalco foundry' using errcode = '23514'; end if;
    if v_status <> 'scrap_to_foundry' and l.status <> 'available' then raise exception 'Bundle % is % and cannot be issued', l.lot_code, l.status using errcode = '23514'; end if;
    v_q := private.trade_num(p, 'qty', 'Quantity', 0.001, 1000000); v_kg := case when v_q = l.qty then l.kg else round(l.kg * v_q / l.qty, 3) end;
    d := private.trade_doc_new(c, 'issue', l.site_id, 'posted', jsonb_build_object('party_name', private.trade_txt(p, 'issued_to', 'Issued to', 2, 120), 'note', v_reason, 'source_kind', v_status));
    insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, 1, pr.id, l.id, l.length_mm, v_q, pr.uom, v_kg, 'issued') returning id into v_line;
    perform private.trade_post(c, case v_status when 'scrap_to_foundry' then 'inter_unit_transfer' else 'internal_issue' end, l.id, -v_q, -v_kg, v_reason, jsonb_build_object('doc_id', d.id, 'line_id', v_line));
    v_cost := private.trade_cost_out(c, pr.id, private.trade_basis_qty(pr, v_q, v_kg)); v_value := (v_cost ->> 'value')::numeric;
    if v_value > 0 then perform private.trade_finpost(c, d.id, case v_status when 'scrap_to_foundry' then 'inter_unit_scrap' else 'internal_issue' end, v_value, jsonb_build_array(jsonb_build_object('ledger', case v_status when 'scrap_to_foundry' then 'Omalco inter-unit account' else 'Material consumed' end, 'dr', v_value), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', v_value))); end if;
    if v_status = 'scrap_to_foundry' then
      perform private.ap3_notify_roles(c.company_id, array['inventory_manager', 'factory_manager'], 'trade_scrap', 'warning', 'Scrap from ' || (select name from public.trade_units where id = c.unit_id) || ': ' || trim_scale(v_kg) || ' kg',
        d.doc_no || ' was sent to the foundry. Receive it as a scrap receipt and quote ' || d.doc_no || '.', null, null, '/foundry/scrap', 'trade_scrap:' || d.id, c.actor_id);
    end if;
    update public.trade_docs set posted_at = clock_timestamp(), posted_by = c.actor_id, cost_total = case when (v_cost ->> 'complete')::boolean then v_value end, cost_complete = (v_cost ->> 'complete')::boolean where id = d.id;
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' posted');
  elsif p_command = 'issue.reverse' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an issue'), array['issue']); perform private.trade_need(c, 'reverse', d.site_id); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    if d.status <> 'posted' then raise exception '% is already reversed', d.doc_no using errcode = '23514'; end if;
    for m in select * from public.trade_movements where doc_id = d.id and qty_delta < 0 loop
      perform private.trade_post(c, 'reversal', m.lot_id, -m.qty_delta, -m.kg_delta, v_reason, jsonb_build_object('doc_id', d.id, 'reverses_id', m.id, 'status', m.from_status, 'location_id', m.from_location_id));
      select * into pr from public.trade_products where id = m.product_id;
      perform private.trade_cost_in(c, m.product_id, private.trade_basis_qty(pr, -m.qty_delta, -m.kg_delta), d.cost_total, d.id);
    end loop;
    if d.cost_total > 0 then perform private.trade_finpost(c, d.id, 'issue_reversed', d.cost_total, jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', d.cost_total), jsonb_build_object('ledger', case d.source_kind when 'scrap_to_foundry' then 'Omalco inter-unit account' else 'Material consumed' end, 'cr', d.cost_total))); end if;
    update public.trade_docs set status = 'reversed', closed_at = clock_timestamp() where id = d.id;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' reversed');
  elsif p_command = 'adjust.request' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'adjust'); select * into pr from public.trade_products where id = l.product_id; v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 500);
    v_q := private.trade_num(p, 'new_qty', 'Correct quantity', 0, 1000000); v_kg := case when v_q = 0 or pr.kind <> 'profile' then 0 else coalesce(private.trade_num(p, 'new_kg', 'Correct weight', 0.001, 100000, false), round(l.kg * v_q / l.qty, 3)) end;
    if v_q = l.qty and (v_kg = l.kg or pr.kind <> 'profile') then raise exception 'The correction does not change anything' using errcode = '23514'; end if;
    perform private.trade_sop(c, 'inventory_adjustment', null, p);
    if exists (select 1 from public.trade_docs x join public.trade_doc_lines y on y.doc_id = x.id where x.doc_type = 'adjustment' and x.status = 'requested' and y.lot_id = l.id) then raise exception 'Bundle % already has a correction waiting for approval', l.lot_code using errcode = '23505'; end if;
    v_value := round(abs(private.trade_basis_qty(pr, v_q - l.qty, v_kg - l.kg)) * coalesce(private.trade_unit_cost(c.unit_id, pr.id), 0), 2);
    d := private.trade_doc_new(c, 'adjustment', l.site_id, 'requested', jsonb_build_object('note', v_reason, 'data', jsonb_strip_nulls(jsonb_build_object('lot_code', l.lot_code, 'old_qty', l.qty, 'old_kg', l.kg, 'new_qty', v_q, 'new_kg', v_kg, 'photo_ref', private.trade_txt(p, 'photo_ref', 'Photo', 3, 300, false)))));
    insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, 1, pr.id, l.id, l.length_mm, v_q, pr.uom, v_kg, 'requested');
    v_id := private.trade_ask(c, 'adjustment', l.site_id, d.id, null, d.doc_no || ' correction of ' || l.lot_code, v_reason, v_value, d.data);
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'message', d.doc_no || ' sent for approval. The balance is unchanged until it is approved.');
  end if;
  raise exception 'Unknown stock command' using errcode = '22023';
end $$;

-- Applies an approved correction. The lot must still hold what the requester saw.
create function private.trade_adjust_post(c private.trade_ctx, d public.trade_docs, p_approval uuid) returns void
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; pr public.trade_products; v_dq numeric; v_dk numeric; v_basis numeric; v_cost jsonb; v_value numeric; v_line uuid;
begin
  select x.* into l from public.trade_lots x join public.trade_doc_lines y on y.lot_id = x.id where y.doc_id = d.id for update of x;
  select id into v_line from public.trade_doc_lines where doc_id = d.id;
  select * into pr from public.trade_products where id = l.product_id;
  if l.qty <> (d.data ->> 'old_qty')::numeric or l.kg <> (d.data ->> 'old_kg')::numeric then raise exception 'Bundle % moved after this correction was requested; reject it and count again', l.lot_code using errcode = '23514'; end if;
  v_dq := (d.data ->> 'new_qty')::numeric - l.qty; v_dk := (d.data ->> 'new_kg')::numeric - l.kg; v_basis := private.trade_basis_qty(pr, v_dq, v_dk);
  perform private.trade_post(c, 'stock_adjustment', l.id, v_dq, v_dk, d.note, jsonb_strip_nulls(jsonb_build_object('doc_id', d.id, 'line_id', v_line, 'approval_id', p_approval, 'attachment_ref', d.data ->> 'photo_ref')));
  if v_basis < 0 then
    v_cost := private.trade_cost_out(c, pr.id, -v_basis); v_value := (v_cost ->> 'value')::numeric;
    if v_value > 0 then perform private.trade_finpost(c, d.id, 'stock_loss', v_value, jsonb_build_array(jsonb_build_object('ledger', 'Stock difference', 'dr', v_value), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', v_value))); end if;
  elsif v_basis > 0 then
    v_value := round(v_basis * private.trade_unit_cost(c.unit_id, pr.id), 2); perform private.trade_cost_in(c, pr.id, v_basis, v_value, d.id);
    if v_value > 0 then perform private.trade_finpost(c, d.id, 'stock_gain', v_value, jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', v_value), jsonb_build_object('ledger', 'Stock difference', 'cr', v_value))); end if;
  end if;
  update public.trade_docs set status = 'posted', posted_at = clock_timestamp(), posted_by = c.actor_id, approved_by = c.actor_id, approved_at = clock_timestamp(), cost_total = v_value where id = d.id;
end $$;

-- ------------------------------------------------------------------ transfers inside the unit
create function private.trade_cmd_transfer(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; s public.trade_sites; t public.trade_sites; l public.trade_lots; k public.trade_lots; pr public.trade_products; e jsonb; r public.trade_doc_lines; n integer := 0; v_q numeric; v_id uuid; v_cond text; v_open boolean := false; v_cost jsonb; v_value numeric; v_reason text;
begin
  if p_command = 'transfer.create' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the sending site')); t := private.trade_site_row(c, private.trade_uid(p, 'to_site_id', 'the receiving site'));
    perform private.trade_need(c, 'transfer', s.id);
    if s.id = t.id then raise exception 'Choose two different sites' using errcode = '22023'; end if;
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 200 then raise exception 'Add 1 to 200 bundles' using errcode = '22023'; end if;
    d := private.trade_doc_new(c, 'transfer', s.id, 'approval', jsonb_strip_nulls(jsonb_build_object('to_site_id', t.id, 'due_at', private.trade_date(p, 'expected_on', 'Expected arrival')::timestamptz, 'note', private.trade_txt(p, 'reason', 'Reason', 3, 500))));
    for e in select value from jsonb_array_elements(p -> 'lines') loop
      l := private.trade_lot_row(c, private.trade_uid(e, 'lot_id', 'a bundle'), 'transfer'); n := n + 1;
      if l.site_id <> s.id then raise exception 'Bundle % is not at %', l.lot_code, s.name using errcode = '23514'; end if;
      if l.status <> 'available' then raise exception 'Bundle % is %', l.lot_code, l.status using errcode = '23514'; end if;
      select * into pr from public.trade_products where id = l.product_id; v_q := coalesce(private.trade_num(e, 'qty', 'Quantity', 0.001, 1000000, false), l.qty);
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, n, l.product_id, l.id, l.length_mm, v_q, pr.uom, round(l.kg * v_q / l.qty, 3), 'requested') returning * into r;
      insert into public.trade_reservations(company_id, unit_id, lot_id, line_id, qty, created_by) values (c.company_id, c.unit_id, l.id, r.id, v_q, c.actor_id);
    end loop;
    v_id := private.trade_ask(c, 'transfer', s.id, d.id, null, d.doc_no || ' to ' || t.name, d.note, null, jsonb_build_object('bundles', n));
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'doc_no', d.doc_no, 'message', d.doc_no || ' sent for approval. The bundles are held for it.');
  end if;
  d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a transfer'), array['transfer']);
  if p_command = 'transfer.dispatch' then
    perform private.trade_need(c, 'transfer', d.site_id);
    if d.status <> 'approved' then raise exception '% is not approved yet', d.doc_no using errcode = '23514'; end if;
    perform private.trade_sop(c, 'stock_transfer', d.id, p);
    for r in select * from public.trade_doc_lines where doc_id = d.id order by line_no loop
      update public.trade_reservations set status = 'consumed' where line_id = r.id and status in ('active', 'picked');
      select * into l from public.trade_lots where id = r.lot_id for update;
      if r.qty < l.qty then k := private.trade_split(c, l.id, r.qty, null, 'split', 'split', 'bundle_split', d.doc_no || ' part bundle', jsonb_build_object('doc_id', d.id, 'line_id', r.id)); else k := l; end if;
      perform private.trade_post(c, 'warehouse_transfer', k.id, 0, 0, d.doc_no || ' dispatched', jsonb_build_object('status', 'in_transit', 'transit_doc_id', d.id, 'location_id', null, 'doc_id', d.id, 'line_id', r.id));
      update public.trade_doc_lines set lot_id = k.id, kg = k.kg, status = 'in_transit', qty_dispatched = r.qty where id = r.id;
    end loop;
    update public.trade_docs set status = 'in_transit', data = data || jsonb_strip_nulls(jsonb_build_object('vehicle', private.trade_txt(p, 'vehicle', 'Vehicle', 4, 20), 'driver', private.trade_txt(p, 'driver', 'Driver', 2, 80, false), 'dispatched_by', c.actor_id, 'dispatched_at', clock_timestamp())) where id = d.id;
    perform private.trade_alert(c, 'transfer_dispatched', d.to_site_id, d.id, d.doc_no || ' is on its way', 'Check every bundle when it arrives.', 'transfer:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' dispatched');
  elsif p_command = 'transfer.receive' then
    perform private.trade_need(c, 'receive', d.to_site_id);
    if d.status <> 'in_transit' then raise exception '% is not in transit', d.doc_no using errcode = '23514'; end if;
    if (d.data ->> 'dispatched_by')::uuid = c.actor_id then raise exception 'A different person must receive what you dispatched' using errcode = '23514'; end if;
    for r in select * from public.trade_doc_lines where doc_id = d.id order by line_no loop
      select value into e from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) where value ->> 'line_id' = r.id::text;
      if not found then raise exception 'Check every bundle on the transfer' using errcode = '23514'; end if;
      v_q := private.trade_num(e, 'qty', 'Received quantity', 0, r.qty); v_cond := coalesce(e ->> 'condition', 'good');
      if v_cond not in ('good', 'damaged') then raise exception 'Mark each bundle good or damaged' using errcode = '22023'; end if;
      select * into k from public.trade_lots where id = r.lot_id for update;
      if v_q > 0 and v_q < k.qty then l := private.trade_split(c, k.id, k.qty - v_q, null, 'split', 'split', 'bundle_split', d.doc_no || ' missing on arrival', jsonb_build_object('doc_id', d.id, 'line_id', r.id)); end if;
      if v_q > 0 then
        perform private.trade_post(c, 'warehouse_transfer', k.id, 0, 0, d.doc_no || ' received', jsonb_build_object('status', case v_cond when 'good' then 'available' else 'damaged' end, 'site_id', d.to_site_id, 'transit_doc_id', null,
          'location_id', private.trade_area(d.to_site_id, case v_cond when 'good' then 'receiving' else 'damaged' end), 'doc_id', d.id, 'line_id', r.id));
      end if;
      if v_q < r.qty then v_open := true; end if;
      update public.trade_doc_lines set qty_received = v_q, condition = v_cond, status = case when v_q < r.qty then 'short' when v_cond = 'damaged' then 'damaged' else 'received' end, description = private.trade_txt(e, 'note', 'Note', 2, 300, v_q < r.qty or v_cond = 'damaged') where id = r.id;
    end loop;
    update public.trade_docs set status = case when v_open then 'exception' else 'received' end, posted_at = clock_timestamp(), posted_by = c.actor_id, closed_at = case when v_open then null else clock_timestamp() end where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'transfer:' || d.id);
    if v_open then perform private.trade_alert(c, 'stock_discrepancy', d.to_site_id, d.id, d.doc_no || ' arrived short', 'The missing stock stays in transit until it is found or written off.', 'transfer_short:' || d.id); end if;
    return jsonb_build_object('id', d.id, 'message', case when v_open then d.doc_no || ' received short; resolve the missing stock' else d.doc_no || ' received. Put the bundles away.' end);
  elsif p_command = 'transfer.resolve' then
    perform private.trade_need(c, 'adjust_approve', d.to_site_id); v_reason := private.trade_txt(p, 'reason', 'Finding', 5, 300);
    if d.status <> 'exception' then raise exception '% has nothing to resolve', d.doc_no using errcode = '23514'; end if;
    if d.posted_by = c.actor_id then raise exception 'A different person must resolve a shortage you recorded' using errcode = '23514'; end if;
    if p ->> 'outcome' not in ('found_at_destination', 'returned_to_source', 'written_off') or p ->> 'outcome' is null then raise exception 'Choose what happened to the missing stock' using errcode = '22023'; end if;
    for k in select * from public.trade_lots where transit_doc_id = d.id for update loop
      select * into pr from public.trade_products where id = k.product_id;
      if p ->> 'outcome' = 'written_off' then
        perform private.trade_post(c, 'stock_adjustment', k.id, -k.qty, -k.kg, v_reason, jsonb_build_object('doc_id', d.id));
        v_cost := private.trade_cost_out(c, k.product_id, private.trade_basis_qty(pr, k.qty, k.kg)); v_value := coalesce(v_value, 0) + (v_cost ->> 'value')::numeric;
      else
        perform private.trade_post(c, 'warehouse_transfer', k.id, 0, 0, v_reason, jsonb_build_object('status', 'available', 'transit_doc_id', null, 'doc_id', d.id, 'site_id', case when p ->> 'outcome' = 'returned_to_source' then d.site_id else d.to_site_id end,
          'location_id', private.trade_area(case when p ->> 'outcome' = 'returned_to_source' then d.site_id else d.to_site_id end, 'receiving')));
      end if;
    end loop;
    if v_value > 0 then perform private.trade_finpost(c, d.id, 'transit_loss', v_value, jsonb_build_array(jsonb_build_object('ledger', 'Transit loss', 'dr', v_value), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', v_value))); end if;
    update public.trade_docs set status = 'received', closed_at = clock_timestamp(), data = data || jsonb_build_object('resolution', p ->> 'outcome', 'resolution_note', v_reason, 'resolved_by', c.actor_id) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'transfer_short:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' closed');
  elsif p_command = 'transfer.cancel' then
    perform private.trade_need(c, 'transfer', d.site_id);
    if d.status not in ('approval', 'approved', 'draft') then raise exception '% has left already', d.doc_no using errcode = '23514'; end if;
    update public.trade_reservations x set status = 'released', release_reason = 'Transfer cancelled' from public.trade_doc_lines y where y.doc_id = d.id and x.line_id = y.id and x.status in ('active', 'picked');
    update public.trade_approvals set status = 'cancelled' where doc_id = d.id and status = 'pending';
    update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), data = data || jsonb_build_object('cancel_reason', private.trade_txt(p, 'reason', 'Reason', 5, 300)) where id = d.id;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' cancelled');
  end if;
  raise exception 'Unknown transfer command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ physical verification
create function private.trade_cmd_count(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; s public.trade_sites; v_scope text; v_ref uuid; v_blind boolean; l public.trade_lots; r public.trade_doc_lines; pr public.trade_products; n integer := 0; v_frozen jsonb := '[]'::jsonb; v_text text; v_q numeric; v_k numeric; v_loc uuid; v_var integer;
  v_cost jsonb; v_value numeric; v_loss numeric := 0; v_gain numeric := 0; v_basis numeric; v_new public.trade_lots;
begin
  if p_command = 'count.open' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'count', s.id);
    v_scope := private.trade_txt(p, 'scope', 'Scope', 3, 20); v_blind := coalesce((p ->> 'blind')::boolean, true);
    if v_scope not in ('location', 'product', 'random', 'full') then raise exception 'Choose what to count' using errcode = '22023'; end if;
    if v_scope = 'location' then v_ref := private.trade_location_ref(c, s.id, p); elsif v_scope = 'product' then v_ref := (private.trade_product_row(c, private.trade_uid(p, 'product_id', 'a product'), false)).id; end if;
    d := private.trade_doc_new(c, 'count', s.id, 'counting', jsonb_build_object('source_kind', coalesce(private.trade_txt(p, 'cycle', 'Cycle', 3, 20, false), 'cycle'), 'note', private.trade_txt(p, 'note', 'Note', 2, 500, false),
      'data', jsonb_build_object('scope', v_scope, 'ref_id', v_ref, 'blind', v_blind, 'counter', c.actor_id)));
    for l in select x.* from public.trade_lots x where x.unit_id = c.unit_id and x.site_id = s.id and x.qty > 0 and x.status <> 'in_transit'
        and (v_scope in ('random', 'full') or (v_scope = 'location' and x.location_id in (with recursive t(id) as (select v_ref union select y.id from public.trade_locations y join t on y.parent_id = t.id) select id from t)) or (v_scope = 'product' and x.product_id = v_ref))
      order by case when v_scope = 'random' then random() end, x.lot_code limit case when v_scope = 'random' then greatest(1, least(coalesce((p ->> 'sample')::integer, 10), 200)) else 5000 end loop
      n := n + 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, kg, location_id, status) values (c.company_id, d.id, n, l.product_id, l.id, l.length_mm, l.qty, l.kg, l.location_id, 'to_count');
      if v_scope in ('location', 'full') and l.location_id is not null and not (v_frozen ? l.location_id::text) then v_frozen := v_frozen || to_jsonb(l.location_id::text); end if;
    end loop;
    if v_scope = 'location' and not (v_frozen ? v_ref::text) then v_frozen := v_frozen || to_jsonb(v_ref::text); end if;
    if n = 0 and v_scope <> 'location' then raise exception 'There is no stock in this scope' using errcode = '23514'; end if;
    update public.trade_docs set data = data || jsonb_build_object('frozen', v_frozen, 'lines', n) where id = d.id;
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' opened with ' || n || ' bundles' || case when jsonb_array_length(v_frozen) > 0 then '. The locations are frozen until it closes.' else '.' end);
  end if;
  d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a count'), array['count']);
  if p_command = 'count.record' then
    perform private.trade_need(c, 'count', d.site_id);
    if d.status not in ('counting', 'recount') then raise exception '% is %', d.doc_no, d.status using errcode = '23514'; end if;
    if d.status = 'recount' and (d.data -> 'counters') ? c.actor_id::text then raise exception 'A different person must recount' using errcode = '23514'; end if;
    v_q := private.trade_num(p, 'qty', 'Counted quantity', 0, 1000000); v_k := private.trade_num(p, 'kg', 'Weight', 0, 100000, false);
    if p ->> 'line_id' is not null then select * into r from public.trade_doc_lines where doc_id = d.id and id = private.trade_uid(p, 'line_id', 'a line');
    else
      v_text := regexp_replace(private.trade_txt(p, 'scan', 'Bundle', 3, 300), '^.*/', '');
      select x.* into r from public.trade_doc_lines x join public.trade_lots y on y.id = x.lot_id where x.doc_id = d.id and (y.lot_code = upper(v_text) or y.id = (select ref_id from public.trade_qr_tokens where token = v_text and kind = 'lot'));
      if not found then
        select y.* into l from public.trade_lots y where y.unit_id = c.unit_id and (y.lot_code = upper(v_text) or y.id = (select ref_id from public.trade_qr_tokens where token = v_text and kind = 'lot'));
        if found and d.status = 'counting' then
          insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, kg, location_id, status, data) values (c.company_id, d.id, (select coalesce(max(line_no), 0) + 1 from public.trade_doc_lines where doc_id = d.id), l.product_id, l.id, l.length_mm, l.qty, l.kg, l.location_id, 'to_count', '{"found_elsewhere": true}') returning * into r;
        end if;
      end if;
    end if;
    if r.id is null then raise exception 'That bundle is not on this count. Record it as unidentified material.' using errcode = '23514'; end if;
    v_loc := case when p ? 'location' or p ? 'location_id' then private.trade_location_ref(c, d.site_id, p) else case when d.data ->> 'scope' = 'location' then coalesce(r.location_id, (d.data ->> 'ref_id')::uuid) else r.location_id end end;
    update public.trade_doc_lines set status = 'counted', data = data || case d.status when 'counting' then jsonb_strip_nulls(jsonb_build_object('counted_qty', v_q, 'counted_kg', v_k, 'counted_location', v_loc, 'counted_by', c.actor_id, 'counted_at', clock_timestamp(), 'note', private.trade_txt(p, 'note', 'Note', 2, 300, false)))
      else jsonb_strip_nulls(jsonb_build_object('recount_qty', v_q, 'recount_kg', v_k, 'recount_location', v_loc, 'recount_by', c.actor_id, 'recount_at', clock_timestamp())) end where id = r.id;
    if d.status = 'counting' and not coalesce((d.data -> 'counters') ? c.actor_id::text, false) then update public.trade_docs set data = data || jsonb_build_object('counters', coalesce(data -> 'counters', '[]'::jsonb) || to_jsonb(c.actor_id::text)) where id = d.id; end if;
    return jsonb_build_object('id', d.id, 'line_id', r.id, 'message', 'Count recorded');
  elsif p_command = 'count.unidentified' then
    perform private.trade_need(c, 'count', d.site_id);
    if d.status <> 'counting' then raise exception '% is %', d.doc_no, d.status using errcode = '23514'; end if;
    v_ref := private.trade_uid(p, 'product_id', 'a product', false); if v_ref is not null then pr := private.trade_product_row(c, v_ref); end if;
    insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, kg, location_id, description, status, data)
    values (c.company_id, d.id, (select coalesce(max(line_no), 0) + 1 from public.trade_doc_lines where doc_id = d.id), pr.id, private.trade_num(p, 'length_mm', 'Length', 1, 20000, false), 0, 0, case when p ? 'location' or p ? 'location_id' then private.trade_location_ref(c, d.site_id, p) end,
      private.trade_txt(p, 'note', 'Description', 3, 300), 'counted', jsonb_strip_nulls(jsonb_build_object('unidentified', true, 'counted_qty', private.trade_num(p, 'qty', 'Quantity', 0.001, 1000000), 'counted_kg', private.trade_num(p, 'kg', 'Weight', 0.001, 100000, false), 'counted_by', c.actor_id)));
    return jsonb_build_object('id', d.id, 'message', 'Unidentified material recorded for investigation');
  elsif p_command = 'count.submit' then
    perform private.trade_need(c, 'count', d.site_id);
    if d.status not in ('counting', 'recount') then raise exception '% is %', d.doc_no, d.status using errcode = '23514'; end if;
    if exists (select 1 from public.trade_doc_lines where doc_id = d.id and status = 'to_count') then raise exception 'Count every bundle first; record 0 for a bundle that is missing' using errcode = '23514'; end if;
    if d.status = 'recount' and exists (select 1 from public.trade_doc_lines where doc_id = d.id and status = 'variance' ) then raise exception 'Recount every bundle that differs' using errcode = '23514'; end if;
    perform private.trade_sop(c, 'stock_reconciliation', d.id, p);
    update public.trade_doc_lines x set status = case when coalesce((x.data ->> 'recount_qty')::numeric, (x.data ->> 'counted_qty')::numeric) <> x.qty or coalesce((x.data ->> 'recount_location'), (x.data ->> 'counted_location'))::uuid is distinct from x.location_id
        or abs(coalesce((x.data ->> 'recount_kg')::numeric, (x.data ->> 'counted_kg')::numeric, x.kg) - x.kg) > greatest(x.kg * 0.005, 0.5) or coalesce((x.data ->> 'unidentified')::boolean, false) then 'variance' else 'matched' end where x.doc_id = d.id;
    select count(*) into v_var from public.trade_doc_lines where doc_id = d.id and status = 'variance';
    update public.trade_lots set last_verified_at = clock_timestamp() where id in (select lot_id from public.trade_doc_lines where doc_id = d.id and status = 'matched');
    if v_var = 0 then
      update public.trade_docs set status = case when d.status = 'recount' then 'review' else 'posted' end where id = d.id;
      if d.status = 'recount' then update public.trade_docs set status = 'posted' where id = d.id; end if;
      update public.trade_docs set posted_at = clock_timestamp(), posted_by = c.actor_id, closed_at = clock_timestamp() where id = d.id;
      return jsonb_build_object('id', d.id, 'message', d.doc_no || ' matches the system. Closed.');
    end if;
    if d.status = 'counting' and (d.data ->> 'blind')::boolean and exists (select 1 from public.trade_doc_lines where doc_id = d.id and status = 'variance' and not coalesce((data ->> 'unidentified')::boolean, false)) then
      update public.trade_docs set status = 'recount' where id = d.id;
      return jsonb_build_object('id', d.id, 'message', v_var || ' bundles need an independent recount by another person');
    end if;
    update public.trade_docs set status = 'review' where id = d.id;
    perform private.trade_alert(c, 'stock_discrepancy', d.site_id, d.id, d.doc_no || ': ' || v_var || ' differences found', 'Investigate each difference and propose the correction.', 'count:' || d.id);
    return jsonb_build_object('id', d.id, 'message', v_var || ' differences to investigate');
  elsif p_command = 'count.propose' then
    perform private.trade_need(c, 'count', d.site_id);
    if d.status <> 'review' then raise exception '% is not under review', d.doc_no using errcode = '23514'; end if;
    if coalesce(p ->> 'action', '') not in ('adjust', 'no_change') then raise exception 'Choose the correction' using errcode = '22023'; end if;
    update public.trade_doc_lines set data = data || jsonb_build_object('investigation', private.trade_txt(p, 'investigation', 'Investigation', 5, 500), 'action', p ->> 'action', 'proposed_by', c.actor_id) where doc_id = d.id and id = private.trade_uid(p, 'line_id', 'a line') and status = 'variance' returning * into r;
    if not found then raise exception 'Choose a bundle with a difference' using errcode = '23514'; end if;
    return jsonb_build_object('id', d.id, 'message', 'Proposal recorded');
  elsif p_command = 'count.approve' then
    perform private.trade_need(c, 'count_approve', d.site_id);
    if d.status <> 'review' then raise exception '% is not under review', d.doc_no using errcode = '23514'; end if;
    if (d.created_by = c.actor_id and not d.data ? 'plan_id') or coalesce((d.data -> 'counters') ? c.actor_id::text, false) or exists (select 1 from public.trade_doc_lines where doc_id = d.id and (data ->> 'proposed_by' = c.actor_id::text or data ->> 'recount_by' = c.actor_id::text)) then
      raise exception 'A person who did not count or propose must approve the correction' using errcode = '23514'; end if;
    if exists (select 1 from public.trade_doc_lines where doc_id = d.id and status = 'variance' and data ->> 'action' is null) then raise exception 'Every difference needs an investigation and a proposal' using errcode = '23514'; end if;
    for r in select * from public.trade_doc_lines where doc_id = d.id and status = 'variance' and data ->> 'action' = 'adjust' order by line_no loop
      v_q := coalesce((r.data ->> 'recount_qty')::numeric, (r.data ->> 'counted_qty')::numeric); v_k := coalesce((r.data ->> 'recount_kg')::numeric, (r.data ->> 'counted_kg')::numeric); v_loc := coalesce(r.data ->> 'recount_location', r.data ->> 'counted_location')::uuid;
      if coalesce((r.data ->> 'unidentified')::boolean, false) then
        if r.product_id is null then raise exception 'Identify the product of the unidentified material before approving' using errcode = '23514'; end if;
        select * into pr from public.trade_products where id = r.product_id;
        v_new := private.trade_lot_new(c, r.product_id, d.site_id, 'count_found', v_q, v_k, jsonb_strip_nulls(jsonb_build_object('length_mm', r.length_mm, 'location_id', coalesce(r.location_id, private.trade_area(d.site_id, 'receiving')), 'movement', 'stock_adjustment', 'doc_id', d.id, 'line_id', r.id, 'reason', 'Found in ' || d.doc_no, 'counted', true)));
        perform private.trade_cost_in(c, r.product_id, private.trade_basis_qty(pr, v_new.qty, v_new.kg), null, d.id);
        update public.trade_doc_lines set lot_id = v_new.id where id = r.id; continue;
      end if;
      select * into l from public.trade_lots where id = r.lot_id for update; select * into pr from public.trade_products where id = l.product_id;
      if l.qty <> r.qty or l.kg <> r.kg then raise exception 'Bundle % moved during the count; recount it', l.lot_code using errcode = '23514'; end if;
      v_k := case when pr.kind <> 'profile' or v_q = 0 then 0 else coalesce(v_k, round(l.kg * v_q / l.qty, 3)) end;
      v_basis := private.trade_basis_qty(pr, v_q - l.qty, v_k - l.kg);
      perform private.trade_post(c, 'stock_adjustment', l.id, v_q - l.qty, v_k - l.kg, d.doc_no || ': ' || (r.data ->> 'investigation'), jsonb_build_object('doc_id', d.id, 'line_id', r.id, 'counted', true, 'location_id', coalesce(v_loc, l.location_id)));
      if v_basis < 0 then v_cost := private.trade_cost_out(c, pr.id, -v_basis); v_loss := v_loss + (v_cost ->> 'value')::numeric;
      elsif v_basis > 0 then v_value := round(v_basis * private.trade_unit_cost(c.unit_id, pr.id), 2); perform private.trade_cost_in(c, pr.id, v_basis, v_value, d.id); v_gain := v_gain + coalesce(v_value, 0); end if;
    end loop;
    if v_loss > 0 then perform private.trade_finpost(c, d.id, 'stock_loss', v_loss, jsonb_build_array(jsonb_build_object('ledger', 'Stock difference', 'dr', v_loss), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', v_loss))); end if;
    if v_gain > 0 then perform private.trade_finpost(c, d.id, 'stock_gain', v_gain, jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', v_gain), jsonb_build_object('ledger', 'Stock difference', 'cr', v_gain))); end if;
    update public.trade_docs set status = 'posted', approved_by = c.actor_id, approved_at = clock_timestamp(), posted_by = c.actor_id, posted_at = clock_timestamp(), closed_at = clock_timestamp(), data = data || jsonb_build_object('loss_value', v_loss, 'gain_value', v_gain) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'count:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' approved and posted');
  elsif p_command = 'count.cancel' then
    perform private.trade_need(c, 'count_approve', d.site_id);
    update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), note = private.trade_txt(p, 'reason', 'Reason', 5, 300) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'count:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' cancelled');
  end if;
  raise exception 'Unknown count command' using errcode = '22023';
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
  end loop;
end $$;
commit;
