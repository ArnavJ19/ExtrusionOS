begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The imported Tally balance is debit minus credit. A posted supplier bill is
-- therefore negative; a payment or supplier credit note reduces that credit
-- and a supplier refund increases it. Reversal on a later business date must
-- not change the closing balance for an earlier day.
create function private.pilot_tally_supplier_rows(p_company uuid, p_end date, p_trial jsonb)
returns table(party_id uuid, party_name text, ledger text, eos numeric, tally numeric, difference numeric, state text)
language sql stable set search_path = pg_catalog
as $$
  with bills as (
    select b.id,b.vendor_id,b.total_amount,b.expense_ledger_id,
      e.id is null or e.vendor_id is distinct from b.vendor_id or e.source_record_id is distinct from b.id
        or e.source_table is distinct from 'supplier_purchase_bills' or e.currency is distinct from 'INR'
        or e.total_amount is distinct from b.total_amount or e.deleted_at is not null
        or e.approval_status in ('cancelled','reversed','rejected') uncertain
    from public.supplier_purchase_bills b
    left join public.expense_ledger e on (e.company_id,e.id)=(b.company_id,b.expense_ledger_id)
    where b.company_id=p_company and b.status='posted' and b.invoice_date<=p_end
  ), entries as (
    select b.vendor_id,-b.total_amount delta,b.uncertain from bills b
    union all
    select b.vendor_id,case when p.status='posted' or (p.reversed_at at time zone 'Asia/Kolkata')::date>p_end
      then p.amount_paid else 0 end,p.status='reversed' and p.reversed_at is null
    from bills b join public.expense_payments p on p.company_id=p_company and p.expense_ledger_id=b.expense_ledger_id
    where p.payment_date<=p_end
    union all
    select b.vendor_id,case when c.status='posted' or (c.reversed_at at time zone 'Asia/Kolkata')::date>p_end
      then case when c.credit_type='credit_note' then c.amount else -c.amount end else 0 end,
      c.status='reversed' and c.reversed_at is null
    from bills b join public.expense_supplier_credits c on c.company_id=p_company and c.expense_ledger_id=b.expense_ledger_id
    where c.credit_date<=p_end
  ), balances as (
    select e.vendor_id,round(sum(e.delta),2) net,bool_or(e.uncertain) uncertain from entries e group by e.vendor_id
  ), outside_purchase as (
    select distinct e.vendor_id from public.expense_ledger e
    where e.company_id=p_company and e.vendor_id is not null and e.total_amount>0
      and coalesce(e.invoice_date,(e.created_at at time zone 'Asia/Kolkata')::date)<=p_end
      and (e.approval_status in ('approved','paid','cancelled','reversed') or e.approved_at is not null)
      and not exists(select 1 from public.supplier_purchase_bills b where (b.company_id,b.expense_ledger_id)=(e.company_id,e.id) and b.status='posted')
  ), mapped as (
    select v.id,v.vendor_name,m.ledger_name,m.mapping_count,coalesce(b.net,0) net,coalesce(b.uncertain,false) uncertain,
      x.vendor_id is not null other_expense,(p_trial->>lower(btrim(m.ledger_name)))::numeric imported,
      (select count(*) from public.tally_ledger_map other where other.company_id=p_company and other.kind in ('customer','vendor')
        and lower(btrim(other.ledger_name))=lower(btrim(m.ledger_name))) ledger_uses
    from public.vendors v
    left join balances b on b.vendor_id=v.id
    left join outside_purchase x on x.vendor_id=v.id
    cross join lateral (select min(l.ledger_name) ledger_name,count(*) mapping_count from public.tally_ledger_map l
      where l.company_id=p_company and l.kind='vendor' and l.entity_id=v.id) m
    where v.company_id=p_company and (b.vendor_id is not null or x.vendor_id is not null or m.mapping_count>0)
  )
  select m.id,m.vendor_name,m.ledger_name,m.net,m.imported,
    case when m.imported is not null and not m.other_expense and not m.uncertain then m.net-m.imported end,
    case when m.uncertain then 'Supplier bill history needs review'
      when m.other_expense then 'Other supplier expenses need review'
      when m.mapping_count>1 then 'Ambiguous supplier mapping'
      when m.ledger_name is null then 'Unmapped supplier'
      when m.ledger_uses>1 then 'Ledger mapped twice'
      when m.imported is null then 'Ledger missing from file'
      when m.net<>m.imported then 'Difference' else 'Matched' end
  from mapped m where m.net<>0 or m.imported<>0 or m.uncertain or m.other_expense or m.mapping_count>1;
$$;
revoke all on function private.pilot_tally_supplier_rows(uuid,date,jsonb) from public, anon, authenticated, service_role;

do $migration$
declare
  dashboard text := replace(pg_get_functiondef('public.fs_finance_tally(text,jsonb)'::regprocedure),chr(13),'');
  checklist text := replace(pg_get_functiondef('private.ap5_close_checklist(uuid,date)'::regprocedure),chr(13),'');
  comparison constant text := $old$  with comparison as (select * from private.fs_tally_customer_rows(c.company_id, v_end, r.trial_balance))
  select count(*) filter (where x.state <> 'Matched'), count(*), (select coalesce(jsonb_agg(to_jsonb(y) order by
    (y.state = 'Matched'), y.customer, y.customer_id), '[]') from (
    select * from comparison order by (state = 'Matched'), customer, customer_id limit 10 offset (private.ap3_page(p_payload) - 1) * 10
  ) y)$old$;
  missing_trial constant text := $old$        or exists (select 1 from private.fs_tally_customer_rows(p_company, v_end, '{}'::jsonb)))$old$;
  supplier_blockers constant text := $old$    from private.fs_tally_customer_rows(p_company, v_end, r.trial_balance) x where r.id is not null and x.state <> 'Matched'$old$;
begin
  if length(dashboard)-length(replace(dashboard,comparison,''))<>length(comparison)
      or length(checklist)-length(replace(checklist,missing_trial,''))<>length(missing_trial)
      or length(checklist)-length(replace(checklist,supplier_blockers,''))<>length(supplier_blockers) then
    raise exception 'Review installed trial balance and month-close functions before adding supplier reconciliation';
  end if;
  execute replace(dashboard,comparison,$new$
  with comparison as (
    select 'customer' party_kind,x.customer_id party_id,x.customer party_name,x.ledger,x.eos,x.tally,x.difference,x.state
    from private.fs_tally_customer_rows(c.company_id,v_end,r.trial_balance) x
    union all
    select 'supplier',x.* from private.pilot_tally_supplier_rows(c.company_id,v_end,r.trial_balance) x
  )
  select count(*) filter (where x.state <> 'Matched'),count(*),(select coalesce(jsonb_agg(to_jsonb(y) ||
    case when y.party_kind='customer' then jsonb_build_object('customer_id',y.party_id,'customer',y.party_name) else '{}'::jsonb end
    order by (y.state='Matched'),y.party_name,y.party_kind,y.party_id),'[]') from (
    select * from comparison order by (state='Matched'),party_name,party_kind,party_id limit 10 offset (private.ap3_page(p_payload)-1)*10
  ) y)$new$);
  checklist := replace(checklist,missing_trial,$new$        or exists (select 1 from private.fs_tally_customer_rows(p_company, v_end, '{}'::jsonb))
        or exists (select 1 from private.pilot_tally_supplier_rows(p_company,v_end,'{}'::jsonb)))$new$);
  execute replace(checklist,supplier_blockers,supplier_blockers || $new$
    union all
    select 'tally_supplier','Supplier trial balance needs reconciliation','/invoices/tally?period_end='||v_end::text||'#tally-reconciliation',x.party_id::text,
      jsonb_build_array(x.party_id,x.ledger,x.eos,x.tally,x.state,r.id)
    from private.pilot_tally_supplier_rows(p_company,v_end,r.trial_balance) x where r.id is not null and x.state<>'Matched'$new$);
end
$migration$;

commit;
