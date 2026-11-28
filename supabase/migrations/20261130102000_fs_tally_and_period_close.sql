begin;

alter table public.tally_export_vouchers drop constraint tally_export_vouchers_voucher_kind_check;
alter table public.tally_export_vouchers add constraint tally_export_vouchers_voucher_kind_check
  check (voucher_kind in ('sales', 'receipt', 'on_account', 'purchase', 'credit_note', 'payment'));
alter table public.tally_export_vouchers add column source_version text;
alter table public.tally_ledger_map drop constraint tally_ledger_map_kind_check;
alter table public.tally_ledger_map add constraint tally_ledger_map_kind_check check (kind in (
  'customer', 'vendor', 'sales', 'purchase', 'output_cgst', 'output_sgst', 'output_igst', 'input_cgst', 'input_sgst',
  'input_igst', 'round_off', 'bank', 'cash', 'tds_receivable', 'freight_inward', 'discount_received'));

alter function private.ap4_tally_vouchers(uuid, date, date) rename to fs_tally_base_vouchers;
create function private.ap4_tally_vouchers(p_company uuid, p_from date, p_to date)
returns table(kind text, id uuid, number text, voucher_date date, amount numeric, party_id uuid, party_name text, data jsonb)
language sql stable security definer set search_path = public, private as $$
  select v.kind, v.id, v.number, v.voucher_date, v.amount, v.party_id, v.party_name,
    v.data || case when v.kind = 'receipt' and exists (
      select 1 from public.tds_deductions t where t.company_id = p_company and t.receipt_event_id = v.id
    ) then jsonb_build_object('settlement_kind', 'tds') else '{}'::jsonb end
  from private.fs_tally_base_vouchers(p_company, p_from, p_to) v
  union all
  select 'payment', p.id, coalesce(nullif(btrim(p.reference_number), ''), 'PAY-' || upper(left(p.id::text, 8))),
    p.payment_date, p.amount_paid, b.vendor_id, b.vendor_name_snapshot,
    jsonb_build_object('method', p.payment_method, 'invoice_number', b.invoice_number)
  from public.expense_payments p
  join public.supplier_purchase_bills b on b.company_id = p_company and b.expense_ledger_id = p.expense_ledger_id and b.status = 'posted'
  join public.expense_ledger e on e.id = b.expense_ledger_id and e.company_id = p_company and e.deleted_at is null
  where p.company_id = p_company and p.status = 'posted' and p.payment_date between p_from and p_to
$$;
revoke all on function private.ap4_tally_vouchers(uuid, date, date) from public, anon, authenticated;

create function private.fs_tally_version(p_voucher jsonb)
returns text language sql stable set search_path = '' as $$
  select md5(p_voucher::text)
$$;
revoke all on function private.fs_tally_version(jsonb) from public, anon, authenticated;

alter function public.ap_tally(text, jsonb) set schema private;
alter function private.ap_tally(text, jsonb) rename to fs_tally_base;
revoke all on function private.fs_tally_base(text, jsonb) from public, anon, authenticated;

create function public.ap_tally(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  v_from date;
  v_to date;
  v_id uuid;
  v_kinds text[];
  v_rows jsonb;
  v_total bigint;
  v_pending jsonb;
  v_name text;
  v_exported integer;
begin
  select * into c from private.ap_ctx(private.ap3_accounts_roles());
  if p_command in ('save_mapping', 'remove_mapping', 're_export') then
    perform 1 from public.companies where id = c.company_id for update;
  end if;
  if p_command = 'save_mapping' and p_payload ->> 'kind' = 'tds_receivable' then
    perform private.ap_keys(p_payload, array['kind', 'ledger_name']);
    v_name := private.ap_text(p_payload ->> 'ledger_name', 'Ledger name', 1, 100);
    if v_name ~ '[[:cntrl:]<>&]' then raise exception 'AP: Ledger name contains unsupported characters.'; end if;
    insert into public.tally_ledger_map(company_id, kind, ledger_name, updated_by)
      values (c.company_id, 'tds_receivable', v_name, c.actor_id)
      on conflict (company_id, kind, coalesce(entity_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(gst_rate, -1), coalesce(supply, ''))
      do update set ledger_name = excluded.ledger_name, updated_by = excluded.updated_by, updated_at = clock_timestamp()
      returning id into v_id;
    return jsonb_build_object('id', v_id);
  end if;
  if p_command not in ('pending', 'vouchers_data', 'record_export') then
    return private.fs_tally_base(p_command, p_payload);
  end if;
  v_from := private.ap4_day(p_payload, 'from');
  v_to := private.ap4_day(p_payload, 'to');
  if v_to < v_from or v_to - v_from > 31 then raise exception 'AP: Choose a range of at most 31 days.'; end if;
  v_kinds := array(select jsonb_array_elements_text(coalesce(p_payload -> 'kinds', '[]')));
  if cardinality(v_kinds) = 0 then v_kinds := array['sales', 'receipt', 'on_account', 'purchase', 'credit_note', 'payment']; end if;
  if exists (select 1 from unnest(v_kinds) k where k is null or k not in ('sales', 'receipt', 'on_account', 'purchase', 'credit_note', 'payment')) then
    raise exception 'AP: Invalid voucher type.';
  end if;
  if p_command = 'pending' then
    perform private.ap_keys(p_payload, array['from', 'to', 'kinds', 'page', 'show']);
    with rows as (
      select x.kind, x.id, x.number, x.voucher_date date, x.amount, x.party_name party, b.generated_at exported_at
      from private.ap4_tally_vouchers(c.company_id, v_from, v_to) x
      left join public.tally_export_vouchers ev on ev.company_id = c.company_id and ev.voucher_kind = x.kind and ev.voucher_id = x.id and ev.status = 'exported'
      left join public.tally_export_batches b on b.company_id = c.company_id and b.id = ev.batch_id
      where x.kind = any(v_kinds)
    ), display as (select * from rows where coalesce(p_payload ->> 'show', 'pending') = 'all' or exported_at is null)
    select count(*),
      (select coalesce(jsonb_agg(to_jsonb(r) order by r.date, r.kind, r.number, r.id), '[]')
        from (select * from display order by date, kind, number, id limit 10 offset (private.ap3_page(p_payload) - 1) * 10) r),
      (select jsonb_object_agg(g.kind, g.n) from (select kind, count(*) n from rows where exported_at is null group by kind) g)
    into v_total, v_rows, v_pending from display;
    return jsonb_build_object('page', private.ap3_page(p_payload), 'total_count', v_total, 'rows', v_rows, 'pending_by_kind', v_pending);
  elsif p_command = 'vouchers_data' then
    perform private.ap_keys(p_payload, array['from', 'to', 'kinds']);
    return jsonb_build_object('company', (select jsonb_build_object('name', coalesce(nullif(btrim(co.legal_name), ''), co.name), 'state_code', co.gst_state_code)
      from public.companies co where co.id = c.company_id),
      'mappings', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'entity_id', m.entity_id, 'gst_rate', m.gst_rate,
        'supply', m.supply, 'ledger_name', m.ledger_name)) from public.tally_ledger_map m where m.company_id = c.company_id), '[]'),
      'vouchers', coalesce((select jsonb_agg(jsonb_build_object('kind', x.kind, 'id', x.id, 'number', x.number, 'date', x.voucher_date,
        'amount', x.amount, 'party_id', x.party_id, 'party', x.party_name, 'data', x.data, 'source_version', private.fs_tally_version(to_jsonb(x))) order by x.voucher_date, x.kind, x.number, x.id)
        from (select * from private.ap4_tally_vouchers(c.company_id, v_from, v_to) v
          where v.kind = any(v_kinds) and not exists (select 1 from public.tally_export_vouchers e where e.company_id = c.company_id
            and e.voucher_kind = v.kind and e.voucher_id = v.id and e.status = 'exported')
          order by v.voucher_date, v.kind, v.number, v.id limit 2000) x), '[]'));
  end if;

  perform private.ap_keys(p_payload, array['from', 'to', 'kinds', 'file_sha256', 'vouchers']);
  if coalesce(p_payload ->> 'file_sha256', '') !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_payload -> 'vouchers') is distinct from 'array' then
    raise exception 'AP: Invalid voucher export file.';
  end if;
  v_total := jsonb_array_length(p_payload -> 'vouchers');
  if v_total not between 1 and 2000 then raise exception 'AP: Nothing to export.'; end if;
  perform 1 from public.companies where id = c.company_id for update;
  perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':tally-export', 0));
  insert into public.tally_export_batches(company_id, from_date, to_date, voucher_count, file_sha256, generated_by)
    values (c.company_id, v_from, v_to, v_total, p_payload ->> 'file_sha256', c.actor_id) returning id into v_id;
  insert into public.tally_export_vouchers(company_id, batch_id, voucher_kind, voucher_id, voucher_number, voucher_date, amount, re_export, source_version)
    select c.company_id, v_id, x.kind, x.id, x.number, x.voucher_date, x.amount,
      exists (select 1 from public.tally_export_vouchers ev where ev.company_id = c.company_id and ev.voucher_kind = x.kind and ev.voucher_id = x.id),
      private.fs_tally_version(to_jsonb(x))
    from private.ap4_tally_vouchers(c.company_id, v_from, v_to) x
    join jsonb_to_recordset(p_payload -> 'vouchers') as v(kind text, id uuid, source_version text)
      on v.kind = x.kind and v.id = x.id
    where x.kind = any(v_kinds) and (v.source_version is null or v.source_version = private.fs_tally_version(to_jsonb(x)));
  get diagnostics v_exported = row_count;
  if v_exported <> v_total then raise exception 'AP: A voucher changed. Rebuild the XML before exporting.'; end if;
  return jsonb_build_object('batch_id', v_id, 'vouchers', v_exported);
exception when unique_violation then
  raise exception 'AP: A voucher was already exported. Reload the pending list.';
end $$;
revoke all on function public.ap_tally(text, jsonb) from public, anon;
grant execute on function public.ap_tally(text, jsonb) to authenticated;

create table public.finance_tally_reconciliations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  period_end date not null,
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  trial_balance jsonb not null,
  export_fingerprint text not null,
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp()
);
create index finance_tally_reconciliation_latest on public.finance_tally_reconciliations(company_id, period_end, recorded_at desc);
alter table public.finance_tally_reconciliations enable row level security;
revoke all on public.finance_tally_reconciliations from public, anon, authenticated;

create function private.fs_tally_customer_rows(p_company uuid, p_end date, p_trial jsonb)
returns table(customer_id uuid, customer text, ledger text, eos numeric, tally numeric, difference numeric, state text)
language sql stable security definer set search_path = public, private as $$
  with inv as (
    select i.id, i.customer_id, i.grand_total from public.invoices i
    where i.company_id = p_company and i.deleted_at is null and i.status not in ('draft', 'cancelled') and i.invoice_date <= p_end
  ), entries as (
    select i.customer_id, i.grand_total delta from inv i
    union all
    select i.customer_id, case when p.payment_type = 'REFUND' then p.amount else -p.amount end
    from public.payments p join inv i on i.id = p.invoice_id
    where p.company_id = p_company and p.payment_status = 'PAID' and p.payment_date <= p_end
    union all
    select i.customer_id, -n.grand_total from public.credit_notes n join inv i on i.id = n.invoice_id
    where n.company_id = p_company and n.status = 'issued' and n.credit_date <= p_end
    union all
    select a.customer_id, coalesce((select sum(p.amount) from public.customer_on_account_applications p
      join public.financial_receipt_events e on e.company_id = p_company and e.id = p.receipt_event_id and e.status <> 'reversed'
      where p.company_id = p_company and p.credit_id = a.id and e.payment_date <= p_end), 0) - a.amount
    from public.customer_on_account_credits a where a.company_id = p_company and a.received_on <= p_end
      and (a.reversed_at is null or (a.reversed_at at time zone 'Asia/Kolkata')::date > p_end)
  ), balances as (select e.customer_id, round(sum(e.delta), 2) net from entries e group by e.customer_id),
  mapped as (
    select c.id, coalesce(nullif(btrim(c.company_name), ''), c.customer_name) customer, m.ledger_name,
      coalesce(b.net, 0) net, (p_trial ->> lower(btrim(m.ledger_name)))::numeric imported,
      count(*) over (partition by lower(btrim(m.ledger_name))) ledger_uses
    from public.customers c left join balances b on b.customer_id = c.id
    left join public.tally_ledger_map m on m.company_id = p_company and m.entity_id = c.id and m.kind = 'customer'
    where c.company_id = p_company and (b.customer_id is not null or m.id is not null)
  )
  select m.id, m.customer, m.ledger_name, m.net, m.imported,
    case when m.imported is not null then m.net - m.imported end,
    case when m.ledger_name is null then 'Unmapped customer' when m.ledger_uses > 1 then 'Ledger mapped twice'
      when m.imported is null then 'Ledger missing from file' when m.net <> m.imported then 'Difference' else 'Matched' end
  from mapped m where m.net <> 0 or m.imported <> 0
$$;
revoke all on function private.fs_tally_customer_rows(uuid, date, jsonb) from public, anon, authenticated;

create function private.fs_tally_export_fingerprint(p_company uuid, p_end date)
returns text language sql stable security definer set search_path = public, private as $$
  select md5(coalesce(jsonb_agg(jsonb_build_array(x.id, x.voucher_kind, x.voucher_id, x.voucher_date, x.amount, x.source_version, x.status, b.file_sha256)
    order by x.voucher_kind, x.voucher_id, x.id)::text, '[]'))
  from public.tally_export_vouchers x join public.tally_export_batches b on b.id = x.batch_id and b.company_id = p_company
  where x.company_id = p_company and x.voucher_date between date_trunc('month', p_end)::date and p_end
$$;
revoke all on function private.fs_tally_export_fingerprint(uuid, date) from public, anon, authenticated;

create function public.fs_finance_tally(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  r public.finance_tally_reconciliations%rowtype;
  v_end date := private.ap4_day(p_payload, 'period_end');
  v_trial jsonb;
  v_count integer;
  v_total integer;
  v_rows jsonb;
  v_fingerprint text;
begin
  select * into c from private.ap_ctx(private.ap3_accounts_roles());
  if v_end > private.ist_today() or v_end is null then raise exception 'AP: Choose a trial balance closing date through today.'; end if;
  if p_command = 'import_trial' then
    perform private.ap_keys(p_payload, array['period_end', 'file_sha256', 'balances']);
    perform 1 from public.companies where id = c.company_id for update;
    v_trial := p_payload -> 'balances';
    if jsonb_typeof(v_trial) is distinct from 'object' or coalesce(p_payload ->> 'file_sha256', '') !~ '^[0-9a-f]{64}$' then
      raise exception 'AP: Import a trial balance with closing balances in INR.';
    end if;
    select count(*) into v_total from jsonb_each(v_trial);
    if v_total not between 1 and 10000 or exists (select 1 from jsonb_each(v_trial) x where length(x.key) not between 1 and 200
      or x.key <> lower(btrim(x.key)) or jsonb_typeof(x.value) <> 'number'
      or abs((x.value #>> '{}')::numeric) >= 10000000000000 or round((x.value #>> '{}')::numeric, 2) <> (x.value #>> '{}')::numeric) then
      raise exception 'AP: Review the trial balance ledger names and decimal amounts.';
    end if;
    v_fingerprint := private.fs_tally_export_fingerprint(c.company_id, v_end);
    insert into public.finance_tally_reconciliations(company_id, period_end, file_sha256, trial_balance, export_fingerprint, recorded_by)
      values(c.company_id, v_end, p_payload ->> 'file_sha256', v_trial, v_fingerprint, c.actor_id);
  elsif p_command = 'reconciliation' then
    perform private.ap_keys(p_payload, array['period_end', 'page']);
  else
    raise exception 'AP: Unknown Tally reconciliation request.';
  end if;
  select * into r from public.finance_tally_reconciliations
    where company_id = c.company_id and period_end = v_end order by recorded_at desc, id desc limit 1;
  if not found then return jsonb_build_object('imported', false, 'rows', '[]'::jsonb, 'total_count', 0); end if;
  with comparison as (select * from private.fs_tally_customer_rows(c.company_id, v_end, r.trial_balance))
  select count(*) filter (where x.state <> 'Matched'), count(*), (select coalesce(jsonb_agg(to_jsonb(y) order by
    (y.state = 'Matched'), y.customer, y.customer_id), '[]') from (
    select * from comparison order by (state = 'Matched'), customer, customer_id limit 10 offset (private.ap3_page(p_payload) - 1) * 10
  ) y)
  into v_count, v_total, v_rows from comparison x;
  return jsonb_build_object('imported', true, 'file_sha256', r.file_sha256, 'recorded_at', r.recorded_at,
    'recorded_by', private.ap4_user_name(r.recorded_by), 'export_changed', r.export_fingerprint <> private.fs_tally_export_fingerprint(c.company_id, v_end),
    'differences', v_count, 'total_count', v_total, 'rows', v_rows);
end $$;
revoke all on function public.fs_finance_tally(text, jsonb) from public, anon;
grant execute on function public.fs_finance_tally(text, jsonb) to authenticated;

alter function private.ap5_close_checklist(uuid, date) rename to fs_close_base;
create function private.ap5_close_checklist(p_company uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v_old jsonb := private.fs_close_base(p_company, p_month);
  v_end date := (p_month + interval '1 month - 1 day')::date;
  v_items jsonb;
  v_total integer;
  v_exports text;
  r public.finance_tally_reconciliations%rowtype;
begin
  select * into r from public.finance_tally_reconciliations where company_id = p_company and period_end = v_end
    order by recorded_at desc, id desc limit 1;
  v_exports := private.fs_tally_export_fingerprint(p_company, v_end);
  with blockers as (
    select 'einvoice' kind, 'Issued invoices missing an IRN' label, '/invoices/einvoice' href, i.id::text id,
      jsonb_build_array(i.id, i.invoice_date, i.updated_at, i.invoice_number) version
    from public.invoices i join public.einvoice_settings s on s.company_id = p_company and s.applicable
    where i.company_id = p_company and i.deleted_at is null and i.issued_at is not null and i.status not in ('draft', 'cancelled')
      and i.invoice_date between s.applicable_from and v_end
      and nullif(btrim(i.customer_snapshot ->> 'gst_number'), '') is not null
      and not exists (select 1 from public.invoice_irns x where x.company_id = p_company and x.invoice_id = i.id)
    union all
    select 'late_jobs', 'Open jobs past their planned finish', '/production/schedule', j.id::text,
      jsonb_build_array(j.id, j.status, j.planned_date, s.finish, s.version)
    from public.production_jobs j left join lateral (
      select max(planned_end_at) finish,
        jsonb_agg(jsonb_build_array(id, planned_end_at, updated_at) order by id) version
      from public.production_plan_slots where company_id = p_company and production_job_id = j.id and status in ('scheduled', 'released')
    ) s on true
    where j.company_id = p_company and j.status not in ('completed', 'cancelled')
      and coalesce((s.finish at time zone 'Asia/Kolkata')::date, j.planned_date) <= v_end
    union all
    select 'bank_debit', 'Unreconciled bank debits', '/payments/bank#bank-debits', l.id::text,
      jsonb_build_array(l.id, l.txn_date, l.amount, l.expense_payment_id, p.status)
    from public.bank_statement_lines l left join public.expense_payments p on p.company_id = p_company and p.id = l.expense_payment_id
    where l.company_id = p_company and l.direction = 'debit' and l.txn_date <= v_end
      and (l.state <> 'ignored' or l.ignored_reason = 'Debit: money paid out, not a customer receipt')
      and (l.expense_payment_id is null or p.status is distinct from 'posted')
    union all
    select 'tally_changed', 'Tally vouchers changed since export', '/invoices/tally', e.id::text,
      jsonb_build_array(e.voucher_kind, e.voucher_id, e.source_version, private.fs_tally_version(to_jsonb(x)))
    from public.tally_export_vouchers e left join private.ap4_tally_vouchers(p_company, p_month, v_end) x on x.kind = e.voucher_kind and x.id = e.voucher_id
    where e.company_id = p_company and e.status = 'exported' and e.voucher_date between p_month and v_end
      and (x.id is null or (e.source_version is not null and e.source_version <> private.fs_tally_version(to_jsonb(x))))
    union all
    select 'tally_trial', 'Tally trial balance needs reconciliation', '/invoices/tally?period_end=' || v_end::text || '#tally-reconciliation', 'period',
      jsonb_build_array(v_end, r.id, v_exports, r.export_fingerprint)
    where (r.id is null or r.export_fingerprint is distinct from v_exports)
      and (v_exports <> md5('[]') or exists (select 1 from private.ap4_tally_vouchers(p_company, p_month, v_end))
        or exists (select 1 from private.fs_tally_customer_rows(p_company, v_end, '{}'::jsonb)))
    union all
    select 'tally_trial', 'Tally trial balance needs reconciliation', '/invoices/tally?period_end=' || v_end::text || '#tally-reconciliation', x.customer_id::text,
      jsonb_build_array(x.customer_id, x.ledger, x.eos, x.tally, x.state, r.id)
    from private.fs_tally_customer_rows(p_company, v_end, r.trial_balance) x where r.id is not null and x.state <> 'Matched'
  ), grouped as (
    select kind, label, href, count(*) count, jsonb_agg(version order by id) versions from blockers group by kind, label, href
  ), all_items as (
    select value item from jsonb_array_elements(v_old -> 'items')
    union all select to_jsonb(g) from grouped g
  )
  select coalesce(jsonb_agg(item order by item ->> 'kind'), '[]'), coalesce(sum((item ->> 'count')::int), 0)
  into v_items, v_total from all_items;
  return v_old || jsonb_build_object('items', v_items, 'blocking_count', v_total, 'fingerprint', md5(v_items::text));
end $$;
revoke all on function private.ap5_close_checklist(uuid, date) from public, anon, authenticated;

commit;
