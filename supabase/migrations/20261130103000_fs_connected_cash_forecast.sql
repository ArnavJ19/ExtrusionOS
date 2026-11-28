begin;

create function private.fs_forecast_bank_balance(p_company uuid)
returns table(balance numeric, balance_date date, account_label text)
language sql stable security definer set search_path = public, private as $$
  with eligible as (
    select b.balance, b.balance_date, s.account_label, b.recorded_at, b.statement_id
    from public.finance_bank_balances b
    join public.bank_statements s on s.id = b.statement_id and s.company_id = p_company
    left join public.cash_forecast_settings f on f.company_id = p_company
    where b.company_id = p_company and b.balance_date = private.ist_today() - 1
      and nullif(btrim(s.account_label), '') is not null
      and (f.balance_as_of is null or f.balance_as_of < b.balance_date)
  )
  select b.balance, b.balance_date, b.account_label from eligible b
  where (select count(distinct lower(btrim(e.account_label))) from eligible e) = 1
  order by b.recorded_at desc, b.statement_id limit 1
$$;
revoke all on function private.fs_forecast_bank_balance(uuid) from public, anon, authenticated;

alter function private.ap9_cash_items(uuid, date, integer) rename to fs_cash_items_base;
create function private.ap9_cash_items(p_company uuid, p_from date, p_weeks integer)
returns table(kind text, direction text, expected_on date, amount numeric, label text, basis text, ref_id uuid)
language sql stable security definer set search_path = public, private as $$
  with config as (
    select case when p_from = private.ap8_week(private.ist_today())
      and exists (select 1 from private.fs_forecast_bank_balance(p_company)) then private.ist_today() else p_from end start_on,
      p_from + p_weeks * 7 - 1 end_on
  ), old as (
    select x.* from config c cross join lateral private.fs_cash_items_base(p_company, c.start_on, p_weeks) x
  ), receipts as (
    select x.kind, x.direction, x.expected_on,
      greatest(x.amount - greatest(least(coalesce(p.disputed_amount, 0), greatest(i.balance_due, 0))
        - coalesce(sum(x.amount) over (partition by x.ref_id order by
          (x.basis like 'Customer promised%'), x.expected_on desc, x.basis rows between unbounded preceding and 1 preceding), 0), 0), 0) amount,
      x.label, x.basis, x.ref_id
    from old x join public.invoices i on i.company_id = p_company and i.id = x.ref_id
    left join public.collection_promises p on p.company_id = p_company and p.invoice_id = i.id and p.withdrawn_at is null
    where x.kind = 'receivable'
  ), purchase as (
    select x.* from old x where x.kind = 'purchase_order' and not exists (
      select 1 from public.finance_purchase_commitments t where t.company_id = p_company and t.purchase_order_id = x.ref_id
    )
    union all
    select 'purchase_order', 'out', greatest(c.start_on, coalesce(s.current_date_promised, t.delivery_date) + t.payment_days),
      round(greatest(lines.amount + greatest(o.expected_freight_amount - coalesce(b.freight, 0), 0)
        - greatest(o.expected_discount_amount - coalesce(b.discount, 0), 0), 0), 2),
      o.po_number || ' / ' || o.vendor_name_snapshot,
      'Supplier delivery + ' || t.payment_days || ' days credit (unbilled PO)', o.id
    from public.finance_purchase_commitments t
    join public.purchase_orders o on o.company_id = p_company and o.id = t.purchase_order_id and o.status = 'open'
    left join public.supplier_commitments s on s.company_id = p_company and s.purchase_order_id = o.id
    cross join config c
    cross join lateral (
      select coalesce(sum(greatest(l.ordered_quantity
        - coalesce((select sum(rl.rejected_quantity) from public.purchase_receipt_lines rl
          where rl.company_id = p_company and rl.purchase_order_line_id = l.id), 0)
        - coalesce((select sum(bl.quantity) from public.supplier_purchase_bill_lines bl
          join public.supplier_purchase_bills sb on sb.company_id = p_company and sb.id = bl.supplier_bill_id and sb.status = 'posted'
          where bl.company_id = p_company and bl.purchase_order_line_id = l.id), 0), 0)
        * l.unit_rate * (1 + coalesce(l.gst_percent, 0) / 100)), 0) amount
      from public.purchase_order_lines l where l.company_id = p_company and l.purchase_order_id = o.id
    ) lines
    cross join lateral (
      select sum(freight_amount) freight, sum(discount_amount) discount
      from public.supplier_purchase_bills where company_id = p_company and purchase_order_id = o.id and status = 'posted'
    ) b
    where t.company_id = p_company and lines.amount > 0
  ), pending as (
    select 'payable'::text kind, 'out'::text direction,
      greatest(c.start_on, coalesce(e.due_date, b.due_date, b.invoice_date + 30)) expected_on, e.balance_amount amount,
      b.invoice_number || ' / ' || b.vendor_name_snapshot label, 'Matched supplier bill awaiting payment approval'::text basis, e.id ref_id
    from public.supplier_purchase_bills b join public.expense_ledger e on e.id = b.expense_ledger_id and e.company_id = p_company
    cross join config c where b.company_id = p_company and b.status = 'posted' and e.deleted_at is null
      and e.approval_status = 'pending_approval' and e.balance_amount > 0
  )
  select x.kind, x.direction, x.expected_on, x.amount, x.label, x.basis, x.ref_id from (
    select * from old where kind not in ('receivable', 'purchase_order')
    union all select * from receipts
    union all select * from purchase
    union all select * from pending
  ) x cross join config c where x.amount > 0 and x.expected_on <= c.end_on
    and (x.kind <> 'one_off' or c.start_on = p_from or exists (select 1 from public.cash_one_offs f
      where f.company_id = p_company and f.id = x.ref_id and f.on_date >= c.start_on))
$$;
revoke all on function private.ap9_cash_items(uuid, date, integer) from public, anon, authenticated;

alter function private.ap9_cash_forecast(uuid, integer) rename to fs_cash_forecast_base;
create function private.ap9_cash_forecast(p_company uuid, p_weeks integer)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  f jsonb := private.fs_cash_forecast_base(p_company, p_weeks);
  b record;
  v_weeks jsonb;
  v_first date;
  v_minimum numeric := (f ->> 'minimum_balance')::numeric;
begin
  f := f || jsonb_build_object('basis', 'Receipts use payment promises and each customer''s usual delay, with disputed amounts excluded. Payables include approved unpaid expenses and matched bills awaiting payment approval. The forecast also includes unbilled purchase orders after delivery and credit, plus entered fixed expenses and one-offs.');
  select * into b from private.fs_forecast_bank_balance(p_company);
  if not found then return f; end if;
  with weeks as (
    select w, (w ->> 'week_start')::date week_start,
      round(b.balance + sum((w ->> 'net')::numeric) over (order by w ->> 'week_start'), 2) closing
    from jsonb_array_elements(f -> 'weeks') w
  )
  select jsonb_agg(w || jsonb_build_object('closing', closing, 'below_minimum', coalesce(closing < v_minimum, false)) order by week_start),
    min(week_start) filter (where closing < v_minimum)
  into v_weeks, v_first from weeks;
  return f || jsonb_build_object('opening_balance', b.balance, 'balance_as_of', b.balance_date,
    'bank_account_label', b.account_label, 'first_week_below_minimum', v_first, 'weeks', v_weeks,
    'basis', (f ->> 'basis') || ' The verified bank closing balance starts the remaining days of this week.');
end $$;
revoke all on function private.ap9_cash_forecast(uuid, integer) from public, anon, authenticated;

commit;
