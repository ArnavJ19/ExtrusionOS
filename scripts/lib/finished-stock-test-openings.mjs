// Fixture setup inserts pre-cutover stock with production triggers suspended.
// Give only those rows the observed opening that migration replay would capture.
export async function captureObservedFinishedStock(db, companyId) {
  await db.query(`insert into public.stock_ledger_accounts(company_id,material_kind,profile_stock_batch_id,unit,
    observed_opening_quantity,opening_pieces,opening_length_m,opening_custody,opening_snapshot)
    select b.company_id,'finished_stock',b.id,'kg',q.kg,q.pieces,q.metres,private.fs_finished_position(b),
      jsonb_build_object('basis','observed_projection','status',b.status,'label',b.location,'dealer_id',b.dealer_id)
    from public.profile_stock_batches b cross join lateral private.fs_finished_amount(b) q
    where b.company_id=$1 and not exists (select 1 from public.stock_ledger_accounts a
      where (a.company_id,a.profile_stock_batch_id)=(b.company_id,b.id))`, [companyId]);
}
