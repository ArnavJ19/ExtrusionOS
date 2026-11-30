import assert from "node:assert/strict";
import { localDatabase, sql } from "./lib/database-contracts-postgres.mjs";

localDatabase();
const id = n => `91000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1);
assert.equal(sql(`select name from public.companies where id='${company}'`), "Omalco Demo");
const actor = n => `select set_config('request.jwt.claim.sub','${id(n)}',true),
  set_config('request.jwt.claims','{"sub":"${id(n)}","role":"authenticated"}',true);
  set local role authenticated;`;

function check(label, body, user = 2, capture = false) {
  const finish = capture && process.env.EOS_STOCK_SAVE_SCREEN_FIXTURES === "1" ? "commit" : "rollback";
  sql(`begin; ${user ? actor(user) : ""} ${body} ${finish};`);
  console.log(`PASS ${label}`);
}

check("Stock reader sees the ledger and a viewer cannot read or post stock", `
do $$ begin
  if (public.get_stock_workspace('ledger')->>'total')::int<10 then raise exception 'Missing stock accounts'; end if;
  if not exists(select 1 from public.stock_movements where owner_type='customer' and owner_id='${id(10)}') then
    raise exception 'Missing separately owned movements';
  end if;
end $$;
reset role;
${actor(4)}
do $$ begin
  if exists(select 1 from public.stock_movements) then raise exception 'Viewer RLS leak'; end if;
  begin
    perform public.get_stock_workspace('ledger');
    raise exception 'Viewer could open stock register';
  exception when insufficient_privilege then null; end;
  begin
    perform public.stock_workspace_command('counts.open','{}');
    raise exception 'Viewer could open counts';
  exception when insufficient_privilege then null; end;
end $$;`);

check("Rack moves post balanced legs, replay once, reject stale scans, and preserve the quantity", `
do $$
declare bundle text; move jsonb; result jsonb;
begin
  select location into bundle from public.profile_stock_batches where id='${id(30)}';
  move:=jsonb_build_object('batch','${id(30)}','rack',case bundle when 'Rack A-01' then 'A-02' else 'A-01' end,
    'expected_location',bundle,'request','${id(81)}','operation','putaway');
  result:=public.stock_workspace_command('move',move);
  if result->>'message'<>'Putaway recorded' then raise exception 'Move result %',result; end if;
  if (public.stock_workspace_command('move',move)->>'message')<>'Rack scan already recorded' then raise exception 'Move replay posted again'; end if;
  if (select count(*) from public.stock_movements where source_id='${id(81)}')<>2
    or (select sum(quantity) from public.stock_movements where source_id='${id(81)}')<>0
    or (select min(quantity) from public.stock_movements where source_id='${id(81)}')<>-58.250 then
    raise exception 'Transfer legs do not reconcile';
  end if;
  begin
    perform public.stock_workspace_command('move',move||jsonb_build_object('request','${id(82)}'));
    raise exception 'Stale move accepted';
  exception when check_violation then if sqlerrm not like '%location changed%' then raise; end if; end;
end $$;
reset role;
do $$ begin
  begin
    update public.stock_movements set note='Attempted change' where source_id='${id(81)}';
    raise exception 'Ledger accepted mutation';
  exception when others then if sqlerrm='Ledger accepted mutation' then raise; end if; end;
end $$;`);

check("Packaging adjustment reconciles both balances and posts central evidence", `
do $$ declare request jsonb; begin
  request:=public.ap_stock('request_adjustment',jsonb_build_object('request_id','${id(80)}','item_id','${id(46)}',
    'direction','out','quantity',12,'expected_stock',240,'reason','Synthetic packaging correction'));
  if request->>'status'<>'requested' then raise exception 'Correction did not require approval'; end if;
end $$;
reset role;
${actor(6)}
do $$ declare outcome jsonb; begin
  outcome:=public.ap_stock('decide_adjustment',jsonb_build_object('id','${id(80)}','decision','approve','reason','Second person verified synthetic count'));
  if outcome->>'status'<>'posted' then raise exception 'Correction failed to post'; end if;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from private.fs_packaging_balance_checks where id='${id(47)}' and state='matched' and packaging_quantity=228)
    or not exists(select 1 from private.fs_stock_reconciliation where material_id='${id(46)}' and ledger_quantity=228 and state='matched') then
    raise exception 'Packaging and inventory do not reconcile';
  end if;
end $$;`);

const countEvidence = "Synthetic witnessed rack count";
const countRef = "current_setting('eos.test_stock_count')::uuid";
const lineRef = "current_setting('eos.test_stock_count_line')::uuid";
const observation = `jsonb_build_object('action','count.record','count_id',${countRef},
  'line_id',${lineRef},'counted_pieces',32,'note','${countEvidence}')`;
const countReview = decision => `jsonb_build_object('action','count.review','line_id',${lineRef},
  'decision','${decision}','note','${countEvidence}')`;
const countClose = `jsonb_build_object('action','count.close','count_id',${countRef},'note','${countEvidence}')`;
function confirmCount(request, mutation) {
  return `
do $$ declare prepared jsonb; result jsonb; begin
  prepared:=public.assurance_command('preview',jsonb_build_object('request_id','${id(request)}','mutation',${mutation}));
  result:=public.assurance_command('commit',jsonb_build_object('request_id','${id(request)}','fingerprint',prepared->>'fingerprint'));
  if result->>'state' is distinct from 'confirmed' then raise exception 'Count action did not confirm: %',result; end if;
end $$;`;
}

check("Nightly stock opens a blind count, which reconciles through an independent weighed recount", `
do $$ begin
  perform public.stock_workspace_command('schedule',jsonb_build_object('rack','${id(22)}','interval',2,'priority','high_value','due',(now() at time zone 'Asia/Kolkata')::date));
end $$;
reset role;
do $$ declare run jsonb; begin
  run:=private.ap_job_execute('${company}','stock.reconcile','${id(83)}');
  if (run#>>'{details,counts_opened}')::int<>1 or (run->>'alerts')::int<>1 or (run->>'proposals')::int<>0 then
    raise exception 'Expected one count and one sales alert: %',run;
  end if;
  if not exists(select 1 from public.cycle_counts where scheduled_rack_id='${id(22)}' and blind and status='open') then
    raise exception 'Missing blind scope';
  end if;
  perform set_config('eos.test_stock_count',c.id::text,true),set_config('eos.test_stock_count_line',l.id::text,true)
  from public.cycle_counts c join public.cycle_count_lines l on (l.company_id,l.count_id)=(c.company_id,c.id)
  where c.scheduled_rack_id='${id(22)}' and l.profile_stock_batch_id='${id(32)}';
  if (private.ap_job_execute('${company}','stock.reconcile','${id(83)}')#>>'{details,counts_opened}')::int<>0 then raise exception 'Duplicate count'; end if;
end $$;
${actor(3)}
do $$ begin
  if exists (select 1 from public.cycle_count_lines where id=${lineRef})
    or (public.assurance_command('detail',jsonb_build_object('view','counts','id',${countRef}))#>'{row,details,lines,0,expected_kg}')
      is distinct from 'null'::jsonb then
    raise exception 'Blind count leaked its expected quantities';
  end if;
  begin
    perform public.assurance_command('preview',jsonb_build_object('request_id','${id(95)}','mutation',${observation}));
    raise exception 'A scheduled count was accepted without weighing';
  exception when check_violation then if sqlerrm not like '%weighed kg%' then raise; end if; end;
end $$;
${confirmCount(95, observation + "||jsonb_build_object('counted_kg',180)")}
reset role;
${actor(5)}
${confirmCount(96, countReview("recount"))}
reset role;
${actor(6)}
${confirmCount(97, observation + "||jsonb_build_object('counted_kg',180.1)")}
reset role;
${actor(5)}
${confirmCount(98, countReview("adjust"))}
reset role;
${actor(2)}
${confirmCount(99, countClose)}
do $$ begin
  if (public.get_stock_workspace('counts')#>'{summary,accuracy,0}' @> '{"observed":1,"matched":0}'::jsonb) is distinct from true then
    raise exception 'The closed count did not update first-count accuracy';
  end if;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.profile_stock_batches where id='${id(32)}' and total_weight_kg=180.1)
    or (select sum(quantity) from public.stock_movements m join public.stock_ledger_accounts a using(company_id)
        where m.account_id=a.id and a.material_id='${id(32)}') is distinct from 180.1 then
    raise exception 'The approved correction did not reconcile to 180.1 kg';
  end if;
end $$;`);

check("Billable kg follows a customer override, draft fingerprint and canonical invoice line", `
set local session_replication_role=replica;
insert into public.dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,actual_dispatched_at)
values ('${id(84)}','${company}','${id(41)}','DSP-WEIGHT-042',private.business_today(),'dispatched',now());
insert into public.packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,net_length_m,
  gross_weight_kg,tare_weight_kg,net_rate,gst_percent,order_item_id,operator_verified_at,operator_verified_by)
values ('${id(85)}','${company}','${id(84)}','${id(24)}','PACK-WEIGHT-042',10,60,59.25,1,280,18,'${id(43)}',now(),'${id(3)}');
set local session_replication_role=origin;
insert into public.weight_basis_policy(company_id,invoice_basis) values ('${company}','actual_weighed');
insert into public.customer_weight_basis(company_id,customer_id,invoice_basis,reason)
values ('${company}','${id(11)}','theoretical','Synthetic agreed commercial basis');
${actor(5)}
do $$
declare b record; invoice uuid;
begin
  select * into b from public.invoice_dispatch_tax_basis_authorized where packing_line_id='${id(85)}';
  if b.weight_basis is distinct from 'theoretical' or b.actual_kg is distinct from 58.250 or b.theoretical_kg is distinct from 57.000
    or b.billed_kg is distinct from 57.000 or b.billed_total is distinct from 15960.00 then raise exception 'Invoice weight basis %',row_to_json(b); end if;
  invoice:=public.save_invoice_atomic(null,jsonb_build_object('order_id','${id(41)}','dispatch_id','${id(84)}','customer_id','${id(11)}','invoice_number','INV-STOCK-042',
    'place_of_supply_state_code','27','invoice_date',(now() at time zone 'Asia/Kolkata')::date,'status','draft'),
    jsonb_build_array(jsonb_build_object('source_line_id','${id(85)}','quantity',b.billed_kg,'unit_rate',b.billed_rate,'line_total',b.billed_total)),true);
  if invoice is null then raise exception 'Invoice save did not return an invoice'; end if;
  if not (public.get_invoice_stock_weight_evidence(invoice) @> '[{"quantity":57,"actual_weight":58.25,"theoretical_weight":57}]'::jsonb) then
    raise exception 'Accounts cannot read the saved invoice weight evidence';
  end if;
end $$;
reset role;
do $$ declare fp text; begin
  if not exists(select 1 from public.invoice_items where source_line_id='${id(85)}' and quantity=57.000 and actual_weight=58.250 and theoretical_weight=57.000 and line_total=15960) then
    raise exception 'Saved invoice lost the actual or theoretical weight';
  end if;
  fp:=private.reviewed_invoice_source_fingerprint('${company}','${id(84)}');
  if length(fp)<>32 then raise exception 'Draft fingerprint could not be produced'; end if;
end $$;`, null, true);

check("Customer profile returns cannot exceed output or move another customer's metal", `
do $$
declare before_return numeric; result uuid; statement jsonb; expected numeric; remaining numeric;
begin
  statement:=public.get_customer_metal_month('${id(10)}',date_trunc('month',now() at time zone 'Asia/Kolkata')::date);
  before_return:=(statement->>'closing_kg')::numeric;
  remaining:=(statement#>>'{custody,customer_output}')::numeric;
  begin
    perform public.record_toll_profile_return('${id(11)}','${id(44)}',1,'INVALID-CHALLAN','${id(86)}');
    raise exception 'Cross-customer return accepted';
  exception when check_violation then null; end;
  begin
    perform public.record_toll_profile_return('${id(10)}','${id(44)}',remaining+1,'EXCESS-CHALLAN','${id(86)}');
    raise exception 'Excess return accepted';
  exception when check_violation then null; end;
  if remaining>0 then
    result:=public.record_toll_profile_return('${id(10)}','${id(44)}',remaining,'SYNTHETIC-OUT-041','${id(87)}');
    if result is distinct from public.record_toll_profile_return('${id(10)}','${id(44)}',remaining,'SYNTHETIC-OUT-041','${id(87)}') then
      raise exception 'A retry changed the return';
    end if;
    statement:=public.get_customer_metal_month('${id(10)}',date_trunc('month',now() at time zone 'Asia/Kolkata')::date);
    expected:=before_return-remaining;
    if (statement->>'closing_kg')::numeric<>expected or expected<>36 then raise exception 'Customer custody %',statement; end if;
  end if;
end $$;`);

check("An inter-site transfer waits for its document, posts in transit, and credits the destination once", `
do $$
declare preview jsonb; outcome jsonb; mutation jsonb;
begin
  mutation:=jsonb_build_object('action','transfer.request','to_location_id','${id(22)}','batch_ids',array['${id(31)}'],
    'planned_date',(now() at time zone 'Asia/Kolkata')::date,'note','Synthetic transfer to Nashik depot');
  preview:=public.specialist_command('preview',jsonb_build_object('request_id','${id(88)}','mutation',mutation));
  outcome:=public.specialist_command('commit',jsonb_build_object('request_id','${id(88)}','fingerprint',preview->>'fingerprint'));
  if outcome->>'state'<>'confirmed' then raise exception 'Transfer request %',outcome; end if;
  mutation:=jsonb_build_object('action','transfer.issue','id','${id(88)}','transport_ref','MH-VERIFY-041','note','Verified loaded synthetic bundle');
  preview:=public.specialist_command('preview',jsonb_build_object('request_id','${id(89)}','mutation',mutation));
  outcome:=public.specialist_command('commit',jsonb_build_object('request_id','${id(89)}','fingerprint',preview->>'fingerprint'));
  if outcome->>'state'='confirmed' then raise exception 'Transfer issued without its approved document'; end if;
  perform public.stock_workspace_command('transfer.document',jsonb_build_object('transfer','${id(88)}','type','delivery_challan','reference','DC-VERIFY-041'));
  preview:=public.specialist_command('preview',jsonb_build_object('request_id','${id(90)}','mutation',mutation));
  outcome:=public.specialist_command('commit',jsonb_build_object('request_id','${id(90)}','fingerprint',preview->>'fingerprint'));
  if outcome->>'state'<>'confirmed' then raise exception 'Transfer issue %',outcome; end if;
  if not exists(select 1 from public.stock_movements where source_id='${id(88)}' and custody='in_transit' and quantity=161.200) then
    raise exception 'No in-transit ledger position';
  end if;
  mutation:=jsonb_build_object('action','transfer.receive','id','${id(88)}','bundle_label','BND-3110-B','condition_note','Verified bundle at receiving rack');
  preview:=public.specialist_command('preview',jsonb_build_object('request_id','${id(91)}','mutation',mutation));
  outcome:=public.specialist_command('commit',jsonb_build_object('request_id','${id(91)}','fingerprint',preview->>'fingerprint'));
  if outcome->>'state'<>'confirmed' then raise exception 'Transfer receive %',outcome; end if;
  if not exists(select 1 from public.profile_stock_batches where id='${id(31)}' and stock_location_id='${id(22)}' and branch_id='${id(13)}')
    or (select sum(quantity) from public.stock_movements where source_id='${id(88)}' and custody='in_transit')<>0 then
    raise exception 'Transfer receipt did not reconcile to the depot';
  end if;
end $$;
reset role;
${actor(5)}
do $$ begin
  if public.get_stock_transfer_document('${id(88)}')->>'movement_document_ref' is distinct from 'DC-VERIFY-041' then
    raise exception 'Accounts cannot read the approved movement document';
  end if;
end $$;`, 2, true);

check("Conversion billing posts the approved service rate and factory challan, with no metal charge", `
${actor(2)}
do $$ begin
  if exists(select 1 from jsonb_array_elements(public.get_customer_metal_return_jobs('${id(10)}')) j where j->>'id'='${id(44)}') then
    perform public.record_toll_profile_return('${id(10)}','${id(44)}',58,'JOBWORK-OUT-041','${id(92)}');
  end if;
end $$;
reset role;
set local session_replication_role=replica;
insert into public.dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,actual_dispatched_at)
values ('${id(93)}','${company}','${id(40)}','DSP-CONVERSION-041',private.business_today(),'dispatched',now());
insert into public.packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,net_length_m,
  gross_weight_kg,tare_weight_kg,net_rate,gst_percent,order_item_id,source_record_id,operator_verified_at,operator_verified_by)
values ('${id(94)}','${company}','${id(93)}','${id(24)}','PACK-CONVERSION-041',10,60,59,1,300,18,'${id(42)}','${id(44)}',now(),'${id(3)}');
set local session_replication_role=origin;
${actor(5)}
do $$ declare b record; outcome jsonb; invoice uuid; begin
  select * into b from public.invoice_dispatch_tax_basis_authorized where packing_line_id='${id(94)}';
  if b.weight_basis<>'conversion_approval_required' or b.billed_kg is not null then raise exception 'Goods billing could bypass conversion authority'; end if;
  outcome:=public.approve_conversion_billing('${id(93)}','JOBWORK-OUT-041','TST-0041','998871',18,'Accounts verified synthetic service terms');
  if (outcome->>'rate')::numeric<>38 or (outcome->>'billed_kg')::numeric<>58 then raise exception 'Wrong agreement %',outcome; end if;
  select * into b from public.invoice_dispatch_tax_basis_authorized where packing_line_id='${id(94)}';
  if b.billed_total<>2204 or b.hsn_code<>'998871' or not b.conversion then raise exception 'Wrong service line %',row_to_json(b); end if;
  invoice:=public.save_invoice_atomic(null,jsonb_build_object('order_id','${id(40)}','dispatch_id','${id(93)}','customer_id','${id(10)}',
    'place_of_supply_state_code','27','invoice_date',(now() at time zone 'Asia/Kolkata')::date,'status','draft'),
    jsonb_build_array(jsonb_build_object('source_line_id','${id(94)}','quantity',b.billed_kg,'unit_rate',b.billed_rate,'line_total',b.billed_total)),true);
  if invoice is null then raise exception 'Conversion invoice save did not return an invoice'; end if;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.invoice_items where source_line_id='${id(94)}' and unit_rate=38 and line_total=2204
    and item_description like 'Aluminium conversion service%' and hsn_code='998871') then raise exception 'Wrong saved service invoice'; end if;
end $$;`, null, true);

check("A matched billet uses the measured physical balance once and freezes the retired quantity", `
do $$ begin
  if not exists(select 1 from public.billet_lot_identity_links where legacy_billet_batch_id='${id(50)}') then
    perform public.reconcile_billet_lot_identity('${id(50)}','${id(51)}',null,'Two physically counted 41 kg billets.');
  end if;
  if (public.get_billet_identity_reconciliation(1,'LEGACY-HEAT-6')#>>'{rows,0,physical_available_kg}')::numeric<>82 then
    raise exception 'Physical weight does not match';
  end if;
end $$;
reset role;
do $$ begin
  if private.fs_press_billet_free('${company}','6063',7)<>82 then raise exception 'Planning double-counted the mapped lot'; end if;
  begin
    update public.billet_batches set available_weight_kg=40 where id='${id(50)}';
    raise exception 'Mapped legacy quantity remained writable';
  exception when check_violation then null; end;
end $$;`);
