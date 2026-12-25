begin;
set local lock_timeout = '5s';
-- Dealer inventory system, answering a customer quickly:
--   * One search for products: exact number, number without spaces and prefix, another name, start of a number, name, one wrong digit, similar name. The last two are suggestions.
--   * Other names of a product: one product per name at a dealer; managers add and remove them.
--   * What a person used last comes first: 10 products, customers and sale lines, seen by nobody else.
--   * "Do we have it, where, and by when": totals for every site of the dealer. Never a cost, a customer or a bundle.

-- ------------------------------------------------------------------ search
-- The same length with one character different or two neighbours swapped, or one character more or less.
create function private.trade_near_code(a text, b text) returns boolean language plpgsql immutable parallel safe set search_path = pg_catalog as $$
declare la integer := length(a); lb integer := length(b); i integer := 1; s text := a; l text := b;
begin
  if a is null or b is null or la < 3 or lb < 3 or a = b or abs(la - lb) > 1 then return false; end if; if la > lb then s := b; l := a; end if;
  while i <= length(s) and substr(s, i, 1) = substr(l, i, 1) loop i := i + 1; end loop;
  if la <> lb then return substr(s, i) = substr(l, i + 1); end if;
  return substr(a, i + 1) = substr(b, i + 1) or (substr(a, i, 1) = substr(b, i + 1, 1) and substr(a, i + 1, 1) = substr(b, i, 1) and substr(a, i + 2) = substr(b, i + 2));
end $$;
create function private.trade_find(p_unit uuid, p_q text) returns table (product_id uuid, rank integer) language sql stable security definer set search_path = public, private, extensions as $$
  with q as (select lower(btrim(p_q)) t, private.trade_norm(p_q) n),
  h as (select x.id, case
      when lower(x.sku) = q.t then 0 when q.n <> '' and (private.trade_norm(x.sku) = q.n or private.trade_norm(a.profile_code) = q.n) then 1
      when q.n <> '' and exists (select 1 from public.trade_product_aliases z where z.product_id = x.id and z.alias_norm = q.n) then 2
      when q.n <> '' and (private.trade_norm(x.sku) like q.n || '%' or private.trade_norm(a.profile_code) like q.n || '%' or exists (select 1 from public.trade_product_aliases z where z.product_id = x.id and z.alias_norm like q.n || '%')) then 3
      when strpos(lower(concat_ws(' ', x.sku, x.name, x.category, x.series, x.finish, x.colour, a.profile_code)), q.t) > 0 then 4
      when private.trade_near_code(private.trade_norm(x.sku), q.n) or private.trade_near_code(private.trade_norm(a.profile_code), q.n) then 5
      when length(q.t) >= 3 and similarity(x.name, q.t) > 0.3 then 6 end r
    from q cross join public.trade_products x left join public.aluminium_profiles a on a.id = x.profile_id where x.unit_id = p_unit and q.t <> '')
  select id, r from h where r is not null $$;

-- ------------------------------------------------------------------ what a person used last
create table public.trade_recent_items (
  company_id uuid not null, unit_id uuid not null, user_id uuid not null, kind text not null check (kind in ('product', 'customer', 'sale_line')), item_id uuid not null, length_mm numeric(9,1) not null default 0, used_at timestamptz not null default clock_timestamp(),
  primary key (unit_id, user_id, kind, item_id, length_mm), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, user_id) references public.app_users(company_id, id) on delete cascade
);
create function private.trade_remember(c private.trade_ctx, p_command text, p jsonb) returns void language plpgsql security definer set search_path = public, private as $$
begin
  if p_command not in ('sale.post', 'sale.request', 'quote.save', 'order.create') or jsonb_typeof(p -> 'lines') is distinct from 'array' then return; end if;
  insert into public.trade_recent_items(company_id, unit_id, user_id, kind, item_id, length_mm)
    select c.company_id, c.unit_id, c.actor_id, z.kind, z.id, z.len from (
      select k.kind, (e ->> 'product_id')::uuid id, case when k.kind = 'sale_line' then coalesce((nullif(e ->> 'length_mm', ''))::numeric(9,1), 0) else 0 end len from jsonb_array_elements(p -> 'lines') e cross join (values ('product'), ('sale_line')) k(kind) where e ->> 'product_id' is not null
      union select 'customer', (p ->> 'customer_id')::uuid, 0 where nullif(p ->> 'customer_id', '') is not null) z order by z.kind, z.id, z.len
    on conflict (unit_id, user_id, kind, item_id, length_mm) do update set used_at = excluded.used_at;
  delete from public.trade_recent_items r using (select x.ctid, row_number() over (partition by x.kind order by x.used_at desc, x.item_id, x.length_mm) n from public.trade_recent_items x where x.unit_id = c.unit_id and x.user_id = c.actor_id) o where r.ctid = o.ctid and o.n > 10;
end $$;
-- The last lines, with what a line needs to be sold again. Prices and stock are read when it is used.
create function private.trade_recent_lines(c private.trade_ctx) returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'sku', x.sku, 'name', x.name, 'kind', x.kind, 'uom', case when x.kind = 'profile' then 'pcs' else x.uom end, 'kg_per_m', private.trade_kg_per_m(x), 'length_mm', nullif(r.length_mm, 0), 'lengths', to_jsonb(x.standard_lengths_mm)) order by r.used_at desc), '[]'::jsonb))
  from public.trade_recent_items r join public.trade_products x on x.id = r.item_id and x.unit_id = r.unit_id and x.is_active where r.unit_id = c.unit_id and r.user_id = c.actor_id and r.kind = 'sale_line' $$;

-- ------------------------------------------------------------------ do we have it, where, and by when
create function private.trade_same_product(p_unit uuid, p_profile uuid, p_finish text) returns uuid language sql stable security definer set search_path = public, private as $$
  with v as (select id, finish, created_at, replace(replace(lower(coalesce(finish, '')), '_', ' '), ' finish', '') f from public.trade_products where unit_id = p_unit and profile_id = p_profile and is_active), q as (select replace(replace(lower(coalesce(p_finish, '')), '_', ' '), ' finish', '') f)
  select coalesce((select v.id from v, q where v.f = q.f order by v.created_at limit 1), (select v.id from v, q where v.finish is null and q.f in ('mill', '') and (select count(*) from v) = 1)) $$;
create function private.trade_availability(c private.trade_ctx, p_sites uuid[], p_product uuid) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare x public.trade_products; v_kgm numeric; v_sys private.trade_ctx := private.trade_system_ctx(c.unit_id); v_all uuid[];
begin
  select * into x from public.trade_products where unit_id = c.unit_id and id = p_product; if not found then raise exception 'That product is not here' using errcode = 'P0002'; end if;
  v_kgm := private.trade_kg_per_m(x); select coalesce(array_agg(id), '{}') into v_all from public.trade_sites where unit_id = c.unit_id;
  return (with lots as (select l.site_id, coalesce(l.length_mm, 0) len, sum(l.qty - o.q) filter (where l.status = 'available') free, sum((l.qty - o.q) * l.kg / l.qty) filter (where l.status = 'available') free_kg, sum(o.q) reserved, sum(o.q * l.kg / l.qty) reserved_kg, sum(l.qty) filter (where l.status in ('hold', 'quarantined', 'damaged')) held, sum(l.kg) filter (where l.status in ('hold', 'quarantined', 'damaged')) held_kg
      from public.trade_lots l cross join lateral (select private.trade_open_reserved(l.id) q) o where l.unit_id = c.unit_id and l.product_id = x.id and l.qty > 0 and l.status <> 'in_transit' group by 1, 2),
    coming as (select d.to_site_id site_id, coalesce(l.length_mm, 0) len, 'transfer' src, sum(l.qty) qty, sum(l.kg) kg, (d.due_at at time zone 'Asia/Kolkata')::date eta from public.trade_lots l join public.trade_docs d on d.id = l.transit_doc_id where l.unit_id = c.unit_id and l.product_id = x.id and l.status = 'in_transit' and l.qty > 0 and d.status = 'in_transit' group by d.id, d.to_site_id, 2, d.due_at
      union all select d.site_id, coalesce(l.length_mm, 0), 'purchase', sum(l.qty - l.qty_received), null, (d.due_at at time zone 'Asia/Kolkata')::date from public.trade_doc_lines l join public.trade_docs d on d.id = l.doc_id where d.unit_id = c.unit_id and d.doc_type = 'purchase_order' and d.status in ('sent', 'partly_received') and l.product_id = x.id and l.qty > l.qty_received group by d.id, d.site_id, 2, d.due_at
      -- What has left Omalco. The finish decides between two products of one section, as it does when the dispatch is received.
      union all select z.site_id, round(coalesce(b.piece_length_m, k.cut_length, k.net_length_m / nullif(k.number_of_pieces, 0)) * 1000, 1), 'omalco', sum(k.number_of_pieces), sum(coalesce(k.net_weight_kg, k.gross_weight_kg - k.tare_weight_kg)), (private.olo_expected_delivery(c.company_id, z.dispatch_id) at time zone 'Asia/Kolkata')::date
        from private.trade_dispatch_rows(v_sys, v_all) z join public.packing_list_items k on k.company_id = c.company_id and k.dispatch_id = z.dispatch_id left join public.profile_stock_batches b on b.id = k.profile_stock_batch_id
        where x.profile_id is not null and k.profile_id = x.profile_id and z.stage in ('on_the_way', 'delayed', 'delivered') and not exists (select 1 from public.trade_docs r where r.unit_id = c.unit_id and r.doc_type = 'receipt' and r.source_id = z.dispatch_id and r.status = 'posted')
          and private.trade_same_product(c.unit_id, k.profile_id, coalesce(b.finish, k.finishing_type)) = x.id group by z.dispatch_id, z.site_id, 2
      union all select t.to_branch_id, round(b.piece_length_m * 1000, 1), 'omalco', sum(l.pieces), sum(l.weight_kg), t.planned_date from public.stock_transfers t join public.stock_transfer_lines l on l.company_id = t.company_id and l.transfer_id = t.id and l.state = 'in_transit' join public.profile_stock_batches b on b.id = l.batch_id
        where t.company_id = c.company_id and t.to_branch_id = any(v_all) and t.status in ('in_transit', 'partially_received') and x.profile_id is not null and l.profile_id = x.profile_id and private.trade_same_product(c.unit_id, l.profile_id, b.finish) = x.id group by t.id, t.to_branch_id, 2, t.planned_date),
    keys as (select site_id, len from lots union select site_id, len from coming)
    select jsonb_build_object('product', jsonb_build_object('id', x.id, 'sku', x.sku, 'name', x.name, 'finish', x.finish, 'colour', x.colour, 'kind', x.kind, 'uom', case when x.kind = 'profile' then 'pcs' else x.uom end, 'kg_per_m', v_kgm),
      'rows', coalesce(jsonb_agg(jsonb_build_object('site_id', k.site_id, 'site', s.name, 'can_sell', coalesce(s.can_sell, false), 'mine', k.site_id = any(p_sites), 'length_mm', nullif(k.len, 0), 'free', coalesce(l.free, 0), 'free_kg', round(coalesce(l.free_kg, 0), 1), 'reserved', coalesce(l.reserved, 0), 'reserved_kg', round(coalesce(l.reserved_kg, 0), 1), 'held', coalesce(l.held, 0), 'held_kg', round(coalesce(l.held_kg, 0), 1),
        'incoming', (select coalesce(jsonb_agg(jsonb_build_object('source', g.src, 'qty', g.qty, 'kg', round(coalesce(g.kg, private.trade_kg(v_kgm, nullif(k.len, 0), g.qty)), 1), 'on', g.eta) order by g.eta nulls last, g.src), '[]'::jsonb) from coming g where g.site_id is not distinct from k.site_id and g.len = k.len)) order by s.can_sell desc nulls last, s.name nulls last, k.len), '[]'::jsonb))
    from keys k left join public.trade_sites s on s.id = k.site_id left join lots l on l.site_id = k.site_id and l.len = k.len);
end $$;
-- What waits at the person's sites, for the buttons of floor mode.
create function private.trade_floor_jobs(c private.trade_ctx, p_sites uuid[]) returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('receive', (select count(*) from public.trade_docs d where d.unit_id = c.unit_id and d.doc_type = 'receipt' and d.status in ('expected', 'verifying') and d.site_id = any(p_sites))
      + (select count(*) from public.trade_docs d where d.unit_id = c.unit_id and d.doc_type = 'transfer' and d.status = 'in_transit' and d.to_site_id = any(p_sites))
      + case when private.trade_can(c, 'receive') then (select count(*) from private.trade_dispatch_rows(c, p_sites) z where z.stage in ('on_the_way', 'delayed', 'delivered') and not exists (select 1 from public.trade_docs r where r.unit_id = c.unit_id and r.doc_type = 'receipt' and r.source_id = z.dispatch_id and r.status not in ('cancelled', 'rejected'))) else 0 end,
    'racks', (select count(*) from public.trade_lots l left join public.trade_locations t on t.id = l.location_id where l.unit_id = c.unit_id and l.site_id = any(p_sites) and l.qty > 0 and l.status = 'available' and (t.id is null or t.purpose = 'receiving')),
    'pick', (select count(distinct y.doc_id) from public.trade_reservations r join public.trade_lots l on l.id = r.lot_id join public.trade_doc_lines y on y.id = r.line_id where l.unit_id = c.unit_id and l.site_id = any(p_sites) and r.status = 'active'),
    'send', (select count(*) from public.trade_docs d where d.unit_id = c.unit_id and d.doc_type = 'transfer' and d.status = 'approved' and d.site_id = any(p_sites)),
    'missing', (select count(*) from public.trade_alerts a where a.unit_id = c.unit_id and a.event_key = 'bundle_missing' and a.status <> 'resolved' and a.site_id = any(p_sites))) $$;
create function private.trade_read_find(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language sql stable security definer set search_path = public, private as $$
  select case p_view when 'recent.lines' then private.trade_recent_lines(c) when 'floor.jobs' then private.trade_floor_jobs(c, p_sites) else private.trade_availability(c, p_sites, private.trade_uid(p, 'product_id', 'a product')) end $$;

-- ------------------------------------------------------------------ connections
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'  insert into public.trade_requests(company_id, request_id, actor_id, command, payload_hash, result)', E'  perform private.trade_remember(c, p_command, p);\n  insert into public.trade_requests(company_id, request_id, actor_id, command, payload_hash, result)'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''availability'', ''recent.lines'', ''floor.jobs'') then return private.trade_read_find(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    -- Products: the search above, and what the person used last when nothing is typed.
    ['public.trade_read', E'    with g as (select x.*, private.trade_kg_per_m(x) kgm, a.profile_code, a.cross_section_image_url, a.image_url from public.trade_products x', E'    with g as (select x.*, private.trade_kg_per_m(x) kgm, a.profile_code, a.cross_section_image_url, a.image_url, h.rank match_rank, u.used_at recent_at from public.trade_products x left join private.trade_find(c.unit_id, v_q) h on h.product_id = x.id left join public.trade_recent_items u on v_q = '''' and (p ->> ''recent'')::boolean and u.unit_id = c.unit_id and u.user_id = c.actor_id and u.kind = ''product'' and u.item_id = x.id'],
    ['public.trade_read', E'      and (v_q = '''' or strpos(lower(concat_ws('' '', x.sku, x.name, x.category, x.series, x.finish, x.colour, a.profile_code)), v_q) > 0 or exists (select 1 from public.trade_product_aliases z where z.product_id = x.id and private.trade_norm(v_q) <> '''' and z.alias_norm like private.trade_norm(v_q) || ''%'')))', E'      and (v_q = '''' or h.rank is not null))'],
    ['public.trade_read', E'(order by (private.trade_norm(g.sku) = private.trade_norm(v_q)) desc, g.sku) rn, jsonb_build_object(''id'', g.id, ''sku'', g.sku,', E'(order by g.recent_at desc nulls last, g.match_rank, g.sku) rn, jsonb_build_object(''id'', g.id, ''match'', case g.match_rank when 0 then ''number'' when 1 then ''number'' when 2 then ''other_name'' when 5 then ''near'' when 6 then ''near'' end, ''recent'', g.recent_at is not null, ''sku'', g.sku,'],
    ['public.trade_read', E'    with g as (select k.*, t.price_class, t.credit_limit, t.credit_days, t.credit_blocked, t.state_code from public.trade_customers k left join public.trade_customer_terms t on t.unit_id = c.unit_id and t.customer_id = k.id', E'    with g as (select k.*, t.price_class, t.credit_limit, t.credit_days, t.credit_blocked, t.state_code, u.used_at recent_at from public.trade_customers k left join public.trade_customer_terms t on t.unit_id = c.unit_id and t.customer_id = k.id left join public.trade_recent_items u on v_q = '''' and (p ->> ''recent'')::boolean and u.unit_id = c.unit_id and u.user_id = c.actor_id and u.kind = ''customer'' and u.item_id = k.id'],
    ['public.trade_read', E'''on_account'', private.trade_on_account(c.unit_id, z.id)) order by z.customer_name), ''[]''::jsonb) into v_n, r from (select * from g order by customer_name limit', E'''on_account'', private.trade_on_account(c.unit_id, z.id), ''recent'', z.recent_at is not null) order by z.recent_at desc nulls last, z.customer_name), ''[]''::jsonb) into v_n, r from (select * from g order by recent_at desc nulls last, customer_name limit'],
    -- The stock register knows the other names too. It shows no suggestions.
    ['public.trade_read', E'(v_q = '''' or strpos(lower(concat_ws('' '', x.sku, x.name, x.category, x.series, x.finish, x.colour)), v_q) > 0)), g as', E'(v_q = '''' or x.product_id in (select h.product_id from private.trade_find(c.unit_id, v_q) h where h.rank < 5))), g as'],
    ['public.trade_read', E'x.location, x.batch_no)), v_q) > 0))', E'x.location, x.batch_no)), v_q) > 0 or x.product_id in (select h.product_id from private.trade_find(c.unit_id, v_q) h where h.rank < 4)))'],
    ['private.trade_cmd_setup', E'z.id <> pr.id and z.profile_id is distinct from pr.profile_id and private.trade_norm(z.sku) = v_norm', E'z.id <> pr.id and (z.profile_id is null or z.profile_id is distinct from pr.profile_id) and private.trade_norm(z.sku) = v_norm'],
    ['private.trade_cmd_setup', E'raise exception ''% is the number of another section'', v_text using errcode = ''23514''; end if;', E'raise exception ''% is the number of another section'', v_text using errcode = ''23514''; end if;\n    perform pg_advisory_xact_lock(hashtextextended(''trade_alias:'' || c.unit_id || v_norm, 0)); if exists (select 1 from public.trade_product_aliases z where z.product_id = pr.id and z.alias_norm = v_norm) then raise exception ''% is already a name of this product'', v_text using errcode = ''23505''; end if;\n    select q.sku into v_norm from public.trade_product_aliases z join public.trade_products q on q.id = z.product_id where z.unit_id = c.unit_id and z.alias_norm = private.trade_norm(v_text) and (q.profile_id is null or q.profile_id is distinct from pr.profile_id) limit 1; if found then raise exception ''% is already a name of %'', v_text, v_norm using errcode = ''23514''; end if; v_norm := private.trade_norm(v_text);'],
    ['private.trade_cmd_setup', E'  elsif p_command = ''location.save'' then', E'  elsif p_command = ''product.alias_remove'' then\n    perform private.trade_need(c, ''master''); pr := private.trade_product_row(c, private.trade_uid(p, ''product_id'', ''a product'')); delete from public.trade_product_aliases where unit_id = c.unit_id and product_id = pr.id and alias = private.trade_txt(p, ''alias'', ''Alias'', 1, 60); if not found then raise exception ''That name is not on this product'' using errcode = ''P0002''; end if;\n    return jsonb_build_object(''id'', pr.id, ''message'', ''The name was removed'');\n  elsif p_command = ''location.save'' then'],
    ['private.trade_cmd_dealer', E'''trade_report_runs'', ''trade_report_schedules'',', E'''trade_recent_items'', ''trade_report_runs'', ''trade_report_schedules'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop; end $$;

do $$ declare f record; r record; begin
  alter table public.trade_recent_items enable row level security; revoke all on public.trade_recent_items from public, anon, authenticated, service_role;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name like 'trade\_%' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
