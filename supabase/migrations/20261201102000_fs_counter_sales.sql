begin;

create table public.counter_price_classes (
  company_id uuid not null references public.companies(id),
  price_class text not null check (price_class in ('dealer','fabricator','retail')),
  surcharge_per_kg numeric(10,2) not null check (surcharge_per_kg >= 0),
  updated_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, price_class)
);
create table public.counter_discount_limits (
  company_id uuid not null references public.companies(id),
  staff_role text not null check (staff_role in ('owner','admin')),
  limit_percent numeric(5,2) not null check (limit_percent between 0 and 100),
  updated_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, staff_role)
);
create table public.counter_sales (
  company_id uuid not null references public.companies(id),
  request_id uuid not null,
  request_payload jsonb not null,
  priced_stock jsonb not null,
  stock_batch_id uuid not null references public.profile_stock_batches(id),
  order_id uuid not null references public.orders(id),
  dispatch_id uuid not null references public.dispatches(id),
  invoice_id uuid not null references public.invoices(id),
  gate_exit_id uuid not null references public.dispatch_gate_exits(id),
  posted_by uuid not null references public.app_users(id),
  posted_at timestamptz not null default clock_timestamp(),
  primary key (company_id, request_id),
  unique (company_id, dispatch_id)
);
create index counter_sales_company_time on public.counter_sales(company_id, posted_at desc, request_id);
alter table public.counter_price_classes enable row level security;
alter table public.counter_discount_limits enable row level security;
alter table public.counter_sales enable row level security;
revoke all on public.counter_price_classes, public.counter_discount_limits, public.counter_sales from public, anon, authenticated;

create function private.counter_stock_price(p_company uuid, p_customer uuid, p_batch uuid, p_role text, p_discount numeric)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  b public.profile_stock_batches%rowtype;
  p public.aluminium_profiles%rowtype;
  cu public.customers%rowtype;
  v_balance jsonb;
  v_basis jsonb;
  v_class text;
  v_metal numeric;
  v_surcharge numeric;
  v_discount_limit numeric;
  v_rate numeric;
  v_gst numeric;
  v_gst_amount numeric;
  v_net numeric;
  v_floor public.price_floors%rowtype;
  v_conversion public.costing_rates%rowtype;
  v_finish public.costing_rates%rowtype;
  v_today date := private.ist_today();
begin
  select * into cu from public.customers where company_id = p_company and id = p_customer and is_active and deleted_at is null;
  if not found then return jsonb_build_object('reason', 'Select an active customer.'); end if;
  select * into b from public.profile_stock_batches where company_id = p_company and id = p_batch and dealer_id is null;
  if not found then return jsonb_build_object('reason', 'Stock bundle is unavailable.'); end if;
  select * into p from public.aluminium_profiles where company_id = p_company and id = b.profile_id and is_active and deleted_at is null;
  if not found or b.qc_status not in ('released','not_required') or b.status not in ('available','reserved')
    or coalesce(b.piece_length_m, 0) <= 0 or b.total_weight_kg <= 0 or b.quantity_pieces <= 0 or b.length_m <= 0
    or nullif(btrim(b.bundle_number), '') is null
    or abs(b.length_m - b.quantity_pieces * b.piece_length_m) > 0.001
    or private.ap9_code_key(b.alloy) is distinct from private.ap9_code_key(p.alloy)
    or private.ap9_code_key(b.temper) is distinct from private.ap9_code_key(p.temper)
    or coalesce(p.hsn_code, '') !~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' then
    return jsonb_build_object('reason', 'This bundle needs released QC, measured stock and matching profile master data.');
  end if;
  v_balance := private.profile_stock_balance(p_company, b.id);
  if (v_balance #>> '{available,pieces}')::numeric is distinct from b.quantity_pieces::numeric
    or (v_balance #>> '{available,weight_kg}')::numeric is distinct from b.total_weight_kg
    or (v_balance #>> '{available,length_m}')::numeric is distinct from b.length_m
    or exists (select 1 from public.profile_stock_reservations r where r.company_id = p_company
       and r.profile_stock_batch_id = b.id and r.status = 'active') then
    return jsonb_build_object('reason', 'The complete bundle must be free and unreserved.');
  end if;
  v_class := case cu.customer_type when 'dealer' then 'dealer' when 'fabricator' then 'fabricator' else 'retail' end;
  v_basis := private.sales_metal_reference(p_company, v_today);
  v_metal := (v_basis ->> 'rate')::numeric;
  v_conversion := private.applicable_costing_rate(p_company, 'conversion', 'per_kg', v_today, cu.id, null, null);
  if b.finish <> 'mill_finish' then
    v_finish := private.applicable_costing_rate(p_company, 'finishing', 'per_kg', v_today, cu.id, null, b.finish);
  end if;
  select surcharge_per_kg into v_surcharge from public.counter_price_classes where company_id = p_company and price_class = v_class;
  if coalesce(v_metal, 0) <= 0 or v_conversion.id is null or (b.finish <> 'mill_finish' and v_finish.id is null) or v_surcharge is null then
    return jsonb_build_object('reason', 'Approve the metal, conversion and finish rates and set a price for this customer class.');
  end if;
  select coalesce((select limit_percent from public.counter_discount_limits where company_id = p_company and staff_role = p_role), 0)
    into v_discount_limit;
  if p_discount > v_discount_limit then return jsonb_build_object('reason', 'The discount exceeds your role limit.'); end if;
  v_rate := round((v_metal + v_conversion.rate + coalesce(v_finish.rate, 0) + v_surcharge) * (1 - p_discount / 100), 2);
  v_floor := private.ap5_floor(p_company, p.alloy, b.finish, b.total_weight_kg);
  if v_rate <= 0 or v_rate < v_metal + coalesce(v_finish.rate, 0) + coalesce(v_floor.floor_per_kg, v_conversion.rate) then
    return jsonb_build_object('reason', 'The discounted price is below the commercial floor.');
  end if;
  select default_gst_percent into v_gst from public.company_settings where company_id = p_company;
  v_gst := coalesce(v_gst, 18);
  v_net := round(b.total_weight_kg * v_rate, 2);
  v_gst_amount := round(v_net * v_gst / 100, 2);
  return jsonb_build_object(
    'batch_id', b.id, 'bundle', b.bundle_number, 'location', b.location, 'profile_id', p.id, 'profile_code', p.profile_code,
    'profile_name', p.profile_name, 'finish', b.finish, 'pieces', b.quantity_pieces, 'piece_length_m', b.piece_length_m,
    'length_m', b.length_m, 'kg', b.total_weight_kg, 'customer_id', cu.id, 'price_class', v_class, 'rate', v_rate,
    'discount_percent', p_discount, 'discount_limit', v_discount_limit, 'gst_percent', v_gst, 'gst', v_gst_amount,
    'subtotal', v_net, 'total', v_net + v_gst_amount, 'business_date', v_today, 'reference_name', v_basis ->> 'source_name',
    'fingerprint', md5(jsonb_build_array(b.id, b.updated_at, p.id, p.updated_at, cu.id, v_class, v_today,
      v_basis, v_conversion.id, v_finish.id, v_surcharge, v_discount_limit, p_discount, v_rate, v_gst)::text)
  );
end
$$;

create function private.post_counter_sale(c record, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  v_key uuid := private.ap_uuid(p_payload, 'request_id');
  v_customer uuid := private.ap_uuid(p_payload, 'customer_id');
  v_batch uuid := private.ap_uuid(p_payload, 'batch_id');
  v_discount numeric := private.ap4_num(p_payload, 'discount_percent', 'Discount', 0, 100);
  v_vehicle text := private.ap4_norm_vehicle(p_payload ->> 'vehicle_number');
  v_eway text := private.ap_text(p_payload ->> 'eway_bill_number', 'E-way bill', 4, 40, false);
  v_source jsonb;
  v_id uuid;
  v_dispatch uuid;
  v_invoice uuid;
  v_gate uuid;
  v_reservation uuid;
  o public.order_items%rowtype;
  p public.aluminium_profiles%rowtype;
  previous public.counter_sales%rowtype;
  v_day date := private.ist_today();
  v_pack jsonb;
  v_invoice_data jsonb;
  v_supply jsonb;
  v_default_credit_days integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':counter:' || v_key::text, 0));
  select * into previous from public.counter_sales where company_id = c.company_id and request_id = v_key;
  if found then
    if previous.request_payload is distinct from p_payload then raise exception 'The sale was already posted with different details.'; end if;
    return jsonb_build_object('order_id', previous.order_id, 'dispatch_id', previous.dispatch_id,
      'invoice_id', previous.invoice_id, 'gate_exit_id', previous.gate_exit_id, 'replayed', true);
  end if;
  if v_vehicle is null or length(v_vehicle) not between 4 and 12 then raise exception 'Enter the actual pickup vehicle number.'; end if;
  perform 1 from public.profile_stock_batches where company_id = c.company_id and id = v_batch for update;
  v_source := private.counter_stock_price(c.company_id, v_customer, v_batch, c.role, v_discount);
  if v_source ? 'reason' then raise exception '%', v_source ->> 'reason'; end if;
  if v_source ->> 'fingerprint' is distinct from p_payload ->> 'fingerprint' then
    raise exception 'Price or availability changed. Review the bundle again.';
  end if;
  select * into p from public.aluminium_profiles where company_id = c.company_id and id = (v_source ->> 'profile_id')::uuid for share;
  v_supply := private.ap3_derive_supply(c.company_id, v_customer);
  if v_supply ->> 'supplier_state' is null or v_supply ->> 'state' is null then
    raise exception 'Complete the company GST state and customer place of supply first.';
  end if;
  -- Capture priced order lines through the normal direct order writer.
  v_id := private.create_direct_order_atomic(jsonb_build_object('customer_id', v_customer,
    'order_date', v_day, 'expected_dispatch_date', v_day, 'priority', 'normal', 'notes', 'Counter stock sale'),
    jsonb_build_array(jsonb_build_object('profile_id', p.id, 'quantity_pieces', v_source -> 'pieces',
      'length_per_piece_m', v_source -> 'piece_length_m', 'expected_section_weight_kg_per_m', p.section_weight_kg_per_m,
      'net_rate', v_source -> 'rate', 'gst_percent', v_source -> 'gst_percent',
      'hsn_code', p.hsn_code, 'finishing_type', v_source ->> 'finish')), v_key);
  select * into strict o from public.order_items where company_id = c.company_id and order_id = v_id;
  insert into public.profile_stock_reservations(company_id, profile_stock_batch_id, profile_id, order_id,
    reserved_weight_kg, reserved_length_m, reserved_pieces, status, created_by)
  values(c.company_id, v_batch, p.id, v_id, (v_source ->> 'kg')::numeric, (v_source ->> 'length_m')::numeric,
    (v_source ->> 'pieces')::integer, 'active', c.actor_id) returning id into v_reservation;
  insert into public.order_stock_allocations(id, company_id, order_item_id, reservation_id, pieces,
    covered_weight_kg, physical_weight_kg, recorded_by, payload)
  values(gen_random_uuid(), c.company_id, o.id, v_reservation, (v_source ->> 'pieces')::integer,
    o.quantity_kg, (v_source ->> 'kg')::numeric, c.actor_id, jsonb_build_object('counter_sale', v_key));
  v_pack := jsonb_build_object('bundle_number', v_source ->> 'bundle', 'source_kind', 'reservation',
    'source_record_id', v_id, 'source_line_id', v_reservation, 'reservation_id', v_reservation,
    'order_item_id', o.id, 'profile_stock_batch_id', v_batch, 'profile_id', p.id, 'number_of_pieces', v_source -> 'pieces',
    'gross_weight_kg', v_source -> 'kg', 'tare_weight_kg', 0, 'net_length_m', v_source -> 'length_m', 'cut_length', v_source -> 'piece_length_m',
    'net_rate', v_source -> 'rate', 'hsn_code', p.hsn_code, 'gst_percent', v_source -> 'gst_percent', 'finishing_type', v_source ->> 'finish');
  v_dispatch := private.save_ready_dispatch_atomic(null, jsonb_build_object('order_id', v_id, 'dispatch_date', v_day,
    'total_weight_kg', v_source -> 'kg', 'total_tare_weight_kg', 0, 'vehicle_number', v_vehicle, 'eway_bill_number', v_eway,
    'transporter_name', 'Customer pickup'), jsonb_build_array(v_pack));
  select coalesce((select credit_days from public.customer_credit_limits where company_id = c.company_id and customer_id = v_customer and status = 'active'), 0)
    into v_default_credit_days;
  v_invoice_data := jsonb_build_object('order_id', v_id, 'dispatch_id', v_dispatch, 'customer_id', v_customer,
    'invoice_date', v_day, 'due_date', v_day + v_default_credit_days, 'status', 'generated',
    'place_of_supply_state_code', v_supply ->> 'state', 'source_fingerprint', private.reviewed_invoice_source_fingerprint(c.company_id, v_dispatch));
  v_invoice := private.save_reviewed_invoice_atomic(null, v_invoice_data,
    (select jsonb_agg(jsonb_build_object('source_line_id', k.id, 'order_item_id', o.id, 'profile_id', p.id,
      'item_description', p.profile_name, 'quantity', k.net_weight_kg, 'unit_rate', k.net_rate,
      'line_total', round(k.net_weight_kg * k.net_rate, 2), 'gst_percent', k.gst_percent, 'hsn_code', k.hsn_code))
      from public.packing_list_items k where k.company_id = c.company_id and k.dispatch_id = v_dispatch), true);
  v_gate := (private.ap4_gate_out(c, jsonb_build_object('dispatch_id', v_dispatch, 'vehicle_number', v_vehicle)) ->> 'exit_id')::uuid;
  insert into public.counter_sales(company_id, request_id, request_payload, priced_stock, stock_batch_id,
    order_id, dispatch_id, invoice_id, gate_exit_id, posted_by)
  values(c.company_id, v_key, p_payload, v_source, v_batch, v_id, v_dispatch, v_invoice, v_gate, c.actor_id);
  return jsonb_build_object('order_id', v_id, 'dispatch_id', v_dispatch, 'invoice_id', v_invoice, 'gate_exit_id', v_gate, 'replayed', false);
end
$$;

create function public.counter_sale_command(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  v_customer uuid;
  v_search text;
  v_discount numeric;
  v_key text;
  v_value numeric;
begin
  select * into c from private.ap_ctx(array['owner','admin']);
  if p_command = 'settings' then
    perform private.ap_keys(p_payload, array[]::text[]);
    return jsonb_build_object('prices', (select coalesce(jsonb_object_agg(price_class, surcharge_per_kg), '{}')
      from public.counter_price_classes where company_id = c.company_id),
      'limits', (select coalesce(jsonb_object_agg(staff_role, limit_percent), '{}')
      from public.counter_discount_limits where company_id = c.company_id));
  elsif p_command = 'price.save' then
    perform private.ap4_need(c.role, array['owner']);
    perform private.ap_keys(p_payload, array['price_class','surcharge_per_kg']);
    v_key := p_payload ->> 'price_class';
    v_value := private.ap4_num(p_payload, 'surcharge_per_kg', 'Class surcharge', 0, 10000);
    insert into public.counter_price_classes(company_id, price_class, surcharge_per_kg, updated_by) values(c.company_id, v_key, v_value, c.actor_id)
      on conflict (company_id, price_class) do update set surcharge_per_kg = excluded.surcharge_per_kg, updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return jsonb_build_object('saved', true);
  elsif p_command = 'discount.save' then
    perform private.ap4_need(c.role, array['owner']);
    perform private.ap_keys(p_payload, array['role','limit_percent']);
    v_key := p_payload ->> 'role';
    v_value := private.ap4_num(p_payload, 'limit_percent', 'Discount limit', 0, 100);
    insert into public.counter_discount_limits(company_id, staff_role, limit_percent, updated_by) values(c.company_id, v_key, v_value, c.actor_id)
      on conflict (company_id, staff_role) do update set limit_percent = excluded.limit_percent, updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return jsonb_build_object('saved', true);
  elsif p_command = 'customers' then
    perform private.ap_keys(p_payload, array['search']);
    v_search := lower(btrim(left(coalesce(p_payload ->> 'search', ''), 100)));
    return (select coalesce(jsonb_agg(to_jsonb(x) order by x.label, x.value), '[]') from (
      select id value, coalesce(nullif(company_name, ''), customer_name) label
      from public.customers where company_id = c.company_id and is_active and deleted_at is null
        and (v_search = '' or strpos(lower(concat_ws(' ', company_name, customer_name)), v_search) > 0)
      order by 2, 1 limit 20
    ) x);
  elsif p_command = 'stock' then
    perform private.ap_keys(p_payload, array['customer_id','search','page']);
    v_customer := private.ap_uuid(p_payload, 'customer_id');
    v_search := lower(btrim(left(coalesce(p_payload ->> 'search', ''), 100)));
    return (select jsonb_build_object('rows', coalesce(jsonb_agg(r.price order by r.code, r.bundle, r.id), '[]'), 'total', coalesce(max(r.total), 0)) from (
      select k.id, k.bundle_number bundle, p.profile_code code, x.price, count(*) over () total
      from public.profile_stock_batches k join public.aluminium_profiles p on p.company_id = k.company_id and p.id = k.profile_id
      cross join lateral (select private.counter_stock_price(c.company_id, v_customer, k.id, c.role, 0) price) x
      where k.company_id = c.company_id and k.dealer_id is null and k.qc_status in ('released','not_required')
        and k.status in ('available','reserved') and k.quantity_pieces > 0 and k.total_weight_kg > 0
        and (v_search = '' or strpos(lower(concat_ws(' ', p.profile_code, p.profile_name, k.bundle_number, k.finish)), v_search) > 0)
        and not (x.price ? 'reason')
      order by p.profile_code, k.bundle_number, k.id limit 10 offset ((private.ap3_page(p_payload) - 1) * 10)
    ) r);
  elsif p_command in ('preview','post') then
    perform private.ap_keys(p_payload, case when p_command = 'preview' then array['customer_id','batch_id','discount_percent']
      else array['customer_id','batch_id','discount_percent','vehicle_number','eway_bill_number','fingerprint','request_id'] end);
    if p_command = 'post' then return private.post_counter_sale(c, p_payload); end if;
    v_discount := private.ap4_num(p_payload, 'discount_percent', 'Discount', 0, 100);
    return private.counter_stock_price(c.company_id, private.ap_uuid(p_payload, 'customer_id'), private.ap_uuid(p_payload, 'batch_id'), c.role, v_discount);
  elsif p_command = 'gate_pass' then
    perform private.ap_keys(p_payload, array['dispatch_id']);
    return (select jsonb_build_object('id', g.id, 'dispatch_id', d.id, 'dispatch_number', d.dispatch_number, 'vehicle_number', g.vehicle_number,
      'exited_at', g.exited_at, 'eway_bill_number', d.eway_bill_number, 'customer', private.ap3_customer_name(o.customer_id),
      'order_number', o.order_number, 'bundle', s.priced_stock ->> 'bundle', 'kg', s.priced_stock -> 'kg',
      'pieces', s.priced_stock -> 'pieces', 'profile', s.priced_stock ->> 'profile_code', 'invoice_number', i.invoice_number)
      from public.counter_sales s join public.dispatch_gate_exits g on g.id = s.gate_exit_id and g.company_id = s.company_id
      join public.dispatches d on d.id = s.dispatch_id and d.company_id = s.company_id
      join public.orders o on o.id = s.order_id and o.company_id = s.company_id
      join public.invoices i on i.id = s.invoice_id and i.company_id = s.company_id
      where s.company_id = c.company_id and s.dispatch_id = private.ap_uuid(p_payload, 'dispatch_id'));
  end if;
  raise exception 'Unknown counter-sale command.';
end
$$;

revoke all on function private.counter_stock_price(uuid,uuid,uuid,text,numeric), private.post_counter_sale(record,jsonb)
  from public, anon, authenticated;
revoke all on function public.counter_sale_command(text,jsonb) from public, anon, authenticated;
grant execute on function public.counter_sale_command(text,jsonb) to authenticated;

commit;
