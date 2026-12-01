import { sql } from "./lib/database-contracts-postgres.mjs";

const id = n => `92000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actor = n => `reset role; select set_config('request.jwt.claim.sub','${id(n)}',true);
  select set_config('request.jwt.claims','{"sub":"${id(n)}","role":"authenticated"}',true); set local role authenticated;`;
const retain = process.argv.includes("--retain-screen-data");
const selected = process.env.EOS_QUALITY_ONLY;
const tagged = [];

function verify(name, input, fixtureForBrowser = false) {
  if (selected && !name.startsWith(selected)) return;
  sql(`begin; ${input} ${retain && fixtureForBrowser ? "commit" : "rollback"};`);
  tagged.push(name);
  console.log(`PASS ${name}`);
}

verify("Invoice traces back to one approved chemistry and inspection; forward trace reaches the shipment", `
${actor(2)}
do $$
declare invoice jsonb := public.get_quality_trace('INV-TRACE-042','invoice');
declare heat jsonb := public.get_quality_trace('EOS:HEAT:HT-6063-042','heat');
declare report jsonb := public.get_quality_dispatch_report('${id(45)}');
begin
  if (invoice->>'bundle_count')::int is distinct from 1 or (invoice->>'fully_traced')::int is distinct from 1
    or not (invoice->'nodes' @> '[{"label":"HT-6063-042"},{"label":"BN-042-A"},{"label":"EX-2045-042"}]') then
    raise exception 'Invoice path missing: %',invoice;
  end if;
  if not (heat->'nodes' @> '[{"label":"BN-042-B"},{"label":"DSP-042"},{"label":"INV-TRACE-042"}]') then
    raise exception 'Forward path missing: %',heat;
  end if;
  if report#>>'{bundles,0,evidence,qc,0,characteristics,0,observed}' is distinct from '32.04'
    and (report#>>'{bundles,0,evidence,qc,0,characteristics,0,observed}')::numeric is distinct from 32.04 then
    raise exception 'Missing measured characteristic';
  end if;
end $$;
${actor(8)}
do $$ begin
  if public.get_quality_trace('INV-TRACE-042','invoice')->'matches' is distinct from '[]'::jsonb
    or public.get_quality_dispatch_report('${id(45)}') is not null then raise exception 'Cross-company read'; end if;
end $$;
${actor(4)}
do $$ begin
  begin
    perform public.get_quality_trace('INV-TRACE-042','invoice');
    raise exception 'Viewer could read production trace';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.lineage_edges;
    raise exception 'Viewer could read private lineage rows';
  exception when insufficient_privilege then null; end;
end $$;`);

verify("Composite keys reject an incorrect order line and a packed line from another shipment", `
do $$ begin
  begin
    insert into public.production_job_lines(company_id,order_id,production_job_id,order_item_id,planned_kg)
      values('${id(1)}','${id(20)}','${id(30)}','${id(41)}',30);
    raise exception 'Wrong typed order line was accepted';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.invoice_packing_links values('${id(1)}','${id(46)}','${id(48)}','${id(49)}','${id(47)}');
    raise exception 'Wrong dispatch was accepted on the invoice packing link';
  exception when foreign_key_violation or unique_violation then null; end;
end $$;`);

verify("Inspection binds the batch, press, die, logged-in inspector and plan; incomplete results cannot release", `
${actor(3)}
do $$
declare inspection uuid := '${id(70)}';
declare evidence jsonb;
begin
  insert into public.quality_inspections(id,company_id,production_job_id,profile_id,finishing_job_id,profile_stock_batch_id,
    quantity_checked_kg,surface_finish_ok,weight_per_meter_actual,hardness_webster,status,inspector_name)
  values(inspection,'${id(1)}','${id(30)}','${id(11)}','${id(34)}','${id(41)}',30,true,1,13,'pending','Wrong operator name');
  if not exists(select 1 from public.quality_inspections where id=inspection and (die_id,press_id,inspector_user_id,inspection_plan_id)
    = ('${id(14)}'::uuid,'${id(13)}'::uuid,'${id(3)}'::uuid,'${id(26)}'::uuid) and inspector_name='Meera Patil' and batch_number='BN-042-B') then
    raise exception 'Inspection subject or signed-in actor missing';
  end if;
  begin
    update public.quality_inspections set status='approved' where id=inspection;
    raise exception 'Unmeasured quality inspection released';
  exception when check_violation then
    if sqlerrm not like 'Inspection cannot be approved:%' then raise; end if;
  end;
  evidence:=public.inspection_plan_command('results.record',jsonb_build_object('inspection_id',inspection,'plan_id','${id(26)}',
    'results',jsonb_build_array(jsonb_build_object('item_id','${id(27)}','observed',32.1),
      jsonb_build_object('item_id','${id(28)}','observed',71))));
  if evidence->>'state' is distinct from 'pass' then raise exception 'Measured plan not passed'; end if;
  update public.quality_inspections set status='approved' where id=inspection;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.quality_inspection_billets where (company_id,inspection_id,billet_id)
    = ('${id(1)}'::uuid,'${id(70)}'::uuid,'${id(32)}'::uuid)) then raise exception 'Billet snapshot missing'; end if;
end $$;`);

verify("Tablet calliper has an editable approved dimension under the signed-in inspector", `
${actor(3)}
insert into public.quality_inspections(id,company_id,production_job_id,profile_id,finishing_job_id,quantity_checked_kg,surface_finish_ok,status)
values('${id(91)}','${id(1)}','${id(30)}','${id(11)}','${id(34)}',20,true,'pending')
on conflict (id) do nothing;
do $$ begin
  if (public.inspection_plan_command('inspection.plan',jsonb_build_object('inspection_id','${id(91)}'))->'items'
    @> '[{"characteristic":"Flange width","unit":"mm","lower_limit":31.8,"upper_limit":32.2}]'::jsonb) is distinct from true then
    raise exception 'Expected millimetre observation is unavailable';
  end if;
end $$;`, true);

verify("Vendor custody shows weighed send, good and rejected receipts, remaining stock and return policy", `
${actor(2)}
select public.set_finishing_return_policy(30,7,'Synthetic finance approval Q-042');
do $$
declare custody jsonb := public.get_finishing_vendor_custody(null,1,'Deccan');
declare received jsonb := public.get_finishing_vendor_custody('${id(34)}');
declare outstanding jsonb := public.get_finishing_vendor_custody('${id(35)}');
begin
  if (custody->>'total')::int is distinct from 2 or (received->>'good_kg')::numeric is distinct from 148
    or (received->>'rejected_kg')::numeric is distinct from 1 or (received->>'change_kg')::numeric is distinct from -1
    or (outstanding->>'outstanding_kg')::numeric is distinct from 50 or outstanding->>'due_on' is null then
    raise exception 'Custody does not reconcile: %',custody;
  end if;
end $$;`, true);

verify("Vendor work in progress posts to the common stock ledger and signed process loss clears the variance", `
do $$ begin
  if not exists(select 1 from private.fs_stock_reconciliation where (company_id,material_kind,material_id,state)
    = ('${id(1)}'::uuid,'finishing_vendor','${id(35)}'::uuid,'matched') and source_quantity=50 and ledger_quantity=50) then
    raise exception 'Vendor custody not found in the common stock ledger';
  end if;
end $$;
${actor(3)}
select public.record_metal_finishing_change('${id(34)}',-1,'Verified coating and handling weight loss');
reset role;
do $$ begin
  if not exists(select 1 from private.fs_stock_reconciliation where (company_id,material_kind,material_id,state)
    = ('${id(1)}'::uuid,'finishing_vendor','${id(34)}'::uuid,'matched') and source_quantity=0 and ledger_quantity=0)
    or not exists(select 1 from public.stock_movements where (company_id,source_id,movement_type)=
      ('${id(1)}'::uuid,'${id(34)}'::uuid,'vendor_process_adjustment') and quantity=-1 and custody='vendor') then
    raise exception 'Verified process loss did not post to the vendor ledger';
  end if;
end $$;`, true);

verify("A failed press measurement requires a passing retest of that same characteristic", `
insert into public.inspection_sampling_triggers(id,company_id,plan_id,kind,blocks_release,created_by)
values('${id(78)}','${id(1)}','${id(26)}','last_piece',true,'${id(3)}');
insert into public.qc_sample_requirements(id,company_id,production_job_id,trigger_id,plan_id,kind,occurrence_key,
  blocks_release,status,recorded_by,recorded_at)
values('${id(79)}','${id(1)}','${id(30)}','${id(78)}','${id(26)}','last_piece','last-piece-demo',
  true,'recorded','${id(3)}',now());
insert into public.qc_sample_results(id,company_id,requirement_id,item_id,observed,outcome,recorded_by)
values('${id(80)}','${id(1)}','${id(79)}','${id(27)}',32.5,'fail','${id(3)}');
update public.profile_stock_batches set qc_status='on_hold' where id='${id(41)}';
${actor(3)}
do $$ begin
  if jsonb_array_length(public.get_failed_sample_readings('${id(79)}')) <> 1 then raise exception 'Failed reading missing'; end if;
  begin
    perform public.release_stock_batch_qc('${id(41)}','released','Try to release after failed sample');
    raise exception 'Failed sample did not block stock release';
  exception when check_violation then
    if sqlerrm not like 'An in-process measurement failed%' then raise; end if;
  end;
  begin
    perform public.record_quality_sample_retest('${id(79)}','Retest slip Q-042',jsonb_build_object('${id(80)}',32.5));
    raise exception 'Failing retest was accepted';
  exception when check_violation then null; end;
  perform public.record_quality_sample_retest('${id(79)}','Retest slip Q-042',jsonb_build_object('${id(80)}',32.11));
  if public.get_failed_sample_readings('${id(79)}') is distinct from '[]' then raise exception 'Retest did not clear expected sample'; end if;
  perform public.release_stock_batch_qc('${id(41)}','released','Passing linked retest Q-042');
end $$;`);

verify("Keyed complaint opens an NCR; early closure fails and checked rework reconciles", `
${actor(2)}
do $$
declare ncr uuid := public.log_quality_bundle_complaint('${id(72)}','${id(48)}','${id(47)}','Customer reported coating thickness variation on bundle BN-042-A.');
declare rework uuid := '${id(73)}';
declare info jsonb;
begin
  perform set_config('eos.test_quality_ncr',ncr::text,true);
  if public.log_quality_bundle_complaint('${id(72)}','${id(48)}','${id(47)}','Customer reported coating thickness variation on bundle BN-042-A.') <> ncr then
    raise exception 'Complaint retry created a duplicate';
  end if;
  perform public.ap_ncr('confirm',jsonb_build_object('id',ncr));
  perform public.quality_case_command('plan',ncr,jsonb_build_object('cause','Coating nozzle changed during powder application',
    'action','Lock the approved nozzle and verify the first piece after replacement','cost',1450.5,'check_on',to_char(now() at time zone 'Asia/Kolkata','YYYY-MM-DD')));
  perform public.quality_rework_command('open',rework,jsonb_build_object('ncr',ncr,'inspection','${id(43)}','method','re_finish','evidence','Strip and recoat to approved shade panel'));
  begin
    perform public.ap_ncr('close',jsonb_build_object('id',ncr));
    raise exception 'NCR closed before evidence and rework';
  exception when check_violation then
    if sqlerrm not like 'Complete containment,%' then raise; end if;
  end;
  begin
    perform public.quality_rework_command('record',rework,'{"good":18,"rejected":1,"loss":0,"cost":120,"evidence":"Read weighed return"}');
    raise exception 'Unbalanced rework accepted';
  exception when check_violation then null; end;
  perform public.quality_rework_command('record',rework,'{"good":18,"rejected":1,"loss":1,"cost":120,"evidence":"Signed weighed rework slip RC-042"}');
  begin
    perform public.quality_rework_command('release',rework,'{"passed":true,"evidence":"Insufficient measurements","readings":{}}');
    raise exception 'Rework released without evidence';
  exception when check_violation then null; end;
  perform public.quality_rework_command('release',rework,jsonb_build_object('passed',true,'evidence','Retest report QCR-042',
    'readings',jsonb_build_object('${id(27)}',32,'${id(28)}',70,'hardness_webster','13','weight_per_meter_actual','1')));
  info:=public.quality_case_command('read',ncr,'{}');
  if info#>>'{details,invoice}' is distinct from 'INV-TRACE-042'
    or info#>>'{reworks,0,resolution_id}' is null then raise exception 'Case evidence not linked'; end if;
end $$;
reset role;
update public.tasks set status='completed',completed_at=now()
where company_id='${id(1)}' and related_entity_id=current_setting('eos.test_quality_ncr')::uuid
  and task_type='quality_corrective_action';
${actor(2)}
select public.quality_case_command('effectiveness',current_setting('eos.test_quality_ncr')::uuid,'{"evidence":"Three lots checked after nozzle control change"}');
select public.ap_ncr('close',jsonb_build_object('id',current_setting('eos.test_quality_ncr')::uuid));`, true);

verify("Nightly reconciliation records data health and reports the monthly shipment trace score", `
select private.ap_job_execute('${id(1)}','stock.reconcile',gen_random_uuid());
${actor(2)}
do $$ begin
  if jsonb_array_length(public.get_quality_data_health()->'trend') <> 1
    or (public.get_quality_monthly_trace()#>>'{0,average_percent}')::numeric is distinct from 100 then
    raise exception 'Nightly health or monthly shipment score missing';
  end if;
end $$;`, true);

verify("A failed laboratory reading recorded after release still blocks further stock release", `
insert into public.lab_requests(id,company_id,request_number,sample_ref,material_kind,production_job_id,lab_vendor_id,
  tests,promised_date,status,created_by)
values('${id(77)}','${id(1)}','LAB-Q-042','Sample 42','production_job','${id(30)}','${id(12)}',
  '["tensile"]',private.business_today(),'reported','${id(3)}');
insert into public.lab_results(company_id,request_id,test_code,revision,statement,lab_outcome,report_ref,recorded_by)
values('${id(1)}','${id(77)}','tensile',1,'Below the accepted tensile limit','fail','RPT-LAB-042','${id(3)}');
do $$ begin
  update public.profile_stock_batches set qc_status='on_hold' where id='${id(41)}';
end $$;
${actor(3)}
do $$ begin
  begin
    perform public.release_stock_batch_qc('${id(41)}','released','Test that late lab failure is enforced');
    raise exception 'Laboratory evidence was bypassed';
  exception when check_violation then
    if sqlerrm not like 'Laboratory nonconformance%' then raise; end if;
  end;
end $$;`);

verify("Failed chemistry contains related stock, blocks release and creates a customer task with the issued invoice", `
insert into public.foundry_chemistry_tests(id,company_id,foundry_batch_id,sample_stage,spectrometer_reference,composition,result,tested_by)
values('${id(74)}','${id(1)}','${id(31)}','retest','SPEC-RETEST-042','{"Si":0.9,"Mg":0.54}','fail','${id(3)}');
do $$ begin
  if (select qc_status from public.profile_stock_batches where id='${id(41)}') is distinct from 'on_hold' then
    raise exception 'Affected stock remained released';
  end if;
  if not exists(select 1 from public.tasks where (company_id,task_type,related_entity_id)=('${id(1)}'::uuid,'quality_recall','${id(45)}'::uuid)
    and description like '%INV-TRACE-042%') then raise exception 'Customer notice lacks the invoice'; end if;
  perform set_config('eos.test_quality_recall',(select id::text from public.quality_recalls where source_id='${id(31)}'),true);
end $$;
${actor(2)}
do $$ begin
  begin
    perform public.release_stock_batch_qc('${id(41)}','released','Attempted release during synthetic hold');
    raise exception 'Recall was bypassed through the stock release workflow';
  exception when check_violation then
    if sqlerrm not like 'Material is on recall hold:%' then raise; end if;
  end;
  begin
    perform public.close_quality_recall(current_setting('eos.test_quality_recall')::uuid,'Unverified early closure attempt');
    raise exception 'Recall closed before customer notification and retest';
  exception when check_violation then null; end;
end $$;`, true);

verify("Shared job lines reserve planning weight, retain measured output, and cap and price bundles by their exact order line", `
set local session_replication_role=replica;
insert into public.order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_kg,manufacturing_weight_kg,
  length_per_piece_m,quantity_pieces,total_meters,net_rate,gst_percent,hsn_code)
select '${id(22)}',company_id,order_id,profile_id,die_id,'Sliding window track, phase 2',300,300,
  length_per_piece_m,100,300,290,18,hsn_code from public.order_items where id='${id(21)}';
insert into public.production_jobs(id,company_id,order_id,profile_id,machine_id,die_id,job_number,status,source_line_id,
  source_record_id,planned_quantity_kg,finishing_type,created_by)
values('${id(81)}','${id(1)}','${id(20)}','${id(11)}','${id(13)}','${id(14)}','EX-SHARED-081','planned','${id(21)}',
  '${id(20)}',120,'mill_finish','${id(2)}');
set local session_replication_role=origin;
update public.order_items set quantity_pieces=160,total_meters=800 where id='${id(21)}';
${actor(2)}
do $$
declare state jsonb := public.production_job_line_command('read','${id(81)}');
begin
  if jsonb_array_length(state->'choices') <> 2 then raise exception 'Compatible line choices missing %',state; end if;
  perform public.production_job_line_command('plan','${id(81)}',(state->>'expected')::timestamptz,
    jsonb_build_array(jsonb_build_object('id','${id(21)}','kg',70),jsonb_build_object('id','${id(22)}','kg',50)));
end $$;
reset role;
do $$ begin
  if (private.stock_line_quantities('${id(1)}','${id(22)}')->>'production_committed_kg')::numeric is distinct from 50 then
    raise exception 'Shared quantity was absent from stock planning';
  end if;
end $$;
set local session_replication_role=replica;
update public.production_jobs set status='in_progress' where id='${id(81)}';
set local session_replication_role=origin;
${actor(2)}
do $$
declare expected timestamptz := (public.production_job_line_command('read','${id(81)}')->>'expected')::timestamptz;
begin
  perform public.production_job_line_command('measure','${id(81)}',expected,
    jsonb_build_array(jsonb_build_object('id','${id(21)}','kg',60,'pieces',12,'metres',60),
      jsonb_build_object('id','${id(22)}','kg',40,'pieces',8,'metres',40)));
end $$;
reset role;
set local session_replication_role=replica;
update public.production_jobs set status='completed',actual_quantity_kg=100,actual_pieces=20,actual_meters=100 where id='${id(81)}';
insert into public.quality_inspections(id,company_id,production_job_id,profile_id,quantity_checked_kg,status,surface_finish_ok,inspector_name)
values('${id(82)}','${id(1)}','${id(81)}','${id(11)}',100,'approved',true,'Meera Patil');
insert into public.packaging_materials(id,company_id,material_code,material_name,material_type,unit,consumption_rate)
values('${id(83)}','${id(1)}','WRAP-Q','Wrap','other','m',1);
insert into public.packaging_jobs(id,company_id,order_id,production_job_id,packaging_number,profile_weight_kg,status)
values('${id(84)}','${id(1)}','${id(20)}','${id(81)}','PK-081',100,'completed');
insert into public.packaging_job_materials(company_id,job_id,material_id,quantity_required)
values('${id(1)}','${id(84)}','${id(83)}',1);
set local session_replication_role=origin;
do $$ begin
  begin
    insert into public.packing_list_items(company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,
      tare_weight_kg,source_kind,source_record_id,source_line_id,production_order_item_id,net_length_m,operator_verified_at,operator_verified_by)
    values('${id(1)}','${id(46)}','${id(11)}','BN-SH-TOO-HEAVY',8,43,1,'production','${id(20)}','${id(81)}','${id(22)}',40,now(),'${id(2)}');
    raise exception 'Overweight shared line was accepted';
  exception when check_violation then
    if sqlerrm not like 'Bundle exceeds the measured output%' then raise; end if;
  end;
  insert into public.packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,
    tare_weight_kg,source_kind,source_record_id,source_line_id,production_order_item_id,net_length_m,operator_verified_at,operator_verified_by)
  values('${id(85)}','${id(1)}','${id(46)}','${id(11)}','BN-SH-081-B',5,26,1,'production','${id(20)}','${id(81)}','${id(22)}',25,now(),'${id(2)}');
  if not exists(select 1 from public.packing_list_items where id='${id(85)}' and order_item_id='${id(22)}' and net_rate=290) then
    raise exception 'Pack inherited the primary line price or identity';
  end if;
end $$;
${actor(2)}
do $$ begin
  if not exists (select 1 from jsonb_to_recordset(public.get_shared_dispatch_lines('${id(20)}')) v(order_line uuid,weight numeric,pieces integer,metres numeric)
    where v.order_line='${id(22)}' and (v.weight,v.pieces,v.metres)=(15::numeric,3,15::numeric)) then
    raise exception 'Shared dispatch availability did not subtract exact line packing';
  end if;
end $$;`, true);

console.log(`${tagged.length} native quality and trace scenarios passed.`);
