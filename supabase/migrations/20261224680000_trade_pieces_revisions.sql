-- The last five partly built papers and reports of the dealer system: a code for each piece (7, 215), a real quotation revision (138),
-- a debit note that raises a customer's bill (186), and Omalco's own cost and profit beside the dealer's (322).
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ one code for each piece of a section
-- The quantity of a bundle stays the only stock figure. A piece code says which piece is meant; it never changes a balance.
create table public.trade_pieces (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, lot_id uuid not null, first_lot_id uuid not null, product_id uuid not null,
  length_mm numeric(9,1), piece_no integer not null check (piece_no > 0), code text not null check (length(code) between 5 and 80), token text not null unique check (token ~ '^[A-Za-z0-9_-]{16,80}$'),
  state text not null default 'in_stock' check (state in ('in_stock', 'out')), out_movement_id uuid, out_at timestamptz, out_why text check (length(out_why) <= 40), created_by uuid not null, created_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (unit_id, code), unique (first_lot_id, piece_no), check ((state = 'out') = (out_movement_id is not null and out_at is not null and out_why is not null)),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, lot_id) references public.trade_lots(company_id, id), foreign key (company_id, first_lot_id) references public.trade_lots(company_id, id),
  foreign key (company_id, product_id) references public.trade_products(company_id, id), foreign key (company_id, out_movement_id) references public.trade_movements(company_id, id));
create index trade_pieces_lot on public.trade_pieces(lot_id, state);
create index trade_pieces_out on public.trade_pieces(out_movement_id) where out_movement_id is not null;

/* over: more pieces carry a code than the bundle holds, so somebody has to say which ones left. */
create function private.trade_piece_counts(p_lot uuid) returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('coded', x.n, 'uncoded', greatest(l.qty - x.n, 0), 'over', greatest(x.n - l.qty, 0), 'left', x.gone) from public.trade_lots l cross join lateral (select count(*) filter (where p.state = 'in_stock') n, count(*) filter (where p.state = 'out') gone from public.trade_pieces p where p.lot_id = l.id) x where l.id = p_lot $$;

/* An emptied bundle takes its pieces with it, and a reversed entry brings back the pieces that left with it. */
create function private.trade_piece_moved() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.reverses_id is not null and new.qty_delta > 0 then update public.trade_pieces set state = 'in_stock', out_movement_id = null, out_at = null, out_why = null where out_movement_id = new.reverses_id;
  elsif new.qty_after = 0 and new.qty_delta < 0 then update public.trade_pieces set state = 'out', out_movement_id = new.id, out_at = new.posted_at, out_why = new.movement_type where lot_id = new.lot_id and state = 'in_stock'; end if;
  return null;
end $$;
create trigger trade_piece_moved after insert on public.trade_movements for each row when (new.qty_delta <> 0) execute function private.trade_piece_moved();
/* Merged bundles keep the codes of their pieces. */
create function private.trade_piece_merged() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  update public.trade_pieces p set lot_id = new.to_lot_id, state = 'in_stock', out_movement_id = null, out_at = null, out_why = null where p.lot_id = new.from_lot_id and p.out_why = 'bundle_merge'; return null;
end $$;
create trigger trade_piece_merged after insert on public.trade_lot_links for each row when (new.relation = 'merge') execute function private.trade_piece_merged();

/* Names the pieces that left with one outgoing entry. */
create function private.trade_pieces_leave(c private.trade_ctx, l public.trade_lots, p_codes jsonb, p_movement uuid) returns integer language plpgsql security definer set search_path = public, private as $$
declare m public.trade_movements; x public.trade_pieces; v_code text; v_codes text[]; v_new uuid[] := '{}';
begin
  if jsonb_typeof(p_codes) is distinct from 'array' or jsonb_array_length(p_codes) not between 1 and 1000 then raise exception 'Choose the pieces that left' using errcode = '22023'; end if;
  select array_agg(distinct regexp_replace(regexp_replace(btrim(y), '[?#].*$', ''), '^.*/', '')) into v_codes from jsonb_array_elements_text(p_codes) y;
  if p_movement is not null then select * into m from public.trade_movements where unit_id = c.unit_id and lot_id = l.id and id = p_movement;
  else select y.* into m from public.trade_movements y where y.lot_id = l.id and y.qty_delta < 0 and y.reverses_id is null and y.movement_type not in ('bundle_split', 'bundle_merge') and not exists (select 1 from public.trade_movements z where z.reverses_id = y.id) and -y.qty_delta > (select count(*) from public.trade_pieces q where q.out_movement_id = y.id) order by y.posted_at desc limit 1; end if;
  if m.id is null then raise exception 'No pieces left bundle % without being named', l.lot_code using errcode = '23514'; end if;
  if m.qty_delta >= 0 or m.reverses_id is not null or m.movement_type in ('bundle_split', 'bundle_merge') or exists (select 1 from public.trade_movements z where z.reverses_id = m.id) then raise exception 'Choose an entry with which pieces left' using errcode = '23514'; end if;
  foreach v_code in array v_codes loop
    select * into x from public.trade_pieces where unit_id = c.unit_id and (token = v_code or code = upper(v_code)) for update;
    if not found or x.lot_id <> l.id then raise exception 'Piece % does not belong to bundle %', left(v_code, 60), l.lot_code using errcode = '23514'; end if;
    if x.out_movement_id = m.id then continue; end if;   -- the bundle was emptied, so the piece is already written down
    if x.state = 'out' then raise exception 'Piece % already left', x.code using errcode = '23514'; end if;
    v_new := v_new || x.id; end loop;
  if cardinality(v_new) + (select count(*) from public.trade_pieces q where q.out_movement_id = m.id) > -m.qty_delta and cardinality(v_new) > 0 then raise exception 'Only % left with this entry', trim_scale(-m.qty_delta) using errcode = '23514'; end if;
  update public.trade_pieces set state = 'out', out_movement_id = m.id, out_at = m.posted_at, out_why = m.movement_type where id = any(v_new); return cardinality(v_codes);
end $$;

/* The pieces scanned for a counter sale leave with its stock entry. */
create function private.trade_sale_pieces(c private.trade_ctx, p_doc uuid, p_lines jsonb) returns void language plpgsql security definer set search_path = public, private as $$
declare r record; e jsonb; l public.trade_lots;
begin
  for r in select id, line_no, lot_id, qty from public.trade_doc_lines where doc_id = p_doc and status <> 'charge' order by line_no loop
    e := p_lines -> (r.line_no - 1) -> 'pieces'; if e is null or jsonb_typeof(e) = 'null' or e = '[]'::jsonb then continue; end if;
    if jsonb_typeof(e) <> 'array' or r.lot_id is null or (select count(distinct y) from jsonb_array_elements_text(e) y) > r.qty then raise exception 'Line % names more pieces than it sells', r.line_no using errcode = '23514'; end if;
    select * into l from public.trade_lots where id = r.lot_id; perform private.trade_pieces_leave(c, l, e, (select id from public.trade_movements where line_id = r.id and lot_id = r.lot_id and movement_type = 'sales_issue' order by posted_at desc limit 1)); end loop;
end $$;

create function private.trade_cmd_piece(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; k public.trade_lots; x public.trade_pieces; pr public.trade_products; v_n integer; v_first integer; v_code text; v_id uuid;
begin
  if p_command = 'piece.code' then
    l := private.trade_lot_row(c, private.trade_uid(p, 'lot_id', 'a bundle'), 'labels'); select * into pr from public.trade_products where id = l.product_id;
    if pr.kind <> 'profile' then raise exception 'Only the pieces of a section get a code of their own' using errcode = '23514'; end if;
    select least(l.qty - count(*) filter (where state = 'in_stock'), 1000)::integer into v_n from public.trade_pieces where lot_id = l.id; if v_n <= 0 then raise exception 'Every piece of bundle % already has its code', l.lot_code using errcode = '23514'; end if;
    select coalesce(max(piece_no), 0) + 1 into v_first from public.trade_pieces where first_lot_id = l.id;
    insert into public.trade_pieces(company_id, unit_id, lot_id, first_lot_id, product_id, length_mm, piece_no, code, token, created_by) select c.company_id, c.unit_id, l.id, l.id, l.product_id, l.length_mm, g, l.lot_code || '-P' || lpad(g::text, greatest(3, length(g::text)), '0'), replace(gen_random_uuid()::text, '-', ''), c.actor_id from generate_series(v_first, v_first + v_n - 1) g;
    return jsonb_build_object('id', l.id, 'from', v_first, 'to', v_first + v_n - 1, 'message', v_n || ' pieces of bundle ' || l.lot_code || ' have a code. Print their labels.');
  elsif p_command = 'piece.out' then
    -- The bundle may be empty by now, so it is read without the checks of a stock entry.
    select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_uid(p, 'lot_id', 'a bundle') for update; if not found then raise exception 'Choose a bundle of this dealer' using errcode = '42501'; end if; perform private.trade_need(c, 'labels', l.site_id);
    v_n := private.trade_pieces_leave(c, l, p -> 'codes', private.trade_uid(p, 'movement_id', 'an entry', false)); return jsonb_build_object('id', l.id, 'message', v_n || ' pieces recorded as gone from bundle ' || l.lot_code);
  elsif p_command = 'piece.place' then
    v_code := regexp_replace(regexp_replace(private.trade_txt(p, 'code', 'Piece code', 3, 300), '[?#].*$', ''), '^.*/', ''); v_id := private.trade_uid(p, 'lot_id', 'a bundle');
    select * into x from public.trade_pieces where unit_id = c.unit_id and (token = v_code or code = upper(v_code)); if not found then raise exception 'This piece code is not known here' using errcode = '23514'; end if;
    perform 1 from public.trade_lots where id in (x.lot_id, v_id) order by id for update; select * into x from public.trade_pieces where id = x.id for update; l := private.trade_lot_row(c, v_id, 'labels'); select * into k from public.trade_lots where id = x.lot_id;
    if x.state = 'in_stock' and x.lot_id = l.id then raise exception 'Piece % is already in bundle %', x.code, l.lot_code using errcode = '23514'; end if;
    if row(x.product_id, x.length_mm) is distinct from row(l.product_id, l.length_mm) then raise exception 'Bundle % holds another section or length', l.lot_code using errcode = '23514'; end if;
    if x.out_why in ('cutting', 'scrap') then raise exception 'Piece % was cut up or scrapped', x.code using errcode = '23514'; end if;
    if x.state = 'in_stock' and (private.trade_piece_counts(k.id) ->> 'over')::numeric <= 0 then raise exception 'Bundle % still holds piece %. Split or move the material first.', k.lot_code, x.code using errcode = '23514'; end if;
    -- Back into its own bundle corrects a piece that was named by mistake; anywhere else there must be a piece without a code.
    if x.lot_id <> l.id and (private.trade_piece_counts(l.id) ->> 'uncoded')::numeric < 1 then raise exception 'Every piece of bundle % already has its code', l.lot_code using errcode = '23514'; end if;
    update public.trade_pieces set lot_id = l.id, state = 'in_stock', out_movement_id = null, out_at = null, out_why = null where id = x.id; return jsonb_build_object('id', l.id, 'message', 'Piece ' || x.code || ' is now in bundle ' || l.lot_code);
  end if;
  raise exception 'Unknown piece command' using errcode = '22023';
end $$;

create function private.trade_read_pieces(c private.trade_ctx, p_sites uuid[], p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare l public.trade_lots; v_state text := coalesce(nullif(p ->> 'state', ''), 'in_stock'); v_page integer := greatest(coalesce((p ->> 'page')::integer, 1), 1); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 50), 200)); v_from integer := coalesce(private.trade_num(p, 'from', 'From piece', 1, 100000, false), 1); v_to integer := coalesce(private.trade_num(p, 'to', 'To piece', 1, 100000, false), 100000); v_labels boolean;
begin
  select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a bundle'); if not found or not (l.site_id = any(p_sites) or c.super) then raise exception 'That bundle is not available to you' using errcode = '42501'; end if;
  v_labels := private.trade_can(c, 'labels', l.site_id) and coalesce((p ->> 'labels')::boolean, false); if v_state not in ('in_stock', 'out', 'all') then raise exception 'Choose the pieces to show' using errcode = '22023'; end if;
  return private.trade_piece_counts(l.id) || jsonb_build_object('lot_code', l.lot_code, 'qty', l.qty, 'page', v_page, 'size', v_size, 'total', (select count(*) from public.trade_pieces y where y.lot_id = l.id and (v_state = 'all' or y.state = v_state) and y.piece_no between v_from and v_to),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('code', y.code, 'piece_no', y.piece_no, 'state', y.state, 'out_at', y.out_at, 'why', y.out_why, 'document', d.doc_no, 'doc_id', d.id, 'coded_at', y.created_at, 'token', case when v_labels then y.token end) order by y.code), '[]'::jsonb) from (select * from public.trade_pieces y where y.lot_id = l.id and (v_state = 'all' or y.state = v_state) and y.piece_no between v_from and v_to order by y.code limit v_size offset (v_page - 1) * v_size) y left join public.trade_movements m on m.id = y.out_movement_id left join public.trade_docs d on d.id = m.doc_id),
    'left_with', (select coalesce(jsonb_agg(z), '[]'::jsonb) from (select jsonb_build_object('id', m.id, 'type', m.movement_type, 'at', m.posted_at, 'document', d.doc_no, 'pieces', -m.qty_delta, 'open', -m.qty_delta - n.k) z from public.trade_movements m left join public.trade_docs d on d.id = m.doc_id cross join lateral (select count(*) k from public.trade_pieces q where q.out_movement_id = m.id) n where m.lot_id = l.id and m.qty_delta < 0 and m.reverses_id is null and m.movement_type not in ('bundle_split', 'bundle_merge') and -m.qty_delta > n.k and not exists (select 1 from public.trade_movements r where r.reverses_id = m.id) order by m.posted_at desc limit 20) q));
end $$;

/* One line for each piece with a code, and one line for the pieces of a bundle that have none. The weights add up to the stock. */
create view private.trade_f_pieces as
  with n as (select lot_id, count(*) n from public.trade_pieces where state = 'in_stock' group by 1),
  r as (select l.id lot_id, y.id piece_id, y.code piece, y.piece_no, case when y.state = 'out' then 'out' when n.n > l.qty then 'check' else 'in_stock' end state, 1::numeric pieces, case when y.state = 'out' then m.kg_delta / nullif(m.qty_delta, 0) else l.kg / greatest(n.n, l.qty) end kg, y.created_at coded_at, y.out_at, y.out_why, d.doc_no document, d.id doc_id
    from public.trade_pieces y join public.trade_lots l on l.id = y.lot_id left join n on n.lot_id = l.id left join public.trade_movements m on m.id = y.out_movement_id left join public.trade_docs d on d.id = m.doc_id
    union all select l.id, null, 'Without a code', null, 'no_code', l.qty - coalesce(n.n, 0), l.kg * (l.qty - coalesce(n.n, 0)) / l.qty, null, null, null, null, null from public.trade_lots l left join n on n.lot_id = l.id where l.qty > coalesce(n.n, 0))
  select l.unit_id, l.site_id, l.received_on as day, r.piece_id, r.piece, r.piece_no, r.state, r.pieces, r.kg, r.coded_at, r.out_at, r.out_why, r.document, r.doc_id, l.id lot_id, l.lot_code bundle, s.name site, coalesce(t.code, 'No rack') location, l.status, l.length_mm, l.weight_basis, p.product_id, p.sku, p.product, p.section, p.finish, p.colour
  from r join public.trade_lots l on l.id = r.lot_id join private.trade_f_product p on p.product_id = l.product_id and p.kind = 'profile' join public.trade_sites s on s.id = l.site_id left join public.trade_locations t on t.id = l.location_id;

-- ------------------------------------------------------------------ a quotation revision with its own prices
create index trade_docs_revision_root on public.trade_docs(unit_id, (data ->> 'root_id')) where data ? 'root_id';
/* The fields of a revised quotation. The earlier one ends here, so a customer can agree only to the newest prices. */
create function private.trade_revision(c private.trade_ctx, p jsonb, p_type text, p_customer uuid, p_fields jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare q public.trade_docs; v_id uuid := private.trade_uid(p, 'revises_id', 'the earlier document', false); v_no text; v_n integer;
begin
  if v_id is null then return p_fields; end if; q := private.trade_doc_row(c, v_id, array['quotation', 'proforma']); if q.doc_type <> p_type then return p_fields; end if;   -- a proforma made from a quotation is a new document
  if q.status = 'revised' then raise exception '% was already revised as %', q.doc_no, coalesce(q.data ->> 'superseded_by', 'a newer one') using errcode = '23514'; elsif q.status in ('draft', 'approval') then raise exception '% is not finished yet; edit it instead', q.doc_no using errcode = '23514';
  elsif q.status not in ('approved', 'sent', 'expired', 'rejected', 'cancelled') then raise exception '% is accepted and can no longer be revised', q.doc_no using errcode = '23514'; end if;
  if q.customer_id is distinct from p_customer then raise exception 'A revision is for the same customer. Make a new quotation instead.' using errcode = '23514'; end if;
  v_n := coalesce((q.data ->> 'revision')::integer, 0) + 1; v_no := coalesce(q.data ->> 'root', q.doc_no) || '-R' || v_n;
  update public.trade_approvals set status = 'cancelled' where doc_id = q.id and status = 'pending'; perform private.trade_alert_clear(c.unit_id, 'followup:' || q.id);
  update public.trade_docs set status = 'revised', closed_at = coalesce(closed_at, clock_timestamp()), data = data || jsonb_build_object('superseded_by', v_no) where id = q.id;
  -- The enquiry stays the parent, so everything that follows an enquiry to its papers finds the newest one.
  return p_fields || jsonb_build_object('doc_no', v_no, 'parent_id', coalesce(private.trade_uid(p, 'enquiry_id', 'the enquiry', false), (select e.id from public.trade_docs e where e.id = q.parent_id and e.doc_type = 'enquiry'), q.id))
    || jsonb_build_object('data', coalesce(p_fields -> 'data', '{}'::jsonb) || jsonb_build_object('revision', v_n, 'root', coalesce(q.data ->> 'root', q.doc_no), 'root_id', coalesce(q.data ->> 'root_id', q.id::text), 'revises', q.id, 'revision_reason', private.trade_txt(p, 'reason', 'Reason for the revision', 3, 300)));
end $$;

/* What changed between two quotations, line by line, in the words of the document. */
create function private.trade_revision_changes(p_old uuid, p_new uuid) returns text language sql stable security definer set search_path = public, private as $$
  with l as (select y.doc_id, y.line_no, coalesce(p.sku || coalesce(' ' || trim_scale(y.length_mm) || ' mm', ''), y.description, 'Charge') what, y.qty, y.rate, y.rate_basis, y.discount_pct, y.taxable, y.product_id is null charge, row_number() over (partition by y.doc_id, y.product_id, y.length_mm, case when y.product_id is null then y.description end order by y.line_no) n from public.trade_doc_lines y left join public.trade_products p on p.id = y.product_id where y.doc_id in (p_old, p_new)),
  z as (select coalesce(b.line_no, 1000 + a.line_no) o, coalesce(b.what, a.what) what, case when a.what is null then 'added, ' || trim_scale(b.taxable) when b.what is null then 'removed' else concat_ws(', ', case when a.qty is distinct from b.qty then 'quantity ' || coalesce(trim_scale(a.qty)::text, '0') || ' → ' || coalesce(trim_scale(b.qty)::text, '0') end, case when row(a.rate, a.rate_basis) is distinct from row(b.rate, b.rate_basis) then 'rate ' || coalesce(trim_scale(a.rate)::text, '0') || ' → ' || coalesce(trim_scale(b.rate)::text, '0') || coalesce(' per ' || b.rate_basis, '') end, case when a.discount_pct <> b.discount_pct then 'discount ' || trim_scale(a.discount_pct) || ' % → ' || trim_scale(b.discount_pct) || ' %' end, case when b.charge and a.taxable <> b.taxable then trim_scale(a.taxable) || ' → ' || trim_scale(b.taxable) end) end t
    from (select * from l where doc_id = p_old) a full join (select * from l where doc_id = p_new) b on a.what = b.what and a.n = b.n)
  select string_agg(what || ': ' || t, '; ' order by o) from z where t <> '' $$;

create view private.trade_f_revisions as
  select d.unit_id, d.site_id, d.doc_date as day, d.id doc_id, d.doc_no number, coalesce(d.data ->> 'root', d.doc_no) first_number, coalesce((d.data ->> 'revision')::integer, 0) revision, d.doc_type, d.status, s.name site, d.customer_id, coalesce(nullif(k.company_name, ''), k.customer_name, d.party_name) customer, d.grand_total total, e.grand_total previous_total, d.grand_total - e.grand_total difference, case when e.id is null then 'First quotation' else coalesce(private.trade_revision_changes(e.id, d.id), 'No line changed') end changes, d.data ->> 'revision_reason' reason, coalesce(d.data ->> 'made_by', u.full_name) made_by, d.created_at, d.valid_until
  from public.trade_docs d join public.trade_sites s on s.id = d.site_id left join public.trade_customers k on k.id = d.customer_id left join public.trade_docs e on e.id = (d.data ->> 'revises')::uuid left join public.app_users u on u.id = d.created_by
  where d.doc_type in ('quotation', 'proforma') and (d.data ? 'root_id' or d.status = 'revised');

-- ------------------------------------------------------------------ a debit note that raises a customer's bill
alter table public.trade_approvals drop constraint trade_approvals_kind_check;
alter table public.trade_approvals add constraint trade_approvals_kind_check check (kind in ('discount', 'price', 'credit', 'receipt', 'transfer', 'adjustment', 'count', 'requisition', 'purchase_order', 'quotation', 'customer_return', 'supplier_return', 'reservation_move', 'replenishment', 'reopen_day', 'reversal', 'write_off', 'debit_note'));

create function private.trade_debit_open(p_bill uuid) returns text language sql stable security definer set search_path = public, private as $$
  select min(doc_no) from public.trade_docs where parent_id = p_bill and doc_type = 'invoice' and source_kind = 'debit_note' and status = 'posted' $$;

create function private.trade_debit_ask(c private.trade_ctx, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare i public.trade_docs; l public.trade_doc_lines; e jsonb; v_lines jsonb := '[]'::jsonb; v_amount numeric; v_total numeric := 0; v_reason text; v_id uuid; v_name text;
begin
  i := private.trade_doc_row(c, private.trade_uid(p, 'invoice_id', 'the bill'), array['invoice']); if not (private.trade_can(c, 'sell', i.site_id) or private.trade_can(c, 'finance', i.site_id)) then perform private.trade_need(c, 'sell', i.site_id); end if;
  if i.status <> 'posted' then raise exception '% is cancelled', i.doc_no using errcode = '23514'; elsif i.source_kind = 'debit_note' then raise exception 'Choose the bill, not its debit note' using errcode = '23514'; elsif i.customer_id is null then raise exception 'A debit note needs a saved customer. Cancel the bill and make it again.' using errcode = '23514'; end if;
  v_reason := private.trade_txt(p, 'reason', 'Reason', 5, 300); if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 200 then raise exception 'Enter the amount on at least one line' using errcode = '22023'; end if;
  for e in select value from jsonb_array_elements(p -> 'lines') loop
    select * into l from public.trade_doc_lines where doc_id = i.id and id = private.trade_uid(e, 'line_id', 'a line of the bill'); if not found then raise exception 'Choose a line of %', i.doc_no using errcode = '42501'; end if;
    if exists (select 1 from jsonb_array_elements(v_lines) y where y ->> 'line_id' = l.id::text) then raise exception 'Enter one amount for each line' using errcode = '22023'; end if;
    v_amount := private.trade_num(e, 'amount', 'Amount', 0.01, 100000000); if v_amount <> round(v_amount, 2) then raise exception 'Enter the amount in rupees and paise' using errcode = '22023'; end if;
    v_name := coalesce((select sku from public.trade_products where id = l.product_id), l.description, 'Charge'); v_total := v_total + v_amount + round(v_amount * coalesce(l.gst_percent, 0) / 100, 2);
    v_lines := v_lines || jsonb_strip_nulls(jsonb_build_object('line_id', l.id, 'line_no', l.line_no, 'name', v_name, 'amount', v_amount, 'gst_percent', l.gst_percent, 'note', private.trade_txt(e, 'note', 'Note', 2, 200, false))); end loop;
  v_id := private.trade_ask(c, 'debit_note', i.site_id, i.id, null, 'Debit note of ' || v_total || ' on ' || i.doc_no || ' for ' || left(i.party_name, 80), v_reason, v_total, jsonb_build_object('lines', v_lines));
  return jsonb_build_object('id', i.id, 'approval_id', v_id, 'message', 'The debit note on ' || i.doc_no || ' is waiting for approval');
end $$;

/* Approved: the debit note is numbered, posted and added to what the customer owes. No material moves. */
create function private.trade_debit_post(c private.trade_ctx, i public.trade_docs, a public.trade_approvals) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare n public.trade_docs; l public.trade_doc_lines; e jsonb; v_no integer := 0; v_amount numeric; v_tax numeric; v_by private.trade_ctx := c;
begin
  if i.status <> 'posted' then raise exception '% is cancelled', i.doc_no using errcode = '23514'; end if; perform private.trade_need_entity(c); perform private.trade_check_day(i.site_id); v_by.actor_id := a.requested_by;   -- the maker is the person who asked
  n := private.trade_doc_new(v_by, 'invoice', i.site_id, 'posted', jsonb_strip_nulls(jsonb_build_object('doc_no', private.trade_next_no(c.unit_id, 'debit_note', private.business_today()), 'customer_id', i.customer_id, 'party_name', i.party_name, 'party_phone', i.party_phone, 'parent_id', i.id, 'source_kind', 'debit_note', 'source_id', i.id, 'source_ref', i.doc_no, 'note', a.reason,
    'due_at', ((private.business_today() + coalesce((select credit_days from public.trade_customer_terms where unit_id = c.unit_id and customer_id = i.customer_id), 0) + 1)::timestamp at time zone 'Asia/Kolkata'), 'data', jsonb_build_object('party', i.data -> 'party', 'price_class', i.data -> 'price_class', 'handover', 'none', 'approval_id', a.id))));
  for e in select value from jsonb_array_elements(a.detail -> 'lines') loop
    select * into strict l from public.trade_doc_lines where doc_id = i.id and id = (e ->> 'line_id')::uuid; v_no := v_no + 1; v_amount := (e ->> 'amount')::numeric; v_tax := round(v_amount * coalesce(l.gst_percent, 0) / 100, 2);
    insert into public.trade_doc_lines(company_id, doc_id, line_no, parent_line_id, description, qty, hsn_code, gst_percent, gross_amount, taxable, tax, line_total, status, data)
    values (c.company_id, n.id, v_no, l.id, left('Price difference: ' || (e ->> 'name') || coalesce(' · ' || (e ->> 'note'), ''), 600), 1, l.hsn_code, l.gst_percent, v_amount, v_amount, v_tax, v_amount + v_tax, 'charge', '{"charge": "price_difference"}'); end loop;
  update public.trade_docs set tax_treatment = i.tax_treatment, place_of_supply = i.place_of_supply where id = n.id; perform private.trade_retotal(n.id);
  update public.trade_docs set cost_total = 0, cost_complete = true, approved_by = c.actor_id, approved_at = clock_timestamp(), posted_at = clock_timestamp(), posted_by = c.actor_id where id = n.id returning * into n;
  perform private.trade_finpost(c, n.id, 'sale', n.grand_total, jsonb_build_array(jsonb_build_object('ledger', 'Trade debtors', 'dr', n.grand_total), jsonb_build_object('ledger', 'Sales', 'cr', n.taxable), jsonb_build_object('ledger', 'Output CGST', 'cr', n.cgst), jsonb_build_object('ledger', case n.tax_treatment when 'cgst_utgst' then 'Output UTGST' else 'Output SGST' end, 'cr', n.sgst), jsonb_build_object('ledger', 'Output IGST', 'cr', n.igst)));
  update public.trade_approvals set status = 'used' where id = a.id; return jsonb_build_object('debit_note_id', n.id, 'debit_note_no', n.doc_no);
end $$;

-- ------------------------------------------------------------------ both sides of the material Omalco sold to this dealer
/* Omalco's cost and profit are read only by Omalco's owner and admins, never by the dealer and never by a report the system runs for the dealer. */
create function private.trade_omalco_profit(c private.trade_ctx, p_sites uuid[], p_site uuid, p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_own boolean := c.hq and c.app_role in ('owner', 'admin') and p_site is null; v_customer text := (select settings ->> 'omalco_customer_id' from public.trade_units where id = c.unit_id); v_jobs uuid[] := '{}'; r jsonb; v_hide text[] := array['omalco_jobs', 'omalco_unknown', 'omalco_kg', 'omalco_sales', 'omalco_cost', 'omalco_profit', 'omalco_per_kg', 'together'];
begin
  if not (private.trade_can(c, 'cost') and (private.trade_can(c, 'sell') or private.trade_can(c, 'finance_view'))) then raise exception 'Your role at this dealer does not allow this report' using errcode = '42501'; end if;
  if v_own and v_customer is not null then select coalesce(array_agg(j.id), '{}') into v_jobs from public.production_jobs j join public.orders o on o.id = j.order_id and o.company_id = j.company_id where j.company_id = c.company_id and o.customer_id::text = v_customer and j.status = 'completed' and (j.completed_at at time zone 'Asia/Kolkata')::date between p_from and p_to; end if;
  with o as (select coalesce(q.section_number, q.profile_code, 'Not recorded') section, count(*) filter (where x.complete and x.revenue is not null) jobs, count(*) filter (where not coalesce(x.complete and x.revenue is not null, false)) unknown, sum(x.good_kg) filter (where x.complete and x.revenue is not null) kg, sum(x.revenue) filter (where x.complete) sales, sum(x.total_cost) filter (where x.complete and x.revenue is not null) cost from private.fs12_job_costs(c.company_id, p_from, p_to, v_jobs) x left join public.aluminium_profiles q on q.id = x.profile_id where cardinality(v_jobs) > 0 group by 1),
  b as (select section, sum(kg) kg, sum(amount) amount from private.trade_f_purchases where unit_id = c.unit_id and site_id = any(p_sites) and channel = 'omalco' and day between p_from and p_to group by 1),
  s as (select section, sum(kg) kg, sum(taxable) taxable, sum(cost) cost, sum(taxable - cost) filter (where cost is not null) gp, sum(taxable) filter (where cost is not null) known, coalesce(sum(taxable) filter (where cost is null), 0) uncosted from private.trade_f_sales where unit_id = c.unit_id and site_id = any(p_sites) and source = 'omalco' and day between p_from and p_to group by 1),
  k as (select section from o union select section from b union select section from s)
  select jsonb_agg(to_jsonb(z) order by z.together desc nulls last, z.gp desc nulls last, z.section) into r from (select k.section, o.jobs omalco_jobs, o.unknown omalco_unknown, o.kg omalco_kg, round(o.sales, 2) omalco_sales, round(o.cost, 2) omalco_cost, round(o.sales - o.cost, 2) omalco_profit, round((o.sales - o.cost) / nullif(o.kg, 0), 2) omalco_per_kg, b.kg bought_kg, round(b.amount, 2) bought, s.kg, s.taxable, s.cost, s.gp, round(100 * s.gp / nullif(s.known, 0), 2) margin, s.uncosted, case when v_own then round(coalesce(o.sales - o.cost, 0) + coalesce(s.gp, 0), 2) end together from k left join o using (section) left join b using (section) left join s using (section)) z;
  return jsonb_build_object('rows', case when v_own then coalesce(r, '[]'::jsonb) else (select coalesce(jsonb_agg(y - v_hide order by n), '[]'::jsonb) from jsonb_array_elements(r) with ordinality q(y, n)) end, 'own', v_own, 'linked', v_customer is not null, 'hide', case when v_own then '[]'::jsonb else to_jsonb(v_hide) end, 'from', p_from, 'to', p_to, 'as_of', clock_timestamp(), 'site', (select name from public.trade_sites where id = p_site));
end $$;

-- ------------------------------------------------------------------ the approved fields of the two new datasets
insert into private.trade_datasets values ('pieces', 'trade_f_pieces', 'Pieces now', '{view}', false), ('revisions', 'trade_f_revisions', 'Quotation revisions', '{quote,finance_view}', true);
insert into private.trade_fields(dataset, field, role, kind, label, expr) values ('revisions', 'day', 'dim', 'date', 'Date', 'f.day'), ('revisions', 'week', 'dim', 'date', 'Week from', 'date_trunc(''week'', f.day)::date'), ('revisions', 'month', 'dim', 'month', 'Month', 'date_trunc(''month'', f.day)::date');
do $$ declare b record; x text; p text[]; v_role text; begin
  for b in select * from (values
    ('pieces', 'piece|Piece|text;piece_no|Piece number|int;state|State|words;bundle|Bundle|text;lot_id|Bundle|id;site|Site|text;location|Location|text;status|Status|words;section|Section|text;sku|Product|text;product|Name|text;product_id|Product|id;finish|Finish|text;colour|Colour|text;length_mm|Length mm|length;weight_basis|Weight|words;coded_at|Code given|datetime;out_at|Left|datetime;out_why|Left by|words;document|Document|text;doc_id|Document|id',
      'pieces|Pieces|qty;kg|Weight kg|kg;kg_piece|kg a piece|kg||sum(f.kg) / nullif(sum(f.pieces), 0);bundles|Bundles|int||count(distinct f.lot_id)'),
    ('revisions', 'first_number|First number|text;revision|Revision|int;number|Document|text;doc_id|Document|id;doc_type|Type|words;status|Status|words;site|Site|text;customer|Customer|text;customer_id|Customer|id;changes|What changed|text;reason|Reason|text;made_by|Made by|text;created_at|Time|datetime;valid_until|Valid until|date',
      'documents|Documents|int||count(*);total|Total|money;previous_total|Total before|money;difference|Difference|money')) v(d, dims, metrics) loop
    foreach v_role in array array['dim', 'metric'] loop
      foreach x in array string_to_array(case v_role when 'dim' then b.dims else b.metrics end, ';') loop p := string_to_array(x, '|');
        insert into private.trade_fields(dataset, field, role, kind, label, expr, cap) values (b.d, p[1], v_role, p[3], p[2], coalesce(nullif(array_to_string(p[5:], '|'), ''), case when v_role = 'dim' then 'f.' || p[1] else 'sum(f.' || p[1] || ')' end), nullif(p[4], '')); end loop; end loop; end loop;
  -- A replaced quotation is neither won nor lost, and a debit note is not one more bill.
  update private.trade_fields set expr = replace(expr, '''draft'', ''approval'', ''cancelled''', '''draft'', ''approval'', ''cancelled'', ''revised''') where dataset = 'docs' and field = 'conversion' and expr like '%''draft'', ''approval'', ''cancelled'')%'; if not found then raise exception 'The function docs.conversion is not the expected one'; end if;
  update private.trade_fields set expr = 'count(distinct f.doc_id) filter (where not f.is_return and f.sold_from is distinct from ''debit_note'')' where dataset = 'sales' and field = 'bills' and expr = 'count(distinct f.doc_id) filter (where not f.is_return)'; if not found then raise exception 'The function sales.bills is not the expected one'; end if;
end $$;
update private.trade_forms set title = 'Debit note', types = '{supplier_return,invoice}' where form = 'debit_note';

-- ------------------------------------------------------------------ the existing functions
-- Changes to one function that stand together are made in one step.
do $$ declare x text[]; v_def text; v_last text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['private.trade_doc_new', $p$p_type, private.trade_next_no(c.unit_id, p_type, v_day), p_site$p$, $p$p_type, coalesce(p_fields ->> 'doc_no', private.trade_next_no(c.unit_id, p_type, v_day)), p_site$p$],
    ['private.trade_next_no', $p$when 'supplier_return' then 'R' else v_tag end$p$, $p$when 'supplier_return' then 'R' when 'debit_note' then 'N' else v_tag end$p$],
    ['private.trade_next_no', $p$'transfer', 'supplier_return') then return$p$, $p$'transfer', 'supplier_return', 'debit_note') then return$p$],
    ['public.trade_command', $p$    when split_part(p_command, '.', 1) = 'dealer' then$p$, $p$    when p_command in ('piece.code', 'piece.out', 'piece.place') then private.trade_cmd_piece(c, p_command, p) when p_command = 'debit.ask' then private.trade_debit_ask(c, p) when split_part(p_command, '.', 1) = 'dealer' then$p$],
    -- Pieces: a scanned piece finds its bundle wherever a bundle is scanned.
    ['private.trade_scan_lot', $p$l.lot_code = upper(v.code)))$p$, $p$l.lot_code = upper(v.code)), (select y.lot_id from public.trade_pieces y where y.unit_id = p_unit and y.state = 'in_stock' and (y.token = v.code or y.code = upper(v.code))))$p$],
    ['private.trade_cmd_order', $p$if not (upper(v_text) = l.lot_code or exists (select 1 from public.trade_qr_tokens q where q.token = v_text and q.kind = 'lot' and q.ref_id = l.id)) then$p$, $p$if private.trade_scan_lot(c.unit_id, v_text) is distinct from l.id then$p$],
    ['private.trade_cmd_count', $p$where x.doc_id = d.id and (y.lot_code = upper(v_text) or y.id = (select ref_id from public.trade_qr_tokens where token = v_text and kind = 'lot'))$p$, $p$where x.doc_id = d.id and y.id = private.trade_scan_lot(c.unit_id, v_text)$p$],
    ['private.trade_cmd_count', $p$where y.unit_id = c.unit_id and (y.lot_code = upper(v_text) or y.id = (select ref_id from public.trade_qr_tokens where token = v_text and kind = 'lot'))$p$, $p$where y.unit_id = c.unit_id and y.id = private.trade_scan_lot(c.unit_id, v_text)$p$],
    ['public.trade_read', $p$elsif p_view = 'lot.get' then v_unit$p$, $p$elsif p_view in ('lot.get', 'pieces') then v_unit$p$],
    ['public.trade_read', $p$  if p_view = 'pack' then return$p$, $p$  if p_view = 'pieces' then return private.trade_read_pieces(c, v_sites, p); end if; if p_view = 'pack' then return$p$],
    ['public.trade_read', $p$jsonb_build_object('unit_id', l.unit_id, 'lot', to_jsonb(l)$p$, $p$jsonb_build_object('unit_id', l.unit_id, 'pieces', case when q.kind = 'profile' then private.trade_piece_counts(l.id) end, 'lot', to_jsonb(l)$p$],
    ['public.trade_read', $p$    if r is null then select jsonb_build_object('kind', 'location', 'id', x.id, 'retired', false)$p$, $p$    if r is null then select jsonb_build_object('kind', 'lot', 'id', y.lot_id, 'retired', false, 'piece', jsonb_build_object('code', y.code, 'state', y.state, 'why', y.out_why, 'at', y.out_at)) into r from public.trade_pieces y where y.unit_id = c.unit_id and (y.token = v_text or y.code = upper(v_text)); end if; if r is null then select jsonb_build_object('kind', 'location', 'id', x.id, 'retired', false)$p$],
    ['private.trade_cmd_sale', $p$    d := private.trade_take_payments(c, d, p, v_appr);$p$, $p$    perform private.trade_sale_pieces(c, d.id, p -> 'lines'); d := private.trade_take_payments(c, d, p, v_appr);$p$],
    -- Revisions.
    ['private.trade_transitions', $p$'draft>approval draft>approved draft>cancelled approval>approved approval>draft approval>rejected approval>cancelled approved>sent approved>accepted approved>cancelled approved>expired sent>accepted sent>rejected sent>expired sent>cancelled accepted>converted'),
    ('proforma', '$p$, $p$'approved>revised sent>revised expired>revised rejected>revised cancelled>revised draft>approval draft>approved draft>cancelled approval>approved approval>draft approval>rejected approval>cancelled approved>sent approved>accepted approved>cancelled approved>expired sent>accepted sent>rejected sent>expired sent>cancelled accepted>converted'),
    ('proforma', 'approved>revised sent>revised expired>revised rejected>revised cancelled>revised $p$],
    ['private.trade_cmd_order', $p$d := private.trade_doc_new(c, v_type, s.id, 'draft', jsonb_strip_nulls($p$, $p$d := private.trade_doc_new(c, v_type, s.id, 'draft', private.trade_revision(c, case when p_command = 'quote.save' then p else p - 'revises_id' end, v_type, k.id, jsonb_strip_nulls($p$],
    ['private.trade_cmd_order', $p$'entry', p ->> 'entry')))));$p$, $p$'entry', p ->> 'entry'))))));$p$],
    ['private.trade_doc_json', $p$    'related', ($p$, $p$    'revisions', case when d.doc_type in ('quotation', 'proforma') and (d.data ? 'root_id' or d.status = 'revised') then (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'doc_no', x.doc_no, 'revision', coalesce((x.data ->> 'revision')::integer, 0), 'status', x.status, 'day', x.doc_date, 'total', case when v_money then x.grand_total end, 'reason', x.data ->> 'revision_reason', 'changes', case when v_money and x.data ? 'revises' then private.trade_revision_changes((x.data ->> 'revises')::uuid, x.id) end) order by coalesce((x.data ->> 'revision')::integer, 0)), '[]'::jsonb) from public.trade_docs x where x.unit_id = d.unit_id and (x.id::text = coalesce(d.data ->> 'root_id', d.id::text) or x.data ->> 'root_id' = coalesce(d.data ->> 'root_id', d.id::text))) else '[]'::jsonb end,
    'related', ($p$],
    ['private.trade_dashboard', $p$status not in ('draft', 'approval', 'cancelled')), 'quotes_won'$p$, $p$status not in ('draft', 'approval', 'cancelled', 'revised')), 'quotes_won'$p$],
    ['private.trade_special', $p$max(k.grand_total) filter (where k.doc_type in ('quotation', 'proforma')) quoted$p$, $p$max(k.grand_total) filter (where k.doc_type in ('quotation', 'proforma') and k.status <> 'revised') quoted$p$],
    -- Debit notes.
    ['private.trade_cmd_approval', $p$elsif a.kind = 'reservation_move' and v_yes then$p$, $p$elsif a.kind = 'debit_note' then if v_yes then v_out := private.trade_debit_post(c, d, a); end if;
  elsif a.kind = 'reservation_move' and v_yes then$p$],
    ['private.trade_cmd_sale', $p$    if d.status <> 'posted' then raise exception '% is already cancelled', d.doc_no using errcode = '23514'; end if;$p$, $p$    if d.status <> 'posted' then raise exception '% is already cancelled', d.doc_no using errcode = '23514'; elsif private.trade_debit_open(d.id) is not null then raise exception '% has the debit note %. Cancel that first.', d.doc_no, private.trade_debit_open(d.id) using errcode = '23514'; end if;$p$],
    ['private.trade_cmd_sale', $p$    if d.data ->> 'handover' <> 'pending' then raise$p$, $p$    if d.source_kind = 'debit_note' then raise exception 'No material belongs to a debit note' using errcode = '23514'; elsif d.data ->> 'handover' <> 'pending' then raise$p$],
    ['private.trade_sale_reverse', $p$  if exists (select 1 from public.trade_docs x where x.parent_id = d.id and x.doc_type = 'customer_return'$p$, $p$  if private.trade_debit_open(d.id) is not null then raise exception '% has the debit note %. Cancel that first.', d.doc_no, private.trade_debit_open(d.id) using errcode = '23514'; end if; if exists (select 1 from public.trade_docs x where x.parent_id = d.id and x.doc_type = 'customer_return'$p$],
    ['private.trade_paper_event', $p$new.doc_type || ':' ||$p$, $p$case when new.doc_type = 'invoice' and new.source_kind = 'debit_note' then 'debit' else new.doc_type end || ':' ||$p$],
    ['private.trade_paper_auto', $p$where x.auto_on = p_event and$p$, $p$where (x.auto_on = p_event or (x.form = 'debit_note' and p_event = 'debit:posted')) and$p$],
    ['private.trade_paper_content', $p$    if p_form.form = 'debit_note' then$p$, $p$    if d.doc_type = 'invoice' and (p_form.form = 'debit_note') <> (coalesce(d.source_kind, '') = 'debit_note') then raise exception '%', case when p_form.form = 'debit_note' then 'Choose a debit note, not a bill' else 'A debit note has a form of its own' end using errcode = '23514'; end if;
    if p_form.form = 'debit_note' and d.doc_type = 'invoice' then
      if d.status <> 'posted' then raise exception '% is cancelled', d.doc_no using errcode = '23514'; end if; r := jsonb_set(r - v_cost, '{lines}', (select coalesce(jsonb_agg(x - v_cost - 'lot_code'), '[]'::jsonb) from jsonb_array_elements(r -> 'lines') x));
    elsif p_form.form = 'debit_note' then$p$],
    ['private.trade_report', $p$where d.unit_id = v_u and d.doc_type = 'invoice' and d.status = 'posted' and not exists (select 1 from public.trade_movements m where m.doc_id = d.id$p$, $p$where d.unit_id = v_u and d.doc_type = 'invoice' and d.source_kind is distinct from 'debit_note' and d.status = 'posted' and not exists (select 1 from public.trade_movements m where m.doc_id = d.id$p$],
    ['private.trade_special', $p$d.id doc_id, d.doc_type kind, d.status, coalesce(d.party_name, 'Walk-in') customer$p$, $p$d.id doc_id, case when d.doc_type = 'invoice' and d.source_kind = 'debit_note' then 'debit_note' else d.doc_type end kind, d.status, coalesce(d.party_name, 'Walk-in') customer$p$],
    ['private.trade_special', $p$on true where i.unit_id = v_u and i.doc_type = 'invoice' and i.status = 'posted'$p$, $p$on true where i.unit_id = v_u and i.doc_type = 'invoice' and i.source_kind is distinct from 'debit_note' and i.status = 'posted'$p$],
    ['private.trade_read_money', $p$x.doc_type as kind, null::text as mode$p$, $p$case when x.doc_type = 'invoice' and x.source_kind = 'debit_note' then 'debit_note' else x.doc_type end as kind, null::text as mode$p$],
    ['public.trade_read', $p$jsonb_build_object('id', x.id, 'doc_no', x.doc_no, 'status', x.status, 'day', x.doc_date, 'due_at', x.due_at,$p$, $p$jsonb_build_object('id', x.id, 'doc_no', x.doc_no, 'status', x.status, 'source_kind', x.source_kind, 'day', x.doc_date, 'due_at', x.due_at,$p$],
    -- Omalco's side of the material.
    ['private.trade_special', $p$  elsif p_key in ('omalco_requests', 'omalco_account', 'omalco_trace', 'omalco_stock') then$p$, $p$  elsif p_key = 'omalco_profit' then return private.trade_omalco_profit(c, v_sites, v_site, v_from, v_to);
  elsif p_key in ('omalco_requests', 'omalco_account', 'omalco_trace', 'omalco_stock') then$p$]] loop
    x[2] := replace(x[2], chr(13), ''); x[3] := replace(x[3], chr(13), '');
    if v_last is distinct from x[1] then if v_last is not null then execute v_def; end if; v_last := x[1]; select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; end if; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; v_def := replace(v_def, x[2], x[3]); end loop; execute v_def; end $$;

alter table public.trade_pieces enable row level security;
revoke all on public.trade_pieces from public, anon, authenticated, service_role;
create trigger zz_trade_history after insert or update or delete on public.trade_pieces for each row execute function private.audit_row_change('trade');
do $$ declare f record; r record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for f in select c.relname from pg_class c where c.relnamespace = 'private'::regnamespace and c.relname in ('trade_f_pieces', 'trade_f_revisions') loop execute format('revoke all on private.%I from public, anon, authenticated, service_role', f.relname); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name = 'trade_pieces' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
