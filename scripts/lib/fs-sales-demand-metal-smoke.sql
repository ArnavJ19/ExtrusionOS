-- A booked purchase already in the PO pool must change allocation and leave net exposure unchanged.
begin;
set local session_replication_role = replica;
insert into public.vendors(id,company_id,vendor_name,vendor_type)
values ('10000000-0000-4000-8000-000000000070','10000000-0000-4000-8000-000000000001','Demo bilateral supplier','aluminum_billets');
insert into public.purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,status,
  idempotency_key,request_hash,created_by,updated_by)
values ('10000000-0000-4000-8000-000000000071','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000070',
  'Demo bilateral supplier','DEMO-FIXED-PO',private.ist_today(),'open',gen_random_uuid(),'synthetic',
  '10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002');
insert into public.purchase_order_lines(id,company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent)
values ('10000000-0000-4000-8000-000000000072','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000071',
  1,'Extrusion billet','6063 T5, 7 in','kg',300,241.5,18);
insert into public.procurement_supply_links(purchase_order_line_id,company_id,alloy,diameter_inch,linked_by)
values ('10000000-0000-4000-8000-000000000072','10000000-0000-4000-8000-000000000001','6063',7,'10000000-0000-4000-8000-000000000002');
set local session_replication_role = origin;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$
declare
  v_payload jsonb := '{"order_id":"10000000-0000-4000-8000-000000000010","purchase_order_id":"10000000-0000-4000-8000-000000000071","supplier_reference":"DEMO-FIXED-CONFIRM","rate_per_kg":241.5,"quantity_kg":250}';
  v_before jsonb := public.fs_metal_exposure('position','{}');
  v_after jsonb;
  v_book jsonb;
begin
  begin
    perform public.fs_metal_exposure('book', v_payload || '{"rate_per_kg":240}');
    raise exception 'Expected verified price check';
  exception when others then
    if sqlerrm not like '%available at the selected fixed rate%' then raise; end if;
  end;
  v_book := public.fs_metal_exposure('book', v_payload);
  v_after := public.fs_metal_exposure('position','{}');
  if v_before -> 'net_kg' is distinct from v_after -> 'net_kg'
    or (v_after ->> 'po_booking_kg')::numeric - (v_before ->> 'po_booking_kg')::numeric <> 250
    or (v_before ->> 'uncovered_kg')::numeric - (v_after ->> 'uncovered_kg')::numeric <> 250 then
    raise exception 'PO was not correctly earmarked: before %, after %', v_before, v_after;
  end if;
  begin
    perform public.fs_metal_exposure('book', v_payload || '{"quantity_kg":51,"supplier_reference":"Second amount"}');
    raise exception 'Expected purchase quantity cap';
  exception when others then
    if sqlerrm not like '%50%available at the selected fixed rate%' then raise; end if;
  end;
  perform public.fs_metal_exposure('cancel_booking', jsonb_build_object('id', v_book ->> 'id', 'reason', 'Test cancelled'));
  if public.fs_metal_exposure('position','{}') -> 'net_kg' is distinct from v_before -> 'net_kg' then
    raise exception 'Cancelling the earmark must preserve the net';
  end if;
end
$$;
select 'PASS: fixed PO rate, quantity cap, allocation, cancellation and no duplicate net cover';
rollback;
