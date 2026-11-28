begin;

create table public.finance_purchase_commitments (
  company_id uuid not null references public.companies(id),
  purchase_order_id uuid not null,
  request_id uuid not null references public.supplier_comparison_requests(id),
  recommendation_id uuid not null references public.supplier_comparison_recommendations(id),
  delivery_date date not null,
  payment_days integer not null check (payment_days between 0 and 365),
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key (company_id, purchase_order_id),
  unique (company_id, request_id),
  foreign key (purchase_order_id, company_id) references public.purchase_orders(id, company_id)
);

create table public.finance_scrap_purchase_terms (
  company_id uuid not null references public.companies(id),
  purchase_order_line_id uuid not null references public.purchase_order_lines(id),
  grade text not null,
  metal_rate numeric(12,2) not null check (metal_rate > 0),
  grade_discount numeric(12,2) not null check (grade_discount >= 0 and grade_discount < metal_rate),
  rate_reference text not null,
  created_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, purchase_order_line_id)
);

create table public.finance_purchase_inspections (
  company_id uuid not null references public.companies(id),
  receipt_id uuid not null references public.purchase_receipts(id),
  gross_kg numeric(14,3) not null check (gross_kg > 0),
  tare_kg numeric(14,3) not null check (tare_kg >= 0 and tare_kg < gross_kg),
  ticket text not null,
  inspection jsonb not null,
  fingerprint text not null,
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key (company_id, receipt_id),
  unique (company_id, ticket)
);

create table public.finance_purchase_match_approvals (
  company_id uuid not null references public.companies(id),
  bill_id uuid not null references public.supplier_purchase_bills(id),
  fingerprint text not null,
  reason text not null,
  actor_id uuid not null references public.app_users(id),
  approved_at timestamptz not null default clock_timestamp(),
  primary key (company_id, bill_id, fingerprint)
);

create table public.finance_supplier_tax_reviews (
  company_id uuid not null references public.companies(id),
  bill_id uuid not null references public.supplier_purchase_bills(id),
  tds_review boolean not null,
  tcs_review boolean not null,
  note text not null,
  actor_id uuid not null references public.app_users(id),
  saved_at timestamptz not null default clock_timestamp(),
  primary key (company_id, bill_id)
);

alter table public.finance_purchase_commitments enable row level security;
alter table public.finance_scrap_purchase_terms enable row level security;
alter table public.finance_purchase_inspections enable row level security;
alter table public.finance_purchase_match_approvals enable row level security;
alter table public.finance_supplier_tax_reviews enable row level security;
revoke all on public.finance_purchase_commitments, public.finance_scrap_purchase_terms, public.finance_purchase_inspections,
  public.finance_purchase_match_approvals, public.finance_supplier_tax_reviews from public, anon, authenticated;

alter function private.purchase_bill_match(uuid, uuid) rename to fs_purchase_bill_match_raw;

create function private.fs_purchase_match_fingerprint(p_bill public.supplier_purchase_bills, p_snapshot jsonb)
returns text language sql immutable set search_path = '' as $$
  select md5(p_bill.review_hash || ':' || p_snapshot::text)
$$;

create function private.fs_purchase_match_can_approve(p_snapshot jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_array_length(p_snapshot -> 'exceptions') > 0 and not exists (
    select 1 from jsonb_array_elements_text(p_snapshot -> 'exceptions') x(reason)
    where x.reason not like 'Rate is outside the approved tolerance for %'
      and x.reason not like 'Tax differs from the PO tax rate for %'
      and x.reason not in ('Bill tax total differs from the PO tax calculation.', 'Freight differs from the PO allocation.',
        'Discount differs from the PO allocation.', 'Bill total differs from the PO value within its approved tolerance.')
  )
$$;

create function private.purchase_bill_match(p_bill_id uuid, p_company_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v_result jsonb := private.fs_purchase_bill_match_raw(p_bill_id, p_company_id);
  b public.supplier_purchase_bills%rowtype;
begin
  if not private.fs_purchase_match_can_approve(v_result) then return v_result; end if;
  select * into b from public.supplier_purchase_bills where id = p_bill_id and company_id = p_company_id;
  if exists (select 1 from public.finance_purchase_match_approvals a where a.company_id = p_company_id
    and a.bill_id = p_bill_id and a.fingerprint = private.fs_purchase_match_fingerprint(b, v_result)) then
    return v_result || jsonb_build_object('matched', true);
  end if;
  return v_result;
end $$;
revoke all on function private.fs_purchase_match_fingerprint(public.supplier_purchase_bills, jsonb),
  private.fs_purchase_match_can_approve(jsonb), private.purchase_bill_match(uuid, uuid) from public, anon, authenticated;

alter function public.purchase_lifecycle_command(text, jsonb) set schema private;
alter function private.purchase_lifecycle_command(text, jsonb) rename to fs_purchase_lifecycle_base;
revoke all on function private.fs_purchase_lifecycle_base(text, jsonb) from public, anon, authenticated;

create function public.purchase_lifecycle_command(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  v_order uuid;
  v_result jsonb;
  v_receipt uuid;
  v_evidence jsonb := p_payload -> 'weighbridge';
  v_line jsonb;
  v_terms public.finance_scrap_purchase_terms%rowtype;
  v_points jsonb := '[]';
  v_gross numeric;
  v_tare numeric;
  v_moisture numeric;
  v_deduction numeric;
  v_photo uuid;
  v_net numeric;
  v_fingerprint text;
  v_ticket text;
begin
  if p_command <> 'receipt.record' then return private.fs_purchase_lifecycle_base(p_command, p_payload); end if;
  select * into c from private.ap_ctx(array['owner', 'admin', 'inventory_manager']);
  v_order := private.ap_uuid(p_payload, 'purchase_order_id');
  perform 1 from public.purchase_orders where company_id = c.company_id and id = v_order for update;
  if not found then raise exception 'AP: Purchase order is unavailable.'; end if;
  if v_evidence is null and not exists (select 1 from public.finance_scrap_purchase_terms t
    join public.purchase_order_lines x on x.id = t.purchase_order_line_id and x.company_id = t.company_id
    where t.company_id = c.company_id and x.purchase_order_id = v_order
      and exists (select 1 from jsonb_array_elements(p_payload -> 'lines') l where l ->> 'purchase_order_line_id' = x.id::text)) then
    return private.fs_purchase_lifecycle_base(p_command, p_payload);
  end if;

  if jsonb_typeof(v_evidence) is distinct from 'object' then
    raise exception 'AP: A weighbridge ticket and scrap inspection are required.';
  end if;
  perform private.ap_keys(v_evidence, array['ticket', 'gross_kg', 'tare_kg', 'moisture_percent', 'attachment_deduction_kg', 'photo_id']);
  v_ticket := private.ap_text(v_evidence ->> 'ticket', 'Weighbridge ticket', 2, 80);
  v_gross := private.ap4_num(v_evidence, 'gross_kg', 'Gross kg', 0.001, 100000);
  v_tare := private.ap4_num(v_evidence, 'tare_kg', 'Tare kg', 0, 100000);
  v_net := v_gross - v_tare;
  if v_net <= 0 or v_gross <> round(v_gross, 3) or v_tare <> round(v_tare, 3) then
    raise exception 'AP: Gross and tare must give a positive net weight to 0.001 kg.';
  end if;
  if jsonb_array_length(p_payload -> 'lines') <> 1 then raise exception 'AP: Record one weighed PO line per gate ticket.'; end if;
  v_line := p_payload -> 'lines' -> 0;
  if not exists (select 1 from public.purchase_order_lines r where r.company_id = c.company_id and r.purchase_order_id = v_order
    and r.id = private.ap_uuid(v_line, 'purchase_order_line_id') and r.unit = 'kg')
    or v_net is distinct from (v_line ->> 'received_quantity')::numeric then
    raise exception 'AP: The received kg must equal the weighbridge net.';
  end if;
  select * into v_terms from public.finance_scrap_purchase_terms
    where company_id = c.company_id and purchase_order_line_id = private.ap_uuid(v_line, 'purchase_order_line_id');
  if found then
    v_moisture := private.ap4_num(v_evidence, 'moisture_percent', 'Moisture percentage', 0, 100);
    v_deduction := private.ap4_num(v_evidence, 'attachment_deduction_kg', 'Attachment deduction kg', 0, v_net);
    v_photo := private.ap_uuid(v_evidence, 'photo_id');
    if not exists (select 1 from public.technical_documents d
      join public.purchase_orders o on o.id = v_order and o.company_id = c.company_id
      where d.company_id = c.company_id and d.id = v_photo and d.linked_entity_type = 'vendor'
        and d.linked_entity_id = o.vendor_id and d.mime_type like 'image/%') then
      raise exception 'AP: Choose an inspection photo attached to this supplier.';
    end if;
    if (v_line ->> 'accepted_quantity')::numeric >
      greatest(v_net - round(v_net * v_moisture / 100, 3) - v_deduction, 0) then
      raise exception 'AP: Accepted scrap kg must account for moisture and attachments.';
    end if;
    v_points := jsonb_build_object('grade', v_terms.grade, 'moisture_percent', v_moisture,
      'attachment_deduction_kg', v_deduction, 'photo_id', v_photo);
  end if;
  v_fingerprint := md5(v_evidence::text);
  v_result := private.fs_purchase_lifecycle_base(p_command, p_payload - 'weighbridge');
  v_receipt := (v_result ->> 'id')::uuid;
  if (v_result ->> 'idempotent_replay')::boolean and not exists (select 1 from public.finance_purchase_inspections w
    where w.company_id = c.company_id and w.receipt_id = v_receipt and w.fingerprint = v_fingerprint) then
    raise exception 'AP: The receipt was saved with different weighbridge evidence.';
  end if;
  insert into public.finance_purchase_inspections(company_id, receipt_id, gross_kg, tare_kg, ticket, inspection, fingerprint, created_by)
    values (c.company_id, v_receipt, v_gross, v_tare, v_ticket, v_points, v_fingerprint, c.actor_id)
    on conflict (company_id, receipt_id) do nothing;
  return v_result;
end $$;
revoke all on function public.purchase_lifecycle_command(text, jsonb) from public, anon;
grant execute on function public.purchase_lifecycle_command(text, jsonb) to authenticated;

create function public.fs_finance_purchasing(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  r public.supplier_comparison_requests%rowtype;
  a public.supplier_comparison_recommendations%rowtype;
  v public.supplier_comparison_offers%rowtype;
  o public.purchase_orders%rowtype;
  b public.supplier_purchase_bills%rowtype;
  v_id uuid;
  v_line uuid;
  v_basis jsonb;
  v_result jsonb;
  v_grade text;
  v_reference text;
  v_reason text;
  v_tax_review jsonb;
  v_rate numeric;
  v_discount numeric;
  v_day date;
  v_rows jsonb;
  v_summary jsonb;
begin
  select * into c from private.ap_ctx(array['owner', 'admin', 'accounts', 'inventory_manager']);
  if p_command = 'vendor_ledger' then
    perform private.ap4_need(c.role, array['owner', 'admin', 'accounts']);
    perform private.ap_keys(p_payload, array['vendor_id', 'page']);
    v_id := private.ap_uuid(p_payload, 'vendor_id');
    if not exists (select 1 from public.vendors x where x.company_id = c.company_id and x.id = v_id) then
      raise exception 'AP: Supplier is unavailable.';
    end if;
    with ledger as (
      select e.id, e.expense_number, e.invoice_number, e.invoice_date, e.total_amount, e.amount_paid,
        e.credited_amount, e.refunded_amount, e.balance_amount, e.approval_status
      from public.expense_ledger e where e.company_id = c.company_id and e.vendor_id = v_id
        and e.deleted_at is null and e.approval_status in ('approved', 'pending_approval')
    )
    select jsonb_build_object('total_count', count(*), 'outstanding', coalesce(sum(balance_amount), 0)),
      (select coalesce(jsonb_agg(to_jsonb(x) order by x.invoice_date desc nulls last, x.id), '[]') from (
        select * from ledger order by invoice_date desc nulls last, id limit 10 offset (private.ap3_page(p_payload) - 1) * 10
      ) x)
    into v_summary, v_rows from ledger;
    return v_summary || jsonb_build_object('rows', v_rows);
  elsif p_command in ('comparison_purchase', 'comparison_order') then
    perform private.ap_keys(p_payload, array['request_id']);
    select * into r from public.supplier_comparison_requests
      where company_id = c.company_id and id = private.ap_uuid(p_payload, 'request_id') for update;
    if not found then raise exception 'AP: Purchase requisition is unavailable.'; end if;
    select purchase_order_id into v_id from public.finance_purchase_commitments
      where company_id = c.company_id and request_id = r.id;
    if v_id is not null then return jsonb_build_object('order_id', v_id); end if;
    select * into a from public.supplier_comparison_recommendations
      where company_id = c.company_id and request_id = r.id order by created_at desc, id desc limit 1;
    select * into v from public.supplier_comparison_offers
      where company_id = c.company_id and request_id = r.id and id = a.offer_id;
    v_basis := case when v.id is not null then private.supplier_offer_basis(r, v) end;
    if p_command = 'comparison_purchase' then
      return jsonb_build_object('can_create', c.role in ('owner', 'admin', 'accounts') and coalesce((v_basis ->> 'price_basis_matches')::boolean, false));
    end if;
    perform private.ap4_need(c.role, array['owner', 'admin', 'accounts']);
    if (v_basis ->> 'price_basis_matches')::boolean is distinct from true then
      raise exception 'AP: Record a current, comparable supplier recommendation before creating a PO.';
    end if;
    v_rate := round((v_basis ->> 'normalized_rate')::numeric, 2);
    if abs(v_rate * r.quantity - (v.payload ->> 'unit_rate')::numeric * (v.payload ->> 'offered_quantity')::numeric) > 0.01 then
      raise exception 'AP: The normalized offer rate needs review at PO currency precision.';
    end if;
    v_day := (v.payload ->> 'delivery_date')::date;
    v_result := private.fs_purchase_lifecycle_base('order.create', jsonb_build_object(
      'idempotency_key', r.id, 'vendor_id', v.vendor_id, 'order_date', private.ist_today(),
      'expected_freight_amount', (v_basis ->> 'freight_amount')::numeric,
      'lines', jsonb_build_array(jsonb_build_object('description', r.title, 'specification', r.specification,
        'unit', r.unit, 'quantity', r.quantity, 'rate', v_rate, 'gst_percent', (v.payload ->> 'gst_percent')::numeric))));
    v_id := (v_result ->> 'id')::uuid;
    insert into public.finance_purchase_commitments(company_id, purchase_order_id, request_id, recommendation_id, delivery_date, payment_days, created_by)
      values (c.company_id, v_id, r.id, a.id, v_day, private.ap9_terms_days(v.payload ->> 'payment_terms'), c.actor_id);
    return jsonb_build_object('order_id', v_id);
  elsif p_command = 'purchase_trace' then
    perform private.ap_keys(p_payload, array['order_id']);
    select * into o from public.purchase_orders where company_id = c.company_id and id = private.ap_uuid(p_payload, 'order_id');
    if not found then raise exception 'AP: Purchase order is unavailable.'; end if;
    return jsonb_build_object('commitment', (select to_jsonb(pc) from public.finance_purchase_commitments pc
      where pc.company_id = c.company_id and pc.purchase_order_id = o.id),
      'photos', coalesce((select jsonb_agg(to_jsonb(x)) from (
        select d.id, d.file_name from public.technical_documents d where d.company_id = c.company_id
          and d.linked_entity_type = 'vendor' and d.linked_entity_id = o.vendor_id and d.mime_type like 'image/%'
        order by d.id desc limit 30
      ) x), '[]'::jsonb),
      'scrap_terms', coalesce((select jsonb_agg(to_jsonb(t) order by l.line_number) from public.finance_scrap_purchase_terms t
        join public.purchase_order_lines l on l.company_id = c.company_id and l.id = t.purchase_order_line_id
        where t.company_id = c.company_id and l.purchase_order_id = o.id), '[]'::jsonb),
      'receipts', coalesce((select jsonb_agg(to_jsonb(x) order by x.receipt_date desc, x.id) from (
        select pr.id, pr.receipt_date, pr.reference, g.ticket, g.gross_kg, g.tare_kg, g.inspection,
          (select sum(l.rejected_quantity) from public.purchase_receipt_lines l where l.company_id = c.company_id and l.receipt_id = pr.id) rejected
        from public.purchase_receipts pr left join public.finance_purchase_inspections g on g.company_id = c.company_id and g.receipt_id = pr.id
        where pr.company_id = c.company_id and pr.purchase_order_id = o.id order by pr.receipt_date desc, pr.id limit 10
      ) x), '[]'::jsonb),
      'bills', coalesce((select jsonb_agg(to_jsonb(x) order by x.invoice_date desc, x.id) from (
        select sb.id, sb.invoice_number, sb.invoice_date, sb.status, e.id expense_ledger_id, sb.total_amount,
          e.amount_paid, e.credited_amount, e.balance_amount, e.approval_status, tr.tds_review, tr.tcs_review, tr.note
        from public.supplier_purchase_bills sb
        left join public.expense_ledger e on e.company_id = c.company_id and e.id = sb.expense_ledger_id
          and e.deleted_at is null and c.role in ('owner', 'admin', 'accounts')
        left join public.finance_supplier_tax_reviews tr on tr.company_id = c.company_id and tr.bill_id = sb.id
          and c.role in ('owner', 'admin', 'accounts')
        where sb.company_id = c.company_id and sb.purchase_order_id = o.id order by sb.invoice_date desc, sb.id limit 10
      ) x), '[]'::jsonb));
  elsif p_command = 'scrap_terms' then
    perform private.ap4_need(c.role, array['owner', 'admin']);
    perform private.ap_keys(p_payload, array['line_id', 'grade', 'metal_rate', 'grade_discount', 'rate_reference']);
    v_line := private.ap_uuid(p_payload, 'line_id');
    select p.* into o from public.purchase_orders p join public.purchase_order_lines l
      on l.purchase_order_id = p.id and l.company_id = c.company_id
      where p.company_id = c.company_id and l.id = v_line and l.unit = 'kg' for update of p;
    if o.id is null or o.status <> 'draft' then raise exception 'AP: Set scrap terms on a draft PO line measured in kg.'; end if;
    v_grade := private.ap_text(p_payload ->> 'grade', 'Scrap grade', 2, 80);
    v_reference := private.ap_text(p_payload ->> 'rate_reference', 'Metal-rate reference', 2, 120);
    v_rate := round(private.ap4_num(p_payload, 'metal_rate', 'Metal rate', 0.01, 1000000), 2);
    v_discount := round(private.ap4_num(p_payload, 'grade_discount', 'Grade discount', 0, 1000000), 2);
    if v_discount >= v_rate then raise exception 'AP: The grade discount must be less than the metal rate.'; end if;
    insert into public.finance_scrap_purchase_terms(company_id, purchase_order_line_id, grade, metal_rate, grade_discount, rate_reference, created_by)
      values (c.company_id, v_line, v_grade, v_rate, v_discount, v_reference, c.actor_id)
      on conflict (company_id, purchase_order_line_id) do update set grade = excluded.grade, metal_rate = excluded.metal_rate,
        grade_discount = excluded.grade_discount, rate_reference = excluded.rate_reference, created_by = excluded.created_by, updated_at = clock_timestamp();
    update public.purchase_order_lines set unit_rate = v_rate - v_discount where id = v_line and company_id = c.company_id;
    perform private.purchase_lifecycle_event(c.company_id, p_command, 'purchase_order', o.id, p_payload || jsonb_build_object('rate', v_rate - v_discount));
    return jsonb_build_object('rate', v_rate - v_discount);
  elsif p_command in ('match_review', 'approve_match', 'tax_review') then
    perform private.ap4_need(c.role, array['owner', 'admin', 'accounts']);
    select * into b from public.supplier_purchase_bills where company_id = c.company_id
      and id = private.ap_uuid(p_payload, 'bill_id') for update;
    if not found then raise exception 'AP: Supplier bill is unavailable.'; end if;
    if p_command = 'tax_review' then
      perform private.ap_keys(p_payload, array['bill_id', 'tds_review', 'tcs_review', 'note']);
      if jsonb_typeof(p_payload -> 'tds_review') is distinct from 'boolean' or jsonb_typeof(p_payload -> 'tcs_review') is distinct from 'boolean' then
        raise exception 'AP: Confirm the TDS and TCS review flags.';
      end if;
      insert into public.finance_supplier_tax_reviews(company_id, bill_id, tds_review, tcs_review, note, actor_id)
        values (c.company_id, b.id, (p_payload ->> 'tds_review')::boolean, (p_payload ->> 'tcs_review')::boolean,
          private.ap_text(p_payload ->> 'note', 'Accounting note', 5, 500), c.actor_id)
        on conflict (company_id, bill_id) do update set tds_review = excluded.tds_review, tcs_review = excluded.tcs_review,
          note = excluded.note, actor_id = excluded.actor_id, saved_at = clock_timestamp();
      perform private.purchase_lifecycle_event(c.company_id, p_command, 'supplier_bill', b.id, p_payload);
      return jsonb_build_object('saved', true);
    end if;
    if p_command = 'match_review' then
      select jsonb_build_object('tds_review', t.tds_review, 'tcs_review', t.tcs_review, 'note', t.note) into v_tax_review
      from public.finance_supplier_tax_reviews t where t.company_id = c.company_id and t.bill_id = b.id;
    end if;
    if b.status = 'posted' then return jsonb_build_object('can_approve', false, 'tax_review', v_tax_review); end if;
    if p_command = 'approve_match' then
      perform 1 from public.purchase_order_lines where company_id = c.company_id and purchase_order_id = b.purchase_order_id order by id for update;
    end if;
    v_basis := private.fs_purchase_bill_match_raw(b.id, c.company_id);
    v_reference := private.fs_purchase_match_fingerprint(b, v_basis);
    if p_command = 'match_review' then
      perform private.ap_keys(p_payload, array['bill_id']);
      return jsonb_build_object('fingerprint', v_reference, 'exceptions', v_basis -> 'exceptions', 'tax_review', v_tax_review,
        'approved', exists (select 1 from public.finance_purchase_match_approvals x where x.company_id = c.company_id
          and x.bill_id = b.id and x.fingerprint = v_reference),
        'can_approve', c.role in ('owner', 'admin') and c.actor_id not in (b.created_by, b.updated_by)
          and private.fs_purchase_match_can_approve(v_basis));
    end if;
    perform private.ap4_need(c.role, array['owner', 'admin']);
    perform private.ap_keys(p_payload, array['bill_id', 'fingerprint', 'reason']);
    if c.actor_id in (b.created_by, b.updated_by) or not private.fs_purchase_match_can_approve(v_basis)
      or v_reference is distinct from p_payload ->> 'fingerprint' then
      raise exception 'AP: The current variance needs a separate approver and cannot include a quantity or arithmetic mismatch.';
    end if;
    v_reason := private.ap_text(p_payload ->> 'reason', 'Approval reason', 10, 500);
    insert into public.finance_purchase_match_approvals(company_id, bill_id, fingerprint, reason, actor_id)
      values (c.company_id, b.id, v_reference, v_reason, c.actor_id) on conflict do nothing;
    perform private.purchase_lifecycle_event(c.company_id, p_command, 'supplier_bill', b.id,
      jsonb_build_object('fingerprint', v_reference, 'reason', v_reason, 'exceptions', v_basis -> 'exceptions'));
    return jsonb_build_object('saved', true);
  end if;
  raise exception 'AP: Unknown purchasing request.';
end $$;
revoke all on function public.fs_finance_purchasing(text, jsonb) from public, anon;
grant execute on function public.fs_finance_purchasing(text, jsonb) to authenticated;

commit;
