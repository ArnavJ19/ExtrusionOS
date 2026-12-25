-- Dealer inventory system (11): customer statements, payment receipts and the supplier ledger.
--   * Every payment taken or refunded gets a number of its own, so that a receipt can be printed for it.
--   * A customer statement for any period: opening balance, each entry, closing balance and the bills still open.
--   * What a supplier billed, was paid and credited is recorded by finance. An entry is never edited: a wrong one is reversed.
--   * Cash paid to a supplier leaves the drawer, so the end-of-day count expects that much less.
begin;
set local lock_timeout = '5s';

alter table public.trade_payments add column receipt_no text check (length(receipt_no) <= 40);
alter table public.trade_finance_postings add column party text check (length(party) <= 200);
create unique index trade_payments_receipt_no on public.trade_payments(unit_id, receipt_no) where receipt_no is not null;
create function private.trade_payment_number() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.kind = 'receipt' and new.mode <> 'credit_note' then new.receipt_no := private.trade_next_no(new.unit_id, 'rct', new.business_date);
  elsif new.kind = 'refund' and new.mode <> 'credit_note' then new.receipt_no := private.trade_next_no(new.unit_id, 'pay', new.business_date); end if;
  return new;
end $$;
create trigger b_trade_payment_number before insert on public.trade_payments for each row execute function private.trade_payment_number();

create table public.trade_supplier_entries (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, vendor_id uuid not null, entry_no text not null,
  kind text not null check (kind in ('opening', 'bill', 'payment', 'credit', 'reversal')), amount numeric(16,2) not null check (amount > 0), gst numeric(16,2) not null default 0 check (gst >= 0 and gst < amount),
  day date not null, mode text check (mode in ('cash', 'upi', 'bank', 'cheque')), reference text check (length(reference) <= 120), note text check (length(note) <= 300),
  receipt_id uuid, return_id uuid, reverses_id uuid unique references public.trade_supplier_entries(id), legs jsonb not null, business_date date not null, recorded_by uuid not null references public.app_users(id), recorded_at timestamptz not null default clock_timestamp(),
  unique (unit_id, entry_no), check ((kind = 'reversal') = (reverses_id is not null)), check (kind = 'reversal' or (kind = 'payment') = (mode is not null)), check (mode is null or mode = 'cash' or reference is not null), check (receipt_id is null or kind = 'bill'), check (return_id is null or kind = 'credit'),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (unit_id, vendor_id) references public.trade_vendors(unit_id, id), foreign key (unit_id, site_id) references public.trade_sites(unit_id, id),
  foreign key (company_id, receipt_id) references public.trade_docs(company_id, id), foreign key (company_id, return_id) references public.trade_docs(company_id, id));
create index trade_supplier_entries_ledger on public.trade_supplier_entries(unit_id, vendor_id, day, recorded_at);
create index trade_supplier_entries_day on public.trade_supplier_entries(site_id, business_date) where mode is not null;
alter table public.trade_supplier_entries enable row level security; revoke all on public.trade_supplier_entries from public, anon, authenticated, service_role;
create trigger a_trade_immutable before update or delete on public.trade_supplier_entries for each row execute function private.fs_guard_append_only();

-- ------------------------------------------------------------------ balances
-- What an entry adds to the amount owed to the supplier. A reversal takes back exactly what its entry added.
create function private.trade_supplier_owed(e public.trade_supplier_entries) returns numeric language sql stable security definer set search_path = public, private as $$
  select case e.kind when 'opening' then e.amount when 'bill' then e.amount when 'payment' then -e.amount when 'credit' then -e.amount else (select -case when o.kind in ('opening', 'bill') then o.amount else -o.amount end from public.trade_supplier_entries o where o.id = e.reverses_id) end $$;
-- Money a site paid to suppliers on a day, by the drawer it left; a payment reversed today comes back.
create function private.trade_supplier_paid(p_site uuid, p_day date, p_modes text[]) returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce(sum(case when kind = 'payment' then amount else -amount end), 0) from public.trade_supplier_entries where site_id = p_site and business_date = p_day and mode = any(p_modes) $$;

create function private.trade_supplier_entry(c private.trade_ctx, p_site uuid, v public.trade_vendors, p_kind text, p_amount numeric, p_gst numeric, p_day date, p_mode text, p_ref text, p_note text, p_receipt uuid, p_return uuid, p_reverses uuid, p_legs jsonb) returns public.trade_supplier_entries language plpgsql security definer set search_path = public, private as $$
declare e public.trade_supplier_entries; v_legs jsonb; v_dr numeric; v_cr numeric;
begin
  select jsonb_agg(x), coalesce(sum((x ->> 'dr')::numeric), 0), coalesce(sum((x ->> 'cr')::numeric), 0) into v_legs, v_dr, v_cr from jsonb_array_elements(p_legs) x where coalesce((x ->> 'dr')::numeric, (x ->> 'cr')::numeric, 0) <> 0;
  if v_dr <> v_cr or v_dr = 0 then raise exception 'The accounting entry does not balance (% against %)', v_dr, v_cr using errcode = '23514'; end if;
  insert into public.trade_supplier_entries(company_id, unit_id, site_id, vendor_id, entry_no, kind, amount, gst, day, mode, reference, note, receipt_id, return_id, reverses_id, legs, business_date, recorded_by)
  values (c.company_id, c.unit_id, p_site, v.id, private.trade_next_no(c.unit_id, case p_kind when 'bill' then 'sbl' when 'payment' then 'spy' else 'sjv' end, private.business_today()), p_kind, p_amount, p_gst, p_day, p_mode, p_ref, p_note, p_receipt, p_return, p_reverses, v_legs, private.business_today(), c.actor_id) returning * into e;
  insert into public.trade_finance_postings(company_id, unit_id, site_id, doc_id, kind, amount, legs, business_date, posted_by, party) values (c.company_id, c.unit_id, p_site, null, 'supplier_' || p_kind, v_dr, v_legs, private.business_today(), c.actor_id, left(v.vendor_name || ' · ' || e.entry_no || coalesce(' · ' || p_ref, ''), 200));
  return e;
end $$;

create function private.trade_cmd_supplier(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare s public.trade_sites; v public.trade_vendors; e public.trade_supplier_entries; d public.trade_docs; v_amount numeric; v_gst numeric := 0; v_day date; v_mode text; v_ref text; v_note text; v_clear text; v_goods numeric; v_diff numeric; v_today date := private.business_today();
begin
  if p_command = 'supplier.reverse' then
    select * into e from public.trade_supplier_entries where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'an entry'); if not found then raise exception 'Choose an entry of this dealer' using errcode = '42501'; end if;
    perform private.trade_need(c, 'finance', e.site_id); perform pg_advisory_xact_lock(hashtextextended('trade_vendor:' || e.vendor_id, 0)); perform private.trade_check_day(e.site_id);
    if e.kind = 'reversal' then raise exception 'A reversal is not reversed; record the entry again' using errcode = '23514'; end if;
    if exists (select 1 from public.trade_supplier_entries where reverses_id = e.id) then raise exception '% is already reversed', e.entry_no using errcode = '23514'; end if;
    select * into v from public.trade_vendors where id = e.vendor_id;
    e := private.trade_supplier_entry(c, e.site_id, v, 'reversal', e.amount, e.gst, v_today, e.mode, case when e.mode is not null then coalesce(e.reference, e.entry_no) else e.reference end, private.trade_txt(p, 'reason', 'Reason', 5, 300), null, null, e.id, (select jsonb_agg(case when x ? 'dr' then jsonb_build_object('ledger', x -> 'ledger', 'cr', x -> 'dr') else jsonb_build_object('ledger', x -> 'ledger', 'dr', x -> 'cr') end) from jsonb_array_elements(e.legs) x));
    return jsonb_build_object('id', e.id, 'message', (select entry_no from public.trade_supplier_entries where id = e.reverses_id) || ' reversed');
  end if;

  s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'finance', s.id);
  select * into v from public.trade_vendors where unit_id = c.unit_id and id = private.trade_uid(p, 'vendor_id', 'a supplier'); if not found then raise exception 'Choose a supplier of this dealer' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('trade_vendor:' || v.id, 0)); perform private.trade_check_day(s.id);
  v_amount := private.trade_num(p, 'amount', 'Amount', 0.01, 1000000000); if v_amount <> round(v_amount, 2) then raise exception 'Enter the amount in rupees and paise' using errcode = '22023'; end if;
  v_note := private.trade_txt(p, 'note', 'Note', 2, 300, false); v_ref := private.trade_txt(p, 'reference', case p_command when 'supplier.bill' then 'Bill number' else 'Reference' end, 1, 120, p_command = 'supplier.bill');
  v_day := coalesce(private.trade_date(p, 'day', 'Date', false), v_today); if v_day > v_today then raise exception 'The date cannot be in the future' using errcode = '22023'; end if;
  v_clear := case when v.is_omalco then 'Omalco inter-unit account' else 'Goods received, bill pending' end;

  if p_command = 'supplier.opening' then
    if exists (select 1 from public.trade_supplier_entries x where x.vendor_id = v.id and x.kind = 'opening' and not exists (select 1 from public.trade_supplier_entries y where y.reverses_id = x.id)) then raise exception 'The balance brought forward is already recorded' using errcode = '23514'; end if;
    e := private.trade_supplier_entry(c, s.id, v, 'opening', v_amount, 0, v_day, null, v_ref, v_note, null, null, null, jsonb_build_array(jsonb_build_object('ledger', 'Opening balances', 'dr', v_amount), jsonb_build_object('ledger', 'Trade creditors', 'cr', v_amount)));
    return jsonb_build_object('id', e.id, 'message', 'Balance brought forward recorded');
  elsif p_command = 'supplier.bill' then
    v_gst := coalesce(private.trade_num(p, 'gst', 'GST in the bill', 0, 1000000000, false), 0); if v_gst <> round(v_gst, 2) or v_gst >= v_amount then raise exception 'The GST must be less than the bill amount' using errcode = '22023'; end if;
    if exists (select 1 from public.trade_supplier_entries x where x.vendor_id = v.id and x.kind = 'bill' and lower(x.reference) = lower(v_ref) and not exists (select 1 from public.trade_supplier_entries y where y.reverses_id = x.id)) then raise exception 'Bill % of this supplier is already recorded', v_ref using errcode = '23505'; end if;
    v_goods := v_amount - v_gst;
    if p ->> 'receipt_id' is not null then
      d := private.trade_doc_row(c, private.trade_uid(p, 'receipt_id', 'a receipt'), array['receipt']);
      if d.status <> 'posted' or not (d.vendor_id is not distinct from v.id or (v.is_omalco and d.source_kind in ('omalco_transfer', 'omalco_dispatch'))) then raise exception 'Choose a posted receipt from this supplier' using errcode = '23514'; end if;
      if exists (select 1 from public.trade_supplier_entries x where x.receipt_id = d.id and not exists (select 1 from public.trade_supplier_entries y where y.reverses_id = x.id)) then raise exception 'The bill of % is already recorded', d.doc_no using errcode = '23514'; end if;
      if d.cost_complete and d.cost_total > 0 then v_goods := round(d.cost_total, 2); end if;
    end if;
    v_diff := v_amount - v_gst - v_goods;   -- the bill against the value the goods were received at
    e := private.trade_supplier_entry(c, s.id, v, 'bill', v_amount, v_gst, v_day, null, v_ref, v_note, d.id, null, null, jsonb_build_array(jsonb_build_object('ledger', v_clear, 'dr', v_goods), jsonb_build_object('ledger', 'Input GST', 'dr', v_gst), jsonb_build_object('ledger', 'Purchase price difference', case when v_diff >= 0 then 'dr' else 'cr' end, abs(v_diff)), jsonb_build_object('ledger', 'Trade creditors', 'cr', v_amount)));
    return jsonb_build_object('id', e.id, 'message', 'Bill ' || v_ref || ' recorded' || case when v_diff <> 0 then '. It differs from the value of the goods received by ' || abs(v_diff) else '' end);
  elsif p_command = 'supplier.pay' then
    v_mode := private.trade_txt(p, 'mode', 'Payment mode', 3, 10); if v_mode not in ('cash', 'upi', 'bank', 'cheque') then raise exception 'Choose the payment mode' using errcode = '22023'; end if;
    if v_mode <> 'cash' and v_ref is null then raise exception 'Enter the % reference', case v_mode when 'upi' then 'UPI' when 'bank' then 'bank' else 'cheque' end using errcode = '22023'; end if;
    if v_mode = 'cash' and v_day <> v_today then raise exception 'Cash is recorded on the day it leaves the drawer' using errcode = '22023'; end if;
    e := private.trade_supplier_entry(c, s.id, v, 'payment', v_amount, 0, v_day, v_mode, v_ref, v_note, null, null, null, jsonb_build_array(jsonb_build_object('ledger', 'Trade creditors', 'dr', v_amount), jsonb_build_object('ledger', case v_mode when 'cash' then 'Cash' when 'upi' then 'UPI collections' else 'Bank' end, 'cr', v_amount)));
    return jsonb_build_object('id', e.id, 'message', v_amount || ' paid to ' || v.vendor_name);
  elsif p_command = 'supplier.credit' then
    if p ->> 'return_id' is not null then
      d := private.trade_doc_row(c, private.trade_uid(p, 'return_id', 'a supplier return'), array['supplier_return']); if d.status <> 'posted' or d.vendor_id is distinct from v.id then raise exception 'Choose a posted return to this supplier' using errcode = '23514'; end if;
      if exists (select 1 from public.trade_supplier_entries x where x.return_id = d.id and not exists (select 1 from public.trade_supplier_entries y where y.reverses_id = x.id)) then raise exception 'The credit for % is already recorded', d.doc_no using errcode = '23514'; end if;
    end if;
    v_gst := coalesce(private.trade_num(p, 'gst', 'GST in the credit note', 0, 1000000000, false), 0); if v_gst <> round(v_gst, 2) or v_gst >= v_amount then raise exception 'The GST must be less than the credit' using errcode = '22023'; end if;
    e := private.trade_supplier_entry(c, s.id, v, 'credit', v_amount, v_gst, v_day, null, v_ref, v_note, null, d.id, null, jsonb_build_array(jsonb_build_object('ledger', 'Trade creditors', 'dr', v_amount), jsonb_build_object('ledger', 'Supplier debit notes', 'cr', v_amount - v_gst), jsonb_build_object('ledger', 'Input GST', 'cr', v_gst)));
    return jsonb_build_object('id', e.id, 'message', 'Credit of ' || v_amount || ' recorded');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ reads
create function private.trade_read_money(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_id uuid := private.trade_uid(p, 'id', case p_view when 'payment.paper' then 'a payment' when 'supplier.ledger' then 'a supplier' else 'a customer' end); v_from date := private.trade_date(p, 'from', 'From', false); v_to date := coalesce(private.trade_date(p, 'to', 'To', false), private.business_today()); r jsonb; k public.trade_customers; v public.trade_vendors; q public.trade_payments; d public.trade_docs;
begin
  if v_from > v_to then raise exception 'The first date is after the last date' using errcode = '22023'; end if;
  if p_view = 'supplier.ledger' then
    if not (private.trade_can(c, 'finance_view') or private.trade_can(c, 'cost')) then raise exception 'The supplier ledger needs a finance or purchase role' using errcode = '42501'; end if;
    select * into v from public.trade_vendors where unit_id = c.unit_id and id = v_id; if not found then raise exception 'Choose a supplier of this dealer' using errcode = '42501'; end if;
    with g as (select e.*, private.trade_supplier_owed(e) owed from public.trade_supplier_entries e where e.unit_id = c.unit_id and e.vendor_id = v.id and e.day <= v_to), h as (select * from g where v_from is null or day >= v_from)
    select jsonb_build_object('party', jsonb_build_object('id', v.id, 'name', v.vendor_name, 'phone', v.phone, 'gstin', v.gst_number, 'address', concat_ws(', ', v.address, v.city), 'omalco', v.is_omalco), 'entity', private.trade_entity_json(c.unit_id), 'from', coalesce(v_from, (select min(day) from g), v_to), 'to', v_to, 'can_record', private.trade_can(c, 'finance'),
      'opening', (select coalesce(sum(owed), 0) from g where day < v_from), 'closing', (select coalesce(sum(owed), 0) from g), 'added', (select coalesce(sum(owed) filter (where owed > 0), 0) from h), 'taken', (select coalesce(-sum(owed) filter (where owed < 0), 0) from h),
      'entries', (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'day', h.day, 'number', h.entry_no, 'kind', h.kind, 'mode', h.mode, 'reference', h.reference, 'note', h.note, 'gst', h.gst, 'added', case when h.owed > 0 then h.owed end, 'taken', case when h.owed < 0 then -h.owed end, 'doc_id', x.id, 'doc_no', x.doc_no, 'reversed', exists (select 1 from public.trade_supplier_entries y where y.reverses_id = h.id), 'reverses', (select entry_no from public.trade_supplier_entries y where y.id = h.reverses_id)) order by h.day, h.recorded_at, h.entry_no), '[]'::jsonb) from h left join public.trade_docs x on x.id = coalesce(h.receipt_id, h.return_id)),
      -- Goods that came in without a bill in this ledger, and returns without a credit: the ledger is not complete until these are gone.
      'unbilled', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', x.doc_no, 'day', x.doc_date, 'reference', x.source_ref, 'value', x.cost_total) order by x.doc_date, x.doc_no), '[]'::jsonb) from public.trade_docs x where x.unit_id = c.unit_id and x.doc_type = 'receipt' and x.status = 'posted' and (x.vendor_id = v.id or (v.is_omalco and x.source_kind in ('omalco_transfer', 'omalco_dispatch'))) and not exists (select 1 from public.trade_supplier_entries y where y.receipt_id = x.id and not exists (select 1 from public.trade_supplier_entries z where z.reverses_id = y.id))),
      'uncredited', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', x.doc_no, 'day', x.doc_date, 'reference', x.data ->> 'debit_note_ref', 'value', x.cost_total) order by x.doc_date, x.doc_no), '[]'::jsonb) from public.trade_docs x where x.unit_id = c.unit_id and x.doc_type = 'supplier_return' and x.status = 'posted' and x.vendor_id = v.id and not exists (select 1 from public.trade_supplier_entries y where y.return_id = x.id and not exists (select 1 from public.trade_supplier_entries z where z.reverses_id = y.id)))) into r;
    return r;
  end if;

  if not (private.trade_can(c, 'payment') or private.trade_can(c, 'finance_view')) then raise exception 'The ledger needs a finance or counter role' using errcode = '42501'; end if;
  if p_view = 'payment.paper' then
    select * into q from public.trade_payments where unit_id = c.unit_id and id = v_id; if not found or not q.site_id = any(p_sites) then raise exception 'That payment is not available to you' using errcode = '42501'; end if;
    if q.receipt_no is null then raise exception 'An adjustment has no receipt; print the bill or the credit note' using errcode = '23514'; end if;
    select * into d from public.trade_docs where id = q.doc_id; select * into k from public.trade_customers where id = q.customer_id;
    return jsonb_build_object('number', q.receipt_no, 'kind', q.kind, 'mode', q.mode, 'amount', q.amount, 'reference', q.reference, 'note', q.note, 'day', q.business_date, 'at', q.recorded_at, 'site', (select name from public.trade_sites where id = q.site_id), 'by', (select full_name from public.app_users where id = q.recorded_by), 'entity', private.trade_entity_json(c.unit_id),
      'party', jsonb_build_object('name', coalesce(nullif(k.company_name, ''), k.customer_name, d.party_name, q.party_name), 'phone', coalesce(k.phone, d.party_phone), 'gstin', k.gst_number, 'address', k.billing_address), 'invoice', case when d.id is not null then jsonb_build_object('number', d.doc_no, 'day', d.doc_date, 'total', d.grand_total, 'due', private.trade_due(d), 'status', d.status) end);
  end if;

  select * into k from public.trade_customers where unit_id = c.unit_id and id = v_id; if not found then raise exception 'Choose an active customer' using errcode = '42501'; end if;
  with g as (
    select x.posted_at as at, x.doc_date as day, x.doc_type as kind, null::text as mode, null::text as reference, x.doc_no as number, x.id as doc_id, null::text as doc_no, null::uuid as payment_id, case when x.doc_type = 'invoice' then x.grand_total else -x.grand_total end as owed from public.trade_docs x where x.unit_id = c.unit_id and x.customer_id = k.id and x.doc_type in ('invoice', 'credit_note') and x.status = 'posted' and x.doc_date <= v_to
    union all select y.recorded_at, y.business_date, y.kind, y.mode, y.reference, y.receipt_no, y.doc_id, (select doc_no from public.trade_docs where id = y.doc_id), y.id, case when y.kind = 'refund' then y.amount else -y.amount end from public.trade_payments y where y.unit_id = c.unit_id and y.customer_id = k.id and y.kind <> 'allocation' and y.mode <> 'credit_note' and y.business_date <= v_to), h as (select * from g where v_from is null or day >= v_from)
  select jsonb_build_object('party', jsonb_build_object('id', k.id, 'name', coalesce(nullif(k.company_name, ''), k.customer_name), 'phone', k.phone, 'gstin', k.gst_number, 'address', k.billing_address), 'entity', private.trade_entity_json(c.unit_id), 'from', coalesce(v_from, (select min(day) from g), v_to), 'to', v_to,
    'opening', (select coalesce(sum(owed), 0) from g where day < v_from), 'closing', (select coalesce(sum(owed), 0) from g), 'added', (select coalesce(sum(owed) filter (where owed > 0), 0) from h), 'taken', (select coalesce(-sum(owed) filter (where owed < 0), 0) from h), 'on_account', private.trade_on_account(c.unit_id, k.id),
    'entries', (select coalesce(jsonb_agg(jsonb_build_object('day', h.day, 'number', h.number, 'kind', h.kind, 'mode', h.mode, 'reference', h.reference, 'doc_id', h.doc_id, 'doc_no', h.doc_no, 'payment_id', h.payment_id, 'added', case when h.owed > 0 then h.owed end, 'taken', case when h.owed < 0 then -h.owed end) order by h.day, h.at, h.number), '[]'::jsonb) from h),
    'open', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', x.doc_no, 'day', x.doc_date, 'due_on', (x.due_at at time zone 'Asia/Kolkata')::date, 'total', x.grand_total, 'due', private.trade_due(x), 'late', greatest(private.business_today() - (x.due_at at time zone 'Asia/Kolkata')::date, 0)) order by x.doc_date, x.doc_no), '[]'::jsonb) from public.trade_docs x where x.unit_id = c.unit_id and x.customer_id = k.id and x.doc_type = 'invoice' and x.status = 'posted' and private.trade_due(x) > 0)) into r;
  return r;
end $$;

-- Each function is changed at one exact place; one that reads differently stops the migration.
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when split_part(p_command, ''.'', 1) = ''supplier'' then private.trade_cmd_supplier(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''customer.statement'', ''payment.paper'', ''supplier.ledger'') then return private.trade_read_money(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    ['public.trade_read', '''doc_no'', x.doc_no, ''party'', x.party_name, ''legs'', q.legs)', '''doc_no'', x.doc_no, ''party'', coalesce(x.party_name, q.party), ''legs'', q.legs)'],
    ['private.trade_day_summary', 'into v_pay from public.trade_payments where unit_id = p_unit and site_id = p_site and business_date = p_day;', 'into v_pay from public.trade_payments where unit_id = p_unit and site_id = p_site and business_date = p_day;
  v_pay := jsonb_build_object(''cash'', (v_pay ->> ''cash'')::numeric - private.trade_supplier_paid(p_site, p_day, array[''cash'']), ''upi'', (v_pay ->> ''upi'')::numeric - private.trade_supplier_paid(p_site, p_day, array[''upi'']), ''bank'', (v_pay ->> ''bank'')::numeric - private.trade_supplier_paid(p_site, p_day, array[''bank'', ''cheque'']), ''to_suppliers'', private.trade_supplier_paid(p_site, p_day, array[''cash'', ''upi'', ''bank'', ''cheque'']));'],
    ['private.trade_dealer_used', 'if exists (select 1 from public.trade_payments where unit_id = p_unit) then', 'if exists (select 1 from public.trade_payments where unit_id = p_unit) or exists (select 1 from public.trade_supplier_entries where unit_id = p_unit) then']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%)', x[1], v_hits; end if; execute replace(v_def, x[2], x[3]); end loop;
end $$;

do $$ declare f record; r record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name = 'trade_supplier_entries' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
