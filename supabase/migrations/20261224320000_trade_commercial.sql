-- Dealer inventory system (3 of 7): prices, quotations and proformas, orders, counter sales, payments, returns.
-- Every amount is computed here. A rate, a tax or a total sent by a browser is never trusted.
begin;
set local lock_timeout = '5s';

create table public.trade_customer_terms (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, customer_id uuid not null references public.trade_customers(id),
  price_class text not null default 'retail' check (price_class in ('retail', 'wholesale', 'dealer', 'project')),
  credit_limit numeric(14,2) check (credit_limit >= 0), credit_days integer check (credit_days between 0 and 365), credit_blocked boolean not null default false,
  state_code text check (state_code ~ '^[0-9]{2}$'),
  updated_by uuid not null, updated_at timestamptz not null default clock_timestamp(), created_at timestamptz not null default clock_timestamp(),
  unique (unit_id, customer_id), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);

-- A rule is never edited: a new rate retires the old rule, so every past document can be explained.
create table public.trade_price_rules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null,
  label text not null check (length(btrim(label)) between 2 and 120), promotion boolean not null default false,
  product_id uuid, category text, finish text, customer_id uuid references public.trade_customers(id), site_id uuid,
  price_class text check (price_class in ('retail', 'wholesale', 'dealer', 'project')),
  basis text not null check (basis in ('kg', 'piece', 'metre', 'foot', 'bundle', 'unit')), rate numeric(14,4) not null check (rate > 0),
  includes_gst boolean not null default false, min_rate numeric(14,4) check (min_rate > 0),
  min_kg numeric(14,3), max_kg numeric(14,3), min_qty numeric(14,3), max_qty numeric(14,3),
  priority integer not null default 100 check (priority between 1 and 1000),
  valid_from date not null, valid_to date, replaces_id uuid references public.trade_price_rules(id),
  created_by uuid not null, created_at timestamptz not null default clock_timestamp(),
  retired_by uuid, retired_at timestamptz, retired_reason text,
  check (product_id is not null or category is not null or finish is not null or price_class is not null or customer_id is not null),
  check (valid_to is null or valid_to >= valid_from), check (not promotion or valid_to is not null),
  check (max_kg is null or max_kg >= coalesce(min_kg, 0)), check (max_qty is null or max_qty >= coalesce(min_qty, 0)),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id),
  foreign key (company_id, product_id) references public.trade_products(company_id, id),
  foreign key (company_id, site_id) references public.trade_sites(company_id, id)
);
create index trade_price_rules_live on public.trade_price_rules(unit_id, product_id) where retired_at is null;

create table public.trade_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, site_id uuid not null, customer_id uuid references public.trade_customers(id), party_name text,
  doc_id uuid,                                      -- null = money on account (an advance or a credit)
  kind text not null check (kind in ('receipt', 'allocation', 'refund')),
  mode text not null check (mode in ('cash', 'upi', 'bank', 'cheque', 'on_account', 'credit_note')),
  amount numeric(16,2) not null check (amount > 0), reference text check (length(reference) <= 120), note text check (length(note) <= 300),
  business_date date not null, recorded_by uuid not null, recorded_at timestamptz not null default clock_timestamp(),
  check (doc_id is not null or customer_id is not null), check (mode not in ('upi', 'bank', 'cheque') or reference is not null),
  check ((kind = 'allocation') = (mode = 'on_account' and doc_id is not null)),
  foreign key (company_id, doc_id) references public.trade_docs(company_id, id), foreign key (company_id, site_id) references public.trade_sites(company_id, id)
);
create index trade_payments_day on public.trade_payments(unit_id, site_id, business_date);
create index trade_payments_doc on public.trade_payments(company_id, doc_id) where doc_id is not null;
create index trade_payments_customer on public.trade_payments(company_id, customer_id);

-- The interface to accounts: one balanced, append-only posting per source and kind. This is not a statutory ledger.
create table public.trade_finance_postings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, site_id uuid not null, doc_id uuid, payment_id uuid references public.trade_payments(id),
  kind text not null, amount numeric(16,2) not null check (amount > 0), legs jsonb not null, business_date date not null,
  posted_by uuid not null, posted_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, doc_id) references public.trade_docs(company_id, id)
);
create unique index trade_finance_once on public.trade_finance_postings(coalesce(payment_id, doc_id), kind);
create index trade_finance_day on public.trade_finance_postings(unit_id, business_date);
create table public.trade_finance_exports (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, from_date date not null, to_date date not null,
  posting_count integer not null, total numeric(18,2) not null, exported_by uuid not null, exported_at timestamptz not null default clock_timestamp()
);
create table public.trade_finance_export_items (export_id uuid not null references public.trade_finance_exports(id), posting_id uuid primary key references public.trade_finance_postings(id));

create function private.trade_finpost(c private.trade_ctx, p_doc uuid, p_kind text, p_amount numeric, p_legs jsonb, p_payment uuid default null) returns void
language plpgsql security definer set search_path = public, private as $$
declare v_dr numeric; v_cr numeric; v_site uuid;
begin
  if coalesce(p_amount, 0) <= 0 then return; end if;
  select coalesce(sum((x ->> 'dr')::numeric), 0), coalesce(sum((x ->> 'cr')::numeric), 0) into v_dr, v_cr from jsonb_array_elements(p_legs) x;
  if v_dr <> v_cr or v_dr = 0 then raise exception 'The accounting entry does not balance (% against %)', v_dr, v_cr using errcode = '23514'; end if;
  select site_id into v_site from public.trade_docs where id = p_doc;
  if v_site is null then select site_id into v_site from public.trade_payments where id = p_payment; end if;
  insert into public.trade_finance_postings(company_id, unit_id, site_id, doc_id, payment_id, kind, amount, legs, business_date, posted_by)
  values (c.company_id, c.unit_id, v_site, p_doc, p_payment, p_kind, p_amount, (select jsonb_agg(x) from jsonb_array_elements(p_legs) x where coalesce((x ->> 'dr')::numeric, (x ->> 'cr')::numeric, 0) <> 0), private.business_today(), c.actor_id);
end $$;

-- ------------------------------------------------------------------ parties and tax
create function private.trade_due(d public.trade_docs) returns numeric language sql immutable set search_path = pg_catalog as $$ select greatest(d.grand_total - d.paid_total - d.credited_total, 0) $$;

create function private.trade_outstanding(p_unit uuid, p_customer uuid) returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce(sum(private.trade_due(d)), 0) from public.trade_docs d where d.unit_id = p_unit and d.customer_id = p_customer and d.doc_type = 'invoice' and d.status = 'posted' $$;

create function private.trade_on_account(p_unit uuid, p_customer uuid) returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce(sum(case when doc_id is null and kind = 'receipt' then amount when kind = 'allocation' or (doc_id is null and kind = 'refund') then -amount else 0 end), 0)
  from public.trade_payments where unit_id = p_unit and customer_id = p_customer $$;

create function private.trade_customer_check(c private.trade_ctx, p_customer uuid) returns public.trade_customers
language plpgsql stable security definer set search_path = public, private as $$
declare k public.trade_customers;
begin
  select * into k from public.trade_customers where unit_id = c.unit_id and id = p_customer and is_active and deleted_at is null;
  if not found then raise exception 'Choose an active customer' using errcode = '42501'; end if;
  return k;
end $$;

create function private.trade_tax(p_unit uuid, p_customer uuid) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare e public.trade_legal_entities; k public.trade_customers; v_state text;
begin
  select x.* into e from public.trade_legal_entities x join public.trade_units u on u.legal_entity_id = x.id where u.id = p_unit;
  if not found then return jsonb_build_object('treatment', null); end if;
  if p_customer is not null then
    select * into k from public.trade_customers where id = p_customer;
    v_state := coalesce((select state_code from public.trade_customer_terms where unit_id = p_unit and customer_id = p_customer),
      case when nullif(btrim(k.gst_number), '') is not null then left(upper(btrim(k.gst_number)), 2) end, private.ap3_state_code(k.state));
  end if;
  v_state := coalesce(v_state, e.state_code);
  return jsonb_build_object('state', v_state, 'treatment', case when not e.gst_registered then 'none' when v_state <> e.state_code then 'igst'
    when e.state_code in ('04', '25', '26', '31', '35', '38') then 'cgst_utgst' else 'cgst_sgst' end);
end $$;

create function private.trade_need_entity(c private.trade_ctx) returns void language plpgsql stable security definer set search_path = public, private as $$
declare u public.trade_units;
begin
  select * into u from public.trade_units where id = c.unit_id;
  if u.legal_entity_id is null then raise exception 'Enter the legal name, address and GST details of % before issuing commercial documents', u.name using errcode = '23514'; end if;
  if u.entity_relation is null then raise exception 'The owner must first record whether % and Omalco are one legal entity', u.name using errcode = '23514'; end if;
end $$;

-- ------------------------------------------------------------------ prices
-- Order of precedence: customer, then site, then customer class, then product, category, finish and quantity band; then the lowest priority number.
create function private.trade_price(p_unit uuid, p_customer uuid, p_class text, p_site uuid, pr public.trade_products, p_qty numeric, p_kg numeric, p_day date) returns jsonb
language plpgsql stable security definer set search_path = public, private as $$
declare v_top record; v_n integer; v_gst numeric := coalesce(pr.gst_percent, 0);
begin
  select r.*, s.score into v_top from public.trade_price_rules r cross join lateral (select (case when r.customer_id is not null then 64 else 0 end) + (case when r.site_id is not null then 32 else 0 end) + (case when r.price_class is not null then 16 else 0 end)
      + (case when r.product_id is not null then 8 else 0 end) + (case when r.category is not null then 4 else 0 end) + (case when r.finish is not null then 2 else 0 end) + (case when coalesce(r.min_kg, r.max_kg, r.min_qty, r.max_qty) is not null then 1 else 0 end) score) s
  where r.unit_id = p_unit and r.retired_at is null and p_day >= r.valid_from and (r.valid_to is null or p_day <= r.valid_to)
    and (r.product_id is null or r.product_id = pr.id) and (r.category is null or lower(r.category) = lower(coalesce(pr.category, ''))) and (r.finish is null or lower(r.finish) = lower(coalesce(pr.finish, '')))
    and (r.customer_id is null or r.customer_id = p_customer) and (r.site_id is null or r.site_id = p_site) and (r.price_class is null or r.price_class = p_class)
    and (r.min_kg is null or p_kg >= r.min_kg) and (r.max_kg is null or p_kg <= r.max_kg) and (r.min_qty is null or p_qty >= r.min_qty) and (r.max_qty is null or p_qty <= r.max_qty)
    and (pr.kind = 'profile' or r.basis in ('unit', 'piece')) and (pr.kind <> 'profile' or r.basis <> 'unit')
  order by s.score desc, r.priority, r.created_at desc limit 1;
  if not found then return jsonb_build_object('problem', 'missing_price'); end if;
  select count(*) into v_n from public.trade_price_rules r where r.unit_id = p_unit and r.retired_at is null and r.id <> v_top.id and r.priority = v_top.priority and p_day >= r.valid_from and (r.valid_to is null or p_day <= r.valid_to)
    and row(r.customer_id, r.site_id, r.price_class, r.product_id, lower(r.category), lower(r.finish)) is not distinct from row(v_top.customer_id, v_top.site_id, v_top.price_class, v_top.product_id, lower(v_top.category), lower(v_top.finish))
    and (coalesce(r.min_kg, r.max_kg, r.min_qty, r.max_qty) is not null) = (coalesce(v_top.min_kg, v_top.max_kg, v_top.min_qty, v_top.max_qty) is not null)
    and (r.min_kg is null or p_kg >= r.min_kg) and (r.max_kg is null or p_kg <= r.max_kg) and (r.min_qty is null or p_qty >= r.min_qty) and (r.max_qty is null or p_qty <= r.max_qty)
    and (r.rate <> v_top.rate or r.basis <> v_top.basis or r.includes_gst <> v_top.includes_gst);
  if v_n > 0 then return jsonb_build_object('problem', 'price_conflict', 'rule_id', v_top.id); end if;
  return jsonb_strip_nulls(jsonb_build_object('rule_id', v_top.id, 'label', v_top.label, 'basis', v_top.basis, 'rate', case when v_top.includes_gst then v_top.rate / (1 + v_gst / 100) else v_top.rate end,
    'min_rate', case when v_top.includes_gst then v_top.min_rate / (1 + v_gst / 100) else v_top.min_rate end));
end $$;

create function private.trade_discount_limit(c private.trade_ctx, p_site uuid) returns numeric language sql stable security definer set search_path = public, private as $$
  select case when c.super then 100 else coalesce((select max((private.trade_setting(c.unit_id, 'discount_limits') ->> s.role)::numeric) from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active and (s.site_id is null or s.site_id = p_site)), 0) end $$;

create function private.trade_line_key(p_product uuid, p_length numeric) returns text language sql immutable set search_path = pg_catalog as $$ select p_product || ':' || coalesce(trim_scale(p_length)::text, '-') $$;

-- Prices a whole document. Returns {lines, totals, problems, treatment, fingerprint}. Nothing is written.
-- p_approvals: approval ids already granted to this customer, site, product, length and quantity.
create function private.trade_price_doc(c private.trade_ctx, p_customer uuid, p_site uuid, p_lines jsonb, p_charges jsonb, p_approvals jsonb default '[]'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, private as $$
declare e jsonb; pr public.trade_products; l public.trade_lots; v_out jsonb := '[]'::jsonb; v_prob jsonb; v_all jsonb := '[]'::jsonb; v_q numeric; v_uom text; v_pieces numeric; v_len numeric; v_kgm numeric; v_kg numeric; v_bkg numeric; v_basis text; v_price jsonb; v_rate numeric; v_rb text;
  v_disc numeric; v_gross numeric; v_da numeric; v_tax numeric; v_class text; v_limit numeric := private.trade_discount_limit(c, p_site); a public.trade_approvals; v_n integer := 0; v_total_pieces numeric; v_bundles numeric; v_t jsonb := private.trade_tax(c.unit_id, p_customer);
  v_treat text := v_t ->> 'treatment'; v_g numeric; v_totals jsonb; v_code text; v_label text; v_src text; v_day date := private.business_today(); v_key text; v_hard boolean := false;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 200 then raise exception 'Add 1 to 200 lines' using errcode = '22023'; end if;
  select price_class into v_class from public.trade_customer_terms where unit_id = c.unit_id and customer_id = p_customer; v_class := coalesce(v_class, 'retail');
  for e in select value from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1; v_prob := '[]'::jsonb; l := null; v_pieces := null; v_kg := null; v_bkg := null; v_bundles := null; a := null;
    pr := private.trade_product_row(c, private.trade_uid(e, 'product_id', 'a product on line ' || v_n));
    v_q := private.trade_num(e, 'qty', 'Quantity on line ' || v_n, 0.001, 1000000); v_uom := coalesce(nullif(e ->> 'uom', ''), case when pr.kind = 'profile' then 'piece' else pr.uom end);
    if e ->> 'lot_id' is not null then
      select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_uid(e, 'lot_id', 'a bundle');
      if not found or l.product_id <> pr.id then raise exception 'The bundle on line % is not this product', v_n using errcode = '23514'; end if;
    end if;
    if pr.kind = 'accessory' then
      if v_uom <> pr.uom then
        if pr.pack_size is null or v_uom not in ('box', 'packet', 'set') then raise exception '% is sold by the %', pr.sku, pr.uom using errcode = '22023'; end if;
        v_pieces := v_q * pr.pack_size;
      else v_pieces := v_q; end if;
      if pr.uom in ('piece', 'set', 'box', 'packet', 'roll') and v_pieces <> trunc(v_pieces) then raise exception 'Enter whole units of %', pr.sku using errcode = '22023'; end if;
      v_len := null; v_basis := 'none';
    else
      v_kgm := private.trade_kg_per_m(pr);
      v_len := coalesce(private.trade_num(e, 'length_mm', 'Length', 1, 20000, false), l.length_mm, case when cardinality(pr.standard_lengths_mm) = 1 then pr.standard_lengths_mm[1] end);
      if v_uom not in ('piece', 'kg', 'tonne', 'metre', 'foot', 'bundle') then raise exception 'Sell % by piece, kg, tonne, metre, foot or bundle', pr.sku using errcode = '22023'; end if;
      if v_len is null and v_uom in ('piece', 'bundle') then raise exception 'Enter the length of % on line %', pr.sku, v_n using errcode = '22023'; end if;
      if v_uom = 'piece' then v_pieces := v_q;
      elsif v_uom = 'bundle' then
        v_bundles := v_q; v_pieces := case when l.id is not null and v_q = 1 then l.qty else v_q * pr.pieces_per_bundle end;
        if v_pieces is null then raise exception 'Scan the bundle, or record the pieces per bundle of %', pr.sku using errcode = '23514'; end if;
      elsif v_uom in ('kg', 'tonne') then v_kg := v_q * case when v_uom = 'tonne' then 1000 else 1 end; if v_len is not null then v_pieces := greatest(1, round(v_kg / (v_kgm * v_len / 1000))); end if;
      else v_kg := round(v_q * case when v_uom = 'foot' then 0.3048 else 1 end * v_kgm, 3); if v_len is not null then v_pieces := v_q * case when v_uom = 'foot' then 0.3048 else 1 end * 1000 / v_len; if v_pieces <> trunc(v_pieces) then v_pieces := null; end if; end if; end if;
      if v_pieces <> trunc(v_pieces) then raise exception 'Enter whole pieces on line %', v_n using errcode = '22023'; end if;
      v_kg := case when v_pieces is not null then private.trade_kg(v_kgm, v_len, v_pieces) else v_kg end;
      v_bkg := private.trade_num(e, 'billed_kg', 'Weight', 0.001, 1000000, false);
      if v_bkg is not null and abs(v_bkg - v_kg) > v_kg * 0.5 then raise exception 'The weight on line % is more than 50 %% away from % kg. Check the scale reading.', v_n, trim_scale(v_kg) using errcode = '23514'; end if;
      if v_bkg is null and l.id is not null and v_pieces is not null and l.weight_basis = 'measured' then v_bkg := round(l.kg * v_pieces / l.qty, 3); v_basis := 'bundle';
      elsif v_bkg is not null then v_basis := 'measured'; else v_bkg := v_kg; v_basis := 'theoretical'; end if;
    end if;
    v_key := private.trade_line_key(pr.id, v_len);
    v_disc := coalesce(private.trade_num(e, 'discount_pct', 'Discount', 0, 100, false), 0);
    v_price := private.trade_price(c.unit_id, p_customer, v_class, p_site, pr, v_pieces, v_bkg, v_day);
    v_rate := (v_price ->> 'rate')::numeric; v_rb := v_price ->> 'basis'; v_src := case when v_price ? 'rule_id' then 'rule' end;
    if v_price ? 'problem' then v_prob := v_prob || jsonb_build_object('code', v_price ->> 'problem', 'text', case v_price ->> 'problem' when 'missing_price' then 'No approved price for ' || pr.sku else 'Two different prices apply to ' || pr.sku end); end if;
    -- A split line cannot dodge the single-piece rule: pieces are added over the whole document.
    select sum(case when coalesce(x ->> 'uom', 'piece') = 'piece' then (x ->> 'qty')::numeric else 2 end) into v_total_pieces from jsonb_array_elements(p_lines) x where x ->> 'product_id' = pr.id::text and coalesce(nullif(x ->> 'length_mm', '')::numeric, v_len) is not distinct from v_len;
    if pr.kind = 'profile' and v_pieces = 1 and v_total_pieces = 1 and (coalesce(private.trade_setting(c.unit_id, 'single_piece_always')::text::boolean, false) or v_rb is distinct from 'piece') then
      v_prob := v_prob || jsonb_build_object('code', 'single_piece', 'text', 'One piece of ' || pr.sku || ' needs a piece price from the Sales Manager');
    end if;
    if v_disc > v_limit then v_prob := v_prob || jsonb_build_object('code', 'discount', 'text', trim_scale(v_disc) || ' % discount is above your limit of ' || trim_scale(v_limit) || ' %'); end if;
    if v_rate is not null and v_price ? 'min_rate' and round(v_rate * (1 - v_disc / 100), 4) < round((v_price ->> 'min_rate')::numeric, 4) then v_prob := v_prob || jsonb_build_object('code', 'below_minimum', 'text', pr.sku || ' would sell below the minimum price'); end if;
    if v_rb in ('piece', 'metre', 'foot') and v_pieces is null then v_prob := v_prob || jsonb_build_object('code', 'length_needed', 'text', 'Enter the length of ' || pr.sku || ' to price it by the ' || v_rb); v_hard := true; end if;
    if jsonb_array_length(v_prob) > 0 and not v_hard then
      select * into a from public.trade_approvals x where x.unit_id = c.unit_id and x.kind in ('price', 'discount') and x.status = 'approved' and (x.expires_at is null or x.expires_at > now()) and p_approvals ? x.id::text
        and x.detail ->> 'key' = v_key and (x.detail ->> 'customer_id') is not distinct from p_customer::text and x.detail ->> 'site_id' = p_site::text and (x.detail ->> 'qty')::numeric is not distinct from coalesce(v_pieces, v_bkg) limit 1;
      if found then
        v_rate := coalesce((a.decision ->> 'rate')::numeric, v_rate); v_rb := coalesce(a.decision ->> 'basis', v_rb); v_disc := coalesce((a.decision ->> 'discount_pct')::numeric, v_disc); v_src := 'approval:' || a.id;
        if v_rate is not null then v_prob := '[]'::jsonb; end if;
      end if;
    end if;
    if v_treat is not null and v_treat <> 'none' and pr.gst_percent is null then v_prob := v_prob || jsonb_build_object('code', 'gst_missing', 'text', 'Record the GST rate of ' || pr.sku); v_hard := true; end if;
    if v_treat is not null and v_treat <> 'none' and pr.hsn_code is null then v_prob := v_prob || jsonb_build_object('code', 'hsn_missing', 'text', 'Record the HSN code of ' || pr.sku); v_hard := true; end if;
    v_g := case when coalesce(v_treat, 'none') = 'none' then 0 else coalesce(pr.gst_percent, 0) end;
    v_gross := case when v_rate is null then 0 else round(v_rate * case v_rb when 'kg' then v_bkg when 'piece' then v_pieces when 'unit' then v_pieces when 'metre' then v_pieces * v_len / 1000 when 'foot' then v_pieces * v_len / 304.8
      when 'bundle' then coalesce(v_bundles, v_pieces / nullif(pr.pieces_per_bundle, 0)) end, 2) end;
    if v_gross is null then v_prob := v_prob || jsonb_build_object('code', 'length_needed', 'text', 'Record the pieces per bundle of ' || pr.sku); v_hard := true; v_gross := 0; end if;
    v_da := round(v_gross * v_disc / 100, 2); v_tax := round((v_gross - v_da) * v_g / 100, 2);
    v_out := v_out || jsonb_build_object('line_no', v_n, 'key', v_key, 'product_id', pr.id, 'sku', pr.sku, 'name', pr.name, 'finish', pr.finish, 'colour', pr.colour, 'kind', pr.kind, 'length_mm', v_len, 'qty', v_pieces, 'uom', case when pr.kind = 'profile' then 'piece' else pr.uom end, 'requested', jsonb_build_object('qty', v_q, 'uom', v_uom),
      'kg', v_kg, 'billed_kg', v_bkg, 'weight_basis', v_basis, 'rate', round(v_rate, 4), 'rate_basis', v_rb, 'rate_source', v_src, 'price_rule_id', case when v_src = 'rule' then v_price ->> 'rule_id' end, 'discount_pct', v_disc, 'hsn_code', pr.hsn_code, 'gst_percent', v_g,
      'gross', v_gross, 'discount', v_da, 'taxable', v_gross - v_da, 'tax', v_tax, 'line_total', v_gross - v_da + v_tax, 'lot_id', l.id, 'problems', v_prob, 'approval_id', a.id, 'note', private.trade_txt(e, 'note', 'Line note', 1, 300, false), 'schedule', e -> 'schedule');
    v_all := v_all || (select coalesce(jsonb_agg(x || jsonb_build_object('line_no', v_n, 'key', v_key)), '[]'::jsonb) from jsonb_array_elements(v_prob) x);
  end loop;
  for e in select value from jsonb_array_elements(coalesce(p_charges, '[]'::jsonb)) loop
    v_n := v_n + 1; v_code := private.trade_txt(e, 'kind', 'Charge', 3, 20);
    if v_code not in ('cutting', 'packaging', 'handling', 'loading', 'transport', 'finishing', 'other') then raise exception 'Choose a listed charge' using errcode = '22023'; end if;
    v_label := coalesce(private.trade_txt(e, 'label', 'Charge name', 2, 80, false), initcap(v_code) || ' charge');
    v_gross := round(private.trade_num(e, 'amount', v_label, 0.01, 10000000), 2);
    -- Charges carry the highest GST rate of the goods they serve, unless the unit has set one.
    v_g := case when coalesce(v_treat, 'none') = 'none' then 0 else coalesce(private.trade_setting(c.unit_id, 'charge_gst_percent')::text::numeric, (select max((x ->> 'gst_percent')::numeric) from jsonb_array_elements(v_out) x), 0) end;
    v_tax := round(v_gross * v_g / 100, 2);
    v_out := v_out || jsonb_build_object('line_no', v_n, 'kind', 'charge', 'charge', v_code, 'name', v_label, 'qty', 1, 'uom', 'charge', 'rate', v_gross, 'rate_basis', 'unit', 'rate_source', 'charge', 'discount_pct', 0, 'hsn_code', private.trade_setting(c.unit_id, 'charge_sac') #>> '{}', 'gst_percent', v_g, 'gross', v_gross, 'discount', 0, 'taxable', v_gross, 'tax', v_tax, 'line_total', v_gross + v_tax, 'problems', '[]'::jsonb);
  end loop;
  -- GST is worked out once per rate on the summed taxable value, then split.
  with g as (select (x ->> 'gst_percent')::numeric r, sum((x ->> 'taxable')::numeric) t from jsonb_array_elements(v_out) x group by 1), t as (select coalesce(sum(round(t * r / 100, 2)), 0) tax, coalesce(sum(round(t * r / 200, 2)), 0) half from g)
  select jsonb_build_object('subtotal', sum((x ->> 'gross')::numeric) filter (where x ->> 'kind' <> 'charge'), 'discount_total', sum((x ->> 'discount')::numeric), 'charges_total', coalesce(sum((x ->> 'gross')::numeric) filter (where x ->> 'kind' = 'charge'), 0), 'taxable', sum((x ->> 'taxable')::numeric),
    'cgst', case when v_treat in ('cgst_sgst', 'cgst_utgst') then (select half from t) else 0 end, 'sgst', case when v_treat in ('cgst_sgst', 'cgst_utgst') then (select tax - half from t) else 0 end, 'igst', case when v_treat = 'igst' then (select tax from t) else 0 end,
    'grand_total', sum((x ->> 'taxable')::numeric) + (select tax from t), 'kg', coalesce(sum((x ->> 'billed_kg')::numeric), 0), 'pieces', coalesce(sum((x ->> 'qty')::numeric) filter (where x ->> 'kind' = 'profile'), 0)) into v_totals from jsonb_array_elements(v_out) x;
  return jsonb_build_object('lines', v_out, 'totals', v_totals, 'problems', v_all, 'blocked', v_hard, 'treatment', v_treat, 'place_of_supply', v_t ->> 'state', 'price_class', v_class, 'discount_limit', v_limit,
    'fingerprint', md5(jsonb_build_array(p_customer, p_site, v_out, v_totals)::text));
end $$;

create function private.trade_put_lines(d public.trade_docs, p_priced jsonb) returns void language plpgsql security definer set search_path = public, private as $$
declare x jsonb; t jsonb := p_priced -> 'totals';
begin
  delete from public.trade_doc_lines where doc_id = d.id;
  for x in select value from jsonb_array_elements(p_priced -> 'lines') loop
    insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, description, length_mm, qty, uom, kg, billed_kg, weight_basis, rate, rate_basis, rate_source, price_rule_id, discount_pct, hsn_code, gst_percent, gross_amount, discount_amount, taxable, tax, line_total, status, data)
    values (d.company_id, d.id, (x ->> 'line_no')::integer, (x ->> 'product_id')::uuid, (x ->> 'lot_id')::uuid, coalesce(x ->> 'note', case when x ->> 'kind' = 'charge' then x ->> 'name' end), (x ->> 'length_mm')::numeric, (x ->> 'qty')::numeric, x ->> 'uom', (x ->> 'kg')::numeric, (x ->> 'billed_kg')::numeric, x ->> 'weight_basis',
      (x ->> 'rate')::numeric, x ->> 'rate_basis', x ->> 'rate_source', (x ->> 'price_rule_id')::uuid, (x ->> 'discount_pct')::numeric, x ->> 'hsn_code', (x ->> 'gst_percent')::numeric, (x ->> 'gross')::numeric, (x ->> 'discount')::numeric, (x ->> 'taxable')::numeric, (x ->> 'tax')::numeric, (x ->> 'line_total')::numeric,
      case when x ->> 'kind' = 'charge' then 'charge' else 'open' end, jsonb_strip_nulls(jsonb_build_object('requested', x -> 'requested', 'problems', case when jsonb_array_length(x -> 'problems') > 0 then x -> 'problems' end, 'schedule', x -> 'schedule', 'charge', x ->> 'charge')));
  end loop;
  update public.trade_docs set subtotal = (t ->> 'subtotal')::numeric, discount_total = (t ->> 'discount_total')::numeric, charges_total = (t ->> 'charges_total')::numeric, taxable = (t ->> 'taxable')::numeric, cgst = (t ->> 'cgst')::numeric, sgst = (t ->> 'sgst')::numeric, igst = (t ->> 'igst')::numeric,
    grand_total = (t ->> 'grand_total')::numeric, tax_treatment = p_priced ->> 'treatment', place_of_supply = p_priced ->> 'place_of_supply' where id = d.id;
end $$;

-- Asks for every price or discount decision a priced document needs. One approval per product and length.
create function private.trade_ask_prices(c private.trade_ctx, p_site uuid, p_customer uuid, p_doc uuid, p_priced jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare x jsonb; v_ids jsonb := '[]'::jsonb; v_id uuid; v_kind text; v_who text; v_text text;
begin
  select coalesce(nullif(company_name, ''), customer_name) into v_who from public.trade_customers where id = p_customer;
  for x in select value from jsonb_array_elements(p_priced -> 'lines') where jsonb_array_length(value -> 'problems') > 0 loop
    v_kind := case when (select bool_and(y ->> 'code' = 'discount') from jsonb_array_elements(x -> 'problems') y) then 'discount' else 'price' end;
    select string_agg(y ->> 'text', '; ') into v_text from jsonb_array_elements(x -> 'problems') y;
    v_id := private.trade_ask(c, v_kind, p_site, p_doc, null, (x ->> 'sku') || coalesce(' ' || trim_scale((x ->> 'length_mm')::numeric) || ' mm', '') || ' for ' || coalesce(v_who, 'a counter customer'), coalesce(p_reason, v_text), (x ->> 'taxable')::numeric,
      jsonb_build_object('key', x ->> 'key', 'customer_id', p_customer, 'site_id', p_site, 'qty', coalesce(x -> 'qty', x -> 'billed_kg'), 'product_id', x -> 'product_id', 'sku', x ->> 'sku', 'length_mm', x -> 'length_mm', 'billed_kg', x -> 'billed_kg', 'gst_percent', x -> 'gst_percent',
        'reference_rate', x -> 'rate', 'reference_basis', x -> 'rate_basis', 'discount_pct', x -> 'discount_pct', 'problems', x -> 'problems'), x ->> 'key', coalesce(private.trade_setting(c.unit_id, 'price_approval_hours')::text::integer, 48));
    v_ids := v_ids || to_jsonb(v_id::text);
    if exists (select 1 from jsonb_array_elements(x -> 'problems') y where y ->> 'code' in ('single_piece', 'missing_price', 'price_conflict')) then
      perform private.trade_alert(c, 'single_piece_price', p_site, p_doc, 'Price needed: ' || (x ->> 'sku'), v_text, 'price:' || v_id);
    else perform private.trade_alert(c, 'discount_approval', p_site, p_doc, 'Approval needed: ' || (x ->> 'sku'), v_text, 'price:' || v_id); end if;
  end loop;
  return v_ids;
end $$;

-- ------------------------------------------------------------------ credit
create function private.trade_credit(c private.trade_ctx, p_customer uuid, p_due numeric) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare t public.trade_customer_terms; v_out numeric; v_late integer;
begin
  select * into t from public.trade_customer_terms where unit_id = c.unit_id and customer_id = p_customer;
  v_out := private.trade_outstanding(c.unit_id, p_customer);
  select count(*) into v_late from public.trade_docs d where d.unit_id = c.unit_id and d.customer_id = p_customer and d.doc_type = 'invoice' and d.status = 'posted' and private.trade_due(d) > 0 and d.due_at < now();
  return jsonb_build_object('limit', t.credit_limit, 'days', t.credit_days, 'outstanding', v_out, 'overdue_invoices', v_late, 'ok', t.credit_limit is not null and not t.credit_blocked and v_out + p_due <= t.credit_limit,
    'reason', case when t.credit_limit is null then 'No credit limit is approved for this customer' when t.credit_blocked then 'Credit is blocked for this customer' when v_out + p_due > t.credit_limit then 'Outstanding would be ' || trim_scale(v_out + p_due) || ' against a limit of ' || trim_scale(t.credit_limit) end);
end $$;

-- ------------------------------------------------------------------ stock choice: open bundles first, then the oldest
create function private.trade_allocate(c private.trade_ctx, p_site uuid, pr public.trade_products, p_length numeric, p_qty numeric, p_lot uuid) returns table (lot_id uuid, take numeric)
language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; v_need numeric := p_qty; v_free numeric;
begin
  for l in select x.* from public.trade_lots x where x.unit_id = c.unit_id and x.site_id = p_site and x.product_id = pr.id and x.qty > 0 and x.status = 'available' and x.length_mm is not distinct from p_length
      and (p_lot is null or x.id = p_lot) and not private.trade_frozen(x.location_id) order by (x.qty < x.qty_original) desc, x.received_on, x.lot_code for update loop
    exit when v_need <= 0;
    v_free := l.qty - private.trade_open_reserved(l.id);
    if v_free <= 0 then continue; end if;
    lot_id := l.id; take := least(v_free, v_need); v_need := v_need - take; return next;
  end loop;
end $$;

create function private.trade_lock_site(p_site uuid) returns void language sql security definer set search_path = pg_catalog as $$ select pg_advisory_xact_lock(hashtextextended('trade_site:' || p_site, 0)) $$;

-- ------------------------------------------------------------------ money
create function private.trade_pay(c private.trade_ctx, p_site uuid, p_customer uuid, p_party text, p_doc uuid, p_kind text, p_mode text, p_amount numeric, p_reference text, p_note text) returns uuid
language plpgsql security definer set search_path = public, private as $$
declare v_id uuid; d public.trade_docs; v_bank text := case p_mode when 'cash' then 'Cash' when 'upi' then 'UPI collections' else 'Bank' end;
begin
  perform private.trade_check_day(p_site);
  if p_amount <= 0 or p_amount <> round(p_amount, 2) then raise exception 'Enter the amount in rupees and paise' using errcode = '22023'; end if;
  if p_mode in ('upi', 'bank', 'cheque') and nullif(btrim(coalesce(p_reference, '')), '') is null then raise exception 'Enter the % reference', case p_mode when 'upi' then 'UPI' when 'bank' then 'bank' else 'cheque' end using errcode = '22023'; end if;
  if p_doc is not null then
    select * into d from public.trade_docs where id = p_doc and unit_id = c.unit_id and doc_type = 'invoice' for update;
    if not found or d.status <> 'posted' then raise exception 'Choose a posted invoice' using errcode = '23514'; end if;
    if p_kind <> 'refund' and p_amount > private.trade_due(d) then raise exception '% has only % due', d.doc_no, private.trade_due(d) using errcode = '23514'; end if;
  end if;
  if p_kind = 'allocation' and p_amount > private.trade_on_account(c.unit_id, p_customer) then raise exception 'The customer has only % on account', private.trade_on_account(c.unit_id, p_customer) using errcode = '23514'; end if;
  insert into public.trade_payments(company_id, unit_id, site_id, customer_id, party_name, doc_id, kind, mode, amount, reference, note, business_date, recorded_by)
  values (c.company_id, c.unit_id, p_site, p_customer, p_party, p_doc, p_kind, p_mode, p_amount, nullif(btrim(p_reference), ''), p_note, private.business_today(), c.actor_id) returning id into v_id;
  if p_doc is not null and p_kind <> 'refund' then update public.trade_docs set paid_total = paid_total + p_amount where id = p_doc; end if;
  if p_kind = 'receipt' and p_mode <> 'credit_note' then perform private.trade_finpost(c, p_doc, 'receipt', p_amount, jsonb_build_array(jsonb_build_object('ledger', v_bank, 'dr', p_amount), jsonb_build_object('ledger', case when p_doc is null then 'Customer advances' else 'Trade debtors' end, 'cr', p_amount)), v_id);
  elsif p_kind = 'allocation' then perform private.trade_finpost(c, p_doc, 'advance_adjusted', p_amount, jsonb_build_array(jsonb_build_object('ledger', 'Customer advances', 'dr', p_amount), jsonb_build_object('ledger', 'Trade debtors', 'cr', p_amount)), v_id);
  elsif p_kind = 'refund' then perform private.trade_finpost(c, p_doc, 'refund', p_amount, jsonb_build_array(jsonb_build_object('ledger', case when p_doc is null then 'Customer advances' else 'Trade debtors' end, 'dr', p_amount), jsonb_build_object('ledger', v_bank, 'cr', p_amount)), v_id); end if;
  return v_id;
end $$;

-- ------------------------------------------------------------------ invoice posting: the only place a sale leaves stock
-- p_draw: [{line_no, reservation_id | null}] is built by the caller; reserved lots are consumed, otherwise stock is chosen here.
create function private.trade_invoice_post(c private.trade_ctx, d public.trade_docs, p_order uuid) returns public.trade_docs
language plpgsql security definer set search_path = public, private as $$
declare r public.trade_doc_lines; pr public.trade_products; x record; v_need numeric; v_kg numeric; v_cost jsonb; v_line_cost numeric; v_total numeric := 0; v_complete boolean := true; v_reason text; l public.trade_lots; v_take numeric; v_ledger text;
begin
  v_reason := d.doc_no || ' sold';
  for r in select * from public.trade_doc_lines where doc_id = d.id and status <> 'charge' order by line_no loop
    select * into pr from public.trade_products where id = r.product_id;
    if r.qty is null or r.qty <= 0 then raise exception 'Enter the pieces of % that leave the counter', pr.sku using errcode = '23514'; end if;
    v_need := r.qty; v_line_cost := 0;
    if r.parent_line_id is not null then
      for x in select v.* from public.trade_reservations v where v.line_id = r.parent_line_id and v.status in ('picked', 'staged') order by v.status desc, v.created_at for update loop
        exit when v_need <= 0;
        v_take := least(v_need, x.qty);
        if v_take < x.qty then
          update public.trade_reservations set qty = qty - v_take where id = x.id;
        else update public.trade_reservations set status = 'consumed' where id = x.id; end if;
        select * into l from public.trade_lots where id = x.lot_id for update;
        v_kg := case when v_take = l.qty then l.kg else round(l.kg * v_take / l.qty, 3) end;
        perform private.trade_post(c, 'sales_issue', l.id, -v_take, -v_kg, v_reason, jsonb_build_object('doc_id', d.id, 'line_id', r.id));
        v_cost := private.trade_cost_out(c, pr.id, private.trade_basis_qty(pr, v_take, v_kg)); v_line_cost := v_line_cost + (v_cost ->> 'value')::numeric; v_complete := v_complete and (v_cost ->> 'complete')::boolean; v_need := v_need - v_take;
      end loop;
      if v_need > 0 then raise exception 'Pick % more of % before invoicing', trim_scale(v_need), pr.sku using errcode = '23514'; end if;
      update public.trade_doc_lines set qty_invoiced = qty_invoiced + r.qty where id = r.parent_line_id;
    else
      for x in select * from private.trade_allocate(c, d.site_id, pr, r.length_mm, r.qty, r.lot_id) loop
        select * into l from public.trade_lots where id = x.lot_id;
        v_kg := case when x.take = l.qty then l.kg else round(l.kg * x.take / l.qty, 3) end;
        perform private.trade_post(c, 'sales_issue', l.id, -x.take, -v_kg, v_reason, jsonb_build_object('doc_id', d.id, 'line_id', r.id));
        v_cost := private.trade_cost_out(c, pr.id, private.trade_basis_qty(pr, x.take, v_kg)); v_line_cost := v_line_cost + (v_cost ->> 'value')::numeric; v_complete := v_complete and (v_cost ->> 'complete')::boolean; v_need := v_need - x.take;
      end loop;
      if v_need > 0 then raise exception 'Only % of % % is free at this site', trim_scale(r.qty - v_need), pr.sku, coalesce(trim_scale(r.length_mm) || ' mm', '') using errcode = '23514'; end if;
    end if;
    update public.trade_doc_lines set cost_amount = case when v_complete then round(v_line_cost, 2) end where id = r.id; v_total := v_total + v_line_cost;
  end loop;
  update public.trade_docs set cost_total = round(v_total, 2), cost_complete = v_complete, posted_at = clock_timestamp(), posted_by = c.actor_id where id = d.id returning * into d;
  v_ledger := case d.tax_treatment when 'cgst_utgst' then 'Output UTGST' else 'Output SGST' end;
  perform private.trade_finpost(c, d.id, 'sale', d.grand_total, jsonb_build_array(jsonb_build_object('ledger', 'Trade debtors', 'dr', d.grand_total), jsonb_build_object('ledger', 'Sales', 'cr', d.taxable), jsonb_build_object('ledger', 'Output CGST', 'cr', d.cgst), jsonb_build_object('ledger', v_ledger, 'cr', d.sgst), jsonb_build_object('ledger', 'Output IGST', 'cr', d.igst)));
  if d.cost_total > 0 then perform private.trade_finpost(c, d.id, 'cost_of_goods_sold', d.cost_total, jsonb_build_array(jsonb_build_object('ledger', 'Cost of goods sold', 'dr', d.cost_total), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', d.cost_total))); end if;
  return d;
end $$;

create function private.trade_take_payments(c private.trade_ctx, d public.trade_docs, p jsonb, p_approvals jsonb) returns public.trade_docs
language plpgsql security definer set search_path = public, private as $$
declare e jsonb; v_mode text; v_due numeric; v_credit jsonb; t public.trade_customer_terms; a public.trade_approvals;
begin
  for e in select value from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) loop
    v_mode := private.trade_txt(e, 'mode', 'Payment mode', 3, 12);
    if v_mode not in ('cash', 'upi', 'bank', 'cheque', 'on_account') then raise exception 'Choose the payment mode' using errcode = '22023'; end if;
    perform private.trade_pay(c, d.site_id, d.customer_id, d.party_name, d.id, case when v_mode = 'on_account' then 'allocation' else 'receipt' end, v_mode, private.trade_num(e, 'amount', 'Amount', 0.01, 100000000), private.trade_txt(e, 'reference', 'Reference', 2, 120, false), null);
  end loop;
  select * into d from public.trade_docs where id = d.id; v_due := private.trade_due(d);
  if v_due > 0 then
    if not coalesce((p ->> 'credit')::boolean, false) then raise exception '% is still unpaid. Take the payment, or mark the balance as credit.', v_due using errcode = '23514'; end if;
    if d.customer_id is null then raise exception 'Credit needs a saved customer' using errcode = '23514'; end if;
    -- The new invoice is already part of the outstanding figure.
    v_credit := private.trade_credit(c, d.customer_id, 0);
    if not (v_credit ->> 'ok')::boolean then
      select * into a from public.trade_approvals where unit_id = c.unit_id and kind = 'credit' and status = 'approved' and p_approvals ? id::text and detail ->> 'customer_id' = d.customer_id::text and amount >= v_due and (expires_at is null or expires_at > now()) limit 1;
      if not found then
        raise exception 'Credit approval is needed: %', v_credit ->> 'reason' using errcode = '23514', hint = 'credit';
      end if;
      update public.trade_approvals set status = 'used' where id = a.id;
      update public.trade_docs set data = data || jsonb_build_object('credit_approval_id', a.id) where id = d.id;
    end if;
    select * into t from public.trade_customer_terms where unit_id = c.unit_id and customer_id = d.customer_id;
    update public.trade_docs set due_at = ((private.business_today() + coalesce(t.credit_days, 0) + 1)::timestamp at time zone 'Asia/Kolkata') where id = d.id;
  end if;
  update public.trade_approvals set status = 'used' where unit_id = c.unit_id and status = 'approved' and kind in ('price', 'discount') and p_approvals ? id::text;
  select * into d from public.trade_docs where id = d.id;
  return d;
end $$;

create function private.trade_cmd_sale(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare s public.trade_sites; k public.trade_customers; d public.trade_docs; o public.trade_docs; v_priced jsonb; v_customer uuid; v_appr jsonb := coalesce(p -> 'approvals', '[]'::jsonb); v_party text; v_ids jsonb; v_due numeric; v_id uuid; r public.trade_doc_lines; e jsonb; v_text text; v_reason text; m record; v_paid numeric; n integer := 0; pr public.trade_products;
begin
  if p_command = 'sale.request' and p ->> 'order_id' is not null then
    -- The prices of an order are settled; only the credit for its next bill can need approval.
    o := private.trade_doc_row(c, private.trade_uid(p, 'order_id', 'an order'), array['order']); perform private.trade_need(c, 'sell', o.site_id); v_due := private.trade_num(p, 'credit_amount', 'Credit amount', 0.01, 100000000);
    if o.status not in ('confirmed', 'partly_fulfilled') then raise exception '% is closed', o.doc_no using errcode = '23514'; end if;
    if v_due > o.grand_total then raise exception 'The credit cannot exceed the order' using errcode = '23514'; end if;
    if (private.trade_credit(c, o.customer_id, v_due) ->> 'ok')::boolean then raise exception 'This sale needs no approval' using errcode = '23514'; end if;
    v_id := private.trade_ask(c, 'credit', o.site_id, null, null, 'Credit of ' || v_due || ' for ' || o.party_name || ' on ' || o.doc_no, coalesce(private.trade_txt(p, 'reason', 'Reason', 3, 300, false), private.trade_credit(c, o.customer_id, v_due) ->> 'reason'), v_due, jsonb_build_object('customer_id', o.customer_id, 'order', o.doc_no), null, 24);
    perform private.trade_alert(c, 'credit_limit', o.site_id, o.id, 'Credit approval needed', private.trade_credit(c, o.customer_id, v_due) ->> 'reason', 'price:' || v_id);
    return jsonb_build_object('approvals', jsonb_build_array(v_id::text), 'message', 'Sent for approval. Complete the bill once it is approved.');
  end if;
  if p_command in ('sale.preview', 'sale.request', 'sale.post') then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the counter')); perform private.trade_need(c, 'sell', s.id);
    if not s.can_sell then raise exception 'Sales are not made from %. Transfer the stock to a sale point first.', s.name using errcode = '23514'; end if;
    v_customer := private.trade_uid(p, 'customer_id', 'a customer', false); if v_customer is not null then k := private.trade_customer_check(c, v_customer); end if;
    v_priced := private.trade_price_doc(c, v_customer, s.id, p -> 'lines', p -> 'charges', v_appr);
    if p_command = 'sale.preview' then
      return v_priced || jsonb_build_object('stock', (select jsonb_agg(jsonb_build_object('line_no', x -> 'line_no', 'free', (select coalesce(sum(l.qty - private.trade_open_reserved(l.id)), 0) from public.trade_lots l where l.unit_id = c.unit_id and l.site_id = s.id and l.product_id = (x ->> 'product_id')::uuid and l.status = 'available' and l.qty > 0
          and l.length_mm is not distinct from (x ->> 'length_mm')::numeric), 'location', (select t.code from public.trade_lots l join public.trade_locations t on t.id = l.location_id where l.unit_id = c.unit_id and l.site_id = s.id and l.product_id = (x ->> 'product_id')::uuid and l.status = 'available' and l.length_mm is not distinct from (x ->> 'length_mm')::numeric
          order by (l.qty < l.qty_original) desc, l.received_on limit 1))) from jsonb_array_elements(v_priced -> 'lines') x where x ->> 'kind' <> 'charge'),
        'credit', case when v_customer is not null then private.trade_credit(c, v_customer, (v_priced #>> '{totals,grand_total}')::numeric) || jsonb_build_object('on_account', private.trade_on_account(c.unit_id, v_customer)) end);
    end if;
    if (v_priced ->> 'blocked')::boolean then raise exception '%', (select string_agg(distinct x ->> 'text', '. ') from jsonb_array_elements(v_priced -> 'problems') x) using errcode = '23514'; end if;
    if p_command = 'sale.request' then
      v_ids := private.trade_ask_prices(c, s.id, v_customer, null, v_priced, private.trade_txt(p, 'reason', 'Reason', 3, 300, false));
      v_due := private.trade_num(p, 'credit_amount', 'Credit amount', 0, 100000000, false);
      if v_due > 0 and v_customer is not null and not (private.trade_credit(c, v_customer, v_due) ->> 'ok')::boolean then
        v_id := private.trade_ask(c, 'credit', s.id, null, null, 'Credit of ' || v_due || ' for ' || coalesce(nullif(k.company_name, ''), k.customer_name), coalesce(private.trade_txt(p, 'reason', 'Reason', 3, 300, false), private.trade_credit(c, v_customer, v_due) ->> 'reason'), v_due, jsonb_build_object('customer_id', v_customer), null, 24);
        v_ids := v_ids || to_jsonb(v_id::text);
        perform private.trade_alert(c, 'credit_limit', s.id, null, 'Credit approval needed', private.trade_credit(c, v_customer, v_due) ->> 'reason', 'price:' || v_id);
      end if;
      if jsonb_array_length(v_ids) = 0 then raise exception 'This sale needs no approval' using errcode = '23514'; end if;
      return jsonb_build_object('approvals', v_ids, 'message', 'Sent for approval. Complete the sale once it is approved.');
    end if;
    if jsonb_array_length(v_priced -> 'problems') > 0 then raise exception 'Approval is needed first: %', (select string_agg(distinct x ->> 'text', '. ') from jsonb_array_elements(v_priced -> 'problems') x) using errcode = '23514', hint = 'price'; end if;
    perform private.trade_need_entity(c); perform private.trade_check_day(s.id); perform private.trade_lock_site(s.id);
    if p ->> 'fingerprint' is distinct from v_priced ->> 'fingerprint' then raise exception 'The price or weight changed. Review the bill again.' using errcode = '23514', hint = 'review'; end if;
    v_party := coalesce(nullif(k.company_name, ''), k.customer_name, private.trade_txt(p, 'party_name', 'Customer name', 2, 160));
    d := private.trade_doc_new(c, 'invoice', s.id, 'posted', jsonb_strip_nulls(jsonb_build_object('customer_id', v_customer, 'party_name', v_party, 'party_phone', coalesce(k.phone, private.trade_txt(p, 'party_phone', 'Phone', 6, 20, false)), 'source_kind', 'counter', 'note', private.trade_txt(p, 'note', 'Note', 2, 500, false),
      'data', jsonb_build_object('party', jsonb_build_object('gstin', k.gst_number, 'address', coalesce(k.billing_address, p ->> 'party_address'), 'state', v_priced ->> 'place_of_supply'), 'handover', 'pending', 'price_class', v_priced ->> 'price_class', 'approvals', v_appr))));
    perform private.trade_sop(c, 'counter_sale', d.id, p);
    perform private.trade_put_lines(d, v_priced);
    select * into d from public.trade_docs where id = d.id;
    d := private.trade_invoice_post(c, d, null);
    d := private.trade_take_payments(c, d, p, v_appr);
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'total', d.grand_total, 'due', private.trade_due(d), 'message', d.doc_no || ' posted. Hand the material over against the bill.');
  elsif p_command = 'sale.handover' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an invoice'), array['invoice']); perform private.trade_need(c, case when private.trade_can(c, 'dispatch', d.site_id) then 'dispatch' else 'sell' end, d.site_id);
    if d.status <> 'posted' then raise exception '% is cancelled', d.doc_no using errcode = '23514'; end if;
    if d.data ->> 'handover' <> 'pending' then raise exception '% was already handed over', d.doc_no using errcode = '23514'; end if;
    perform private.trade_sop(c, 'dispatch', d.id, p);
    o := private.trade_doc_new(c, 'challan', d.site_id, 'ready', jsonb_strip_nulls(jsonb_build_object('customer_id', d.customer_id, 'party_name', d.party_name, 'party_phone', d.party_phone, 'parent_id', d.id, 'source_ref', d.doc_no, 'note', private.trade_txt(p, 'note', 'Note', 2, 500, false),
      'data', jsonb_strip_nulls(jsonb_build_object('mode', case when coalesce(p ->> 'mode', 'pickup') = 'delivery' then 'delivery' else 'pickup' end, 'vehicle', private.trade_txt(p, 'vehicle', 'Vehicle', 4, 20, coalesce(p ->> 'mode', 'pickup') = 'delivery'), 'driver', private.trade_txt(p, 'driver', 'Driver', 2, 80, false), 'eway_bill', private.trade_txt(p, 'eway_bill', 'E-way bill', 4, 40, false),
        'transporter', private.trade_txt(p, 'transporter', 'Transporter', 2, 120, false), 'lr_number', private.trade_txt(p, 'lr_number', 'LR number', 2, 60, false), 'collected_by', private.trade_txt(p, 'collected_by', 'Collected by', 2, 120))))));
    for r in select * from public.trade_doc_lines where doc_id = d.id and status <> 'charge' order by line_no loop
      n := n + 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, uom, kg, billed_kg, hsn_code, status) values (c.company_id, o.id, n, r.product_id, r.id, r.length_mm, r.qty, r.uom, r.kg, r.billed_kg, r.hsn_code, 'dispatched');
      update public.trade_doc_lines set qty_dispatched = r.qty where id = r.id;
      if r.parent_line_id is not null then update public.trade_doc_lines set qty_dispatched = qty_dispatched + r.qty where id = r.parent_line_id; end if;
    end loop;
    update public.trade_docs set status = 'dispatched', posted_at = clock_timestamp(), posted_by = c.actor_id where id = o.id;
    if coalesce(p ->> 'mode', 'pickup') <> 'delivery' then update public.trade_docs set status = 'delivered', closed_at = clock_timestamp() where id = o.id; end if;
    update public.trade_docs set data = data || jsonb_build_object('handover', 'done', 'challan_id', o.id) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'dispatch:' || d.id);
    return jsonb_build_object('id', o.id, 'doc_no', o.doc_no, 'message', o.doc_no || ' issued. Stock was already deducted when ' || d.doc_no || ' was posted.');
  elsif p_command = 'challan.deliver' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a challan'), array['challan']); perform private.trade_need(c, 'dispatch', d.site_id);
    update public.trade_docs set status = 'delivered', closed_at = clock_timestamp(), data = data || jsonb_build_object('received_by', private.trade_txt(p, 'received_by', 'Received by', 2, 120)) where id = d.id;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' delivered');
  elsif p_command = 'sale.cancel' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an invoice'), array['invoice']); perform private.trade_need(c, 'reverse', d.site_id); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    if d.status <> 'posted' then raise exception '% is already cancelled', d.doc_no using errcode = '23514'; end if;
    if d.credited_total > 0 or exists (select 1 from public.trade_docs x where x.parent_id = d.id and x.doc_type = 'customer_return' and x.status <> 'cancelled') then raise exception '% has returns; raise a credit note instead', d.doc_no using errcode = '23514'; end if;
    v_id := private.trade_ask(c, 'reversal', d.site_id, d.id, null, 'Cancel ' || d.doc_no, v_reason, d.grand_total, '{}'::jsonb);
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'message', 'Cancellation of ' || d.doc_no || ' sent for approval');
  end if;
  raise exception 'Unknown sales command' using errcode = '22023';
end $$;

-- Puts every piece back into the bundle it came from; money already taken becomes credit on account (or a cash refund for a walk-in).
create function private.trade_sale_reverse(c private.trade_ctx, d public.trade_docs, p_approval uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, private as $$
declare m public.trade_movements; r public.trade_doc_lines; pr public.trade_products; v_paid numeric := d.paid_total; v_mode text;
begin
  if exists (select 1 from public.trade_docs x where x.parent_id = d.id and x.doc_type = 'customer_return' and x.status <> 'cancelled') then raise exception '% has returns and cannot be cancelled', d.doc_no using errcode = '23514'; end if;
  perform private.trade_lock_site(d.site_id);
  for m in select * from public.trade_movements where doc_id = d.id and movement_type = 'sales_issue' order by posted_at loop
    perform private.trade_post(c, 'reversal', m.lot_id, -m.qty_delta, -m.kg_delta, p_reason, jsonb_build_object('doc_id', d.id, 'line_id', m.line_id, 'reverses_id', m.id, 'approval_id', p_approval, 'status', 'available') || case when m.qty_after = 0 then jsonb_build_object('location_id', m.from_location_id) else '{}'::jsonb end);
  end loop;
  for r in select * from public.trade_doc_lines where doc_id = d.id and status <> 'charge' loop
    select * into pr from public.trade_products where id = r.product_id;
    perform private.trade_cost_in(c, r.product_id, (select sum(private.trade_basis_qty(pr, -x.qty_delta, -x.kg_delta)) from public.trade_movements x where x.line_id = r.id and x.movement_type = 'sales_issue'), r.cost_amount, d.id);
    if r.parent_line_id is not null then update public.trade_doc_lines set qty_invoiced = qty_invoiced - r.qty, qty_dispatched = greatest(qty_dispatched - r.qty_dispatched, 0) where id = r.parent_line_id; end if;
  end loop;
  perform private.trade_finpost(c, d.id, 'sale_cancelled', d.grand_total, jsonb_build_array(jsonb_build_object('ledger', 'Sales', 'dr', d.taxable), jsonb_build_object('ledger', 'Output CGST', 'dr', d.cgst), jsonb_build_object('ledger', case d.tax_treatment when 'cgst_utgst' then 'Output UTGST' else 'Output SGST' end, 'dr', d.sgst), jsonb_build_object('ledger', 'Output IGST', 'dr', d.igst), jsonb_build_object('ledger', 'Trade debtors', 'cr', d.grand_total)));
  if d.cost_total > 0 then perform private.trade_finpost(c, d.id, 'cost_of_goods_reversed', d.cost_total, jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', d.cost_total), jsonb_build_object('ledger', 'Cost of goods sold', 'cr', d.cost_total))); end if;
  if v_paid > 0 then
    if d.customer_id is not null then
      perform private.trade_pay(c, d.site_id, d.customer_id, d.party_name, null, 'receipt', 'credit_note', v_paid, d.doc_no, 'Money kept on account from ' || d.doc_no);
      perform private.trade_finpost(c, d.id, 'advance_from_cancelled_sale', v_paid, jsonb_build_array(jsonb_build_object('ledger', 'Trade debtors', 'dr', v_paid), jsonb_build_object('ledger', 'Customer advances', 'cr', v_paid)));
    else
      perform private.trade_pay(c, d.site_id, null, d.party_name, d.id, 'refund', 'cash', v_paid, null, 'Refund for cancelled ' || d.doc_no);
    end if;
  end if;
  update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), data = data || jsonb_build_object('cancel_reason', p_reason, 'cancel_approval_id', p_approval) where id = d.id;
  update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp() where parent_id = d.id and doc_type = 'challan' and status = 'ready';
  if d.parent_id is not null then perform private.trade_order_refresh(d.parent_id); end if;
end $$;

-- ------------------------------------------------------------------ quotations, proformas, orders
create function private.trade_order_refresh(p_order uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare o public.trade_docs; v_all boolean; v_any boolean; v_new text;
begin
  select * into o from public.trade_docs where id = p_order and doc_type = 'order' for update;
  if not found or o.status = 'cancelled' then return; end if;
  update public.trade_doc_lines l set qty_reserved = coalesce(x.a, 0), qty_picked = coalesce(x.p, 0) from (select y.id, sum(r.qty) filter (where r.status in ('active', 'picked', 'staged')) a, sum(r.qty) filter (where r.status in ('picked', 'staged')) p from public.trade_doc_lines y left join public.trade_reservations r on r.line_id = y.id where y.doc_id = p_order group by y.id) x where x.id = l.id;
  select bool_and(qty_invoiced >= qty), bool_or(qty_invoiced > 0) into v_all, v_any from public.trade_doc_lines where doc_id = p_order and status <> 'charge';
  v_new := case when v_all then 'fulfilled' when v_any then 'partly_fulfilled' else 'confirmed' end;
  if v_new <> o.status then update public.trade_docs set status = v_new, closed_at = case when v_new = 'fulfilled' then clock_timestamp() end where id = p_order; end if;
end $$;

create function private.trade_reserve(c private.trade_ctx, o public.trade_docs, p_hours integer) returns numeric
language plpgsql security definer set search_path = public, private as $$
declare r public.trade_doc_lines; pr public.trade_products; x record; v_need numeric; v_done numeric := 0; v_hours integer := coalesce(p_hours, private.trade_setting(c.unit_id, 'reservation_hours')::text::integer);
begin
  perform private.trade_lock_site(o.site_id);
  for r in select * from public.trade_doc_lines where doc_id = o.id and status <> 'charge' order by line_no loop
    v_need := r.qty - r.qty_invoiced - coalesce((select sum(qty) from public.trade_reservations where line_id = r.id and (status in ('picked', 'staged') or (status = 'active' and (expires_at is null or expires_at > now())))), 0);
    if coalesce(v_need, 0) <= 0 then continue; end if;
    select * into pr from public.trade_products where id = r.product_id;
    for x in select * from private.trade_allocate(c, o.site_id, pr, r.length_mm, v_need, null) loop
      insert into public.trade_reservations(company_id, unit_id, lot_id, line_id, qty, expires_at, created_by) values (c.company_id, c.unit_id, x.lot_id, r.id, x.take, case when v_hours is not null then clock_timestamp() + make_interval(hours => v_hours) end, c.actor_id);
      perform private.trade_post(c, 'reservation', x.lot_id, 0, 0, o.doc_no || ' reserved', jsonb_build_object('doc_id', o.id, 'line_id', r.id, 'held_qty', x.take));
      v_done := v_done + x.take;
    end loop;
  end loop;
  perform private.trade_order_refresh(o.id);
  return v_done;
end $$;

create function private.trade_release(c private.trade_ctx, p_reservation uuid, p_reason text) returns void language plpgsql security definer set search_path = public, private as $$
declare v public.trade_reservations; l public.trade_doc_lines;
begin
  update public.trade_reservations set status = 'released', release_reason = p_reason where id = p_reservation and status in ('active', 'picked', 'staged') returning * into v;
  if not found then return; end if;
  select * into l from public.trade_doc_lines where id = v.line_id;
  perform private.trade_post(c, 'reservation_release', v.lot_id, 0, 0, p_reason, jsonb_build_object('doc_id', l.doc_id, 'line_id', l.id, 'held_qty', v.qty));
  perform private.trade_order_refresh(l.doc_id);
end $$;

create function private.trade_order_from(c private.trade_ctx, q public.trade_docs, p_due timestamptz, p_ref text) returns public.trade_docs
language plpgsql security definer set search_path = public, private as $$
declare o public.trade_docs; begin
  o := private.trade_doc_new(c, 'order', q.site_id, 'confirmed', jsonb_strip_nulls(jsonb_build_object('customer_id', q.customer_id, 'party_name', q.party_name, 'party_phone', q.party_phone, 'parent_id', q.id, 'due_at', p_due, 'source_kind', q.doc_type, 'source_ref', p_ref, 'note', q.note, 'data', jsonb_build_object('party', q.data -> 'party'))));
  insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, description, length_mm, qty, uom, kg, billed_kg, weight_basis, rate, rate_basis, rate_source, price_rule_id, discount_pct, hsn_code, gst_percent, gross_amount, discount_amount, taxable, tax, line_total, status, data, parent_line_id)
  select company_id, o.id, line_no, product_id, description, length_mm, qty, uom, kg, billed_kg, weight_basis, rate, rate_basis, rate_source, price_rule_id, discount_pct, hsn_code, gst_percent, gross_amount, discount_amount, taxable, tax, line_total, status, data, id from public.trade_doc_lines where doc_id = q.id;
  if exists (select 1 from public.trade_doc_lines where doc_id = o.id and status <> 'charge' and qty is null) then raise exception 'Give the length of every line before confirming the order' using errcode = '23514'; end if;
  update public.trade_docs set subtotal = q.subtotal, discount_total = q.discount_total, charges_total = q.charges_total, taxable = q.taxable, cgst = q.cgst, sgst = q.sgst, igst = q.igst, grand_total = q.grand_total, tax_treatment = q.tax_treatment, place_of_supply = q.place_of_supply where id = o.id returning * into o;
  return o;
end $$;

create function private.trade_cmd_order(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare s public.trade_sites; k public.trade_customers; d public.trade_docs; o public.trade_docs; v_priced jsonb; v_type text; v_ids jsonb; v_days integer; v_reason text; r public.trade_doc_lines; v public.trade_reservations; l public.trade_lots; e jsonb; v_text text; v_q numeric; v_id uuid; n integer := 0; v_loc uuid; ch public.trade_lots; v_appr jsonb := coalesce(p -> 'approvals', '[]'::jsonb); x public.trade_doc_lines; v_g numeric; v_done numeric; v_f numeric;
begin
  if p_command in ('quote.save', 'order.create', 'quote.preview') then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the site')); perform private.trade_need(c, case p_command when 'order.create' then 'order' else 'quote' end, s.id);
    k := private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer'));
    v_priced := private.trade_price_doc(c, k.id, s.id, p -> 'lines', p -> 'charges', v_appr);
    if p_command = 'quote.preview' then return v_priced; end if;
    if (v_priced ->> 'blocked')::boolean then raise exception '%', (select string_agg(distinct y ->> 'text', '. ') from jsonb_array_elements(v_priced -> 'problems') y) using errcode = '23514'; end if;
    perform private.trade_need_entity(c);
    if p_command = 'order.create' and not s.can_sell then raise exception 'Orders are taken at sale points only' using errcode = '23514'; end if;
    v_type := case p_command when 'order.create' then 'quotation' else coalesce(private.trade_txt(p, 'doc_type', 'Document', 5, 12, false), 'quotation') end;
    if v_type not in ('quotation', 'proforma') then raise exception 'Choose quotation or proforma invoice' using errcode = '22023'; end if;
    v_days := coalesce(private.trade_num(p, 'valid_days', 'Validity', 1, 180, false)::integer, private.trade_setting(c.unit_id, 'quote_valid_days')::text::integer, 7);
    if p ->> 'id' is not null then
      d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a document'), array['quotation', 'proforma']);
      if d.status not in ('draft', 'approval') then raise exception '% can no longer be edited; make a new revision', d.doc_no using errcode = '23514'; end if;
      if d.status = 'approval' then update public.trade_docs set status = 'draft' where id = d.id; update public.trade_approvals set status = 'cancelled' where doc_id = d.id and status = 'pending'; end if;
      update public.trade_docs set customer_id = k.id, party_name = coalesce(nullif(k.company_name, ''), k.customer_name), valid_until = private.business_today() + v_days, note = private.trade_txt(p, 'note', 'Note', 2, 1000, false) where id = d.id returning * into d;
    else
      d := private.trade_doc_new(c, v_type, s.id, 'draft', jsonb_strip_nulls(jsonb_build_object('customer_id', k.id, 'party_name', coalesce(nullif(k.company_name, ''), k.customer_name), 'party_phone', coalesce(k.whatsapp_number, k.phone), 'parent_id', coalesce(private.trade_uid(p, 'enquiry_id', 'the enquiry', false), private.trade_uid(p, 'revises_id', 'the earlier document', false)),
        'valid_until', private.business_today() + v_days, 'note', private.trade_txt(p, 'note', 'Note', 2, 1000, false), 'data', jsonb_strip_nulls(jsonb_build_object('party', jsonb_build_object('gstin', k.gst_number, 'address', k.billing_address, 'delivery', coalesce(p ->> 'delivery_address', k.shipping_address), 'state', v_priced ->> 'place_of_supply'), 'follow_up_on', p ->> 'follow_up_on', 'entry', p ->> 'entry')))));
    end if;
    perform private.trade_put_lines(d, v_priced);
    if p_command = 'quote.save' then perform private.trade_sop(c, case v_type when 'proforma' then 'proforma_generation' else 'quotation_generation' end, d.id, p); end if;
    if jsonb_array_length(v_priced -> 'problems') > 0 then
      v_ids := private.trade_ask_prices(c, s.id, k.id, d.id, v_priced, private.trade_txt(p, 'reason', 'Reason', 3, 300, false));
      update public.trade_docs set status = 'approval' where id = d.id;
      return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'approvals', v_ids, 'status', 'approval', 'message', d.doc_no || ' is waiting for price approval');
    end if;
    if coalesce(private.trade_setting(c.unit_id, 'quote_needs_approval')::text::boolean, false) and p_command = 'quote.save' then
      perform private.trade_ask(c, 'quotation', s.id, d.id, null, d.doc_no || ' for ' || d.party_name, 'Commercial document approval', (v_priced #>> '{totals,grand_total}')::numeric, '{}'::jsonb);
      update public.trade_docs set status = 'approval' where id = d.id;
      return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'status', 'approval', 'message', d.doc_no || ' sent for approval');
    end if;
    update public.trade_docs set status = 'approved' where id = d.id returning * into d;
    if p_command = 'quote.save' then return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'status', 'approved', 'message', d.doc_no || ' is ready to send'); end if;
    update public.trade_docs set status = 'accepted' where id = d.id; 
    o := private.trade_order_from(c, d, private.trade_date(p, 'due_on', 'Delivery date', false)::timestamptz, private.trade_txt(p, 'customer_po', 'Customer PO', 1, 80, false));
    update public.trade_docs set status = 'converted', closed_at = clock_timestamp() where id = d.id;
    v_done := private.trade_reserve(c, o, private.trade_num(p, 'reserve_hours', 'Hold time', 1, 8760, false)::integer);
    perform private.trade_alert(c, 'order_confirmed', s.id, o.id, o.doc_no || ' confirmed', 'Pick the reserved bundles for ' || o.party_name || '.', 'pick:' || o.id);
    return jsonb_build_object('id', o.id, 'doc_no', o.doc_no, 'reserved', v_done, 'message', o.doc_no || ' confirmed; ' || trim_scale(v_done) || ' reserved');
  end if;

  if p_command like 'quote.%' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a document'), array['quotation', 'proforma']); perform private.trade_need(c, 'quote', d.site_id);
    if d.valid_until < private.business_today() and p_command in ('quote.sent', 'quote.accept') and d.status in ('approved', 'sent') then raise exception '% expired on %; make a new revision', d.doc_no, to_char(d.valid_until, 'DD Mon YYYY') using errcode = '23514'; end if;
    if p_command = 'quote.sent' then
      if d.status not in ('approved', 'sent') then raise exception '% is not approved for sending', d.doc_no using errcode = '23514'; end if;
      v_text := private.trade_txt(p, 'channel', 'Channel', 3, 20); if v_text not in ('whatsapp', 'email', 'print', 'hand') then raise exception 'Choose how it was sent' using errcode = '22023'; end if;
      update public.trade_docs set status = 'sent', data = data || jsonb_build_object('communications', coalesce(data -> 'communications', '[]'::jsonb) || jsonb_strip_nulls(jsonb_build_object('channel', v_text, 'to', private.trade_txt(p, 'recipient', 'Recipient', 3, 160, v_text in ('whatsapp', 'email')), 'provider_ref', private.trade_txt(p, 'provider_ref', 'Reference', 1, 200, false), 'by', c.actor_id, 'at', clock_timestamp())),
        'follow_up_on', coalesce(private.trade_date(p, 'follow_up_on', 'Follow-up', false), private.business_today() + coalesce(private.trade_setting(c.unit_id, 'follow_up_days')::text::integer, 2))) where id = d.id;
      return jsonb_build_object('id', d.id, 'message', d.doc_no || ' recorded as sent');
    elsif p_command = 'quote.followup' then
      update public.trade_docs set data = data || jsonb_build_object('follow_ups', coalesce(data -> 'follow_ups', '[]'::jsonb) || jsonb_build_object('note', private.trade_txt(p, 'note', 'Outcome', 3, 500), 'by', c.actor_id, 'at', clock_timestamp()), 'follow_up_on', private.trade_date(p, 'next_on', 'Next follow-up', false)) where id = d.id;
      perform private.trade_alert_clear(c.unit_id, 'followup:' || d.id);
      return jsonb_build_object('id', d.id, 'message', 'Follow-up recorded');
    elsif p_command = 'quote.accept' then
      if d.status not in ('approved', 'sent') then raise exception '% cannot be accepted now', d.doc_no using errcode = '23514'; end if;
      update public.trade_docs set status = 'accepted', data = data || jsonb_build_object('acceptance', private.trade_txt(p, 'evidence', 'How the customer confirmed', 3, 300), 'accepted_by', c.actor_id, 'accepted_at', clock_timestamp()) where id = d.id;
      perform private.trade_alert_clear(c.unit_id, 'followup:' || d.id);
      if d.doc_type = 'proforma' then perform private.trade_alert(c, 'pi_accepted', d.site_id, d.id, d.doc_no || ' accepted', 'Take the advance and confirm the order.', 'pi:' || d.id); end if;
      return jsonb_build_object('id', d.id, 'message', d.doc_no || ' accepted. Convert it to a sales order.');
    elsif p_command = 'quote.reject' then
      update public.trade_docs set status = case when d.status in ('approved') then 'cancelled' else 'rejected' end, closed_at = clock_timestamp(), data = data || jsonb_build_object('lost_reason', private.trade_txt(p, 'reason', 'Reason', 3, 300)) where id = d.id;
      perform private.trade_alert_clear(c.unit_id, 'followup:' || d.id);
      return jsonb_build_object('id', d.id, 'message', d.doc_no || ' closed as lost');
    elsif p_command = 'quote.convert' then
      perform private.trade_need(c, 'order', d.site_id);
      if d.status <> 'accepted' then raise exception 'Record the customer''s acceptance first' using errcode = '23514'; end if;
      s := private.trade_site_row(c, d.site_id); if not s.can_sell then raise exception 'Orders are taken at sale points only' using errcode = '23514'; end if;
      o := private.trade_order_from(c, d, private.trade_date(p, 'due_on', 'Delivery date', false)::timestamptz, private.trade_txt(p, 'customer_po', 'Customer PO', 1, 80, false));
      update public.trade_docs set status = 'converted', closed_at = clock_timestamp() where id = d.id;
      update public.trade_docs set status = 'converted', closed_at = clock_timestamp() where id = d.parent_id and doc_type = 'enquiry' and status = 'quoted';
      v_done := private.trade_reserve(c, o, private.trade_num(p, 'reserve_hours', 'Hold time', 1, 8760, false)::integer);
      perform private.trade_alert_clear(c.unit_id, 'pi:' || d.id);
      perform private.trade_alert(c, 'order_confirmed', o.site_id, o.id, o.doc_no || ' confirmed', 'Pick the reserved bundles for ' || o.party_name || '.', 'pick:' || o.id);
      return jsonb_build_object('id', o.id, 'doc_no', o.doc_no, 'reserved', v_done, 'message', o.doc_no || ' created; ' || trim_scale(v_done) || ' reserved');
    end if;
  end if;

  if p_command in ('order.pick', 'order.stage', 'order.release', 'reservation.move') then
    select * into v from public.trade_reservations where company_id = c.company_id and unit_id = c.unit_id and id = private.trade_uid(p, 'reservation_id', 'a reserved bundle') for update;
    if not found then raise exception 'Choose a reserved bundle' using errcode = '42501'; end if;
    select * into r from public.trade_doc_lines where id = v.line_id; o := private.trade_doc_row(c, r.doc_id, array['order']); select * into l from public.trade_lots where id = v.lot_id for update;
    if p_command = 'order.pick' then
      perform private.trade_need(c, 'pick', o.site_id);
      if v.status <> 'active' then raise exception 'This bundle is already %', v.status using errcode = '23514'; end if;
      if v.expires_at < now() then raise exception 'The reservation expired; reserve the order again' using errcode = '23514'; end if;
      v_text := regexp_replace(private.trade_txt(p, 'scan', 'Bundle code', 3, 300), '^.*/', '');
      if not (upper(v_text) = l.lot_code or exists (select 1 from public.trade_qr_tokens q where q.token = v_text and q.kind = 'lot' and q.ref_id = l.id)) then raise exception 'Wrong bundle. Pick %.', l.lot_code using errcode = '23514'; end if;
      if private.trade_num(p, 'qty', 'Counted quantity', 0.001, 1000000) <> v.qty then raise exception 'Count again: exactly % is reserved', trim_scale(v.qty) using errcode = '23514'; end if;
      perform private.trade_sop(c, 'material_picking', o.id, p);
      update public.trade_reservations set status = 'picked', picked_by = c.actor_id, picked_at = clock_timestamp(), expires_at = null where id = v.id;
      perform private.trade_order_refresh(o.id);
      if not exists (select 1 from public.trade_reservations a join public.trade_doc_lines b on b.id = a.line_id where b.doc_id = o.id and a.status = 'active') then perform private.trade_alert_clear(c.unit_id, 'pick:' || o.id); end if;
      return jsonb_build_object('id', o.id, 'message', trim_scale(v.qty) || ' picked from ' || l.lot_code);
    elsif p_command = 'order.stage' then
      perform private.trade_need(c, 'pick', o.site_id);
      if v.status <> 'picked' then raise exception 'Pick the bundle first' using errcode = '23514'; end if;
      v_loc := case when p ? 'location' or p ? 'location_id' then private.trade_location_ref(c, o.site_id, p) else private.trade_area(o.site_id, 'staging') end;
      if v.qty < l.qty then
        update public.trade_reservations set status = 'released', release_reason = 'Staged as a separate bundle' where id = v.id;
        ch := private.trade_split(c, l.id, v.qty, null, 'split', 'split', 'bundle_split', o.doc_no || ' staged', jsonb_build_object('doc_id', o.id, 'line_id', r.id, 'location_id', v_loc));
        insert into public.trade_reservations(company_id, unit_id, lot_id, line_id, qty, status, picked_by, picked_at, created_by) values (c.company_id, c.unit_id, ch.id, r.id, v.qty, 'staged', v.picked_by, v.picked_at, c.actor_id);
      else
        if v_loc is distinct from l.location_id then perform private.trade_post(c, 'relocation', l.id, 0, 0, o.doc_no || ' staged', jsonb_build_object('location_id', v_loc, 'doc_id', o.id)); end if;
        update public.trade_reservations set status = 'staged' where id = v.id; ch := l;
      end if;
      perform private.trade_order_refresh(o.id);
      return jsonb_build_object('id', o.id, 'lot_id', ch.id, 'lot_code', ch.lot_code, 'message', ch.lot_code || ' staged' || case when ch.id <> l.id then '. Print its label.' else '' end);
    elsif p_command = 'order.release' then
      perform private.trade_need(c, 'order', o.site_id); perform private.trade_release(c, v.id, private.trade_txt(p, 'reason', 'Reason', 3, 300));
      return jsonb_build_object('id', o.id, 'message', 'Reservation released');
    else
      perform private.trade_need(c, 'order', o.site_id); select * into x from public.trade_doc_lines where id = private.trade_uid(p, 'to_line_id', 'the other order line'); d := private.trade_doc_row(c, x.doc_id, array['order']);
      if x.product_id <> r.product_id or x.length_mm is distinct from r.length_mm or d.site_id <> o.site_id then raise exception 'Move a reservation only to the same product, length and site' using errcode = '23514'; end if;
      if v.status <> 'active' then raise exception 'Picked material cannot be reassigned' using errcode = '23514'; end if;
      v_id := private.trade_ask(c, 'reservation_move', o.site_id, o.id, r.id, 'Move ' || trim_scale(v.qty) || ' from ' || o.doc_no || ' to ' || d.doc_no, private.trade_txt(p, 'reason', 'Reason', 5, 300), null, jsonb_build_object('reservation_id', v.id, 'to_line_id', x.id));
      return jsonb_build_object('id', o.id, 'approval_id', v_id, 'message', 'Reassignment sent for approval');
    end if;
  end if;

  o := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an order'), array['order']);
  if p_command = 'order.reserve' then
    perform private.trade_need(c, 'order', o.site_id); if o.status not in ('confirmed', 'partly_fulfilled') then raise exception '% is closed', o.doc_no using errcode = '23514'; end if;
    v_done := private.trade_reserve(c, o, private.trade_num(p, 'hours', 'Hold time', 1, 8760, false)::integer);
    return jsonb_build_object('id', o.id, 'reserved', v_done, 'message', case when v_done > 0 then trim_scale(v_done) || ' more reserved' else 'No free stock to reserve; the balance stays on back order' end);
  elsif p_command = 'order.amend' then
    perform private.trade_need(c, 'order', o.site_id); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    if o.status not in ('confirmed', 'partly_fulfilled') then raise exception '% is closed', o.doc_no using errcode = '23514'; end if;
    select * into r from public.trade_doc_lines where doc_id = o.id and id = private.trade_uid(p, 'line_id', 'a line') and status <> 'charge' for update; if not found then raise exception 'Choose a line of this order' using errcode = '42501'; end if;
    v_q := private.trade_num(p, 'qty', 'New quantity', 0, 1000000);
    if v_q < r.qty_invoiced then raise exception '% is already invoiced on this line', trim_scale(r.qty_invoiced) using errcode = '23514'; end if;
    if v_q > r.qty and r.rate_source like 'approval:%' then raise exception 'The approved price covers % only; make a new quotation for more', trim_scale(r.qty) using errcode = '23514'; end if;
    for v in select a.* from public.trade_reservations a where a.line_id = r.id and a.status = 'active' order by a.created_at desc loop
      exit when (select coalesce(sum(qty), 0) from public.trade_reservations where line_id = r.id and status in ('active', 'picked', 'staged')) <= v_q - r.qty_invoiced;
      perform private.trade_release(c, v.id, 'Order amended');
    end loop;
    if (select coalesce(sum(qty), 0) from public.trade_reservations where line_id = r.id and status in ('picked', 'staged')) > v_q - r.qty_invoiced then raise exception 'Put the picked material back first' using errcode = '23514'; end if;
    v_f := v_q / nullif(r.qty, 0); v_g := round(r.gross_amount * v_f, 2);
    update public.trade_doc_lines set qty = v_q, kg = round(kg * v_f, 3), billed_kg = round(billed_kg * v_f, 3), gross_amount = v_g, discount_amount = round(v_g * discount_pct / 100, 2), taxable = v_g - round(v_g * discount_pct / 100, 2), tax = round((v_g - round(v_g * discount_pct / 100, 2)) * gst_percent / 100, 2),
      line_total = v_g - round(v_g * discount_pct / 100, 2) + round((v_g - round(v_g * discount_pct / 100, 2)) * gst_percent / 100, 2), data = data || jsonb_build_object('amendments', coalesce(data -> 'amendments', '[]'::jsonb) || jsonb_build_object('from', r.qty, 'to', v_q, 'reason', v_reason, 'by', c.actor_id, 'at', clock_timestamp())) where id = r.id;
    perform private.trade_retotal(o.id); perform private.trade_order_refresh(o.id);
    return jsonb_build_object('id', o.id, 'message', 'Line changed to ' || trim_scale(v_q));
  elsif p_command = 'order.cancel' then
    perform private.trade_need(c, 'order', o.site_id); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300);
    for v in select a.* from public.trade_reservations a join public.trade_doc_lines b on b.id = a.line_id where b.doc_id = o.id and a.status in ('active', 'picked', 'staged') loop perform private.trade_release(c, v.id, 'Order cancelled'); end loop;
    select * into o from public.trade_docs where id = o.id;
    update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), data = data || jsonb_build_object('cancel_reason', v_reason) where id = o.id; perform private.trade_alert_clear(c.unit_id, 'pick:' || o.id);
    return jsonb_build_object('id', o.id, 'message', o.doc_no || ' cancelled; the remaining stock is free again');
  elsif p_command = 'order.invoice' then
    perform private.trade_need(c, 'sell', o.site_id); perform private.trade_need_entity(c); perform private.trade_check_day(o.site_id); perform private.trade_lock_site(o.site_id);
    if o.status not in ('confirmed', 'partly_fulfilled') then raise exception '% is closed', o.doc_no using errcode = '23514'; end if;
    d := private.trade_doc_new(c, 'invoice', o.site_id, 'posted', jsonb_strip_nulls(jsonb_build_object('customer_id', o.customer_id, 'party_name', o.party_name, 'party_phone', o.party_phone, 'parent_id', o.id, 'source_kind', 'order', 'source_ref', o.doc_no, 'data', jsonb_build_object('party', o.data -> 'party', 'handover', 'pending'))));
    perform private.trade_sop(c, 'invoice_posting', d.id, p);
    for r in select * from public.trade_doc_lines where doc_id = o.id order by line_no loop
      e := null; select value into e from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) where value ->> 'line_id' = r.id::text;
      if r.status = 'charge' then
        if exists (select 1 from public.trade_doc_lines y join public.trade_docs z on z.id = y.doc_id where y.parent_line_id = r.id and z.doc_type = 'invoice' and z.status = 'posted') then continue; end if; v_q := 1; v_f := 1;
      else
        v_q := case when p ? 'lines' then coalesce(private.trade_num(e, 'qty', 'Quantity', 0, 1000000, false), 0) else (select coalesce(sum(qty), 0) from public.trade_reservations where line_id = r.id and status in ('picked', 'staged')) end;
        if v_q <= 0 then continue; end if;
        if v_q > r.qty - r.qty_invoiced then raise exception 'Only % is still open on line %', trim_scale(r.qty - r.qty_invoiced), r.line_no using errcode = '23514'; end if;
        v_f := v_q / r.qty;
      end if;
      n := n + 1; v_done := coalesce(private.trade_num(e, 'billed_kg', 'Weight', 0.001, 1000000, false), round(r.billed_kg * v_f, 3));
      if e ->> 'billed_kg' is not null and abs(v_done - r.kg * v_f) > r.kg * v_f * 0.5 then raise exception 'The weight on line % looks wrong', r.line_no using errcode = '23514'; end if;
      v_g := case when r.status = 'charge' then r.gross_amount when r.rate_basis = 'kg' then round(r.rate * v_done, 2) else round(r.gross_amount * v_f, 2) end;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, description, length_mm, qty, uom, kg, billed_kg, weight_basis, rate, rate_basis, rate_source, price_rule_id, discount_pct, hsn_code, gst_percent, gross_amount, discount_amount, taxable, tax, line_total, status, data)
      values (c.company_id, d.id, n, r.product_id, r.id, r.description, r.length_mm, v_q, r.uom, round(r.kg * v_f, 3), v_done, case when e ->> 'billed_kg' is not null then 'measured' else r.weight_basis end, r.rate, r.rate_basis, 'order', r.price_rule_id, r.discount_pct, r.hsn_code, r.gst_percent, v_g, round(v_g * r.discount_pct / 100, 2), v_g - round(v_g * r.discount_pct / 100, 2),
        round((v_g - round(v_g * r.discount_pct / 100, 2)) * r.gst_percent / 100, 2), v_g - round(v_g * r.discount_pct / 100, 2) + round((v_g - round(v_g * r.discount_pct / 100, 2)) * r.gst_percent / 100, 2), case when r.status = 'charge' then 'charge' else 'open' end, '{}'::jsonb);
    end loop;
    if not exists (select 1 from public.trade_doc_lines where doc_id = d.id and status <> 'charge') then raise exception 'Pick the material before invoicing %', o.doc_no using errcode = '23514'; end if;
    update public.trade_docs set tax_treatment = o.tax_treatment, place_of_supply = o.place_of_supply where id = d.id;
    perform private.trade_retotal(d.id); select * into d from public.trade_docs where id = d.id;
    d := private.trade_invoice_post(c, d, o.id); d := private.trade_take_payments(c, d, p, v_appr);
    perform private.trade_order_refresh(o.id);
    perform private.trade_alert(c, 'dispatch_ready', d.site_id, d.id, d.doc_no || ' is ready for dispatch', d.party_name, 'dispatch:' || d.id);
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'total', d.grand_total, 'due', private.trade_due(d), 'message', d.doc_no || ' posted for ' || o.doc_no);
  end if;
  raise exception 'Unknown order command' using errcode = '22023';
end $$;

create function private.trade_retotal(p_doc uuid) returns void language sql security definer set search_path = public, private as $$
  with l as (select * from public.trade_doc_lines where doc_id = p_doc), g as (select gst_percent r, sum(taxable) t from l group by 1), t as (select coalesce(sum(round(t * r / 100, 2)), 0) tax, coalesce(sum(round(t * r / 200, 2)), 0) half from g)
  update public.trade_docs d set subtotal = (select coalesce(sum(gross_amount), 0) from l where status <> 'charge'), charges_total = (select coalesce(sum(gross_amount), 0) from l where status = 'charge'), discount_total = (select coalesce(sum(discount_amount), 0) from l), taxable = (select coalesce(sum(taxable), 0) from l),
    cgst = case when d.tax_treatment in ('cgst_sgst', 'cgst_utgst') then (select half from t) else 0 end, sgst = case when d.tax_treatment in ('cgst_sgst', 'cgst_utgst') then (select tax - half from t) else 0 end, igst = case when d.tax_treatment = 'igst' then (select tax from t) else 0 end,
    grand_total = (select coalesce(sum(taxable), 0) from l) + (select tax from t) where d.id = p_doc $$;

-- ------------------------------------------------------------------ returns
create function private.trade_cmd_return(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare i public.trade_docs; d public.trade_docs; n public.trade_docs; e jsonb; r public.trade_doc_lines; il public.trade_doc_lines; pr public.trade_products; l public.trade_lots; v_q numeric; v_kg numeric; v_n integer := 0; v_disp text; v_status text; v_f numeric; v_cost numeric; v_credit numeric; v_over numeric; v_id uuid; v_reason text; v_co jsonb; v_total numeric := 0; v_due numeric; v_line uuid;
begin
  if p_command = 'return.create' then
    i := private.trade_doc_row(c, private.trade_uid(p, 'invoice_id', 'the invoice'), array['invoice']); perform private.trade_need(c, 'return', i.site_id); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 500);
    if i.status <> 'posted' then raise exception '% is cancelled', i.doc_no using errcode = '23514'; end if;
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 then raise exception 'Enter what came back' using errcode = '22023'; end if;
    d := private.trade_doc_new(c, 'customer_return', i.site_id, 'received', jsonb_strip_nulls(jsonb_build_object('customer_id', i.customer_id, 'party_name', i.party_name, 'parent_id', i.id, 'source_ref', i.doc_no, 'note', v_reason, 'data', jsonb_strip_nulls(jsonb_build_object('photo_ref', private.trade_txt(p, 'photo_ref', 'Photo', 3, 300, false))))));
    perform private.trade_sop(c, 'customer_return', d.id, p);
    for e in select value from jsonb_array_elements(p -> 'lines') loop
      select * into il from public.trade_doc_lines where doc_id = i.id and id = private.trade_uid(e, 'line_id', 'an invoice line') and status <> 'charge' for update; if not found then raise exception 'Choose a line of %', i.doc_no using errcode = '42501'; end if;
      v_q := private.trade_num(e, 'qty', 'Returned quantity', 0.001, 1000000); if v_q > il.qty - il.qty_returned then raise exception 'Only % can still come back on line %', trim_scale(il.qty - il.qty_returned), il.line_no using errcode = '23514'; end if;
      select * into pr from public.trade_products where id = il.product_id; v_n := v_n + 1; v_kg := coalesce(private.trade_num(e, 'kg', 'Weight', 0.001, 100000, false), round(il.billed_kg * v_q / il.qty, 3));
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, uom, kg, condition, status) values (c.company_id, d.id, v_n, il.product_id, il.id, il.length_mm, v_q, il.uom, v_kg, private.trade_txt(e, 'condition', 'Condition', 3, 60, false), 'received') returning id into v_line;
      l := private.trade_lot_new(c, il.product_id, i.site_id, 'customer_return', v_q, v_kg, jsonb_strip_nulls(jsonb_build_object('length_mm', il.length_mm, 'status', 'quarantined', 'location_id', private.trade_area(i.site_id, 'quarantine'), 'movement', 'customer_return', 'doc_id', d.id, 'line_id', v_line, 'reason', d.doc_no || ' from ' || i.doc_no, 'condition', 'unverified',
        'weight_basis', case when e ->> 'kg' is not null then 'measured' else 'theoretical' end, 'parent_id', (select case when count(distinct m.lot_id) = 1 then min(m.lot_id::text) end from public.trade_movements m where m.line_id = il.id and m.movement_type = 'sales_issue'))));
      v_cost := round(il.cost_amount * v_q / il.qty, 2); perform private.trade_cost_in(c, il.product_id, private.trade_basis_qty(pr, v_q, v_kg), v_cost, d.id);
      update public.trade_doc_lines set lot_id = l.id, cost_amount = v_cost where id = v_line; v_total := v_total + coalesce(v_cost, 0);
      update public.trade_doc_lines set qty_returned = qty_returned + v_q where id = il.id;
    end loop;
    if v_total > 0 then perform private.trade_finpost(c, d.id, 'return_to_stock', v_total, jsonb_build_array(jsonb_build_object('ledger', 'Stock-in-hand', 'dr', v_total), jsonb_build_object('ledger', 'Cost of goods sold', 'cr', v_total))); end if;
    perform private.trade_alert(c, 'return_inspection', i.site_id, d.id, d.doc_no || ' needs inspection', 'Returned material stays in quarantine until it is inspected.', 'return:' || d.id);
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' received into quarantine for inspection');
  elsif p_command = 'return.inspect' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a return'), array['customer_return']); perform private.trade_need(c, 'return_inspect', d.site_id);
    if d.status <> 'received' then raise exception '% is already inspected', d.doc_no using errcode = '23514'; end if;
    if d.created_by = c.actor_id then raise exception 'A different person must inspect what you received back' using errcode = '23514'; end if;
    select * into i from public.trade_docs where id = d.parent_id for update; v_reason := private.trade_txt(p, 'note', 'Inspection result', 5, 500);
    for r in select * from public.trade_doc_lines where doc_id = d.id order by line_no loop
      select value into e from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) where value ->> 'line_id' = r.id::text; if not found then raise exception 'Give a decision for every returned line' using errcode = '22023'; end if;
      v_disp := e ->> 'disposition'; if v_disp is null or v_disp not in ('resaleable', 'rework', 'quarantine', 'damaged', 'scrap', 'supplier_return') then raise exception 'Choose the condition of each line' using errcode = '22023'; end if;
      v_status := case v_disp when 'resaleable' then 'available' when 'damaged' then 'damaged' when 'scrap' then 'scrap' when 'quarantine' then 'quarantined' else 'hold' end;
      perform private.trade_post(c, case v_status when 'available' then 'quality_release' when 'damaged' then 'damage' when 'scrap' then 'scrap' else 'quality_hold' end, r.lot_id, 0, 0, d.doc_no || ': ' || v_reason, jsonb_build_object('status', v_status, 'doc_id', d.id, 'line_id', r.id,
        'location_id', private.trade_area(d.site_id, case v_status when 'available' then 'receiving' when 'damaged' then 'damaged' when 'scrap' then 'scrap' else 'quarantine' end)));
      update public.trade_doc_lines set disposition = v_disp, status = 'inspected' where id = r.id;
    end loop;
    update public.trade_docs set status = 'inspected', approved_by = c.actor_id, approved_at = clock_timestamp(), posted_at = clock_timestamp(), posted_by = c.actor_id, data = data || jsonb_build_object('inspection', v_reason) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'return:' || d.id);
    if not coalesce((p ->> 'credit')::boolean, true) then return jsonb_build_object('id', d.id, 'message', d.doc_no || ' inspected; no credit was given'); end if;
    n := private.trade_doc_new(c, 'credit_note', d.site_id, 'posted', jsonb_strip_nulls(jsonb_build_object('customer_id', i.customer_id, 'party_name', i.party_name, 'party_phone', i.party_phone, 'parent_id', i.id, 'source_kind', 'customer_return', 'source_id', d.id, 'source_ref', i.doc_no, 'note', d.note, 'data', jsonb_build_object('party', i.data -> 'party'))));
    v_n := 0;
    for r in select * from public.trade_doc_lines where doc_id = d.id order by line_no loop
      select * into il from public.trade_doc_lines where id = r.parent_line_id; v_f := r.qty / il.qty; v_n := v_n + 1;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, parent_line_id, length_mm, qty, uom, kg, billed_kg, weight_basis, rate, rate_basis, discount_pct, hsn_code, gst_percent, gross_amount, discount_amount, taxable, tax, line_total)
      values (c.company_id, n.id, v_n, il.product_id, il.id, il.length_mm, r.qty, il.uom, r.kg, round(il.billed_kg * v_f, 3), il.weight_basis, il.rate, il.rate_basis, il.discount_pct, il.hsn_code, il.gst_percent, round(il.gross_amount * v_f, 2), round(il.gross_amount * v_f, 2) - round(il.taxable * v_f, 2), round(il.taxable * v_f, 2), round(il.taxable * v_f * il.gst_percent / 100, 2), round(il.taxable * v_f, 2) + round(il.taxable * v_f * il.gst_percent / 100, 2));
    end loop;
    update public.trade_docs set tax_treatment = i.tax_treatment, place_of_supply = i.place_of_supply where id = n.id; perform private.trade_retotal(n.id);
    update public.trade_docs set grand_total = least(grand_total, i.grand_total - i.credited_total), posted_at = clock_timestamp(), posted_by = c.actor_id, closed_at = clock_timestamp() where id = n.id returning * into n;
    v_due := private.trade_due(i); v_over := greatest(n.grand_total - v_due, 0);
    update public.trade_docs set credited_total = credited_total + n.grand_total where id = i.id;
    update public.trade_docs set data = data || jsonb_build_object('credit_note_id', n.id) where id = d.id;
    perform private.trade_finpost(c, n.id, 'credit_note', n.taxable + n.cgst + n.sgst + n.igst, jsonb_build_array(jsonb_build_object('ledger', 'Sales returns', 'dr', n.taxable), jsonb_build_object('ledger', 'Output CGST', 'dr', n.cgst), jsonb_build_object('ledger', case n.tax_treatment when 'cgst_utgst' then 'Output UTGST' else 'Output SGST' end, 'dr', n.sgst), jsonb_build_object('ledger', 'Output IGST', 'dr', n.igst), jsonb_build_object('ledger', 'Trade debtors', 'cr', n.taxable + n.cgst + n.sgst + n.igst)));
    if v_over > 0 and i.customer_id is not null then
      perform private.trade_pay(c, d.site_id, i.customer_id, i.party_name, null, 'receipt', 'credit_note', v_over, n.doc_no, 'Credit from ' || n.doc_no);
      perform private.trade_finpost(c, n.id, 'credit_on_account', v_over, jsonb_build_array(jsonb_build_object('ledger', 'Trade debtors', 'dr', v_over), jsonb_build_object('ledger', 'Customer advances', 'cr', v_over)));
    end if;
    return jsonb_build_object('id', d.id, 'credit_note_id', n.id, 'doc_no', n.doc_no, 'refund_due', case when i.customer_id is null then v_over else 0 end, 'message', n.doc_no || ' for ' || n.grand_total || ' raised' || case when v_over > 0 then case when i.customer_id is null then '; refund ' || v_over || ' to the customer' else '; ' || v_over || ' is on account' end else '' end);
  elsif p_command = 'return.refund' then
    n := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a credit note'), array['credit_note']); perform private.trade_need(c, 'refund', n.site_id); select * into i from public.trade_docs where id = n.parent_id for update;
    if i.customer_id is not null then raise exception 'This customer has the credit on account; refund it from the customer ledger' using errcode = '23514'; end if;
    v_over := i.paid_total + i.credited_total - i.grand_total - (select coalesce(sum(amount), 0) from public.trade_payments where doc_id = i.id and kind = 'refund');
    if v_over <= 0 then raise exception 'Nothing is refundable on %', i.doc_no using errcode = '23514'; end if;
    perform private.trade_pay(c, n.site_id, null, i.party_name, i.id, 'refund', private.trade_txt(p, 'mode', 'Mode', 3, 10), v_over, private.trade_txt(p, 'reference', 'Reference', 2, 120, false), 'Refund against ' || n.doc_no);
    return jsonb_build_object('id', n.id, 'message', v_over || ' refunded');
  elsif p_command = 'sreturn.create' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'return'); v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 500); v_q := coalesce(private.trade_num(p, 'qty', 'Quantity', 0.001, 1000000, false), l.qty);
    v_id := coalesce(private.trade_uid(p, 'vendor_id', 'a supplier', false), l.vendor_id, (private.trade_setting(c.unit_id, 'omalco_vendor_id') #>> '{}')::uuid);
    -- Material goes back to the Omalco factory only from a site that is allowed to send it.
    if v_id = (private.trade_setting(c.unit_id, 'omalco_vendor_id') #>> '{}')::uuid and not (select can_return_to_factory from public.trade_sites where id = l.site_id) then raise exception 'Factory returns are not sent from this site' using errcode = '23514'; end if;
    if v_id is null or not exists (select 1 from public.trade_vendors where unit_id = c.unit_id and id = v_id) then raise exception 'Choose the supplier' using errcode = '22023'; end if;
    if v_q > l.qty - private.trade_open_reserved(l.id) then raise exception 'Only % of % is free', trim_scale(l.qty - private.trade_open_reserved(l.id)), l.lot_code using errcode = '23514'; end if;
    d := private.trade_doc_new(c, 'supplier_return', l.site_id, 'requested', jsonb_build_object('vendor_id', v_id, 'party_name', (select vendor_name from public.trade_vendors where id = v_id), 'note', v_reason)); perform private.trade_sop(c, 'supplier_return', d.id, p);
    insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, lot_id, length_mm, qty, uom, kg, status) select c.company_id, d.id, 1, l.product_id, l.id, l.length_mm, v_q, x.uom, case when v_q = l.qty then l.kg else round(l.kg * v_q / l.qty, 3) end, 'requested' from public.trade_products x where x.id = l.product_id;
    v_id := private.trade_ask(c, 'supplier_return', l.site_id, d.id, null, d.doc_no || ' to ' || d.party_name, v_reason, null, '{}'::jsonb);
    return jsonb_build_object('id', d.id, 'approval_id', v_id, 'doc_no', d.doc_no, 'message', d.doc_no || ' sent for approval');
  elsif p_command = 'sreturn.dispatch' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a supplier return'), array['supplier_return']); perform private.trade_need(c, 'dispatch', d.site_id);
    if d.status <> 'approved' then raise exception '% is not approved', d.doc_no using errcode = '23514'; end if;
    for r in select * from public.trade_doc_lines where doc_id = d.id loop
      select * into pr from public.trade_products where id = r.product_id;
      perform private.trade_post(c, 'supplier_return', r.lot_id, -r.qty, -r.kg, d.doc_no || ': ' || d.note, jsonb_build_object('doc_id', d.id, 'line_id', r.id)); v_co := private.trade_cost_out(c, r.product_id, private.trade_basis_qty(pr, r.qty, r.kg)); v_total := v_total + (v_co ->> 'value')::numeric;
      update public.trade_doc_lines set status = 'returned', cost_amount = (v_co ->> 'value')::numeric where id = r.id;
    end loop;
    if v_total > 0 then perform private.trade_finpost(c, d.id, 'supplier_debit_note', v_total, jsonb_build_array(jsonb_build_object('ledger', 'Supplier debit notes', 'dr', v_total), jsonb_build_object('ledger', 'Stock-in-hand', 'cr', v_total))); end if;
    update public.trade_docs set status = 'posted', posted_at = clock_timestamp(), posted_by = c.actor_id, cost_total = v_total, data = data || jsonb_strip_nulls(jsonb_build_object('vehicle', private.trade_txt(p, 'vehicle', 'Vehicle', 4, 20, false), 'debit_note_ref', private.trade_txt(p, 'debit_note_ref', 'Debit note', 1, 80, false))) where id = d.id;
    if d.vendor_id = (private.trade_setting(c.unit_id, 'omalco_vendor_id') #>> '{}')::uuid then
      perform private.ap3_notify_roles(c.company_id, array['inventory_manager', 'quality'], 'trade_factory_return', 'warning', d.doc_no || ': material is coming back from ' || (select name from public.trade_units where id = c.unit_id), d.note, null, null, '/ims/documents/' || d.id, 'trade_return:' || d.id, c.actor_id);
    end if;
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' left the site');
  end if;
  raise exception 'Unknown return command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ customers, prices, payments
create function private.trade_cmd_party(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare v_id uuid; t public.trade_customer_terms; r public.trade_price_rules; s public.trade_sites; v_class text; d public.trade_docs; v_amount numeric; v_mode text; v_state text; v_gst text;
begin
  if p_command = 'customer.save' then
    perform private.trade_need(c, 'customer'); v_id := private.trade_uid(p, 'id', 'a customer', false); v_gst := upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15, false)); v_state := private.trade_txt(p, 'state_code', 'State', 2, 2, false);
    if v_gst is not null and not private.ap_gstin_valid(v_gst) then raise exception 'The GSTIN is not valid' using errcode = '22023'; end if;
    if v_gst is not null then v_state := left(v_gst, 2); end if;
    if v_id is null then
      insert into public.trade_customers(company_id, unit_id, customer_name, company_name, customer_type, phone, whatsapp_number, email, gst_number, billing_address, shipping_address, city, state, pincode, contact_person, created_by, gst_registration)
      values (c.company_id, c.unit_id, private.trade_txt(p, 'name', 'Customer name', 2, 160), private.trade_txt(p, 'company_name', 'Firm', 2, 160, false), coalesce(private.trade_txt(p, 'customer_type', 'Type', 3, 20, false), 'other'), private.trade_txt(p, 'phone', 'Phone', 6, 20, false), private.trade_txt(p, 'whatsapp', 'WhatsApp', 6, 20, false), private.trade_txt(p, 'email', 'Email', 5, 160, false), v_gst,
        private.trade_txt(p, 'billing_address', 'Address', 5, 500, false), private.trade_txt(p, 'shipping_address', 'Delivery address', 5, 500, false), private.trade_txt(p, 'city', 'City', 2, 80, false), private.ap_gst_state(v_state), private.trade_txt(p, 'pincode', 'PIN code', 6, 6, false), private.trade_txt(p, 'contact_person', 'Contact', 2, 120, false), c.actor_id, case when v_gst is null then 'unregistered' else 'registered' end) returning id into v_id;
    else perform private.trade_customer_check(c, v_id);
      update public.trade_customers set customer_name = private.trade_txt(p, 'name', 'Customer name', 2, 160), company_name = private.trade_txt(p, 'company_name', 'Firm', 2, 160, false), customer_type = coalesce(private.trade_txt(p, 'customer_type', 'Type', 3, 20, false), customer_type), phone = private.trade_txt(p, 'phone', 'Phone', 6, 20, false), whatsapp_number = private.trade_txt(p, 'whatsapp', 'WhatsApp', 6, 20, false), email = private.trade_txt(p, 'email', 'Email', 5, 160, false),
        gst_number = v_gst, gst_registration = case when v_gst is null then 'unregistered' else 'registered' end, billing_address = private.trade_txt(p, 'billing_address', 'Address', 5, 500, false), shipping_address = private.trade_txt(p, 'shipping_address', 'Delivery address', 5, 500, false), city = private.trade_txt(p, 'city', 'City', 2, 80, false), state = coalesce(private.ap_gst_state(v_state), state), pincode = private.trade_txt(p, 'pincode', 'PIN code', 6, 6, false), contact_person = private.trade_txt(p, 'contact_person', 'Contact', 2, 120, false), updated_at = clock_timestamp() where id = v_id; end if;
    insert into public.trade_customer_terms(company_id, unit_id, customer_id, price_class, state_code, updated_by) values (c.company_id, c.unit_id, v_id, 'retail', v_state, c.actor_id) on conflict (unit_id, customer_id) do update set state_code = coalesce(excluded.state_code, trade_customer_terms.state_code), updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return jsonb_build_object('id', v_id, 'message', 'Customer saved');
  elsif p_command = 'vendor.save' then
    if not (private.trade_can(c, 'supplier') or private.trade_can(c, 'procure')) then perform private.trade_need(c, 'supplier'); end if; v_id := private.trade_uid(p, 'id', 'a supplier', false); v_gst := upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15, false));
    if v_gst is not null and not private.ap_gstin_valid(v_gst) then raise exception 'The GSTIN is not valid' using errcode = '22023'; end if;
    if v_id is null then insert into public.trade_vendors(company_id, unit_id, vendor_name, created_by) values (c.company_id, c.unit_id, private.trade_txt(p, 'name', 'Supplier name', 2, 160), c.actor_id) returning id into v_id; end if;
    update public.trade_vendors set vendor_name = private.trade_txt(p, 'name', 'Supplier name', 2, 160), contact_person = private.trade_txt(p, 'contact_person', 'Contact', 2, 120, false), phone = private.trade_txt(p, 'phone', 'Phone', 6, 20, false), email = private.trade_txt(p, 'email', 'Email', 5, 160, false), gst_number = v_gst, address = private.trade_txt(p, 'address', 'Address', 5, 500, false), city = private.trade_txt(p, 'city', 'City', 2, 80, false),
      is_active = coalesce((p ->> 'is_active')::boolean, is_active) or is_omalco, updated_at = clock_timestamp() where id = v_id and unit_id = c.unit_id returning id into v_id; if v_id is null then raise exception 'Choose a supplier of this dealer' using errcode = '42501'; end if;
    return jsonb_build_object('id', v_id, 'message', 'Supplier saved');
  elsif p_command = 'customer.terms' then
    v_id := (private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer'))).id;
    if p ? 'price_class' then perform private.trade_need(c, 'price'); v_class := private.trade_txt(p, 'price_class', 'Price class', 3, 12); if v_class not in ('retail', 'wholesale', 'dealer', 'project') then raise exception 'Choose a price class' using errcode = '22023'; end if; end if;
    if p ? 'credit_limit' or p ? 'credit_days' or p ? 'credit_blocked' then perform private.trade_need(c, 'credit_approve'); end if;
    insert into public.trade_customer_terms(company_id, unit_id, customer_id, price_class, credit_limit, credit_days, credit_blocked, updated_by)
    values (c.company_id, c.unit_id, v_id, coalesce(v_class, 'retail'), private.trade_num(p, 'credit_limit', 'Credit limit', 0, 1000000000, false), private.trade_num(p, 'credit_days', 'Credit days', 0, 365, false)::integer, coalesce((p ->> 'credit_blocked')::boolean, false), c.actor_id)
    on conflict (unit_id, customer_id) do update set price_class = coalesce(v_class, trade_customer_terms.price_class), credit_limit = case when p ? 'credit_limit' then excluded.credit_limit else trade_customer_terms.credit_limit end, credit_days = case when p ? 'credit_days' then excluded.credit_days else trade_customer_terms.credit_days end,
      credit_blocked = case when p ? 'credit_blocked' then excluded.credit_blocked else trade_customer_terms.credit_blocked end, updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return jsonb_build_object('id', v_id, 'message', 'Terms saved');
  elsif p_command = 'price.save' then
    perform private.trade_need(c, 'price');
    if p ->> 'replaces_id' is not null then
      select * into r from public.trade_price_rules where unit_id = c.unit_id and id = private.trade_uid(p, 'replaces_id', 'the old price') and retired_at is null for update; if not found then raise exception 'That price was already changed' using errcode = '23514'; end if;
      update public.trade_price_rules set retired_at = clock_timestamp(), retired_by = c.actor_id, retired_reason = private.trade_txt(p, 'reason', 'Reason for the change', 3, 300) where id = r.id;
    end if;
    if p ->> 'product_id' is not null then perform private.trade_product_row(c, private.trade_uid(p, 'product_id', 'a product')); end if;
    if p ->> 'customer_id' is not null then perform private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer')); end if;
    if p ->> 'site_id' is not null then s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); end if;
    insert into public.trade_price_rules(company_id, unit_id, label, promotion, product_id, category, finish, customer_id, site_id, price_class, basis, rate, includes_gst, min_rate, min_kg, max_kg, min_qty, max_qty, priority, valid_from, valid_to, replaces_id, created_by)
    values (c.company_id, c.unit_id, private.trade_txt(p, 'label', 'Name', 2, 120), coalesce((p ->> 'promotion')::boolean, false), (p ->> 'product_id')::uuid, private.trade_txt(p, 'category', 'Category', 2, 80, false), private.trade_txt(p, 'finish', 'Finish', 2, 60, false), (p ->> 'customer_id')::uuid, s.id, private.trade_txt(p, 'price_class', 'Class', 3, 12, false),
      private.trade_txt(p, 'basis', 'Basis', 2, 8), private.trade_num(p, 'rate', 'Rate', 0.0001, 10000000), coalesce((p ->> 'includes_gst')::boolean, false), private.trade_num(p, 'min_rate', 'Minimum rate', 0.0001, 10000000, false), private.trade_num(p, 'min_kg', 'From kg', 0, 10000000, false), private.trade_num(p, 'max_kg', 'To kg', 0, 10000000, false), private.trade_num(p, 'min_qty', 'From quantity', 0, 10000000, false), private.trade_num(p, 'max_qty', 'To quantity', 0, 10000000, false),
      coalesce(private.trade_num(p, 'priority', 'Priority', 1, 1000, false)::integer, case when (p ->> 'promotion')::boolean then 50 else 100 end), coalesce(private.trade_date(p, 'valid_from', 'Start date', false), private.business_today()), private.trade_date(p, 'valid_to', 'End date', false), r.id, c.actor_id) returning * into r;
    if r.min_rate > r.rate then raise exception 'The minimum rate is above the rate' using errcode = '23514'; end if;
    return jsonb_build_object('id', r.id, 'message', 'Price saved');
  elsif p_command = 'price.retire' then
    perform private.trade_need(c, 'price'); update public.trade_price_rules set retired_at = clock_timestamp(), retired_by = c.actor_id, retired_reason = private.trade_txt(p, 'reason', 'Reason', 3, 300) where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a price') and retired_at is null returning id into v_id;
    if v_id is null then raise exception 'That price is already withdrawn' using errcode = '23514'; end if;
    return jsonb_build_object('id', v_id, 'message', 'Price withdrawn');
  elsif p_command = 'payment.receive' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'payment', s.id); v_mode := private.trade_txt(p, 'mode', 'Mode', 3, 12); v_amount := private.trade_num(p, 'amount', 'Amount', 0.01, 1000000000);
    if v_mode not in ('cash', 'upi', 'bank', 'cheque', 'on_account') then raise exception 'Choose the payment mode' using errcode = '22023'; end if;
    if p ->> 'invoice_id' is not null then d := private.trade_doc_row(c, private.trade_uid(p, 'invoice_id', 'an invoice'), array['invoice']); v_id := d.customer_id; else v_id := (private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer'))).id; if v_mode = 'on_account' then raise exception 'Choose the invoice to adjust' using errcode = '22023'; end if; end if;
    v_id := private.trade_pay(c, s.id, v_id, d.party_name, d.id, case when v_mode = 'on_account' then 'allocation' else 'receipt' end, v_mode, v_amount, private.trade_txt(p, 'reference', 'Reference', 2, 120, false), private.trade_txt(p, 'note', 'Note', 2, 300, false));
    if d.id is not null then select * into d from public.trade_docs where id = d.id; if private.trade_due(d) = 0 then perform private.trade_alert_clear(c.unit_id, 'overdue:' || d.id); end if; end if;
    return jsonb_build_object('id', v_id, 'message', v_amount || case when d.id is null then ' received on account' else ' received against ' || d.doc_no end);
  elsif p_command = 'payment.refund' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'refund', s.id); v_id := (private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer'))).id; v_amount := private.trade_num(p, 'amount', 'Amount', 0.01, 1000000000); v_mode := private.trade_txt(p, 'mode', 'Mode', 3, 10);
    if v_mode not in ('cash', 'upi', 'bank', 'cheque') then raise exception 'Choose how it was refunded' using errcode = '22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('trade_customer:' || v_id, 0));
    if v_amount > private.trade_on_account(c.unit_id, v_id) then raise exception 'Only % is on account', private.trade_on_account(c.unit_id, v_id) using errcode = '23514'; end if;
    v_id := private.trade_pay(c, s.id, v_id, null, null, 'refund', v_mode, v_amount, private.trade_txt(p, 'reference', 'Reference', 2, 120, false), private.trade_txt(p, 'reason', 'Reason', 5, 300));
    return jsonb_build_object('id', v_id, 'message', v_amount || ' refunded');
  end if;
  raise exception 'Unknown customer command' using errcode = '22023';
end $$;

do $$
declare t text; f record;
begin
  foreach t in array array['trade_payments', 'trade_finance_postings', 'trade_finance_exports', 'trade_finance_export_items'] loop execute format('create trigger a_trade_immutable before update or delete on public.%I for each row execute function private.fs_guard_append_only()', t); end loop;
  foreach t in array array['trade_customer_terms', 'trade_price_rules'] loop execute format('create trigger zz_trade_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(''trade'')', t); end loop;
  foreach t in array array['trade_customer_terms', 'trade_price_rules', 'trade_payments', 'trade_finance_postings', 'trade_finance_exports', 'trade_finance_export_items'] loop
    execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
end $$;

-- A price rule changes only by being retired once.
create function private.trade_guard_price() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'DELETE' or old.retired_at is not null or (to_jsonb(new) - array['retired_at', 'retired_by', 'retired_reason']) is distinct from (to_jsonb(old) - array['retired_at', 'retired_by', 'retired_reason']) then raise exception 'A price is replaced by a new one, never edited' using errcode = '23514'; end if;
  return new;
end $$;
revoke all on function private.trade_guard_price() from public, anon, authenticated, service_role;
create trigger a_trade_guard_price before update or delete on public.trade_price_rules for each row execute function private.trade_guard_price();
commit;
