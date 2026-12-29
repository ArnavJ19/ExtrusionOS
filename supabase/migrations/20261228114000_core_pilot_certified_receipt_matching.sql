begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A certified physical release can make an initially held receipt payable.
-- Gate acceptance and QA release can describe the same pieces. Use the higher
-- proved quantity per receipt rather than adding the two records together.
create function private.pilot_purchase_receipt_match(p_company uuid, p_order uuid, p_line uuid)
returns table(accepted numeric, certified_receipts jsonb)
language sql stable set search_path = pg_catalog
as $$
  with receipts as (
    select rl.id, rl.accepted_quantity gate_accepted, cert.releases,
      greatest(rl.accepted_quantity, least(coalesce(cert.kg,0), rl.accepted_quantity + rl.held_quantity,
        greatest(rl.received_quantity - greatest(rl.rejected_quantity + coalesce(discard.rejected,0), coalesce(discard.returned,0)),0))) effective
    from public.purchase_receipt_lines rl
    join public.purchase_order_lines pol on (pol.company_id,pol.purchase_order_id,pol.id)=(rl.company_id,rl.purchase_order_id,rl.purchase_order_line_id)
    join public.purchase_orders po on (po.company_id,po.id)=(rl.company_id,rl.purchase_order_id)
    cross join lateral (
      select sum(r.quantity_kg) kg, jsonb_agg(jsonb_build_object('release_id',r.id,'decision_id',d.id,'lot_id',lot.id,
        'quantity_kg',r.quantity_kg) order by r.id) releases
      from public.incoming_stock_releases r
      join public.incoming_dispositions d on (d.company_id,d.receipt_line_id,d.id)=(r.company_id,r.receipt_line_id,r.receipt_acceptance_id)
      join public.outsourced_billet_batches lot on (lot.company_id,lot.id,lot.purchase_receipt_line_id)=
        (r.company_id,r.canonical_outsourced_batch_id,r.receipt_line_id)
      where (r.company_id,r.receipt_line_id)=(rl.company_id,rl.id) and pol.unit='kg' and rl.held_quantity>0
        and r.billet_batch_id is null and r.quantity_kg=lot.weight_kg and lot.vendor_id=po.vendor_id
        and lot.status<>'cancelled' and d.disposition='accept' and d.reversed_at is null and d.certificate_ref is not null
    ) cert
    cross join lateral (
      select sum(d.quantity) filter(where d.disposition='reject') rejected,
        sum(d.quantity) filter(where d.disposition='returned') returned
      from public.incoming_dispositions d
      where (d.company_id,d.receipt_line_id)=(rl.company_id,rl.id) and d.reversed_at is null and cert.kg is not null
    ) discard
    where (rl.company_id,rl.purchase_order_id,rl.purchase_order_line_id)=(p_company,p_order,p_line)
  )
  select coalesce(sum(effective),0), jsonb_agg(jsonb_build_object('receipt_line_id',id,'gate_accepted_kg',gate_accepted,
    'matched_kg',effective,'releases',releases) order by id) filter(where effective>gate_accepted)
  from receipts;
$$;
revoke all on function private.pilot_purchase_receipt_match(uuid,uuid,uuid) from public, anon, authenticated, service_role;

do $migration$
declare
  matcher text := replace(pg_get_functiondef('private.fs_purchase_bill_match_raw(uuid,uuid)'::regprocedure),chr(13),'');
  posting text := replace(pg_get_functiondef('private.fs_purchase_prepare_bill_post(text,jsonb)'::regprocedure),chr(13),'');
  loading text := replace(pg_get_functiondef('private.fs_purchase_prepare_bill_load(text,jsonb)'::regprocedure),chr(13),'');
  amount_declaration constant text := 'v_received numeric; v_previously_billed numeric;';
  accepted_sum constant text := $text$    select coalesce(sum(rl.accepted_quantity),0) into v_received from public.purchase_receipt_lines rl
      where rl.purchase_order_line_id=v_item.purchase_order_line_id and rl.purchase_order_id=v_bill.purchase_order_id and rl.company_id=p_company_id;$text$;
  match_line constant text := $text$'po_rate',v_item.po_rate,'base_amount',v_item.base_amount,'tax_amount',v_item.tax_amount));$text$;
  lock_lines constant text := $text$    perform 1 from public.purchase_order_lines where purchase_order_id=v_bill.purchase_order_id and company_id=v_company order by id for update;$text$;
  load_current constant text := $text$    v_match:=private.purchase_bill_match(v_bill.id,v_company);$text$;
begin
  if length(matcher)-length(replace(matcher,amount_declaration,''))<>length(amount_declaration)
     or length(matcher)-length(replace(matcher,accepted_sum,''))<>length(accepted_sum)
     or length(matcher)-length(replace(matcher,match_line,''))<>length(match_line)
     or length(posting)-length(replace(posting,lock_lines,''))<>length(lock_lines)
     or length(loading)-length(replace(loading,load_current,''))<>length(load_current) then
    raise exception 'Review installed purchase match, posting and bill load before using certified receipt evidence';
  end if;
  matcher := replace(matcher,amount_declaration,amount_declaration || ' v_certified_receipts jsonb;');
  matcher := replace(matcher,accepted_sum,$text$    select x.accepted,x.certified_receipts into v_received,v_certified_receipts
    from private.pilot_purchase_receipt_match(p_company_id,v_bill.purchase_order_id,v_item.purchase_order_line_id) x;$text$);
  execute replace(matcher,match_line,$text$'po_rate',v_item.po_rate,'base_amount',v_item.base_amount,'tax_amount',v_item.tax_amount)
      || case when v_certified_receipts is null then '{}'::jsonb
        else jsonb_build_object('certified_receipt_basis',v_certified_receipts) end);$text$);

  -- Receipts lock the PO header first. Quality holds the receipt line and only
  -- takes a shared PO lock. Lock in stable order before rechecking billability.
  execute replace(posting,lock_lines,$text$    perform 1 from public.purchase_orders where id=v_bill.purchase_order_id and company_id=v_company for share;
$text$ || lock_lines || $text$
    perform 1 from public.purchase_receipt_lines rl
      where rl.company_id=v_company and rl.purchase_order_id=v_bill.purchase_order_id order by rl.id for share;
    perform 1 from public.outsourced_billet_batches lot join public.purchase_receipt_lines rl
      on (rl.company_id,rl.id)=(lot.company_id,lot.purchase_receipt_line_id)
      where rl.company_id=v_company and rl.purchase_order_id=v_bill.purchase_order_id order by lot.id for share of lot;$text$);
  execute replace(loading,load_current,$text$    v_match:=case when v_bill.status='posted' then v_bill.match_snapshot
      else private.purchase_bill_match(v_bill.id,v_company) end;$text$);
end
$migration$;

commit;
