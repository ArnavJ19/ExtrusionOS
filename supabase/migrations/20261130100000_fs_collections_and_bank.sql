begin;

create function private.fs_require_priced_credit_dispatch()
returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if old.delivery_status is distinct from 'dispatched' and new.delivery_status = 'dispatched'
    and exists (select 1 from public.orders o join public.customer_credit_limits c
      on c.company_id = o.company_id and c.customer_id = o.customer_id and c.status = 'active'
      where o.company_id = new.company_id and o.id = new.order_id and o.opening_cutover_id is null)
    and private.ap3_dispatch_value(new.company_id, new.id) is null then
    raise exception 'AP: Record the packed weight and price before releasing this dispatch for credit.' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_require_priced_credit_dispatch() from public, anon, authenticated;
create trigger a_fs_require_priced_credit_dispatch before update of delivery_status on public.dispatches
  for each row execute function private.fs_require_priced_credit_dispatch();

create table public.finance_payment_settings (
  company_id uuid primary key references public.companies(id),
  upi_id text not null check (upi_id ~ '^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,40}$'),
  payee_name text not null check (length(btrim(payee_name)) between 2 and 80),
  updated_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.finance_payment_settings enable row level security;
revoke all on public.finance_payment_settings from public, anon, authenticated;

create table public.finance_bank_balances (
  company_id uuid not null references public.companies(id),
  balance_date date not null,
  balance numeric(16,2) not null,
  statement_id uuid not null references public.bank_statements(id),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (company_id, balance_date, statement_id)
);
alter table public.finance_bank_balances enable row level security;
revoke all on public.finance_bank_balances from public, anon, authenticated;

alter table public.bank_statement_lines
  add column expense_payment_id uuid references public.expense_payments(id),
  add constraint finance_bank_debit_only check (expense_payment_id is null or direction = 'debit');
create unique index finance_bank_expense_match on public.bank_statement_lines(company_id, expense_payment_id)
  where expense_payment_id is not null;

-- This projection follows invoice RLS, including the caller's dealer and company scope.
grant select(company_id, upi_id, payee_name) on public.finance_payment_settings to authenticated;
create policy finance_payment_settings_read on public.finance_payment_settings for select to authenticated
  using (company_id = public.get_current_user_company_id());

create function public.fs_invoice_payment_details(p_invoice uuid)
returns table(upi_id text, payee_name text, reference text, invoice_number text, balance numeric)
language sql stable security invoker set search_path = '' as $$
  select s.upi_id, s.payee_name, 'EOS' || replace(i.id::text, '-', ''), i.invoice_number, i.balance_due
  from public.invoices i join public.finance_payment_settings s using (company_id)
  where i.id = p_invoice and i.deleted_at is null and i.balance_due > 0
    and i.status in ('generated', 'sent', 'overdue', 'partially_paid')
$$;
revoke all on function public.fs_invoice_payment_details(uuid) from public, anon;
grant execute on function public.fs_invoice_payment_details(uuid) to authenticated;

create function public.fs_public_invoice_payment_details(p_invoice uuid)
returns table(upi_id text, payee_name text, reference text, invoice_number text, balance numeric)
language sql stable security definer set search_path = '' as $$
  select * from public.fs_invoice_payment_details(p_invoice)
$$;
revoke all on function public.fs_public_invoice_payment_details(uuid) from public, anon, authenticated;
grant execute on function public.fs_public_invoice_payment_details(uuid) to service_role;

alter function private.ap3_bank_match_line(uuid, uuid, uuid) rename to fs_bank_match_legacy;

create function private.ap3_bank_match_line(p_company uuid, p_line uuid, p_run uuid)
returns text language plpgsql security definer set search_path = public, private as $$
declare
  l public.bank_statement_lines%rowtype;
  i public.invoices%rowtype;
  v_refs text[];
  v_customer text;
  v_amount numeric;
  v_class text;
  v_signals jsonb := '["upi_invoice_reference"]';
  v_utr text;
begin
  select * into l from public.bank_statement_lines
    where id = p_line and company_id = p_company for update;
  if not found or l.direction <> 'credit' or l.state in ('receipted', 'ignored') then return null; end if;
  if l.assigned_by is not null then return private.fs_bank_match_legacy(p_company, p_line, p_run); end if;

  select array_agg(distinct m[1]) into v_refs
    from regexp_matches(lower(concat_ws(' ', l.reference, l.narration)), '\m(eos[0-9a-f]{32})\M', 'g') m;
  if coalesce(cardinality(v_refs), 0) = 0 then
    return private.fs_bank_match_legacy(p_company, p_line, p_run);
  end if;
  if cardinality(v_refs) = 1 then
    select * into i from public.invoices
      where company_id = p_company and id = substring(v_refs[1], 4)::uuid and deleted_at is null
        and invoice_date <= l.txn_date and status = any(private.ap3_open_invoice_statuses()) and balance_due > 0;
  end if;
  if i.id is null then
    update public.bank_statement_lines set state = 'unmatched', match_class = 'unknown',
      match_evidence = jsonb_build_object('signals', v_signals, 'reason', 'The UPI reference could not be resolved to one payable invoice.')
    where id = l.id;
    update public.proposals set status = 'stale'
    where company_id = p_company and proposal_type = 'bank.receipt_match' and target_key = l.id::text and status = 'open';
    return 'unknown';
  end if;

  v_customer := private.ap3_customer_name(i.customer_id);
  v_amount := least(l.amount, i.balance_due);
  v_class := case when l.amount = i.balance_due then 'exact' else 'likely' end;
  v_utr := private.ap3_bank_line_reference(l);
  if lower(v_utr) = v_refs[1] then
    v_utr := substring(l.narration from '\m([0-9]{12,22})\M');
    v_utr := coalesce(v_utr, 'BANK-' || l.id::text);
  end if;
  update public.bank_statement_lines set match_class = v_class, state = 'proposed',
    match_evidence = jsonb_build_object('signals', v_signals, 'customer_id', i.customer_id, 'customer', v_customer)
  where id = l.id;
  perform private.ap_proposal_create(p_company, 'bank.receipt_match', l.id::text,
    'Receipt INR ' || private.ap3_inr(l.amount) || ' from ' || v_customer,
    jsonb_build_object('line_id', l.id, 'customer_id', i.customer_id, 'customer', v_customer, 'amount', l.amount,
      'txn_date', l.txn_date, 'reference', v_utr, 'on_account', l.amount - v_amount,
      'allocations', jsonb_build_array(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number,
        'amount', v_amount, 'basis', 'UPI invoice reference'))),
    jsonb_build_object('class', v_class, 'signals', v_signals, 'narration', l.narration),
    'bank.match_' || v_class,
    case when v_class = 'exact' then 'The UPI reference and invoice balance agree.'
      else 'The UPI reference identifies the invoice. Review the part payment or unapplied balance.' end,
    case when v_class = 'exact' then 0.99 else 0.8 end, private.ap3_accounts_roles(), 24 * 21, p_run);
  return v_class;
end $$;
revoke all on function private.ap3_bank_match_line(uuid, uuid, uuid) from public, anon, authenticated;

alter function private.ap3_bank_import(uuid, uuid, jsonb) rename to fs_bank_import_base;
create function private.ap3_bank_import(p_company uuid, p_actor uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  v_rows jsonb;
begin
  if jsonb_typeof(p_payload -> 'rows') = 'array' and jsonb_array_length(p_payload -> 'rows') between 1 and 3000 then
    select jsonb_agg(case when x.value ->> 'reference' ~* '^EOS[0-9a-f]{32}$' then
      x.value || jsonb_build_object('reference', substring(x.value ->> 'narration' from '\m([0-9]{12,22})\M'),
        'narration', x.value ->> 'reference' || ' ' || left(coalesce(x.value ->> 'narration', ''), 460))
      else x.value end order by x.ordinality)
    into v_rows from jsonb_array_elements(p_payload -> 'rows') with ordinality x;
    p_payload := p_payload || jsonb_build_object('rows', v_rows);
  end if;
  return private.fs_bank_import_base(p_company, p_actor, p_payload);
end $$;
revoke all on function private.ap3_bank_import(uuid, uuid, jsonb) from public, anon, authenticated;

create function private.fs_finance_debit_candidates(p_company uuid, p_line public.bank_statement_lines)
returns table(id uuid, label text, reference text, payment_date date)
language sql stable security definer set search_path = public, private as $$
  select p.id, coalesce(e.vendor_name_snapshot, e.expense_number), p.reference_number, p.payment_date
  from public.expense_payments p join public.expense_ledger e
    on e.id = p.expense_ledger_id and e.company_id = p_company
  where p.company_id = p_company and p.status = 'posted' and e.deleted_at is null
    and p.amount_paid = p_line.amount and p.payment_date between p_line.txn_date - 3 and p_line.txn_date + 3
    and p.payment_method in ('bank_transfer', 'upi', 'cheque')
    and not exists (select 1 from public.bank_statement_lines x where x.company_id = p_company
      and x.expense_payment_id = p.id and x.id <> p_line.id)
  order by (upper(p.reference_number) = upper(p_line.reference)) desc nulls last, p.payment_date, p.id
  limit 10
$$;
revoke all on function private.fs_finance_debit_candidates(uuid, public.bank_statement_lines) from public, anon, authenticated;

create function public.fs_finance_bank(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  l public.bank_statement_lines%rowtype;
  v_day date;
  v_id uuid;
  v_rows jsonb;
  v_total bigint;
begin
  select * into c from private.ap_ctx(private.ap3_accounts_roles());
  if p_command = 'bank_setup' then
    perform private.ap_keys(p_payload, array[]::text[]);
    return jsonb_build_object('merchant', (select jsonb_build_object('upi_id', s.upi_id, 'payee_name', s.payee_name)
      from public.finance_payment_settings s where s.company_id = c.company_id),
      'can_configure', c.role in ('owner', 'admin'),
      'statements', coalesce((select jsonb_agg(to_jsonb(s)) from (
        select id, source_name, account_label, period_to from public.bank_statements
        where company_id = c.company_id and period_to is not null order by period_to desc, imported_at desc limit 20) s), '[]'::jsonb),
      'balance', (select jsonb_build_object('date', b.balance_date, 'amount', b.balance, 'account', s.account_label)
        from public.finance_bank_balances b join public.bank_statements s on s.id = b.statement_id and s.company_id = c.company_id
        where b.company_id = c.company_id order by b.balance_date desc, b.recorded_at desc limit 1));
  elsif p_command = 'save_merchant' then
    perform private.ap4_need(c.role, array['owner', 'admin']);
    perform private.ap_keys(p_payload, array['upi_id', 'payee_name']);
    if coalesce(p_payload ->> 'upi_id', '') !~ '^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,40}$' then
      raise exception 'AP: Enter the merchant UPI ID.';
    end if;
    insert into public.finance_payment_settings(company_id, upi_id, payee_name, updated_by)
      values (c.company_id, p_payload ->> 'upi_id', private.ap_text(p_payload ->> 'payee_name', 'Payee name', 2, 80), c.actor_id)
      on conflict (company_id) do update set upi_id = excluded.upi_id, payee_name = excluded.payee_name,
        updated_by = excluded.updated_by, updated_at = clock_timestamp();
  elsif p_command = 'record_balance' then
    perform private.ap_keys(p_payload, array['statement_id', 'balance']);
    v_id := private.ap_uuid(p_payload, 'statement_id');
    select s.period_to into v_day from public.bank_statements s
      where s.id = v_id and s.company_id = c.company_id and s.period_to <= private.ist_today();
    if v_day is null then raise exception 'AP: Choose an imported statement with a completed end date.'; end if;
    if not exists (select 1 from public.bank_statements s where s.id = v_id and nullif(btrim(s.account_label), '') is not null) then
      raise exception 'AP: Choose a statement with a recorded bank account label.';
    end if;
    insert into public.finance_bank_balances(company_id, balance_date, balance, statement_id, recorded_by)
      values (c.company_id, v_day, round(private.ap4_num(p_payload, 'balance', 'Closing balance', -1000000000, 1000000000), 2), v_id, c.actor_id)
      on conflict (company_id, balance_date, statement_id) do update set balance = excluded.balance,
        recorded_by = excluded.recorded_by, recorded_at = clock_timestamp();
  elsif p_command = 'bank_debits' then
    perform private.ap_keys(p_payload, array['page']);
    select coalesce(jsonb_agg(x.row_data order by x.txn_date desc, x.id), '[]'::jsonb), coalesce(max(x.total), 0) into v_rows, v_total
    from (
      select debit.id, debit.txn_date, count(*) over () total, jsonb_build_object('id', debit.id, 'txn_date', debit.txn_date,
        'amount', debit.amount, 'reference', debit.reference, 'narration', debit.narration, 'candidates',
        coalesce((select jsonb_agg(to_jsonb(p)) from private.fs_finance_debit_candidates(c.company_id, debit) p), '[]'::jsonb)) row_data
      from public.bank_statement_lines debit
      left join public.expense_payments p on p.id = debit.expense_payment_id and p.company_id = c.company_id
      where debit.company_id = c.company_id and debit.direction = 'debit'
        and (debit.state <> 'ignored' or debit.ignored_reason = 'Debit: money paid out, not a customer receipt')
        and (debit.expense_payment_id is null or p.status is distinct from 'posted')
      order by debit.txn_date desc, debit.id limit 10 offset (private.ap3_page(p_payload) - 1) * 10
    ) x;
    return jsonb_build_object('rows', v_rows, 'total_count', v_total);
  elsif p_command = 'match_debit' then
    perform private.ap_keys(p_payload, array['line_id', 'payment_id']);
    perform 1 from public.companies where id = c.company_id for update;
    select * into l from public.bank_statement_lines where id = private.ap_uuid(p_payload, 'line_id')
      and company_id = c.company_id and direction = 'debit'
      and (state <> 'ignored' or ignored_reason = 'Debit: money paid out, not a customer receipt') for update;
    if not found then raise exception 'AP: Bank debit is unavailable.'; end if;
    if l.txn_date <= private.books_locked_through(c.company_id) then raise exception 'AP: This bank debit is in a closed period.'; end if;
    v_id := private.ap_uuid(p_payload, 'payment_id');
    if l.expense_payment_id = v_id and exists (select 1 from public.expense_payments p
      where p.id = v_id and p.company_id = c.company_id and p.status = 'posted') then
      return jsonb_build_object('saved', true);
    end if;
    if exists (select 1 from public.expense_payments p where p.id = l.expense_payment_id and p.company_id = c.company_id and p.status = 'posted')
      or not exists (select 1 from private.fs_finance_debit_candidates(c.company_id, l) p where p.id = v_id) then
      raise exception 'AP: The bank debit or payment changed. Reload and review.';
    end if;
    update public.bank_statement_lines set expense_payment_id = v_id, state = 'receipted', ignored_reason = null,
      receipted_at = clock_timestamp(), assigned_by = c.actor_id,
      match_class = case when nullif(btrim(l.reference), '') is not null and exists (
        select 1 from public.expense_payments p where p.id = v_id and upper(p.reference_number) = upper(l.reference)
      ) then 'exact' else 'likely' end
    where id = l.id;
  else
    raise exception 'AP: Unknown bank request.';
  end if;
  return jsonb_build_object('saved', true);
end $$;
revoke all on function public.fs_finance_bank(text, jsonb) from public, anon;
grant execute on function public.fs_finance_bank(text, jsonb) to authenticated;

create function public.fs_finance_import_feed(p_company uuid, p_actor uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  v_result jsonb;
  v_statement uuid;
  v_day date;
begin
  if not exists (select 1 from public.app_users u where u.id = p_actor and u.company_id = p_company
    and u.is_active and u.role = any(private.ap3_accounts_roles())) then
    raise exception 'Invalid bank feed actor' using errcode = '42501';
  end if;
  perform 1 from public.companies where id = p_company for update;
  v_result := private.ap3_bank_import(p_company, p_actor, p_payload - 'closing_balance');
  if p_payload ? 'closing_balance' then
    v_statement := (v_result ->> 'statement_id')::uuid;
    select period_to into v_day from public.bank_statements where id = v_statement and company_id = p_company;
    if v_day is not null and v_day < private.ist_today() then
      insert into public.finance_bank_balances(company_id, balance_date, balance, statement_id, recorded_by)
        values (p_company, v_day, private.ap4_num(p_payload, 'closing_balance', 'Closing balance', -1000000000, 1000000000), v_statement, p_actor)
        on conflict (company_id, balance_date, statement_id) do nothing;
    end if;
  end if;
  return v_result;
end $$;
revoke all on function public.fs_finance_import_feed(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fs_finance_import_feed(uuid, uuid, jsonb) to service_role;

create table public.finance_invoice_collection_terms (
  company_id uuid not null references public.companies(id),
  invoice_id uuid not null references public.invoices(id),
  interest_apr numeric(5,2) check (interest_apr between 0 and 100),
  msme_deadline date,
  note text not null,
  updated_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, invoice_id)
);
alter table public.finance_invoice_collection_terms enable row level security;
revoke all on public.finance_invoice_collection_terms from public, anon, authenticated;

create function public.fs_finance_collections(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  v_today date := private.ist_today();
  v_mode text;
  v_query text;
  v_rows jsonb;
  v_summary jsonb;
  v_invoice uuid;
  v_deadline date;
begin
  select * into c from private.ap_ctx(private.ap3_accounts_roles());
  if p_command = 'collection_terms' then
    perform private.ap4_need(c.role, array['owner', 'admin']);
    perform private.ap_keys(p_payload, array['invoice_id', 'interest_apr', 'msme_deadline', 'note']);
    v_invoice := private.ap_uuid(p_payload, 'invoice_id');
    v_deadline := nullif(p_payload ->> 'msme_deadline', '')::date;
    if not exists (select 1 from public.invoices i where i.company_id = c.company_id and i.id = v_invoice
      and i.deleted_at is null and i.status = any(private.ap3_open_invoice_statuses())
      and (v_deadline is null or (isfinite(v_deadline) and v_deadline >= i.invoice_date))) then
      raise exception 'AP: Choose an open invoice and an applicable deadline on or after its invoice date.';
    end if;
    insert into public.finance_invoice_collection_terms(company_id, invoice_id, interest_apr, msme_deadline, note, updated_by)
      values (c.company_id, v_invoice, private.ap4_num(p_payload, 'interest_apr', 'Annual interest rate', 0, 100, false),
        v_deadline, private.ap_text(p_payload ->> 'note', 'Terms evidence', 10, 500), c.actor_id)
      on conflict (company_id, invoice_id) do update set interest_apr = excluded.interest_apr, msme_deadline = excluded.msme_deadline,
        note = excluded.note, updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return jsonb_build_object('saved', true);
  end if;
  if p_command <> 'collection_queue' then raise exception 'AP: Unknown collections request.'; end if;
  perform private.ap_keys(p_payload, array['page', 'search', 'mode']);
  v_mode := coalesce(p_payload ->> 'mode', 'all');
  v_query := left(btrim(coalesce(p_payload ->> 'search', '')), 100);
  with invoices as (
    select i.id, i.invoice_number, i.customer_id,
      coalesce(nullif(btrim(cu.company_name), ''), cu.customer_name) customer,
      coalesce(nullif(cu.whatsapp_number, ''), nullif(cu.phone, '')) phone,
      coalesce(s.full_name, 'Unassigned') salesperson, cp.due_date promise_on, cp.disputed_amount,
      cp.id promise_id, coalesce(i.due_date, i.invoice_date + coalesce(cl.credit_days, 30)) due_on,
      i.balance_due balance, private.ap9_customer_delay(c.company_id, i.customer_id) delay,
      case when cp.id is not null then greatest(least(i.balance_due,
        cp.amount - greatest(private.coordination_invoice_cash(c.company_id, i.id) - cp.baseline_cash, 0)), 0) else 0 end remaining_promise,
      st.id statement_id, st.period_end statement_through,
      tr.interest_apr, tr.msme_deadline, tr.note terms_note,
      pay.upi_id, pay.payee_name, case when pay.upi_id is not null then 'EOS' || replace(i.id::text, '-', '') end reference
    from public.invoices i
    join public.customers cu on cu.id = i.customer_id and cu.company_id = c.company_id
    left join public.orders o on o.id = i.order_id and o.company_id = c.company_id
    left join public.app_users s on s.id = o.created_by and s.company_id = c.company_id
    left join public.customer_credit_limits cl on cl.company_id = c.company_id and cl.customer_id = cu.id and cl.status = 'active'
    left join public.collection_promises cp on cp.company_id = c.company_id and cp.invoice_id = i.id and cp.withdrawn_at is null
    left join public.finance_payment_settings pay on pay.company_id = c.company_id
    left join public.finance_invoice_collection_terms tr on tr.company_id = c.company_id and tr.invoice_id = i.id
    left join lateral (select x.id, x.period_end from public.customer_statements x
      where x.company_id = c.company_id and x.customer_id = i.customer_id and x.status <> 'superseded'
      order by x.period_end desc, x.id limit 1) st on true
    where i.company_id = c.company_id and i.deleted_at is null and i.balance_due > 0
      and i.status = any(private.ap3_open_invoice_statuses())
  ), queue as (
    select x.*, greatest(v_today - x.due_on, 0) days_overdue,
      case when x.remaining_promise > 0 and x.promise_on >= v_today then x.promise_on else greatest(v_today, x.due_on + x.delay) end expected_on,
      round(greatest(x.balance - coalesce(x.disputed_amount, 0), 0) * x.interest_apr * greatest(v_today - x.due_on, 0) / 36500, 2) interest_estimate,
      case when coalesce(x.disputed_amount, 0) > 0 then 'Disputed'
        when x.remaining_promise > 0 and x.promise_on < v_today then 'Broken promise'
        when x.remaining_promise > 0 and x.promise_on = v_today then 'Promise due today'
        when x.remaining_promise > 0 then 'Promised'
        when x.due_on <= v_today then 'Follow up'
        else 'Upcoming' end state
    from invoices x
    where v_query = '' or strpos(lower(concat_ws(' ', x.invoice_number, x.customer, x.salesperson)), lower(v_query)) > 0
  ), filtered as (
    select * from queue where v_mode = 'all' or (v_mode = 'action' and state in ('Disputed', 'Broken promise', 'Promise due today', 'Follow up'))
      or (v_mode = 'msme' and msme_deadline < v_today)
  )
  select coalesce((select jsonb_agg(to_jsonb(f) order by f.priority, f.due_on, f.id) from (
    select filtered.*, case state when 'Broken promise' then 0 when 'Disputed' then 1 when 'Promise due today' then 2
      when 'Follow up' then 3 else 4 end priority
    from filtered order by priority, due_on, id limit 10 offset (private.ap3_page(p_payload) - 1) * 10) f), '[]'::jsonb),
    jsonb_build_object('total_count', (select count(*) from filtered), 'outstanding', coalesce(sum(balance), 0),
      'overdue', coalesce(sum(balance) filter (where days_overdue > 0), 0),
      'broken', count(*) filter (where remaining_promise > 0 and promise_on < v_today),
      'age_1_30', coalesce(sum(balance) filter (where days_overdue between 1 and 30), 0),
      'age_31_60', coalesce(sum(balance) filter (where days_overdue between 31 and 60), 0),
      'age_61_plus', coalesce(sum(balance) filter (where days_overdue > 60), 0),
      'can_edit_terms', c.role in ('owner', 'admin'))
  into v_rows, v_summary from queue;
  return v_summary || jsonb_build_object('rows', v_rows, 'today', v_today);
end $$;
revoke all on function public.fs_finance_collections(text, jsonb) from public, anon;
grant execute on function public.fs_finance_collections(text, jsonb) to authenticated;

commit;
