-- Dealer inventory system (12): the movement ledger of the earlier Om Udyog system, with the same figures.
--   * Every stock change is a line: pieces before and after, weight moved, weight left in the bundle, and the weight of that product left at that site across all its bundles.
--   * Holding or releasing a reservation changes no stock, so it is not a line here.
--   * The printed ledger adds the totals by type and by day, and the stock left of every product that moved.
begin;
set local lock_timeout = '5s';

-- The names of the earlier ledger. Work it did not know (cutting, quality hold, return to a supplier) keeps a name of its own.
create function private.trade_ledger_type(p_type text, p_delta numeric) returns text language sql immutable set search_path = pg_catalog as $$
  select case p_type when 'opening_stock' then 'receipt' when 'purchase_receipt' then 'receipt' when 'manufacturing_receipt' then 'receipt' when 'manual_receipt' then 'receipt' when 'sales_issue' then 'sale' when 'internal_issue' then 'issue' when 'inter_unit_transfer' then 'issue' when 'warehouse_transfer' then 'transfer' when 'customer_return' then 'return'
    when 'stock_adjustment' then case when p_delta < 0 then 'adjustment_out' else 'adjustment_in' end when 'relocation' then 'location_transfer' when 'bundle_split' then 'split' when 'bundle_merge' then 'merge' when 'quality_hold' then 'hold' when 'quality_release' then 'hold_released' else p_type end $$;
-- One line for each stock change a person may see, at the site it belongs to: a transfer that leaves counts at the sending site until it is received.
create function private.trade_ledger_lines(p_unit uuid, p_sites uuid[]) returns table (id uuid, no bigint, at timestamptz, day date, kind text, movement_type text, lot_id uuid, product_id uuid, site_id uuid, length_mm numeric, qty_before numeric, qty_delta numeric, qty_after numeric, kg_delta numeric, kg_after numeric, from_location_id uuid, to_location_id uuid, doc_id uuid, reason text, by_name text, reverses_id uuid)
language sql stable security definer set search_path = public, private as $$
  select m.id, m.movement_no, m.posted_at, m.business_date, private.trade_ledger_type(m.movement_type, m.qty_delta), m.movement_type, m.lot_id, m.product_id, case when m.to_status = 'in_transit' then m.from_site_id else m.to_site_id end, m.length_mm, m.qty_before, m.qty_delta, m.qty_after, m.kg_delta, m.kg_after, m.from_location_id, m.to_location_id, m.doc_id, m.reason, m.actor_name, m.reverses_id
  from public.trade_movements m where m.unit_id = p_unit and m.movement_type not in ('reservation', 'reservation_release') and case when m.to_status = 'in_transit' then m.from_site_id else m.to_site_id end = any(p_sites) $$;
-- What is left of a product at a site right after each movement: everything that came to the site less everything that left it, from the first movement on.
create function private.trade_product_left(p_unit uuid, p_products uuid[]) returns table (id uuid, site_id uuid, kg numeric, qty numeric) language sql stable security definer set search_path = public, private as $$
  select z.id, z.s, sum(z.kg) over w, sum(z.qty) over w from (
    select x.id, x.no, x.product_id, x.s, sum(x.kg) kg, sum(x.qty) qty from (
      select m.id, m.movement_no no, m.product_id, m.to_site_id s, case when m.to_status = 'in_transit' then 0 else m.kg_after end kg, case when m.to_status = 'in_transit' then 0 else m.qty_after end qty from public.trade_movements m where m.unit_id = p_unit and m.product_id = any(p_products)
      union all select m.id, m.movement_no, m.product_id, m.from_site_id, case when m.from_status = 'in_transit' then 0 else -m.kg_before end, case when m.from_status = 'in_transit' then 0 else -m.qty_before end from public.trade_movements m where m.unit_id = p_unit and m.product_id = any(p_products)) x
    group by x.id, x.no, x.product_id, x.s) z window w as (partition by z.product_id, z.s order by z.no) $$;

create function private.trade_read_movements(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 10), 100)); v_kind text := nullif(p ->> 'type', ''); v_from date; v_to date; v_most constant integer := 6000; v_sites uuid[] := p_sites; v_site uuid := private.trade_uid(p, 'site_id', 'a site', false); r jsonb;
begin
  if v_site is not null then v_sites := array[v_site]; end if;   -- the gateway has already refused a site the person does not work at
  if p_view = 'movements' then
    with g as (select * from private.trade_ledger_lines(c.unit_id, v_sites)), h as (select * from g where v_kind is null or kind = v_kind), z as materialized (select * from h order by no desc limit v_size offset (v_page - 1) * v_size), k as materialized (select * from private.trade_product_left(c.unit_id, (select coalesce(array_agg(distinct product_id), '{}') from z)))
    select jsonb_build_object('total', (select count(*) from h), 'all', (select count(*) from g), 'page', v_page, 'size', v_size, 'kinds', (select coalesce(jsonb_agg(distinct kind), '[]'::jsonb) from g), 'can_reverse', private.trade_can(c, 'reverse'),
      'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'no', z.no, 'at', z.at, 'kind', z.kind, 'lot_id', z.lot_id, 'lot_code', l.lot_code, 'sku', q.sku, 'uom', case when q.kind = 'profile' then 'pcs' else q.uom end, 'site', s.code, 'qty_before', z.qty_before, 'qty_delta', z.qty_delta, 'qty_after', z.qty_after, 'kg_delta', case when q.kind = 'profile' then z.kg_delta end, 'kg_after', case when q.kind = 'profile' then z.kg_after end,
        'left_kg', case when q.kind = 'profile' then k.kg end, 'left_qty', k.qty, 'from', f1.code, 'to', t1.code, 'by', z.by_name, 'doc_id', d.id, 'doc_no', d.doc_no, 'reverses', (select movement_no from public.trade_movements where id = z.reverses_id),
        'reversed', exists (select 1 from public.trade_movements y where y.reverses_id = z.id), 'can_reverse', z.kind = 'issue' and d.doc_type = 'issue' and d.status = 'posted' and private.trade_can(c, 'reverse', d.site_id)) order by z.no desc), '[]'::jsonb)
        from z join public.trade_lots l on l.id = z.lot_id join public.trade_products q on q.id = z.product_id join public.trade_sites s on s.id = z.site_id left join public.trade_docs d on d.id = z.doc_id left join public.trade_locations f1 on f1.id = z.from_location_id left join public.trade_locations t1 on t1.id = z.to_location_id left join k on k.id = z.id and k.site_id = z.site_id)) into r;
    return r;
  end if;

  -- The printed ledger: oldest first. The totals cover every movement of the period, also when the list is cut.
  v_from := private.trade_date(p, 'from', 'From'); v_to := private.trade_date(p, 'to', 'To'); if v_from > v_to then raise exception 'The first date is after the last date' using errcode = '22023'; end if; if v_to - v_from >= 400 then raise exception 'Choose a range of at most 400 days' using errcode = '22023'; end if;
  with g as materialized (select x.*, q.sku, q.kind = 'profile' weighed, s.code site from private.trade_ledger_lines(c.unit_id, v_sites) x join public.trade_products q on q.id = x.product_id join public.trade_sites s on s.id = x.site_id where x.day between v_from and v_to and (v_kind is null or x.kind = v_kind)), k as materialized (select * from private.trade_product_left(c.unit_id, (select coalesce(array_agg(distinct product_id), '{}') from g))), z as (select * from g order by no limit v_most)
  select jsonb_build_object('from', v_from, 'to', v_to, 'type', v_kind, 'site', (select name from public.trade_sites where id = v_site), 'entity', private.trade_entity_json(c.unit_id), 'most', v_most,
    'totals', (select jsonb_build_object('count', count(*), 'pieces_in', coalesce(sum(qty_delta) filter (where qty_delta > 0), 0), 'pieces_out', coalesce(-sum(qty_delta) filter (where qty_delta < 0), 0), 'kg_in', coalesce(sum(kg_delta) filter (where weighed and kg_delta > 0), 0), 'kg_out', coalesce(-sum(kg_delta) filter (where weighed and kg_delta < 0), 0)) from g),
    'types', (select coalesce(jsonb_agg(to_jsonb(x) order by x.count desc, x.kind), '[]'::jsonb) from (select kind, count(*) as count, coalesce(sum(qty_delta) filter (where qty_delta > 0), 0) pieces_in, coalesce(-sum(qty_delta) filter (where qty_delta < 0), 0) pieces_out, coalesce(sum(kg_delta) filter (where weighed and kg_delta > 0), 0) kg_in, coalesce(-sum(kg_delta) filter (where weighed and kg_delta < 0), 0) kg_out from g group by kind) x),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', x.day, 'count', x.n) order by x.day), '[]'::jsonb) from (select day, count(*) n from g group by day) x),
    'closing', (select coalesce(jsonb_agg(jsonb_build_object('sku', x.sku, 'site', x.site, 'count', x.n, 'net_kg', case when x.weighed then x.net end, 'left_kg', case when x.weighed then k.kg end, 'left_qty', k.qty) order by x.sku, x.site), '[]'::jsonb) from (select sku, site, site_id, weighed, count(*) n, sum(kg_delta) net, (array_agg(id order by no desc))[1] last from g group by sku, site, site_id, weighed) x left join k on k.id = x.last and k.site_id = x.site_id),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('at', z.at, 'no', z.no, 'kind', z.kind, 'by', z.by_name, 'lot_code', l.lot_code, 'sku', z.sku, 'length_mm', z.length_mm, 'site', z.site, 'qty_before', z.qty_before, 'qty_delta', z.qty_delta, 'qty_after', z.qty_after, 'kg_delta', case when z.weighed then z.kg_delta end, 'kg_after', case when z.weighed then z.kg_after end, 'left_kg', case when z.weighed then k.kg end, 'left_qty', k.qty, 'from', f1.code, 'to', t1.code, 'reference', d.doc_no, 'reason', z.reason) order by z.no), '[]'::jsonb)
      from z join public.trade_lots l on l.id = z.lot_id left join public.trade_docs d on d.id = z.doc_id left join public.trade_locations f1 on f1.id = z.from_location_id left join public.trade_locations t1 on t1.id = z.to_location_id left join k on k.id = z.id and k.site_id = z.site_id)) into r;
  return r;
end $$;

do $$ declare v_def text; v_hits integer; v_at constant text := E'  case p_view\n  when ''context'' then'; f record; begin
  select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p where p.oid = 'public.trade_read(text, jsonb)'::regprocedure; v_hits := (length(v_def) - length(replace(v_def, v_at, ''))) / length(v_at);
  if v_hits <> 1 then raise exception 'The gateway % is not the expected one (%)', 'public.trade_read', v_hits; end if;
  execute replace(v_def, v_at, E'  if p_view in (''movements'', ''movement.ledger'') then return private.trade_read_movements(c, v_sites, p_view, p); end if;\n' || v_at);
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
end $$;
commit;
