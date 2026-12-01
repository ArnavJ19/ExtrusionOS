begin;

create or replace function private.fs_close_base(p_company uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_items jsonb;
  v_total integer;
begin
  with billed as (
    select bl.purchase_order_line_id, sum(bl.quantity) quantity
    from public.supplier_purchase_bill_lines bl
    join public.supplier_purchase_bills b on b.id = bl.supplier_bill_id and b.company_id = p_company
    where bl.company_id = p_company and b.status = 'posted' and b.invoice_date <= v_end
    group by bl.purchase_order_line_id
  ), blockers as (
    select 'unbilled' kind, 'Unbilled dispatches' label, '/invoices/drafts?tab=unbilled' href, d.id::text id,
      jsonb_build_array(d.id, d.updated_at, d.total_weight_kg) version
    from public.dispatches d
    where d.company_id = p_company and d.actual_dispatched_at is not null
      and d.dispatch_date <= v_end and d.delivery_status not in ('cancelled', 'pending')
      and not exists (
        select 1 from public.invoices i
        where i.company_id = p_company and i.dispatch_id = d.id and i.deleted_at is null
          and i.status not in ('draft', 'cancelled') and i.invoice_date <= v_end
      )
    union all
    select 'drafts', 'Draft invoices', '/invoices/drafts', d.id::text, jsonb_build_array(d.id, d.refreshed_at, d.status, d.source_fingerprint)
    from public.invoice_drafts d where d.company_id = p_company and d.invoice_date <= v_end and d.status in ('open', 'blocked')
    union all
    select 'on_account', 'Unallocated receipts', '/payments/receipts#allocate', a.id::text, jsonb_build_array(a.id, a.amount, a.applied_amount, a.status)
    from public.customer_on_account_credits a where a.company_id = p_company and a.received_on <= v_end and a.status = 'open' and a.amount > a.applied_amount
    union all
    select 'grn', 'GRNs without fully posted bills', '/vendors/purchasing', rl.id::text,
      jsonb_build_array(rl.id, rl.accepted_quantity, coalesce(b.quantity, 0))
    from public.purchase_receipt_lines rl join public.purchase_receipts r on r.id = rl.receipt_id and r.company_id = p_company
    left join billed b on b.purchase_order_line_id = rl.purchase_order_line_id
    where rl.company_id = p_company and r.receipt_date <= v_end and rl.accepted_quantity > 0
      and (select sum(x.accepted_quantity) from public.purchase_receipt_lines x
        join public.purchase_receipts xr on xr.id = x.receipt_id and xr.company_id = p_company
        where x.company_id = p_company and x.purchase_order_line_id = rl.purchase_order_line_id and xr.receipt_date <= v_end)
        > coalesce(b.quantity, 0)
    union all
    select 'bank', 'Unreconciled bank credits', '/payments/bank', l.id::text, jsonb_build_array(l.id, l.state, l.amount, l.customer_id)
    from public.bank_statement_lines l where l.company_id = p_company and l.txn_date <= v_end and l.direction = 'credit' and l.state not in ('receipted', 'ignored')
    union all
    select 'stock', 'Open stock corrections', '/inventory/movements', a.id::text, jsonb_build_array(a.id, a.status, a.quantity, a.expected_stock)
    from public.stock_adjustment_requests a where a.company_id = p_company and (a.requested_at at time zone 'Asia/Kolkata')::date <= v_end and a.status = 'requested'
    union all
    select 'stock_variance', 'Unresolved cycle-count variances', '/inventory/work/assurance/cycle_counts', l.id::text,
      jsonb_build_array(l.id, l.status, l.expected_kg, l.expected_pieces, l.profile_stock_batch_id, l.batch_snapshot, l.reviewed_at, l.reviewed_by, l.review_note,
        coalesce((select jsonb_agg(jsonb_build_array(o.id, o.round, o.counted_pieces, o.counted_kg, o.counted_by, o.counted_at, o.note) order by o.round, o.id)
          from public.cycle_count_observations o where o.company_id = p_company and o.line_id = l.id), '[]'::jsonb))
    from public.cycle_count_lines l join public.cycle_counts c on c.id = l.count_id and c.company_id = p_company
    where l.company_id = p_company and (c.cutoff_at at time zone 'Asia/Kolkata')::date <= v_end and l.status in ('difference', 'moved', 'unlisted', 'recount')
    union all
    select 'ledger', 'Stock ledger differences', '/inventory/movements', x.inventory_item_id::text, to_jsonb(x)
    from public.inventory_ledger_reconciliation x where x.company_id = p_company and abs(x.difference) > 0.0005
    union all
    select 'tally', 'Unexported Tally vouchers', '/invoices/tally', x.kind || ':' || x.id, jsonb_build_array(x.kind, x.id, x.amount)
    from private.ap4_tally_vouchers(p_company, p_month, v_end) x
    where not exists (select 1 from public.tally_export_vouchers t where t.company_id = p_company and t.voucher_kind = x.kind and t.voucher_id = x.id and t.status = 'exported')
  ), grouped as (
    select kind, label, href, count(*) count, jsonb_agg(version order by id) versions from blockers group by kind, label, href
  )
  select coalesce(jsonb_agg(to_jsonb(g) order by kind), '[]'), coalesce(sum(count), 0)::integer
  into v_items, v_total from grouped g;
  return jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'blocking_count', v_total, 'items', v_items, 'fingerprint', md5(v_items::text),
    'basis', 'Open items through month end; stock ledger differences use current reconciled balances. Each exception covers these exact source versions.');
end $$;
revoke all on function private.fs_close_base(uuid, date) from public, anon, authenticated;

commit;
