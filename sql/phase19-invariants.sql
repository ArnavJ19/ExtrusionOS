-- Phase 19 (§54): cross-domain database invariants. Read-only: one row per invariant with the number of records that
-- break it; every count must be zero. Run after any scenario, on a replay, or against a production copy:
--   psql -X -qAt -v ON_ERROR_STOP=1 -f sql/phase19-invariants.sql
-- tests/phase19-scenarios-sql.test.mjs and scripts/verify-phase19-postgres.mjs require all zero.
select invariant, violations from (
  -- Money: an invoice's stored paid and credited amounts equal its posted receipts (refunds negative) and issued credit
  -- notes; balance_due and customer_credit_due are generated from them.
  select 'invoice_paid_matches_receipts' invariant, count(*) violations from public.invoices i
  where i.deleted_at is null and i.status not in ('draft', 'cancelled')
    and abs(coalesce(i.amount_paid, 0) - coalesce((select sum(case when p.payment_type = 'REFUND' then -p.amount else p.amount end)
      from public.payments p where p.company_id = i.company_id and p.invoice_id = i.id and p.payment_status = 'PAID'), 0)) > 0.01
  union all
  select 'invoice_credited_matches_credit_notes', count(*) from public.invoices i
  where i.deleted_at is null and i.status not in ('draft', 'cancelled')
    and abs(coalesce(i.credited_amount, 0) - coalesce((select sum(c.grand_total) from public.credit_notes c
      where c.company_id = i.company_id and c.invoice_id = i.id and c.status = 'issued'), 0)) > 0.01
  union all
  select 'invoice_balance_within_total', count(*) from public.invoices i
  where i.deleted_at is null and i.status not in ('draft', 'cancelled') and (i.balance_due < 0 or i.balance_due > i.grand_total + 0.01)
  union all
  select 'credit_notes_within_invoice_total', count(*) from (
    select c.invoice_id from public.credit_notes c join public.invoices i on i.id = c.invoice_id
    where c.status = 'issued' group by c.invoice_id, i.grand_total having sum(c.grand_total) > i.grand_total + 0.01) x
  union all
  select 'posted_receipts_not_negative', count(*) from public.payments p where p.payment_status = 'PAID' and p.amount <= 0
  -- Isolation: a child record belongs to its parent's company.
  union all
  select 'payment_company_matches_invoice', count(*) from public.payments p join public.invoices i on i.id = p.invoice_id where p.company_id <> i.company_id
  union all
  select 'invoice_company_matches_dispatch', count(*) from public.invoices i join public.dispatches d on d.id = i.dispatch_id where i.company_id <> d.company_id
  union all
  select 'dispatch_company_matches_order', count(*) from public.dispatches d join public.orders o on o.id = d.order_id where d.company_id <> o.company_id
  union all
  select 'packing_company_matches_dispatch', count(*) from public.packing_list_items p join public.dispatches d on d.id = p.dispatch_id where p.company_id <> d.company_id
  union all
  select 'job_company_matches_order', count(*) from public.production_jobs j join public.orders o on o.id = j.order_id where j.company_id <> o.company_id
  union all
  select 'billet_company_matches_heat', count(*) from public.foundry_billets b join public.foundry_batches h on h.id = b.foundry_batch_id where b.company_id <> h.company_id
  -- Metal: allocation and reservation never exceed what physically exists.
  union all
  select 'allocated_billet_has_order_and_requirement', count(*) from public.foundry_billets b
  where b.status = 'allocated' and (b.order_id is null or b.allocation_requirement_id is null)
  union all
  select 'requirement_count_matches_billets', count(*) from public.order_billet_requirements r
  where r.billets_allocated <> (select count(*) from public.foundry_billets b where b.company_id = r.company_id and b.allocation_requirement_id = r.id
    and b.status in ('allocated', 'issued', 'consumed'))
  union all
  select 'billet_allocations_within_requirement', count(*) from public.order_billet_requirements r
  where r.status <> 'cancelled' and (select count(*) from public.foundry_billets b where b.company_id = r.company_id and b.allocation_requirement_id = r.id
    and b.status = 'allocated') > r.billets_required
  union all
  -- What is still reserved (the reservation less what dispatch already consumed, as private.p10_open_reservation counts
  -- it) never exceeds what is left in the batch; a partial dispatch reduces both.
  select 'reservations_within_stock_batch', count(*) from (
    select r.profile_stock_batch_id from public.profile_stock_reservations r join public.profile_stock_batches b on b.id = r.profile_stock_batch_id
    left join lateral (select sum(x.consumed_weight_kg) kg from public.profile_stock_consumptions x where x.company_id = r.company_id and x.reservation_id = r.id) c on true
    where r.status = 'active' group by r.profile_stock_batch_id, b.total_weight_kg
    having sum(greatest(coalesce(r.initial_reserved_weight_kg, r.reserved_weight_kg) - coalesce(c.kg, 0), 0)) > b.total_weight_kg + 0.001) x
  union all
  select 'completed_job_has_completion', count(*) from public.production_jobs j
  where j.status = 'completed' and (j.completed_at is null or coalesce(j.actual_quantity_kg, 0) < 0)
  union all
  select 'packed_weight_not_negative', count(*) from public.packing_list_items p
  where coalesce(p.gross_weight_kg, 0) < 0 or coalesce(p.tare_weight_kg, 0) < 0 or coalesce(p.gross_weight_kg, 0) < coalesce(p.tare_weight_kg, 0)
) checks order by invariant;
