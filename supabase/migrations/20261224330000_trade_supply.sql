-- Dealer inventory system (4 of 7): setup, Omalco supply, procurement, disputes, approvals, day close.
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ setup
create function private.trade_area_seed(c private.trade_ctx, p_site uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare x record; v_id uuid;
begin
  for x in select * from (values ('RECEIVING', 'receiving', 'Receiving'), ('GENERAL', 'storage', 'General storage'), ('STAGING', 'staging', 'Sales staging'), ('QUARANTINE', 'quarantine', 'Quarantine'), ('DAMAGED', 'damaged', 'Damaged'), ('SCRAP', 'scrap', 'Scrap'), ('REMNANT', 'remnant', 'Remnants')) v(code, purpose, name) loop
    insert into public.trade_locations(company_id, site_id, kind, purpose, code, name) values (c.company_id, p_site, 'area', x.purpose, x.code, x.name) on conflict (site_id, code) do nothing returning id into v_id;
    if v_id is not null then insert into public.trade_qr_tokens(token, company_id, unit_id, kind, ref_id) values (replace(gen_random_uuid()::text, '-', ''), c.company_id, c.unit_id, 'location', v_id); end if;
    v_id := null;
  end loop;
end $$;

create function private.trade_settings_check(p jsonb) returns void language plpgsql immutable set search_path = public, private as $$
declare k text; v jsonb; x record;
begin
  for k, v in select * from jsonb_each(p) loop
    if v = 'null'::jsonb then continue; end if;
    if k in ('kerf_mm') and not (jsonb_typeof(v) = 'number' and v::text::numeric between 0 and 20) then raise exception 'Saw kerf must be 0 to 20 mm' using errcode = '22023';
    elsif k = 'remnant_min_mm' then
      if jsonb_typeof(v) <> 'object' or exists (select 1 from jsonb_each(v) y where jsonb_typeof(y.value) <> 'number' or y.value::text::numeric not between 1 and 20000) then raise exception 'Enter remnant lengths in mm' using errcode = '22023'; end if;
    elsif k = 'discount_limits' then
      if jsonb_typeof(v) <> 'object' or exists (select 1 from jsonb_each(v) y where jsonb_typeof(y.value) <> 'number' or y.value::text::numeric not between 0 and 100) then raise exception 'Discount limits are 0 to 100 %%' using errcode = '22023'; end if;
    elsif k in ('weight_tolerance_pct', 'weight_tolerance_kg', 'charge_gst_percent') and not (jsonb_typeof(v) = 'number' and v::text::numeric between 0 and 100) then raise exception '% must be 0 to 100', replace(k, '_', ' ') using errcode = '22023';
    elsif k in ('reservation_hours', 'quote_valid_days', 'follow_up_days', 'price_approval_hours', 'slow_days', 'dead_days') and not (jsonb_typeof(v) = 'number' and v::text ~ '^[0-9]+$' and v::text::numeric between 1 and 8760) then raise exception '% must be a whole number above 0', replace(k, '_', ' ') using errcode = '22023';
    elsif k in ('single_piece_always', 'quote_needs_approval', 'ai_enabled') and jsonb_typeof(v) <> 'boolean' then raise exception '% is on or off', replace(k, '_', ' ') using errcode = '22023';
    elsif k = 'ai_mode' and v #>> '{}' not in ('simulation', 'supervised') then raise exception 'Choose simulation or supervised' using errcode = '22023';
    elsif k = 'charge_sac' and v #>> '{}' !~ '^[0-9]{4,8}$' then raise exception 'Enter the SAC for charges' using errcode = '22023';
    elsif k in ('omalco_customer_id', 'omalco_vendor_id') and v #>> '{}' !~* '^[0-9a-f-]{36}$' then raise exception 'Choose a saved record' using errcode = '22023';
    elsif k not in ('kerf_mm', 'remnant_min_mm', 'discount_limits', 'weight_tolerance_pct', 'weight_tolerance_kg', 'charge_gst_percent', 'reservation_hours', 'quote_valid_days', 'follow_up_days', 'price_approval_hours', 'slow_days', 'dead_days', 'single_piece_always', 'quote_needs_approval', 'ai_enabled', 'ai_mode', 'charge_sac', 'omalco_customer_id', 'omalco_vendor_id') then
      raise exception 'Unknown setting %', k using errcode = '22023'; end if;
  end loop;
end $$;

create function private.trade_cmd_setup(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare u public.trade_units; e public.trade_legal_entities; s public.trade_sites; pr public.trade_products; v_id uuid; v_text text; v_branch uuid; ap public.aluminium_profiles; n integer := 0; i integer; j integer; v_rack uuid; x jsonb; v_norm text; t public.trade_staff; v_code text; v_loc public.trade_locations;
begin
  if p_command = 'entity.save' then
    if not c.super then raise exception 'Only the dealer''s administrator records legal details' using errcode = '42501'; end if;
    select * into u from public.trade_units where id = c.unit_id for update;
    if u.legal_entity_id is not null and exists (select 1 from public.trade_docs where unit_id = u.id and doc_type in ('invoice', 'credit_note') and posted_at is not null)
      and (select gstin from public.trade_legal_entities where id = u.legal_entity_id) is distinct from upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15, false)) then raise exception 'Invoices were already issued under the recorded GSTIN; it cannot be replaced here' using errcode = '23514'; end if;
    if u.legal_entity_id is null then
      insert into public.trade_legal_entities(company_id, legal_name, gst_registered, gstin, state_code, address, phone, email, bank_details, terms, created_by)
      values (c.company_id, private.trade_txt(p, 'legal_name', 'Legal name', 2, 160), coalesce((p ->> 'gst_registered')::boolean, true), upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15, coalesce((p ->> 'gst_registered')::boolean, true))), private.trade_txt(p, 'state_code', 'State code', 2, 2), private.trade_txt(p, 'address', 'Address', 5, 500), private.trade_txt(p, 'phone', 'Phone', 6, 40, false), private.trade_txt(p, 'email', 'Email', 5, 160, false), private.trade_txt(p, 'bank_details', 'Bank details', 5, 600, false), private.trade_txt(p, 'terms', 'Terms', 5, 3000, false), c.actor_id) returning * into e;
      update public.trade_units set legal_entity_id = e.id where id = u.id;
    else
      update public.trade_legal_entities set legal_name = private.trade_txt(p, 'legal_name', 'Legal name', 2, 160), gst_registered = coalesce((p ->> 'gst_registered')::boolean, true), gstin = upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15, coalesce((p ->> 'gst_registered')::boolean, true))), state_code = private.trade_txt(p, 'state_code', 'State code', 2, 2),
        address = private.trade_txt(p, 'address', 'Address', 5, 500), phone = private.trade_txt(p, 'phone', 'Phone', 6, 40, false), email = private.trade_txt(p, 'email', 'Email', 5, 160, false), bank_details = private.trade_txt(p, 'bank_details', 'Bank details', 5, 600, false), terms = private.trade_txt(p, 'terms', 'Terms', 5, 3000, false), updated_at = clock_timestamp() where id = u.legal_entity_id returning * into e;
    end if;
    if e.gstin is not null and not private.ap_gstin_valid(e.gstin) then raise exception 'The GSTIN check digit is wrong' using errcode = '22023'; end if;
    return jsonb_build_object('id', e.id, 'message', 'Legal details saved');
  elsif p_command = 'unit.update' then
    if p ? 'entity_relation' then
      if c.app_role <> 'owner' then raise exception 'Only Omalco''s owner records the legal relation to Omalco' using errcode = '42501'; end if;
      if p ->> 'entity_relation' not in ('same_entity', 'separate_entity') then raise exception 'Choose one entity or separate entities' using errcode = '22023'; end if;
    elsif not c.super then raise exception 'Only the dealer''s administrator changes this' using errcode = '42501'; end if;
    if p ? 'valuation_method' and exists (select 1 from public.trade_cost_layers where unit_id = c.unit_id) then raise exception 'The valuation method cannot change after stock has been valued' using errcode = '23514'; end if;
    update public.trade_units set entity_relation = coalesce(p ->> 'entity_relation', entity_relation), valuation_method = coalesce(p ->> 'valuation_method', valuation_method), name = coalesce(private.trade_txt(p, 'name', 'Name', 2, 80, false), name), updated_at = clock_timestamp() where id = c.unit_id;
    return jsonb_build_object('id', c.unit_id, 'message', 'Saved');
  elsif p_command = 'settings.save' then
    perform private.trade_need(c, '*'); x := coalesce(p -> 'settings', '{}'::jsonb); perform private.trade_settings_check(x);
    if x ? 'omalco_customer_id' or x ? 'omalco_vendor_id' then if not c.hq then raise exception 'Omalco links the dealer to its own books' using errcode = '42501'; end if;
      if x ->> 'omalco_customer_id' is not null and not exists (select 1 from public.customers where company_id = c.company_id and id = (x ->> 'omalco_customer_id')::uuid and is_active and deleted_at is null) then raise exception 'Choose an active Omalco customer' using errcode = '42501'; end if;
      if exists (select 1 from public.trade_units where id <> c.unit_id and settings ->> 'omalco_customer_id' = lower(x ->> 'omalco_customer_id')) then raise exception 'Another dealer already stands behind that Omalco customer. Each dealer needs its own, because it decides whose dispatches a dealer sees.' using errcode = '23505'; end if;
      if x ->> 'omalco_vendor_id' is not null and not exists (select 1 from public.trade_vendors where unit_id = c.unit_id and id = (x ->> 'omalco_vendor_id')::uuid) then raise exception 'Choose a supplier of this dealer' using errcode = '42501'; end if; end if;
    update public.trade_units set settings = jsonb_strip_nulls(settings || x), updated_at = clock_timestamp() where id = c.unit_id;
    return jsonb_build_object('id', c.unit_id, 'message', 'Settings saved');
  elsif p_command = 'site.save' then
    if not c.super then raise exception 'Only the dealer''s administrator adds sites' using errcode = '42501'; end if;
    v_id := private.trade_uid(p, 'id', 'a site', false);
    if v_id is null then
      v_branch := private.trade_uid(p, 'branch_id', 'a branch', false); if v_branch is not null and not c.hq then raise exception 'Only Omalco can use one of its own branches' using errcode = '42501'; end if;
      if v_branch is null then insert into public.branches(company_id, branch_name, branch_type, address, city, state, is_active) values (c.company_id, left((select name from public.trade_units where id = c.unit_id) || ' · ' || private.trade_txt(p, 'name', 'Site name', 2, 80), 120), case when p ->> 'kind' = 'warehouse' then 'warehouse' else 'sales_office' end, private.trade_txt(p, 'address', 'Address', 5, 300, false), private.trade_txt(p, 'city', 'City', 2, 80, false), private.trade_txt(p, 'state', 'State', 2, 80, false), true) returning id into v_branch;
      elsif not exists (select 1 from public.branches where company_id = c.company_id and id = v_branch and is_active) then raise exception 'Choose an active branch' using errcode = '42501';
      elsif (select branch_type from public.branches where id = v_branch) in ('factory', 'head_office') or exists (select 1 from public.profile_stock_batches b where b.company_id = c.company_id and b.branch_id = v_branch and b.status in ('available', 'reserved', 'rejected')) then raise exception 'That branch holds Omalco stock; use a separate site for %', (select name from public.trade_units where id = c.unit_id) using errcode = '23514'; end if;
      insert into public.trade_sites(id, company_id, unit_id, code, name, kind, can_sell, can_return_to_factory) values (v_branch, c.company_id, c.unit_id, upper(private.trade_txt(p, 'code', 'Code', 2, 8)), private.trade_txt(p, 'name', 'Site name', 2, 80), private.trade_txt(p, 'kind', 'Kind', 3, 12), coalesce((p ->> 'can_sell')::boolean, false), coalesce((p ->> 'can_return_to_factory')::boolean, false)) returning * into s;
      perform private.trade_area_seed(c, s.id);
    else
      update public.trade_sites set name = private.trade_txt(p, 'name', 'Site name', 2, 80), can_sell = coalesce((p ->> 'can_sell')::boolean, can_sell), can_return_to_factory = coalesce((p ->> 'can_return_to_factory')::boolean, can_return_to_factory), is_active = coalesce((p ->> 'is_active')::boolean, is_active), updated_at = clock_timestamp() where id = v_id and unit_id = c.unit_id returning * into s;
      if s.id is null then raise exception 'Choose a site of this unit' using errcode = '42501'; end if;
      if not s.is_active and exists (select 1 from public.trade_lots where site_id = s.id and qty > 0) then raise exception '% still holds stock', s.name using errcode = '23514'; end if;
    end if;
    return jsonb_build_object('id', s.id, 'message', s.name || ' saved');
  elsif p_command = 'staff.assign' then
    perform private.trade_need(c, '*'); v_id := private.trade_uid(p, 'user_id', 'a person');
    if not exists (select 1 from public.app_users where company_id = c.company_id and id = v_id and is_active and (dealer_id = (select dealer_id from public.trade_units where id = c.unit_id) or (dealer_id is null and c.hq))) then raise exception 'Choose an active person of this dealer' using errcode = '42501'; end if;
    if p ->> 'role' = 'unit_admin' and not c.super then raise exception 'Only the dealer''s administrator appoints another one' using errcode = '42501'; end if;
    if p ->> 'site_id' is not null then s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); end if;
    insert into public.trade_staff(company_id, unit_id, user_id, site_id, role, assigned_by) values (c.company_id, c.unit_id, v_id, s.id, private.trade_txt(p, 'role', 'Role', 3, 40), c.actor_id) returning * into t;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_role.assigned', 'app_users', v_id, jsonb_build_object('role', t.role, 'site_id', t.site_id));
    return jsonb_build_object('id', t.id, 'message', 'Role assigned');
  elsif p_command = 'staff.remove' then
    perform private.trade_need(c, '*'); update public.trade_staff set is_active = false, removed_by = c.actor_id, removed_at = clock_timestamp() where id = private.trade_uid(p, 'id', 'an assignment') and unit_id = c.unit_id and is_active and (role <> 'unit_admin' or c.super) returning * into t;
    if t.id is null then raise exception 'That role is already removed or not yours to remove' using errcode = '23514'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_role.removed', 'app_users', t.user_id, jsonb_build_object('role', t.role, 'site_id', t.site_id));
    return jsonb_build_object('id', t.id, 'message', 'Role removed');
  elsif p_command = 'product.save' then
    perform private.trade_need(c, 'master'); v_id := private.trade_uid(p, 'id', 'a product', false); v_text := coalesce(private.trade_txt(p, 'kind', 'Kind', 3, 12, false), 'profile');
    if v_text = 'profile' and v_id is null then
      select * into ap from public.aluminium_profiles where company_id = c.company_id and id = private.trade_uid(p, 'profile_id', 'a section') and is_active and deleted_at is null;
      if not found then raise exception 'Choose an active section from the profile master' using errcode = '42501'; end if;
    end if;
    if p ->> 'preferred_vendor_id' is not null and not exists (select 1 from public.trade_vendors where unit_id = c.unit_id and id = (p ->> 'preferred_vendor_id')::uuid) then raise exception 'Choose a saved supplier' using errcode = '42501'; end if;
    if v_id is null then
      insert into public.trade_products(company_id, unit_id, kind, profile_id, sku, name, uom, created_by, hsn_code, category, series, alloy, temper, finish, colour, manufacturer)
      values (c.company_id, c.unit_id, v_text, ap.id, coalesce(private.trade_txt(p, 'sku', 'SKU', 1, 60, false), ap.profile_code), coalesce(private.trade_txt(p, 'name', 'Name', 2, 160, false), ap.profile_name), case when v_text = 'profile' then 'kg' else private.trade_txt(p, 'uom', 'Unit', 2, 10) end, c.actor_id, ap.hsn_code, ap.application_category, ap.product_family, ap.alloy, ap.temper,
        private.trade_txt(p, 'finish', 'Finish', 2, 60, false), private.trade_txt(p, 'colour', 'Colour', 2, 60, false), private.trade_txt(p, 'manufacturer', 'Maker', 2, 80, false)) returning id into v_id;
    end if;
    update public.trade_products q set sku = coalesce(private.trade_txt(p, 'sku', 'SKU', 1, 60, false), sku), name = coalesce(private.trade_txt(p, 'name', 'Name', 2, 160, false), name),
      category = case when p ? 'category' then private.trade_txt(p, 'category', 'Category', 2, 80, false) else category end, series = case when p ? 'series' then private.trade_txt(p, 'series', 'Series', 1, 80, false) else series end, description = case when p ? 'description' then private.trade_txt(p, 'description', 'Description', 2, 600, false) else description end,
      finish = case when p ? 'finish' then private.trade_txt(p, 'finish', 'Finish', 2, 60, false) else finish end, colour = case when p ? 'colour' then private.trade_txt(p, 'colour', 'Colour', 2, 60, false) else colour end, alloy = case when p ? 'alloy' then private.trade_txt(p, 'alloy', 'Alloy', 2, 30, false) else alloy end, temper = case when p ? 'temper' then private.trade_txt(p, 'temper', 'Temper', 1, 20, false) else temper end,
      manufacturer = case when p ? 'manufacturer' then private.trade_txt(p, 'manufacturer', 'Maker', 2, 80, false) else manufacturer end, coating_spec = case when p ? 'coating_spec' then private.trade_txt(p, 'coating_spec', 'Coating', 2, 200, false) else coating_spec end, pack_size = case when p ? 'pack_size' then private.trade_num(p, 'pack_size', 'Pack size', 0.001, 100000, false) else pack_size end,
      pieces_per_bundle = case when p ? 'pieces_per_bundle' then private.trade_num(p, 'pieces_per_bundle', 'Pieces per bundle', 1, 100000, false)::integer else pieces_per_bundle end, kg_per_m = case when p ? 'kg_per_m' then private.trade_num(p, 'kg_per_m', 'kg/m', 0.000001, 1000, false) else kg_per_m end,
      standard_lengths_mm = case when p ? 'standard_lengths_mm' then (select coalesce(array_agg(distinct y::integer order by y::integer), '{}') from jsonb_array_elements_text(p -> 'standard_lengths_mm') y where y::integer between 1 and 20000) else standard_lengths_mm end, hsn_code = case when p ? 'hsn_code' then private.trade_txt(p, 'hsn_code', 'HSN', 4, 8, false) else hsn_code end,
      gst_percent = case when p ? 'gst_percent' then private.trade_num(p, 'gst_percent', 'GST rate', 0, 100, false) else gst_percent end, weight_tolerance_pct = case when p ? 'weight_tolerance_pct' then private.trade_num(p, 'weight_tolerance_pct', 'Tolerance', 0, 50, false) else weight_tolerance_pct end,
      min_stock = case when p ? 'min_stock' then private.trade_num(p, 'min_stock', 'Minimum stock', 0, 100000000, false) else min_stock end, safety_stock = case when p ? 'safety_stock' then private.trade_num(p, 'safety_stock', 'Safety stock', 0, 100000000, false) else safety_stock end, reorder_level = case when p ? 'reorder_level' then private.trade_num(p, 'reorder_level', 'Reorder level', 0, 100000000, false) else reorder_level end,
      max_stock = case when p ? 'max_stock' then private.trade_num(p, 'max_stock', 'Maximum stock', 0, 100000000, false) else max_stock end, lead_time_days = case when p ? 'lead_time_days' then private.trade_num(p, 'lead_time_days', 'Lead time', 0, 365, false)::integer else lead_time_days end, source = coalesce(p ->> 'source', source),
      preferred_vendor_id = case when p ? 'preferred_vendor_id' then (nullif(p ->> 'preferred_vendor_id', ''))::uuid else preferred_vendor_id end, purchase_rate = case when p ? 'purchase_rate' and private.trade_can(c, 'cost') then private.trade_num(p, 'purchase_rate', 'Purchase rate', 0, 10000000, false) else purchase_rate end,
      die_reference = case when p ? 'die_reference' then private.trade_txt(p, 'die_reference', 'Die', 1, 80, false) else die_reference end, is_active = coalesce((p ->> 'is_active')::boolean, is_active), updated_by = c.actor_id, updated_at = clock_timestamp()
    where q.id = v_id and q.unit_id = c.unit_id returning * into pr;
    if pr.id is null then raise exception 'Choose a product of this unit' using errcode = '42501'; end if;
    if not pr.is_active and exists (select 1 from public.trade_lots where product_id = pr.id and qty > 0) then raise exception '% still has stock', pr.sku using errcode = '23514'; end if;
    if pr.max_stock < coalesce(pr.reorder_level, pr.min_stock, 0) then raise exception 'Maximum stock is below the reorder level' using errcode = '23514'; end if;
    return jsonb_build_object('id', pr.id, 'message', pr.sku || ' saved');
  elsif p_command = 'product.from_sections' then
    perform private.trade_need(c, 'master');
    insert into public.trade_products(company_id, unit_id, kind, profile_id, sku, name, uom, category, series, alloy, temper, hsn_code, standard_lengths_mm, pieces_per_bundle, source, created_by)
    select c.company_id, c.unit_id, 'profile', q.id, q.profile_code, q.profile_name, 'kg', q.application_category, q.product_family, q.alloy, q.temper, case when q.hsn_code ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' then q.hsn_code end, case when q.standard_length_m > 0 and q.standard_length_m <= 20 then array[(q.standard_length_m * 1000)::integer] else '{}'::integer[] end, nullif(q.pieces_per_bundle, 0), 'omalco', c.actor_id
    from public.aluminium_profiles q where q.company_id = c.company_id and q.is_active and q.deleted_at is null and (p -> 'profile_ids' is null or p -> 'profile_ids' ? q.id::text) and not exists (select 1 from public.trade_products z where z.unit_id = c.unit_id and (z.profile_id = q.id or z.sku = q.profile_code));
    get diagnostics n = row_count;
    return jsonb_build_object('added', n, 'message', n || ' sections added to the catalogue');
  elsif p_command = 'product.alias' then
    perform private.trade_need(c, 'master'); pr := private.trade_product_row(c, private.trade_uid(p, 'product_id', 'a product')); v_text := private.trade_txt(p, 'alias', 'Alias', 1, 60); v_norm := private.trade_norm(v_text);
    if v_norm = '' then raise exception 'Enter letters or numbers' using errcode = '22023'; end if;
    if exists (select 1 from public.trade_products z where z.unit_id = c.unit_id and z.id <> pr.id and z.profile_id is distinct from pr.profile_id and private.trade_norm(z.sku) = v_norm) then raise exception '% is the number of another section', v_text using errcode = '23514'; end if;
    insert into public.trade_product_aliases(company_id, unit_id, product_id, alias, alias_norm, created_by) values (c.company_id, c.unit_id, pr.id, v_text, v_norm, c.actor_id);
    return jsonb_build_object('id', pr.id, 'message', 'Alias saved');
  elsif p_command = 'location.save' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'move', s.id); perform private.trade_need(c, 'receipt_approve', s.id); v_id := private.trade_uid(p, 'id', 'a location', false);
    if v_id is null then
      insert into public.trade_locations(company_id, site_id, parent_id, kind, purpose, code, name, stores_stock) values (c.company_id, s.id, private.trade_uid(p, 'parent_id', 'the parent', false), private.trade_txt(p, 'kind', 'Kind', 3, 10), coalesce(private.trade_txt(p, 'purpose', 'Purpose', 3, 12, false), 'storage'), upper(private.trade_txt(p, 'code', 'Code', 1, 30)), private.trade_txt(p, 'name', 'Name', 1, 80, false), coalesce((p ->> 'stores_stock')::boolean, p ->> 'kind' in ('bin', 'area', 'shelf'))) returning id into v_id;
      insert into public.trade_qr_tokens(token, company_id, unit_id, kind, ref_id) values (replace(gen_random_uuid()::text, '-', ''), c.company_id, c.unit_id, 'location', v_id);
    end if;
    update public.trade_locations set name = coalesce(private.trade_txt(p, 'name', 'Name', 1, 80, false), name), capacity_bundles = case when p ? 'capacity_bundles' then private.trade_num(p, 'capacity_bundles', 'Capacity', 1, 100000, false)::integer else capacity_bundles end, capacity_kg = case when p ? 'capacity_kg' then private.trade_num(p, 'capacity_kg', 'Capacity in kg', 1, 1000000, false) else capacity_kg end,
      only_product_id = case when p ? 'only_product_id' then (nullif(p ->> 'only_product_id', ''))::uuid else only_product_id end, max_length_mm = case when p ? 'max_length_mm' then private.trade_num(p, 'max_length_mm', 'Longest length', 1, 20000, false)::integer else max_length_mm end, only_finish = case when p ? 'only_finish' then private.trade_txt(p, 'only_finish', 'Finish', 2, 60, false) else only_finish end,
      status = coalesce(p ->> 'status', status), updated_at = clock_timestamp() where id = v_id and site_id = s.id returning * into v_loc;
    if v_loc.id is null then raise exception 'Choose a location of this site' using errcode = '42501'; end if;
    if exists (select 1 from public.trade_lots l join public.trade_products q on q.id = l.product_id where l.location_id = v_loc.id and l.qty > 0 and ((v_loc.only_product_id is not null and l.product_id <> v_loc.only_product_id) or l.length_mm > v_loc.max_length_mm or (v_loc.only_finish is not null and lower(coalesce(q.finish, '')) <> lower(v_loc.only_finish)) or v_loc.status = 'disabled')) then
      raise exception 'Stock already in % breaks this rule; move it first', v_loc.code using errcode = '23514'; end if;
    return jsonb_build_object('id', v_loc.id, 'message', v_loc.code || ' saved');
  elsif p_command = 'rack.create' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'receipt_approve', s.id); v_code := upper(private.trade_txt(p, 'code', 'Rack code', 1, 10));
    insert into public.trade_locations(company_id, site_id, parent_id, kind, code, name, stores_stock) values (c.company_id, s.id, private.trade_uid(p, 'zone_id', 'a zone', false), 'rack', v_code, private.trade_txt(p, 'name', 'Name', 1, 80, false), false) returning id into v_rack;
    insert into public.trade_qr_tokens(token, company_id, unit_id, kind, ref_id) values (replace(gen_random_uuid()::text, '-', ''), c.company_id, c.unit_id, 'location', v_rack);
    for i in 1..private.trade_num(p, 'shelves', 'Shelves', 1, 30)::integer loop
      insert into public.trade_locations(company_id, site_id, parent_id, kind, code, stores_stock) values (c.company_id, s.id, v_rack, 'shelf', v_code || '-L' || i, false) returning id into v_id; v_branch := v_id;
      for j in 1..private.trade_num(p, 'bins', 'Bins per shelf', 1, 50)::integer loop
        insert into public.trade_locations(company_id, site_id, parent_id, kind, code, capacity_bundles, max_length_mm) values (c.company_id, s.id, v_branch, 'bin', v_code || '-L' || i || '-S' || lpad(j::text, 2, '0'), private.trade_num(p, 'capacity_bundles', 'Bundles per bin', 1, 1000, false)::integer, private.trade_num(p, 'max_length_mm', 'Longest length', 1, 20000, false)::integer) returning id into v_id;
        insert into public.trade_qr_tokens(token, company_id, unit_id, kind, ref_id) values (replace(gen_random_uuid()::text, '-', ''), c.company_id, c.unit_id, 'location', v_id); n := n + 1;
      end loop;
    end loop;
    return jsonb_build_object('id', v_rack, 'message', 'Rack ' || v_code || ' created with ' || n || ' bins');
  end if;
  raise exception 'Unknown setup command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ dealers: Omalco's owner and admins only
-- What keeps a dealer from being deleted. Null means nothing was ever recorded for it.
create function private.trade_dealer_used(p_dealer uuid, p_unit uuid) returns text language plpgsql stable security definer set search_path = public, private as $$
declare r record; v_hit boolean;
begin
  if exists (select 1 from public.trade_docs where unit_id = p_unit) then return 'It has documents'; end if;
  if exists (select 1 from public.trade_lots where unit_id = p_unit) or exists (select 1 from public.trade_movements where unit_id = p_unit) then return 'It has stock records'; end if;
  if exists (select 1 from public.trade_payments where unit_id = p_unit) then return 'It has payments'; end if;
  if exists (select 1 from public.trade_import_batches where unit_id = p_unit) or exists (select 1 from public.trade_legacy_records where unit_id = p_unit) then return 'It has imported data'; end if;
  if exists (select 1 from public.app_users where dealer_id = p_dealer) then return 'It has logins'; end if;
  -- Any other ExtrusionOS record of this dealer: orders, quotations, stock, projects.
  for r in select k.conrelid::regclass t, a.attname col from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[array_position(k.confkey, (select attnum from pg_attribute where attrelid = 'public.dealers'::regclass and attname = 'id'))]
    where k.contype = 'f' and k.confrelid = 'public.dealers'::regclass and k.conrelid not in ('public.trade_units'::regclass, 'public.app_users'::regclass) loop
    execute format('select exists (select 1 from %s where %I = $1)', r.t, r.col) into v_hit using p_dealer; if v_hit then return 'It has earlier dealer orders or records'; end if; end loop;
  return null;
end $$;

create function private.trade_cmd_dealer(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare d public.dealers; u public.trade_units; v_id uuid; v_gst text; v_state text; v_rel text; v_reason text; v_ids uuid[]; v_vendor uuid; v_customer uuid; v_n integer; v_text text; v_kg numeric; t text; v_entity uuid; v_sites uuid[];
begin
  if not c.hq then raise exception 'Only Omalco''s owner or an admin manages dealers' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('trade_dealers:' || c.company_id, 0));
  if p_command = 'dealer.create' then
    perform public.seed_default_roles_for_company(c.company_id);   -- the dealer login roles must exist before the first dealer login
    v_id := private.trade_uid(p, 'dealer_id', 'a dealer', false); v_gst := upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15, false)); if v_gst is not null and not private.ap_gstin_valid(v_gst) then raise exception 'The GSTIN is not valid' using errcode = '22023'; end if;
    v_text := upper(private.trade_txt(p, 'code', 'Short code', 2, 6)); if v_text !~ '^[A-Z]{2,6}$' then raise exception 'The short code is 2 to 6 letters' using errcode = '22023'; end if; if exists (select 1 from public.trade_units where company_id = c.company_id and code = v_text) then raise exception 'Another dealer already uses the code %', v_text using errcode = '23505'; end if;
    v_rel := coalesce(p ->> 'entity_relation', 'separate_entity'); if v_rel not in ('same_entity', 'separate_entity') then raise exception 'Say whether the dealer is a separate business' using errcode = '22023'; end if; if v_rel = 'same_entity' and c.app_role <> 'owner' then raise exception 'Only the owner records a dealer as part of Omalco' using errcode = '42501'; end if;
    if v_id is null then
      if exists (select 1 from public.dealers where company_id = c.company_id and (lower(btrim(dealer_name)) = lower(private.trade_txt(p, 'name', 'Dealer name', 2, 80)) or upper(dealer_code) = v_text)) then raise exception 'A dealer with this name or code is already saved. Open its system from the list instead.' using errcode = '23505'; end if;
      insert into public.dealers(company_id, dealer_name, dealer_code, contact_person, phone, email, gst_number, billing_address, city, state, pincode, created_by) values (c.company_id, private.trade_txt(p, 'name', 'Dealer name', 2, 80), v_text, private.trade_txt(p, 'contact_person', 'Contact', 2, 120, false), private.trade_txt(p, 'phone', 'Phone', 6, 20, false), private.trade_txt(p, 'email', 'Email', 5, 160, false), v_gst, private.trade_txt(p, 'address', 'Address', 5, 500, false), private.trade_txt(p, 'city', 'City', 2, 80, false), private.trade_txt(p, 'state', 'State', 2, 80, false), private.trade_txt(p, 'pincode', 'PIN code', 6, 6, false), c.actor_id) returning * into d;
    else
      select * into d from public.dealers where company_id = c.company_id and id = v_id and is_active for update; if not found then raise exception 'Choose an active dealer' using errcode = '42501'; end if; if exists (select 1 from public.trade_units where dealer_id = d.id) then raise exception '% already has its own system', d.dealer_name using errcode = '23505'; end if;
      v_gst := coalesce(v_gst, case when private.ap_gstin_valid(upper(d.gst_number)) then upper(d.gst_number) end);
    end if;
    insert into public.trade_units(company_id, code, name, dealer_id, entity_relation, created_by) values (c.company_id, v_text, left(btrim(d.dealer_name), 80), d.id, v_rel, c.actor_id) returning * into u; c.unit_id := u.id; perform private.trade_seed_unit(c);
    insert into public.trade_vendors(company_id, unit_id, vendor_name, vendor_type, is_omalco, created_by) values (c.company_id, u.id, 'Omalco Extrusion', 'manufacturer', true, c.actor_id) returning id into v_vendor;
    -- Omalco's own customer record for this dealer: the one with the same GSTIN, or a new one.
    if v_gst is not null then select count(*), (array_agg(id))[1] into v_n, v_customer from public.customers where company_id = c.company_id and is_active and deleted_at is null and upper(btrim(gst_number)) = v_gst and not exists (select 1 from public.trade_units t where t.settings ->> 'omalco_customer_id' = customers.id::text); if v_n > 1 then v_customer := null; end if; end if;
    if v_customer is null and coalesce(v_n, 0) = 0 then begin insert into public.customers(company_id, customer_name, company_name, customer_type, phone, email, gst_number, billing_address, city, state, created_by, gst_registration) values (c.company_id, d.dealer_name, d.dealer_name, 'dealer', d.phone, d.email, v_gst, d.billing_address, d.city, d.state, c.actor_id, case when v_gst is null then 'unregistered' else 'registered' end) returning id into v_customer; exception when others then v_customer := null; end; end if;
    update public.trade_units set settings = settings || jsonb_strip_nulls(jsonb_build_object('omalco_vendor_id', v_vendor, 'omalco_customer_id', v_customer)) where id = u.id;
    v_state := coalesce(left(v_gst, 2), private.trade_txt(p, 'state_code', 'State code', 2, 2, false));
    if v_state is not null and length(btrim(coalesce(d.billing_address, ''))) >= 5 then insert into public.trade_legal_entities(company_id, legal_name, gst_registered, gstin, state_code, address, phone, email, created_by) values (c.company_id, d.dealer_name, v_gst is not null, v_gst, v_state, d.billing_address, d.phone, d.email, c.actor_id) returning id into v_entity; update public.trade_units set legal_entity_id = v_entity where id = u.id; end if;
    if p ->> 'site_name' is not null then perform private.trade_cmd_setup(c, 'site.save', jsonb_build_object('name', p ->> 'site_name', 'code', 'S1', 'kind', 'store', 'can_sell', true, 'address', d.billing_address, 'city', d.city, 'state', d.state)); end if;
    return jsonb_build_object('id', u.id, 'dealer_id', d.id, 'message', u.name || ' added with its own inventory system');
  end if;

  select * into u from public.trade_units where company_id = c.company_id and id = private.trade_uid(p, 'unit_id', 'a dealer') for update; if not found then raise exception 'Choose a dealer' using errcode = '42501'; end if; select * into d from public.dealers where id = u.dealer_id for update;
  if p_command = 'dealer.update' then
    update public.dealers set dealer_name = private.trade_txt(p, 'name', 'Dealer name', 2, 80), contact_person = private.trade_txt(p, 'contact_person', 'Contact', 2, 120, false), phone = private.trade_txt(p, 'phone', 'Phone', 6, 20, false), email = private.trade_txt(p, 'email', 'Email', 5, 160, false), city = private.trade_txt(p, 'city', 'City', 2, 80, false), state = private.trade_txt(p, 'state', 'State', 2, 80, false) where id = d.id returning * into d;
    update public.trade_units set name = d.dealer_name, updated_at = clock_timestamp() where id = u.id; return jsonb_build_object('id', u.id, 'message', d.dealer_name || ' saved');
  elsif p_command = 'dealer.close' then
    if not u.is_active then raise exception '% is already closed', u.name using errcode = '23514'; end if; v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    select coalesce(sum(kg), 0), count(*) into v_kg, v_n from public.trade_lots where unit_id = u.id and qty > 0;
    if v_n > 0 and not coalesce((p ->> 'confirm_stock')::boolean, false) then raise exception '% still holds % bundles. Confirm that you want to close it with this stock.', u.name, v_n using errcode = '23514', hint = 'stock'; end if;
    select coalesce(array_agg(id), '{}') into v_ids from public.app_users where dealer_id = d.id and is_active;
    update public.app_users set is_active = false, status = 'deactivated', deactivated_at = clock_timestamp(), deactivated_by = c.actor_id where id = any(v_ids);
    update public.trade_units set is_active = false, closed_at = clock_timestamp(), closed_by = c.actor_id, close_reason = v_reason, closed_logins = v_ids, updated_at = clock_timestamp() where id = u.id; update public.dealers set is_active = false where id = d.id; update public.branches b set is_active = false from public.trade_sites s where s.unit_id = u.id and b.id = s.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_dealer.closed', 'dealers', d.id, jsonb_build_object('reason', v_reason, 'bundles', v_n, 'logins_stopped', cardinality(v_ids)));
    return jsonb_build_object('id', u.id, 'message', u.name || ' is closed. Its records are kept' || case when cardinality(v_ids) > 0 then ' and ' || cardinality(v_ids) || ' logins are stopped' else '' end || '.');
  elsif p_command = 'dealer.reopen' then
    if u.is_active then raise exception '% is open', u.name using errcode = '23514'; end if;
    update public.dealers set is_active = true where id = d.id; update public.app_users set is_active = true, status = 'active', deactivated_at = null, deactivated_by = null where id = any(u.closed_logins) and dealer_id = d.id; update public.branches b set is_active = true from public.trade_sites s where s.unit_id = u.id and s.is_active and b.id = s.id;
    update public.trade_units set is_active = true, closed_at = null, closed_by = null, close_reason = null, closed_logins = '{}', updated_at = clock_timestamp() where id = u.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_dealer.reopened', 'dealers', d.id, '{}'); return jsonb_build_object('id', u.id, 'message', u.name || ' is open again');
  elsif p_command = 'dealer.delete' then
    v_reason := private.trade_dealer_used(d.id, u.id); if v_reason is not null then raise exception '% cannot be deleted. %. Close it instead: it disappears from daily work and its records are kept.', u.name, v_reason using errcode = '23514', hint = 'used'; end if;
    if lower(btrim(coalesce(p ->> 'confirm_name', ''))) <> lower(btrim(u.name)) then raise exception 'Type the dealer''s name to delete it' using errcode = '22023'; end if;
    select coalesce(array_agg(id), '{}') into v_sites from public.trade_sites where unit_id = u.id; delete from public.trade_qr_tokens where unit_id = u.id; delete from public.trade_locations where site_id = any(v_sites);
    foreach t in array array['trade_supply_orders', 'trade_site_levels', 'trade_count_plans', 'trade_price_rules', 'trade_customer_terms', 'trade_product_aliases', 'trade_alerts', 'trade_alert_rules', 'trade_sop_rules', 'trade_staff', 'trade_products', 'trade_customers', 'trade_vendors', 'trade_sites', 'trade_counters'] loop execute format('delete from public.%I where unit_id = $1', t) using u.id; end loop;
    delete from public.trade_units where id = u.id; if u.legal_entity_id is not null then delete from public.trade_legal_entities where id = u.legal_entity_id; end if;
    foreach v_id in array v_sites loop begin delete from public.branches where id = v_id; exception when others then update public.branches set is_active = false where id = v_id; end; end loop;
    delete from public.dealers where id = d.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_dealer.deleted', 'dealers', d.id, jsonb_build_object('name', d.dealer_name, 'code', u.code)); return jsonb_build_object('deleted', true, 'message', d.dealer_name || ' was deleted. Nothing had been recorded for it.');
  end if;
  raise exception 'Unknown dealer command' using errcode = '22023';
end $$;

-- A dealer's administrator creates logins for the dealer's own staff. Role and dealer are fixed here, never taken from the request.
create function public.trade_staff_login(p_payload jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare a record; v_role uuid; v_name text := btrim(coalesce(p_payload ->> 'full_name', '')); v_user text := lower(btrim(coalesce(p_payload ->> 'username', ''))); v_email text := lower(btrim(coalesce(p_payload ->> 'email', ''))); v_id uuid;
begin
  select * into a from private.trade_who(); if a.role <> 'dealer_admin' then raise exception 'Only the dealer''s administrator creates its logins' using errcode = '42501'; end if;
  if length(v_name) not between 2 and 180 or v_user !~ '^[a-z0-9][a-z0-9._-]{2,31}$' or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(v_email) > 254 or coalesce(p_payload ->> 'token_hash', '') !~ '^[a-f0-9]{64}$' or length(p_payload ->> 'phone') > 180 then raise exception 'Review the login details' using errcode = '23514'; end if;
  perform pg_advisory_xact_lock(hashtextextended(a.company_id::text || ':fs-access-review', 0));
  select id into v_role from public.roles where company_id = a.company_id and role_key = 'dealer_staff' and is_system and is_active; if v_role is null then raise exception 'The dealer staff role is not available. Ask Omalco.' using errcode = '23514'; end if;
  if (select count(*) from public.app_users where dealer_id = a.dealer_id and is_active) >= 100 then raise exception 'This dealer already has 100 logins' using errcode = '23514'; end if;
  if exists (select 1 from public.app_users where username = v_user) or exists (select 1 from public.invitations where username = v_user and status = 'pending') then raise exception 'That username is already taken' using errcode = '23505'; end if;
  if exists (select 1 from public.app_users where lower(btrim(email)) = v_email) or exists (select 1 from auth.users where lower(btrim(email)) = v_email) or exists (select 1 from public.invitations where lower(btrim(email)) = v_email and status = 'pending') then raise exception 'That email already has a login or pending invitation' using errcode = '23505'; end if;
  insert into public.invitations(company_id, role_id, dealer_id, email, username, full_name, phone, token_hash, invited_by, expires_at) values (a.company_id, v_role, a.dealer_id, v_email, v_user, v_name, nullif(btrim(p_payload ->> 'phone'), ''), p_payload ->> 'token_hash', a.actor_id, now() + interval '10 minutes') returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;
revoke all on function public.trade_staff_login(jsonb) from public, anon, authenticated, service_role; grant execute on function public.trade_staff_login(jsonb) to authenticated;

-- ------------------------------------------------------------------ Omalco -> dealer
create function private.trade_product_for(c private.trade_ctx, p_profile uuid, p_finish text) returns uuid language plpgsql stable security definer set search_path = public, private as $$
declare v_id uuid; v_f text := replace(replace(lower(coalesce(p_finish, '')), '_', ' '), ' finish', ''); n integer;
begin
  select id into v_id from public.trade_products where unit_id = c.unit_id and profile_id = p_profile and is_active and replace(replace(lower(coalesce(finish, '')), '_', ' '), ' finish', '') = v_f order by created_at limit 1;
  if found then return v_id; end if;
  -- An unnamed finish on the only variant is accepted for mill material; anything else must be set up explicitly.
  select count(*), (array_agg(id))[1] into n, v_id from public.trade_products where unit_id = c.unit_id and profile_id = p_profile and is_active;
  if n = 1 and (select finish from public.trade_products where id = v_id) is null and v_f in ('mill', '') then return v_id; end if;
  raise exception 'Add section % in % finish to the dealer''s catalogue first', (select profile_code from public.aluminium_profiles where id = p_profile), coalesce(p_finish, 'mill') using errcode = '23514';
end $$;

create function private.trade_omalco_receipt(c private.trade_ctx, s public.trade_sites, p_kind text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare u public.trade_units; t public.stock_transfers; dp public.dispatches; o public.orders; d public.trade_docs; x record; v_product uuid; n integer := 0; v_req uuid; v_line uuid; v_src uuid := private.trade_uid(p, 'source_id', 'the Omalco document');
begin
  select * into u from public.trade_units where id = c.unit_id;
  if u.entity_relation is null then raise exception 'The owner must first record whether % and Omalco are one legal entity', u.name using errcode = '23514'; end if;
  if p_kind = 'omalco_transfer' then
    select * into t from public.stock_transfers where company_id = c.company_id and id = v_src for update;
    if not found or t.to_branch_id is distinct from s.id then raise exception 'That transfer is not addressed to %', s.name using errcode = '42501'; end if;
    if t.status not in ('in_transit', 'partially_received') then raise exception '% is %', t.transfer_number, replace(t.status, '_', ' ') using errcode = '23514'; end if;
    if u.entity_relation = 'separate_entity' and t.movement_document_type is distinct from 'tax_invoice' then raise exception 'Omalco and % are separate legal entities, so % needs an Omalco tax invoice', u.name, t.transfer_number using errcode = '23514'; end if;
    select id into v_req from public.trade_docs where unit_id = c.unit_id and doc_type = 'replenishment' and data -> 'transfers' ? t.id::text;
    d := private.trade_doc_new(c, 'receipt', s.id, 'expected', jsonb_strip_nulls(jsonb_build_object('source_kind', p_kind, 'source_id', t.id, 'source_ref', t.transfer_number, 'parent_id', v_req, 'data', jsonb_strip_nulls(jsonb_build_object('challan_ref', t.movement_document_ref, 'vehicle', t.transport_ref, 'document_type', t.movement_document_type)))));
    for x in select l.*, b.finish, b.piece_length_m, b.production_job_id from public.stock_transfer_lines l join public.profile_stock_batches b on b.id = l.batch_id where l.company_id = c.company_id and l.transfer_id = t.id and l.state = 'in_transit' order by l.bundle_label loop
      n := n + 1; v_product := private.trade_product_for(c, x.profile_id, x.finish);
      select id into v_line from public.trade_doc_lines where doc_id = v_req and product_id = v_product and length_mm = round(x.piece_length_m * 1000, 1) limit 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, uom, status, data) values (c.company_id, d.id, n, v_product, v_line, round(x.piece_length_m * 1000, 1), 0, 'kg', 'expected', jsonb_build_object('omalco_batch_id', x.batch_id, 'omalco_bundle', x.bundle_label, 'omalco_line_id', x.id, 'production_job_id', x.production_job_id,
        'expected', jsonb_build_object('product_id', v_product, 'length_mm', round(x.piece_length_m * 1000, 1), 'qty', x.pieces, 'kg', x.weight_kg)));
    end loop;
  else
    if u.settings ->> 'omalco_customer_id' is null then raise exception 'Choose the Omalco customer record that stands for % in settings', u.name using errcode = '23514'; end if;
    select * into dp from public.dispatches where company_id = c.company_id and id = v_src; select * into o from public.orders where company_id = c.company_id and id = dp.order_id;
    if dp.id is null or o.customer_id is distinct from (u.settings ->> 'omalco_customer_id')::uuid then raise exception 'That dispatch was not made to %', u.name using errcode = '42501'; end if;
    if dp.delivery_status not in ('dispatched', 'in_transit', 'delivered') then raise exception '% has not left Omalco yet', dp.dispatch_number using errcode = '23514'; end if;
    select id into v_req from public.trade_docs where unit_id = c.unit_id and doc_type = 'replenishment' and data -> 'orders' ? o.id::text;
    d := private.trade_doc_new(c, 'receipt', s.id, 'expected', jsonb_strip_nulls(jsonb_build_object('source_kind', p_kind, 'source_id', dp.id, 'source_ref', dp.dispatch_number, 'parent_id', v_req, 'data', jsonb_strip_nulls(jsonb_build_object('omalco_order', o.order_number, 'vehicle', dp.vehicle_number, 'eway_bill', dp.eway_bill_number,
      'invoice_ref', (select string_agg(i.invoice_number, ', ') from public.invoices i where i.company_id = c.company_id and i.dispatch_id = dp.id))))));
    for x in select k.*, coalesce(b.finish, k.finishing_type) f, coalesce(b.piece_length_m, k.cut_length, k.net_length_m / nullif(k.number_of_pieces, 0)) len, coalesce(k.production_job_id, b.production_job_id) job from public.packing_list_items k left join public.profile_stock_batches b on b.id = k.profile_stock_batch_id where k.company_id = c.company_id and k.dispatch_id = dp.id order by k.bundle_number, k.id loop
      if x.len is null then raise exception 'Omalco bundle % has no piece length recorded', x.bundle_number using errcode = '23514'; end if;
      n := n + 1; v_product := private.trade_product_for(c, x.profile_id, x.f);
      select id into v_line from public.trade_doc_lines where doc_id = v_req and product_id = v_product and length_mm = round(x.len * 1000, 1) limit 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, uom, rate, rate_basis, status, data) values (c.company_id, d.id, n, v_product, v_line, round(x.len * 1000, 1), 0, 'kg', x.net_rate, case when x.net_rate is not null then 'kg' end, 'expected',
        jsonb_strip_nulls(jsonb_build_object('omalco_batch_id', x.profile_stock_batch_id, 'omalco_bundle', x.bundle_number, 'packing_item_id', x.id, 'production_job_id', x.job, 'expected', jsonb_build_object('product_id', v_product, 'length_mm', round(x.len * 1000, 1), 'qty', x.number_of_pieces, 'kg', coalesce(x.net_weight_kg, x.gross_weight_kg - x.tare_weight_kg)))));
    end loop;
  end if;
  if n = 0 then raise exception 'There is nothing in transit on that document' using errcode = '23514'; end if;
  perform private.trade_alert(c, 'incoming_verification', s.id, d.id, d.doc_no || ' from Omalco is awaiting verification', n || ' bundles on ' || d.source_ref, 'receipt:' || d.id);
  return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' opened with ' || n || ' Omalco bundles. Check each one.');
end $$;

-- Closes the Omalco side in the same transaction: the bundle leaves Omalco's ledger as it enters the dealer's.
create function private.trade_omalco_settle(c private.trade_ctx, d public.trade_docs) returns void language plpgsql security definer set search_path = public, private as $$
declare r public.trade_doc_lines; v_state text;
begin
  if d.source_kind <> 'omalco_transfer' then return; end if;
  perform 1 from public.stock_transfers where company_id = c.company_id and id = d.source_id for update;
  for r in select * from public.trade_doc_lines where doc_id = d.id and data ? 'omalco_line_id' loop
    if coalesce(r.qty, 0) = 0 then continue; end if;   -- not arrived: it stays in transit on Omalco's transfer
    v_state := case when r.disposition = 'reject' then 'returned_to_source' else 'received' end;
    update public.stock_transfer_lines set state = v_state, resolved_by = c.actor_id, resolved_at = clock_timestamp(), resolution_note = left(d.doc_no || case when v_state = 'received' then ' received at ' || (select name from public.trade_units where id = c.unit_id) else ' rejected: ' || coalesce(r.description, 'not accepted') end, 500) where company_id = c.company_id and id = (r.data ->> 'omalco_line_id')::uuid and state = 'in_transit';
    if not found then raise exception 'Omalco bundle % is no longer in transit', r.data ->> 'omalco_bundle' using errcode = '23514'; end if;
    perform private.fs_stock_posting(case when v_state = 'received' then 'inter_unit_transfer' else 'transfer_returned_to_source' end, 'trade_doc', d.id);
    if v_state = 'received' then
      update public.profile_stock_batches set status = 'transformed', custody_transfer_line_id = null, notes = left(concat_ws(' · ', notes, 'Moved to ' || (select name from public.trade_units where id = c.unit_id) || ' on ' || d.doc_no), 2000), updated_at = clock_timestamp() where company_id = c.company_id and id = (r.data ->> 'omalco_batch_id')::uuid;
    else
      update public.profile_stock_batches b set status = 'available', custody_transfer_line_id = null, inventory_location_id = l.source_inventory_location_id, location = l.source_location, updated_at = clock_timestamp() from public.stock_transfer_lines l where l.id = (r.data ->> 'omalco_line_id')::uuid and b.company_id = c.company_id and b.id = l.batch_id;
    end if;
    perform set_config('extrusionos.stock_posting', '', true);
  end loop;
  perform private.transfer_settle(c.company_id, d.source_id);
end $$;

create function private.trade_omalco_free(c private.trade_ctx, pr public.trade_products, p_length numeric) returns table (batch_id uuid, bundle text, pieces integer, kg numeric, location text, qc text)
language sql stable security definer set search_path = public, private as $$
  select b.id, b.bundle_number, b.quantity_pieces, b.total_weight_kg, b.location, b.qc_status from public.profile_stock_batches b
  where b.company_id = c.company_id and b.dealer_id is null and b.profile_id = pr.profile_id and b.status = 'available' and b.qc_status in ('released', 'not_required') and b.quantity_pieces > 0 and round(b.piece_length_m * 1000, 1) = p_length
    and (pr.finish is null or replace(replace(lower(b.finish), '_', ' '), ' finish', '') = replace(replace(lower(pr.finish), '_', ' '), ' finish', '')) and b.reserved_for_order_id is null
    and not exists (select 1 from public.profile_stock_reservations r where r.company_id = b.company_id and r.profile_stock_batch_id = b.id and r.status = 'active') and not exists (select 1 from public.stock_transfer_lines l where l.company_id = b.company_id and l.batch_id = b.id and l.state in ('requested', 'in_transit'))
  order by b.created_at $$;

create function private.trade_cmd_supply(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare v_line_ids uuid[]; v_used uuid[] := '{}'; v_picked numeric; v_picks jsonb := '[]'::jsonb; d public.trade_docs; s public.trade_sites; pr public.trade_products; e jsonb; r public.trade_doc_lines; n integer := 0; v_id uuid; v_len numeric; v_loc uuid; v_num text; v_tid uuid := gen_random_uuid(); b record; v_ids uuid[]; v_items jsonb := '[]'::jsonb; u public.trade_units; v_need numeric; v_order uuid; ap public.aluminium_profiles; v_tax numeric := 0; v_sub numeric := 0; v_g numeric; rq public.trade_docs; v_reason text; v_text text; rc public.trade_docs; k jsonb; v_kg numeric; i integer;
begin
  if p_command = 'replenish.create' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'replenish', s.id); v_reason := private.trade_txt(p, 'reason', 'Reason', 3, 500);
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 100 then raise exception 'Add 1 to 100 lines' using errcode = '22023'; end if;
    d := private.trade_doc_new(c, 'replenishment', s.id, 'requested', jsonb_strip_nulls(jsonb_build_object('due_at', private.trade_date(p, 'need_by', 'Need by', false)::timestamptz, 'note', v_reason)));
    for e in select value from jsonb_array_elements(p -> 'lines') loop
      pr := private.trade_product_row(c, private.trade_uid(e, 'product_id', 'a product')); if pr.kind <> 'profile' then raise exception 'Omalco makes profiles only; raise a purchase requisition for %', pr.sku using errcode = '23514'; end if; n := n + 1; v_len := private.trade_num(e, 'length_mm', 'Length', 1, 20000);
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, uom, kg, status) values (c.company_id, d.id, n, pr.id, v_len, private.trade_num(e, 'qty', 'Pieces', 1, 1000000), 'piece', private.trade_kg(private.trade_kg_per_m(pr), v_len, (e ->> 'qty')::numeric), 'requested');
    end loop;
    v_id := private.trade_ask(c, 'replenishment', s.id, d.id, null, d.doc_no || ' for ' || s.name, v_reason, null, jsonb_build_object('lines', n));
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'doc_no', d.doc_no, 'message', d.doc_no || ' sent for approval');
  elsif p_command = 'replenish.supply' then
    -- One route for everything Omalco supplies: a priced Omalco order that leaves through Omalco's Dispatch. Finished bundles are
    -- reserved for that order; what is not in stock is made for it.
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a request'), array['replenishment']); select * into u from public.trade_units where id = c.unit_id;
    if d.status not in ('approved', 'in_progress', 'partly_received') then raise exception '% is %', d.doc_no, replace(d.status, '_', ' ') using errcode = '23514'; end if;
    if c.app_role not in ('owner', 'admin', 'sales_manager') then raise exception 'An Omalco sales manager, admin or the owner raises the order' using errcode = '42501'; end if;
    if u.settings ->> 'omalco_customer_id' is null then raise exception 'Choose the Omalco customer record that stands for % in settings', u.name using errcode = '23514'; end if;
    select array_agg(distinct y::uuid) into v_ids from jsonb_array_elements_text(coalesce(p -> 'batch_ids', '[]'::jsonb)) y; v_ids := coalesce(v_ids, '{}'); if cardinality(v_ids) > 50 then raise exception 'Choose at most 50 finished bundles' using errcode = '22023'; end if;
    perform 1 from public.profile_stock_batches x where x.company_id = c.company_id and x.id = any(v_ids) order by x.id for update;
    for e in select value from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) loop
      select * into r from public.trade_doc_lines where doc_id = d.id and id = private.trade_uid(e, 'line_id', 'a line'); if not found then raise exception 'Choose a line of %', d.doc_no using errcode = '42501'; end if;
      select * into pr from public.trade_products where id = r.product_id; select * into ap from public.aluminium_profiles where id = pr.profile_id; v_len := round(r.length_mm / 1000, 3);
      select coalesce(array_agg(f.batch_id order by f.batch_id), '{}'), coalesce(sum(f.pieces), 0) into v_line_ids, v_picked from private.trade_omalco_free(c, pr, r.length_mm) f where f.batch_id = any(v_ids) and not f.batch_id = any(v_used);
      v_used := v_used || v_line_ids; v_need := coalesce(private.trade_num(e, 'qty', 'Pieces to make', 0, 1000000, false), 0); if v_need + v_picked = 0 then continue; end if;
      v_kg := r.qty - r.qty_reserved - coalesce((r.data ->> 'ordered')::numeric, 0);
      if v_kg <= 0 or (v_need > 0 and v_need > v_kg - v_picked) then raise exception 'Only % of % is still to be supplied', trim_scale(greatest(v_kg, 0)), pr.sku using errcode = '23514'; end if;
      v_text := replace(lower(coalesce(pr.finish, 'mill finish')), ' ', '_'); v_text := case when v_text = 'mill' then 'mill_finish' when v_text = 'anodized' then 'anodizing' when v_text = 'powder_coated' then 'powder_coating' else v_text end;
      v_items := v_items || jsonb_build_object('profile_id', ap.id, 'die_id', null, 'quantity_pieces', v_need + v_picked, 'length_per_piece_m', v_len, 'expected_section_weight_kg_per_m', ap.section_weight_kg_per_m, 'net_rate', round(private.trade_num(e, 'rate', 'Omalco rate per kg', 0.01, 100000), 2), 'gst_percent', coalesce(pr.gst_percent, 18), 'hsn_code', coalesce(pr.hsn_code, ap.hsn_code, ''), 'finishing_type', v_text);
      if cardinality(v_line_ids) > 0 then v_picks := v_picks || jsonb_build_object('profile_id', ap.id, 'finish', v_text, 'length_m', v_len, 'batches', to_jsonb(v_line_ids)); end if;
      update public.trade_doc_lines set data = data || jsonb_build_object('ordered', coalesce((data ->> 'ordered')::numeric, 0) + v_need + v_picked) where id = r.id;
    end loop;
    if cardinality(v_used) <> cardinality(v_ids) then raise exception 'A chosen bundle is no longer free, or does not match %', d.doc_no using errcode = '23514'; end if;
    if jsonb_array_length(v_items) = 0 then raise exception 'Choose finished bundles, or enter the pieces to make' using errcode = '22023'; end if;
    v_order := private.create_direct_order_atomic(jsonb_build_object('customer_id', u.settings ->> 'omalco_customer_id', 'order_date', private.business_today(), 'expected_dispatch_date', greatest(coalesce((d.due_at at time zone 'Asia/Kolkata')::date, private.business_today()), private.business_today()), 'priority', 'normal', 'notes', u.name || ' replenishment ' || d.doc_no), v_items, private.trade_uid(p, 'request_id', 'the request key'));
    insert into public.trade_supply_orders(order_id, company_id, unit_id, site_id, request_id, set_by) values (v_order, c.company_id, c.unit_id, d.site_id, d.id, c.actor_id);
    n := private.trade_reserve_for_order(c, v_order, v_picks);
    update public.trade_docs set status = case when d.status = 'approved' then 'in_progress' else d.status end, data = data || jsonb_build_object('orders', coalesce(data -> 'orders', '[]'::jsonb) || to_jsonb(v_order::text)) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'replenish:' || d.id); v_text := (select order_number from public.orders where id = v_order);
    return jsonb_build_object('id', d.id, 'order_id', v_order, 'order_number', v_text, 'reserved', n, 'message', 'Omalco order ' || v_text || ' raised' || case when n > 0 then ' with ' || n || ' finished ' || case when n = 1 then 'bundle' else 'bundles' end || ' reserved' else '' end || '. It leaves through Omalco''s Dispatch.');
  elsif p_command = 'req.create' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'procure', s.id); v_reason := private.trade_txt(p, 'reason', 'Reason', 3, 500);
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 200 then raise exception 'Add 1 to 200 lines' using errcode = '22023'; end if;
    d := private.trade_doc_new(c, 'requisition', s.id, 'requested', jsonb_strip_nulls(jsonb_build_object('due_at', private.trade_date(p, 'need_by', 'Need by', false)::timestamptz, 'note', v_reason, 'data', jsonb_build_object('route', coalesce(p ->> 'route', 'supplier')))));
    for e in select value from jsonb_array_elements(p -> 'lines') loop n := n + 1; pr := private.trade_product_row(c, private.trade_uid(e, 'product_id', 'a product'));
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, uom, status) values (c.company_id, d.id, n, pr.id, case when pr.kind = 'profile' then private.trade_num(e, 'length_mm', 'Length', 1, 20000) end, private.trade_num(e, 'qty', 'Quantity', 0.001, 10000000), case when pr.kind = 'profile' then 'piece' else pr.uom end, 'requested'); end loop;
    v_id := private.trade_ask(c, 'requisition', s.id, d.id, null, d.doc_no || ' purchase requisition', v_reason, null, jsonb_build_object('lines', n));
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'doc_no', d.doc_no, 'message', d.doc_no || ' sent for approval');
  elsif p_command = 'req.quote' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a requisition'), array['requisition']); perform private.trade_need(c, 'procure', d.site_id); if d.status not in ('requested', 'approved') then raise exception '% is closed', d.doc_no using errcode = '23514'; end if;
    select vendor_name into v_text from public.trade_vendors where unit_id = c.unit_id and id = private.trade_uid(p, 'vendor_id', 'a supplier') and is_active; if v_text is null then raise exception 'Choose an active supplier' using errcode = '42501'; end if;
    for e in select value from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) loop if not exists (select 1 from public.trade_doc_lines where doc_id = d.id and id = (e ->> 'line_id')::uuid) then raise exception 'Quote lines of this requisition only' using errcode = '22023'; end if; v_items := v_items || jsonb_build_object('line_id', e ->> 'line_id', 'rate', private.trade_num(e, 'rate', 'Rate', 0.0001, 10000000)); end loop;
    if jsonb_array_length(v_items) = 0 then raise exception 'Enter the quoted rates' using errcode = '22023'; end if;
    update public.trade_docs set data = data || jsonb_build_object('quotes', coalesce(data -> 'quotes', '[]'::jsonb) || jsonb_strip_nulls(jsonb_build_object('vendor_id', p ->> 'vendor_id', 'vendor', v_text, 'reference', private.trade_txt(p, 'reference', 'Reference', 1, 80, false), 'lead_days', private.trade_num(p, 'lead_days', 'Lead time', 0, 365, false), 'valid_until', private.trade_date(p, 'valid_until', 'Valid until', false), 'lines', v_items, 'by', c.actor_id, 'at', clock_timestamp()))) where id = d.id;
    return jsonb_build_object('id', d.id, 'message', 'Quotation of ' || v_text || ' recorded');
  elsif p_command = 'po.create' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'procure', s.id);
    select id, vendor_name into v_id, v_text from public.trade_vendors where unit_id = c.unit_id and id = private.trade_uid(p, 'vendor_id', 'a supplier') and is_active; if v_id is null then raise exception 'Choose an active supplier' using errcode = '42501'; end if;
    if p ->> 'requisition_id' is not null then rq := private.trade_doc_row(c, private.trade_uid(p, 'requisition_id', 'a requisition'), array['requisition']); if rq.status <> 'approved' then raise exception '% is not approved', rq.doc_no using errcode = '23514'; end if; end if;
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 200 then raise exception 'Add 1 to 200 lines' using errcode = '22023'; end if;
    d := private.trade_doc_new(c, 'purchase_order', s.id, 'approval', jsonb_strip_nulls(jsonb_build_object('vendor_id', v_id, 'party_name', v_text, 'parent_id', rq.id, 'due_at', private.trade_date(p, 'expected_on', 'Expected date')::timestamptz, 'note', private.trade_txt(p, 'terms', 'Terms', 2, 1000, false))));
    for e in select value from jsonb_array_elements(p -> 'lines') loop n := n + 1; pr := private.trade_product_row(c, private.trade_uid(e, 'product_id', 'a product')); v_len := case when pr.kind = 'profile' then private.trade_num(e, 'length_mm', 'Length', 1, 20000) end; v_need := private.trade_num(e, 'qty', 'Quantity', 0.001, 10000000);
      v_kg := case when pr.kind = 'profile' then private.trade_kg(private.trade_kg_per_m(pr), v_len, v_need) end; v_g := round(private.trade_num(e, 'rate', 'Rate', 0.0001, 10000000) * case when pr.kind = 'profile' and coalesce(e ->> 'rate_basis', 'kg') = 'kg' then v_kg else v_need end, 2);
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, length_mm, qty, uom, kg, rate, rate_basis, gst_percent, hsn_code, gross_amount, taxable, tax, line_total, status) values (c.company_id, d.id, n, pr.id, v_len, v_need, case when pr.kind = 'profile' then 'piece' else pr.uom end, v_kg, (e ->> 'rate')::numeric, case when pr.kind = 'profile' then coalesce(e ->> 'rate_basis', 'kg') else 'unit' end, coalesce(private.trade_num(e, 'gst_percent', 'GST', 0, 100, false), pr.gst_percent, 0), pr.hsn_code, v_g, v_g, round(v_g * coalesce((e ->> 'gst_percent')::numeric, pr.gst_percent, 0) / 100, 2), v_g + round(v_g * coalesce((e ->> 'gst_percent')::numeric, pr.gst_percent, 0) / 100, 2), 'ordered');
      v_sub := v_sub + v_g; v_tax := v_tax + round(v_g * coalesce((e ->> 'gst_percent')::numeric, pr.gst_percent, 0) / 100, 2);
    end loop;
    update public.trade_docs set subtotal = v_sub, taxable = v_sub, igst = v_tax, grand_total = v_sub + v_tax, data = data || '{"tax_note":"GST is shown in total; the supplier invoice decides the split"}' where id = d.id;
    if rq.id is not null then update public.trade_docs set status = 'ordered', closed_at = clock_timestamp() where id = rq.id; end if;
    v_id := private.trade_ask(c, 'purchase_order', s.id, d.id, null, d.doc_no || ' to ' || v_text, coalesce(private.trade_txt(p, 'reason', 'Reason', 3, 300, false), 'Purchase commitment'), v_sub + v_tax, '{}'::jsonb);
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'doc_no', d.doc_no, 'message', d.doc_no || ' sent for approval. Nothing is committed until it is approved.');
  elsif p_command in ('po.send', 'po.close') then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a purchase order'), array['purchase_order']); perform private.trade_need(c, 'procure', d.site_id);
    if p_command = 'po.send' then update public.trade_docs set status = 'sent', data = data || jsonb_build_object('sent_at', clock_timestamp(), 'sent_by', c.actor_id, 'sent_via', private.trade_txt(p, 'channel', 'Channel', 2, 40, false)) where id = d.id;
    else update public.trade_docs set status = 'closed', closed_at = clock_timestamp(), data = data || jsonb_build_object('close_reason', private.trade_txt(p, 'reason', 'Reason', 5, 300)) where id = d.id; end if;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || case p_command when 'po.send' then ' marked as sent' else ' closed short' end);
  elsif p_command = 'supply.cancel' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a document'), array['replenishment', 'requisition', 'purchase_order']); perform private.trade_need(c, case when d.doc_type = 'replenishment' then 'replenish' else 'procure' end, d.site_id);
    if d.doc_type = 'purchase_order' and exists (select 1 from public.trade_docs where parent_id = d.id and doc_type = 'receipt' and status not in ('cancelled', 'rejected')) then raise exception '% already has a receipt', d.doc_no using errcode = '23514'; end if;
    if d.doc_type = 'replenishment' and (jsonb_array_length(coalesce(d.data -> 'transfers', '[]'::jsonb)) + jsonb_array_length(coalesce(d.data -> 'orders', '[]'::jsonb))) > 0 then raise exception 'Omalco already acted on %', d.doc_no using errcode = '23514'; end if;
    update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), data = data || jsonb_build_object('cancel_reason', private.trade_txt(p, 'reason', 'Reason', 5, 300)) where id = d.id; update public.trade_approvals set status = 'cancelled' where doc_id = d.id and status = 'pending';
    perform private.trade_alert_clear(c.unit_id, 'replenish:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' cancelled');
  elsif p_command = 'dispute.open' then
    rc := private.trade_doc_row(c, private.trade_uid(p, 'receipt_id', 'a receipt'), array['receipt']); perform private.trade_need(c, 'receipt_approve', rc.site_id);
    if rc.status not in ('posted', 'rejected') then raise exception 'Post or reject the receipt first' using errcode = '23514'; end if;
    if exists (select 1 from public.trade_docs where parent_id = rc.id and doc_type = 'dispute' and status <> 'closed') then raise exception '% already has an open dispute', rc.doc_no using errcode = '23505'; end if;
    if p ->> 'severity' not in ('low', 'medium', 'high', 'critical') then raise exception 'Choose the severity' using errcode = '22023'; end if;
    d := private.trade_doc_new(c, 'dispute', rc.site_id, 'open', jsonb_strip_nulls(jsonb_build_object('vendor_id', rc.vendor_id, 'parent_id', rc.id, 'party_name', coalesce((select vendor_name from public.trade_vendors where id = rc.vendor_id), 'Omalco Extrusion'), 'source_kind', rc.source_kind, 'source_ref', rc.doc_no, 'note', private.trade_txt(p, 'description', 'Description', 5, 1000), 'data', jsonb_build_object('severity', coalesce(p ->> 'severity', 'medium')))));
    for r in select * from public.trade_doc_lines where doc_id = rc.id and jsonb_array_length(coalesce(data -> 'discrepancies', '[]'::jsonb)) > 0 order by line_no loop n := n + 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, kg, condition, status, data) values (c.company_id, d.id, n, r.product_id, r.id, r.length_mm, r.qty, r.kg, r.condition, 'disputed', jsonb_build_object('expected', r.data -> 'expected', 'discrepancies', r.data -> 'discrepancies')); end loop;
    if n = 0 then raise exception '% has no recorded discrepancy to dispute', rc.doc_no using errcode = '23514'; end if;
    perform private.trade_alert_clear(c.unit_id, 'discrepancy:' || rc.id);
    if rc.source_kind like 'omalco%' then perform private.ap3_notify_roles(c.company_id, array['factory_manager', 'dispatch_manager', 'quality'], 'trade_dispute', 'warning', d.doc_no || ': ' || (select name from public.trade_units where id = c.unit_id) || ' disputes ' || rc.source_ref, d.note, null, null, '/ims/documents/' || d.id, 'trade_dispute:' || d.id, c.actor_id); end if;
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' opened. The good stock stays saleable.');
  elsif p_command like 'dispute.%' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a dispute'), array['dispute']); v_text := case when c.super or private.trade_can(c, 'receipt_approve', d.site_id) then 'store' else 'supplier' end;
    if p_command in ('dispute.acknowledge', 'dispute.respond', 'dispute.commit') then if not (private.trade_can(c, 'factory') or private.trade_can(c, 'procure', d.site_id)) then raise exception 'The supplying side answers a dispute' using errcode = '42501'; end if;
    elsif p_command <> 'dispute.comment' then perform private.trade_need(c, 'receipt_approve', d.site_id); end if;
    if p_command = 'dispute.acknowledge' then update public.trade_docs set status = 'acknowledged' where id = d.id;
    elsif p_command = 'dispute.respond' then
      if d.status not in ('acknowledged', 'reopened') then raise exception 'Acknowledge the dispute first' using errcode = '23514'; end if; if coalesce(p ->> 'resolution', '') not in ('send_missing', 'replace', 'credit', 'accept_shortage', 'reject', 'other') then raise exception 'Choose the resolution' using errcode = '22023'; end if;
      update public.trade_docs set status = 'responded', data = data || jsonb_build_object('response', jsonb_build_object('valid', p ->> 'valid', 'root_cause', private.trade_txt(p, 'root_cause', 'Root cause', 3, 300), 'corrective_action', private.trade_txt(p, 'corrective_action', 'Corrective action', 3, 500), 'resolution', p ->> 'resolution', 'by', c.actor_id, 'at', clock_timestamp())) where id = d.id;
    elsif p_command = 'dispute.commit' then
      if d.status not in ('responded', 'resolved', 'acknowledged') then raise exception 'Respond to the dispute first' using errcode = '23514'; end if; if coalesce(p ->> 'kind', '') not in ('material', 'credit') then raise exception 'Promise material or a credit' using errcode = '22023'; end if;
      update public.trade_docs set data = data || jsonb_build_object('commitments', coalesce(data -> 'commitments', '[]'::jsonb) || jsonb_strip_nulls(jsonb_build_object('kind', p ->> 'kind', 'qty', private.trade_num(p, 'qty', 'Pieces', 1, 1000000, p ->> 'kind' = 'material'), 'amount', private.trade_num(p, 'amount', 'Credit', 0.01, 100000000, p ->> 'kind' = 'credit'), 'due_on', private.trade_date(p, 'due_on', 'Due date'), 'done', 0, 'by', c.actor_id))) where id = d.id;
    elsif p_command = 'dispute.accept' then
      if d.data #>> '{response,resolution}' in ('send_missing', 'replace', 'credit') and jsonb_array_length(coalesce(d.data -> 'commitments', '[]'::jsonb)) = 0 then raise exception 'The promised material or credit must be recorded first' using errcode = '23514'; end if; update public.trade_docs set status = 'resolved' where id = d.id;
    elsif p_command = 'dispute.reopen' then update public.trade_docs set status = 'reopened', data = data || jsonb_build_object('reopen_reason', private.trade_txt(p, 'reason', 'Reason', 5, 500)) where id = d.id;
    elsif p_command = 'dispute.fulfil' then
      i := private.trade_num(p, 'commitment', 'Commitment', 0, 100)::integer; k := d.data -> 'commitments' -> i; if k is null then raise exception 'Choose a commitment' using errcode = '22023'; end if; v_need := private.trade_num(p, 'done', 'Fulfilled', 0.01, 100000000);
      if v_need + (k ->> 'done')::numeric > coalesce((k ->> 'qty')::numeric, (k ->> 'amount')::numeric) then raise exception 'That is more than was promised' using errcode = '23514'; end if;
      if k ->> 'kind' = 'material' then rc := private.trade_doc_row(c, private.trade_uid(p, 'receipt_id', 'the receipt that brought the material'), array['receipt'], false); if rc.status <> 'posted' or rc.id = d.parent_id or rc.vendor_id is distinct from d.vendor_id then raise exception 'Choose a later posted receipt from the same supplier' using errcode = '23514'; end if; v_text := rc.doc_no; else v_text := private.trade_txt(p, 'reference', 'Credit note reference', 2, 120); end if;
      update public.trade_docs set data = jsonb_set(data, array['commitments', i::text], k || jsonb_build_object('done', (k ->> 'done')::numeric + v_need, 'evidence', coalesce(k -> 'evidence', '[]'::jsonb) || jsonb_build_object('ref', v_text, 'done', v_need, 'by', c.actor_id))) where id = d.id;
    elsif p_command = 'dispute.close' then
      if exists (select 1 from jsonb_array_elements(coalesce(d.data -> 'commitments', '[]'::jsonb)) y where (y ->> 'done')::numeric < coalesce((y ->> 'qty')::numeric, (y ->> 'amount')::numeric)) then raise exception 'Some promised material or credit is still outstanding' using errcode = '23514'; end if; update public.trade_docs set status = 'closed', closed_at = clock_timestamp() where id = d.id;
    elsif p_command <> 'dispute.comment' then raise exception 'Unknown dispute command' using errcode = '22023'; end if;
    if p ->> 'comment' is not null or p_command = 'dispute.comment' then update public.trade_docs set data = data || jsonb_build_object('timeline', coalesce(data -> 'timeline', '[]'::jsonb) || jsonb_build_object('side', v_text, 'text', private.trade_txt(p, 'comment', 'Comment', 2, 1000), 'by', c.actor_name, 'at', clock_timestamp())) where id = d.id; end if;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' updated');
  end if;
  raise exception 'Unknown supply command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ approvals
create function private.trade_approval_cap(p_kind text) returns text language sql immutable set search_path = pg_catalog as $$
  select case p_kind when 'discount' then 'price_approve' when 'price' then 'price_approve' when 'quotation' then 'price_approve' when 'reservation_move' then 'price_approve' when 'credit' then 'credit_approve' when 'receipt' then 'receipt_approve' when 'transfer' then 'transfer_approve'
    when 'adjustment' then 'adjust_approve' when 'count' then 'count_approve' when 'requisition' then 'procure_approve' when 'purchase_order' then 'procure_approve' when 'replenishment' then 'procure_approve' when 'supplier_return' then 'return_inspect' when 'customer_return' then 'return_inspect' when 'reopen_day' then 'reopen_day' else 'reverse' end $$;

create function private.trade_cmd_approval(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare a public.trade_approvals; d public.trade_docs; v_yes boolean; v_note text; v_dec jsonb := '{}'::jsonb; v_rate numeric; v_basis text; v_out jsonb := '{}'::jsonb; v_priced jsonb; v_lines jsonb; v_charges jsonb; v public.trade_reservations; v_hard boolean;
begin
  if p_command <> 'approval.decide' then raise exception 'Unknown approval command' using errcode = '22023'; end if;
  select * into a from public.trade_approvals where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'an approval') for update;
  if not found then raise exception 'That approval is not available' using errcode = '42501'; end if;
  perform private.trade_need(c, private.trade_approval_cap(a.kind), a.site_id);
  if a.status <> 'pending' then raise exception 'This was already %', a.status using errcode = '23514'; end if;
  if a.requested_by = c.actor_id then raise exception 'You asked for this approval; another person must decide it' using errcode = '42501'; end if;
  v_yes := (p ->> 'approve')::boolean; if v_yes is null then raise exception 'Approve or reject' using errcode = '22023'; end if; v_note := private.trade_txt(p, 'note', 'Reason', 3, 500, not v_yes);
  if a.doc_id is not null then select * into d from public.trade_docs where id = a.doc_id for update; end if;
  if v_yes and a.kind in ('price', 'discount') then
    v_rate := private.trade_num(p, 'rate', 'Approved rate', 0.0001, 10000000, false); v_basis := coalesce(private.trade_txt(p, 'basis', 'Basis', 2, 8, false), case when v_rate is not null then 'piece' end);
    v_hard := exists (select 1 from jsonb_array_elements(a.detail -> 'problems') y where y ->> 'code' in ('missing_price', 'price_conflict', 'single_piece')); if v_hard and v_rate is null then raise exception 'Enter the approved rate' using errcode = '22023'; end if;
    if v_basis not in ('kg', 'piece', 'metre', 'foot', 'unit') then raise exception 'Choose the rate basis' using errcode = '22023'; end if; if v_rate is not null and coalesce((p ->> 'includes_gst')::boolean, false) then v_rate := v_rate / (1 + coalesce((a.detail ->> 'gst_percent')::numeric, 0) / 100); end if;
    v_dec := jsonb_strip_nulls(jsonb_build_object('rate', v_rate, 'basis', v_basis, 'discount_pct', coalesce(private.trade_num(p, 'discount_pct', 'Discount', 0, 100, false), (a.detail ->> 'discount_pct')::numeric)));
  end if;
  update public.trade_approvals set status = case when v_yes then 'approved' else 'rejected' end, decided_by = c.actor_id, decided_at = clock_timestamp(), decision_note = v_note, decision = v_dec where id = a.id returning * into a;
  perform private.trade_alert_clear(c.unit_id, 'price:' || a.id);
  if a.kind in ('price', 'discount') and a.doc_id is not null then
    if not v_yes then
      update public.trade_docs set status = 'draft', data = data || jsonb_build_object('rejection', v_note) where id = d.id and status = 'approval'; update public.trade_approvals set status = 'cancelled' where doc_id = d.id and status = 'pending';
    elsif not exists (select 1 from public.trade_approvals where doc_id = d.id and status = 'pending') and d.status = 'approval' then
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('product_id', product_id, 'length_mm', length_mm, 'qty', data #> '{requested,qty}', 'uom', data #> '{requested,uom}', 'billed_kg', case when weight_basis = 'measured' then billed_kg end, 'discount_pct', discount_pct, 'lot_id', lot_id, 'note', description, 'schedule', data -> 'schedule')) order by line_no) into v_lines from public.trade_doc_lines where doc_id = d.id and status <> 'charge';
      select jsonb_agg(jsonb_build_object('kind', data ->> 'charge', 'label', description, 'amount', gross_amount) order by line_no) into v_charges from public.trade_doc_lines where doc_id = d.id and status = 'charge';
      v_priced := private.trade_price_doc(c, d.customer_id, d.site_id, v_lines, v_charges, (select coalesce(jsonb_agg(id::text), '[]'::jsonb) from public.trade_approvals where doc_id = d.id and status = 'approved'));
      if jsonb_array_length(v_priced -> 'problems') > 0 then raise exception 'The document still has open price questions: %', (select string_agg(y ->> 'text', '; ') from jsonb_array_elements(v_priced -> 'problems') y) using errcode = '23514'; end if;
      update public.trade_docs set status = 'draft' where id = d.id returning * into d; perform private.trade_put_lines(d, v_priced);
      update public.trade_docs set status = 'approved', approved_by = c.actor_id, approved_at = clock_timestamp() where id = d.id; update public.trade_approvals set status = 'used' where doc_id = d.id and status = 'approved' and kind in ('price', 'discount');
      v_out := jsonb_build_object('doc_status', 'approved');
    end if;
  elsif a.kind = 'quotation' then update public.trade_docs set status = case when v_yes then 'approved' else 'draft' end, approved_by = case when v_yes then c.actor_id end, approved_at = case when v_yes then clock_timestamp() end where id = d.id;
  elsif a.kind = 'receipt' then
    if v_yes then
      if exists (select 1 from public.trade_doc_lines where doc_id = d.id and data ->> 'verified_by' = c.actor_id::text) then raise exception 'A person who verified the material cannot approve its receipt' using errcode = '42501'; end if;
      perform private.trade_sop(c, 'goods_receipt_approval', d.id, p); v_out := private.trade_receipt_post(c, d, a.id);
    else
      if exists (select 1 from public.trade_doc_lines where doc_id = d.id and data ? 'omalco_line_id') or coalesce((p ->> 'recheck')::boolean, true) then update public.trade_docs set status = 'verifying', data = data || jsonb_build_object('rejection', v_note) where id = d.id; else update public.trade_docs set status = 'rejected', closed_at = clock_timestamp(), data = data || jsonb_build_object('rejection', v_note) where id = d.id; end if;
    end if;
  elsif a.kind = 'transfer' then
    if v_yes then update public.trade_docs set status = 'approved', approved_by = c.actor_id, approved_at = clock_timestamp() where id = d.id;
    else update public.trade_reservations x set status = 'released', release_reason = 'Transfer rejected' from public.trade_doc_lines y where y.doc_id = d.id and x.line_id = y.id and x.status = 'active'; update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), data = data || jsonb_build_object('rejection', v_note) where id = d.id; end if;
  elsif a.kind = 'adjustment' then if v_yes then perform private.trade_adjust_post(c, d, a.id); else update public.trade_docs set status = 'rejected', closed_at = clock_timestamp(), data = data || jsonb_build_object('rejection', v_note) where id = d.id; end if;
  elsif a.kind in ('requisition', 'replenishment', 'supplier_return') then
    update public.trade_docs set status = case when v_yes then 'approved' else 'rejected' end, approved_by = case when v_yes then c.actor_id end, approved_at = case when v_yes then clock_timestamp() end, closed_at = case when not v_yes then clock_timestamp() end, data = data || case when v_yes then '{}'::jsonb else jsonb_build_object('rejection', v_note) end where id = d.id;
    if v_yes and a.kind = 'replenishment' then
      perform private.trade_alert(c, 'manufacturing_replenishment', d.site_id, d.id, d.doc_no || ' approved: Omalco to supply', 'Allocate finished stock or raise a manufacturing order.', 'replenish:' || d.id);
      perform private.ap3_notify_roles(c.company_id, array['production_manager', 'inventory_manager'], 'trade_replenishment', 'warning', d.doc_no || ': ' || (select name from public.trade_units where id = c.unit_id) || ' needs material', d.note, null, null, '/ims/documents/' || d.id, 'trade_replenish:' || d.id, c.actor_id);
    end if;
  elsif a.kind = 'purchase_order' then update public.trade_docs set status = case when v_yes then 'approved' else 'cancelled' end, approved_by = case when v_yes then c.actor_id end, approved_at = case when v_yes then clock_timestamp() end, closed_at = case when not v_yes then clock_timestamp() end, data = data || case when v_yes then '{}'::jsonb else jsonb_build_object('rejection', v_note) end where id = d.id;
  elsif a.kind = 'reversal' and v_yes then perform private.trade_sale_reverse(c, d, a.id, a.reason); 
  elsif a.kind = 'reservation_move' and v_yes then
    select * into v from public.trade_reservations where id = (a.detail ->> 'reservation_id')::uuid for update; if v.status <> 'active' then raise exception 'The reservation is already %', v.status using errcode = '23514'; end if;
    perform private.trade_release(c, v.id, 'Reassigned by approval'); insert into public.trade_reservations(company_id, unit_id, lot_id, line_id, qty, expires_at, created_by) values (c.company_id, c.unit_id, v.lot_id, (a.detail ->> 'to_line_id')::uuid, v.qty, v.expires_at, c.actor_id);
    perform private.trade_post(c, 'reservation', v.lot_id, 0, 0, 'Reassigned: ' || a.reason, jsonb_build_object('line_id', a.detail ->> 'to_line_id', 'held_qty', v.qty, 'approval_id', a.id)); perform private.trade_order_refresh((select doc_id from public.trade_doc_lines where id = (a.detail ->> 'to_line_id')::uuid));
  elsif a.kind = 'reopen_day' and v_yes then
    update public.trade_day_closes set status = 'reopened', reopened_by = c.actor_id, reopened_at = clock_timestamp(), reopen_approval_id = a.id, reopen_reason = a.reason where id = (a.detail ->> 'day_close_id')::uuid and status = 'closed';
  end if;
  return v_out || jsonb_build_object('id', a.id, 'doc_id', a.doc_id, 'message', a.subject || case when v_yes then ' approved' else ' rejected' end);
end $$;

-- ------------------------------------------------------------------ business day
create function private.trade_stock_at(p_unit uuid, p_site uuid, p_day date) returns jsonb language sql stable security definer set search_path = public, private as $$
  -- Stock at the end of p_day: what is there now less everything posted after that day.
  with now_ as (select coalesce(sum(l.kg), 0) kg, coalesce(sum(l.qty) filter (where p.kind = 'profile'), 0) pieces, coalesce(sum(l.qty) filter (where p.kind <> 'profile'), 0) units from public.trade_lots l join public.trade_products p on p.id = l.product_id where l.unit_id = p_unit and (p_site is null or l.site_id = p_site) and l.status not in ('in_transit', 'depleted')),
  later as (select coalesce(sum(case when x.site = coalesce(p_site, x.site) then x.kg else 0 end), 0) kg, coalesce(sum(case when x.kind = 'profile' then x.qty else 0 end), 0) pieces, coalesce(sum(case when x.kind <> 'profile' then x.qty else 0 end), 0) units from (
    select m.to_site_id site, p.kind, case when m.to_status = 'in_transit' then 0 else m.kg_after end kg, case when m.to_status = 'in_transit' then 0 else m.qty_after end qty, m.business_date from public.trade_movements m join public.trade_products p on p.id = m.product_id where m.unit_id = p_unit
    union all select m.from_site_id, p.kind, -case when m.from_status = 'in_transit' then 0 else m.kg_before end, -case when m.from_status = 'in_transit' then 0 else m.qty_before end, m.business_date from public.trade_movements m join public.trade_products p on p.id = m.product_id where m.unit_id = p_unit) x where x.business_date > p_day and (p_site is null or x.site = p_site))
  select jsonb_build_object('kg', n.kg - l.kg, 'pieces', n.pieces - l.pieces, 'units', n.units - l.units) from now_ n, later l $$;

create function private.trade_day_summary(p_unit uuid, p_site uuid, p_day date) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_moves jsonb; v_pay jsonb; v_pending jsonb;
begin
  select jsonb_build_object('received_kg', coalesce(sum(kg_delta) filter (where movement_type in ('opening_stock', 'purchase_receipt', 'manufacturing_receipt', 'manual_receipt')), 0), 'sold_kg', -coalesce(sum(kg_delta) filter (where movement_type = 'sales_issue'), 0),
    'transfer_in_kg', coalesce(sum(kg_after) filter (where movement_type = 'warehouse_transfer' and from_status = 'in_transit' and to_site_id = p_site), 0), 'transfer_out_kg', coalesce(sum(kg_before) filter (where movement_type = 'warehouse_transfer' and to_status = 'in_transit'), 0),
    'returned_kg', coalesce(sum(kg_delta) filter (where movement_type = 'customer_return'), 0), 'damaged_kg', coalesce(sum(kg_after) filter (where movement_type = 'damage' and to_status = 'damaged'), 0), 'adjusted_kg', coalesce(sum(kg_delta) filter (where movement_type = 'stock_adjustment'), 0), 'other_kg', coalesce(sum(kg_delta) filter (where movement_type in ('internal_issue', 'supplier_return', 'inter_unit_transfer', 'reversal')), 0),
    'cutting_loss_kg', -coalesce(sum(kg_delta) filter (where movement_type in ('cutting', 'remnant', 'scrap')), 0), 'movements', count(*)) into v_moves from public.trade_movements where unit_id = p_unit and site_id = p_site and business_date = p_day;
  select jsonb_build_object('cash', coalesce(sum(case when kind = 'refund' then -amount else amount end) filter (where mode = 'cash'), 0), 'upi', coalesce(sum(case when kind = 'refund' then -amount else amount end) filter (where mode = 'upi'), 0), 'bank', coalesce(sum(case when kind = 'refund' then -amount else amount end) filter (where mode in ('bank', 'cheque')), 0)) into v_pay from public.trade_payments where unit_id = p_unit and site_id = p_site and business_date = p_day;
  select jsonb_build_object('receipts', count(*) filter (where doc_type = 'receipt' and status in ('expected', 'verifying', 'approval')), 'approvals', (select count(*) from public.trade_approvals where unit_id = p_unit and site_id = p_site and status = 'pending'), 'handovers', count(*) filter (where doc_type = 'invoice' and status = 'posted' and data ->> 'handover' = 'pending'),
    'counts', count(*) filter (where doc_type = 'count' and status in ('counting', 'recount', 'review')), 'transfers', count(*) filter (where doc_type = 'transfer' and status in ('in_transit', 'exception')), 'discrepancies', (select count(*) from public.trade_alerts where unit_id = p_unit and site_id = p_site and event_key = 'stock_discrepancy' and status <> 'resolved')) into v_pending from public.trade_docs where unit_id = p_unit and (site_id = p_site or to_site_id = p_site);
  return jsonb_build_object('day', p_day, 'opening', private.trade_stock_at(p_unit, p_site, p_day - 1), 'closing', private.trade_stock_at(p_unit, p_site, p_day), 'movements', v_moves, 'collections', v_pay, 'pending', v_pending,
    'sales', (select jsonb_build_object('invoices', count(*), 'total', coalesce(sum(grand_total), 0), 'credit', coalesce(sum(private.trade_due(d)), 0)) from public.trade_docs d where unit_id = p_unit and site_id = p_site and doc_type = 'invoice' and status = 'posted' and doc_date = p_day));
end $$;

create function private.trade_cmd_day(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare s public.trade_sites; v_sum jsonb; v_cash numeric; v_exp numeric; v_id uuid; x public.trade_day_closes; v_open integer; v_day date := private.business_today(); f uuid; v_from date; v_to date; v_n integer; v_total numeric;
begin
  if p_command = 'finance.export' then
    perform private.trade_need(c, 'finance'); v_from := private.trade_date(p, 'from', 'From'); v_to := private.trade_date(p, 'to', 'To'); perform pg_advisory_xact_lock(hashtextextended('trade_export:' || c.unit_id, 0));
    select count(*), coalesce(sum(amount), 0) into v_n, v_total from public.trade_finance_postings q where q.unit_id = c.unit_id and q.business_date between v_from and v_to and not exists (select 1 from public.trade_finance_export_items i where i.posting_id = q.id);
    if v_n = 0 then raise exception 'There is nothing new to export for these dates' using errcode = '23514'; end if;
    insert into public.trade_finance_exports(company_id, unit_id, from_date, to_date, posting_count, total, exported_by) values (c.company_id, c.unit_id, v_from, v_to, v_n, v_total, c.actor_id) returning id into f;
    insert into public.trade_finance_export_items(export_id, posting_id) select f, q.id from public.trade_finance_postings q where q.unit_id = c.unit_id and q.business_date between v_from and v_to and not exists (select 1 from public.trade_finance_export_items i where i.posting_id = q.id);
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_finance.exported', 'trade_finance_exports', f, jsonb_build_object('from', v_from, 'to', v_to, 'count', v_n));
    return jsonb_build_object('id', f, 'message', v_n || ' postings exported');
  elsif p_command = 'cost.set' then
    perform private.trade_need(c, 'finance'); perform private.trade_need(c, 'cost');
    update public.trade_cost_layers set value_left = round(qty_left * private.trade_num(p, 'rate', 'Cost rate', 0.0001, 10000000), 4) where id = private.trade_uid(p, 'layer_id', 'a stock value line') and unit_id = c.unit_id and value_left is null and qty_left > 0 returning id into f; if f is null then raise exception 'That stock already has a cost' using errcode = '23514'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_cost.recorded', 'trade_cost_layers', f, jsonb_build_object('rate', p -> 'rate', 'reason', private.trade_txt(p, 'reason', 'Source of the cost', 5, 300)));
    return jsonb_build_object('id', f, 'message', 'Cost recorded for the stock still on hand');
  end if;
  s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site'));
  if p_command = 'day.close' then
    perform private.trade_need(c, 'close_day', s.id); perform private.trade_lock_site(s.id); perform private.trade_check_day(s.id); v_sum := private.trade_day_summary(c.unit_id, s.id, v_day); v_exp := (v_sum #>> '{collections,cash}')::numeric; v_cash := private.trade_num(p, 'cash_counted', 'Counted cash', 0, 1000000000);
    select sum(y.value::text::integer) into v_open from jsonb_each(v_sum -> 'pending') y; if v_open > 0 and not coalesce((p ->> 'acknowledge_pending')::boolean, false) then raise exception '% items are still open today. Review them and confirm.', v_open using errcode = '23514', hint = 'pending'; end if;
    if v_cash <> v_exp then perform private.trade_txt(p, 'variance_reason', 'Reason for the cash difference', 5, 300); end if; perform private.trade_sop(c, 'end_of_day', null, p);
    insert into public.trade_day_closes(company_id, unit_id, site_id, business_date, snapshot, cash_expected, cash_counted, variance_reason, closed_by) values (c.company_id, c.unit_id, s.id, v_day, v_sum, v_exp, v_cash, private.trade_txt(p, 'variance_reason', 'Reason', 5, 300, false), c.actor_id) returning id into v_id;
    perform private.trade_alert_clear(c.unit_id, 'day:' || s.id || ':' || v_day);
    return jsonb_build_object('id', v_id, 'message', s.name || ' is closed for ' || to_char(v_day, 'DD Mon YYYY'));
  elsif p_command = 'day.reopen' then
    perform private.trade_need(c, 'close_day', s.id); select * into x from public.trade_day_closes where site_id = s.id and business_date = v_day and status = 'closed'; if not found then raise exception 'Only today can be reopened. Correct an earlier day with a reversal or adjustment posted today.' using errcode = '23514'; end if;
    v_id := private.trade_ask(c, 'reopen_day', s.id, null, null, 'Reopen ' || s.name || ' for ' || to_char(v_day, 'DD Mon YYYY'), private.trade_txt(p, 'reason', 'Reason', 5, 300), null, jsonb_build_object('day_close_id', x.id));
    return jsonb_build_object('id', x.id, 'approval_id', v_id, 'message', 'Reopening sent for approval');
  end if;
  raise exception 'Unknown day command' using errcode = '22023';
end $$;

do $$ declare f record; begin for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop; end $$;
commit;
