import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { localFsPostgres } from './lib/fs-postgres-client.mjs';

const u=n=>`f5170000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const c=u(1),foreignCompany=u(2),owner=u(10),quality=u(11),admin=u(12),production=u(13),dealer=u(14),viewer=u(15),foreign=u(16),inactive=u(17),heat=u(30),request=u(40);
const actors=[[owner,'owner',c],[quality,'quality',c],[admin,'admin',c],[production,'production',c],[dealer,'dealer_admin',c],[viewer,'viewer',c],
  [u(18),'sales',c],[u(19),'sales_manager',c],[u(20),'accounts',c],[u(21),'production_manager',c],[u(22),'dispatch_manager',c],
  [u(23),'dispatch',c],[u(24),'factory_manager',c],[u(25),'inventory_manager',c],[u(26),'dealer_staff',c],
  [foreign,'owner',foreignCompany],[inactive,'quality',c]];
const asRole=(actor,body)=>`begin; do $$ begin perform set_config('request.jwt.claim.sub','${actor}',true); perform set_config('request.jwt.claim.role','authenticated',true); end $$; set local role authenticated; ${body}; commit;`;
// Models the table mutation inside a privileged command, retaining every trigger.
const guardedMutation=body=>`begin; do $$ begin perform set_config('request.jwt.claim.sub','${production}',true); end $$; ${body}; rollback;`;

export async function verifyFsPostgres(pg=localFsPostgres()) {
  const {sql}=pg;
  const version=Number(sql("select current_setting('server_version_num')"));
  assert.ok(version>=170000&&version<180000,'Native PostgreSQL 17 is required');
  assert.equal(sql(`select count(*) from companies where id='${c}'`),'0','Use a fresh replay; these are isolated synthetic fixtures');
  sql(`begin; set local session_replication_role=replica;
    insert into companies(id,name) values('${c}','FS native synthetic factory'),('${foreignCompany}','FS isolation fixture');
    ${actors.map(([id,role,company])=>`
      insert into auth.users(id,email) values('${id}','${id}@fs.invalid');
      insert into app_users(id,company_id,full_name,email,role,is_active) values('${id}','${company}','Synthetic ${role}','${id}@fs.invalid','${role}',${id===inactive?'false':'true'});`).join('\n')}
    insert into customers(id,company_id,customer_name) values('${u(50)}','${c}','SYNTHETIC native gate customer');
    insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m) values('${u(51)}','${c}','FS-NATIVE','SYNTHETIC native gate profile',1);
    insert into orders(id,company_id,order_number,customer_id,order_date) values('${u(52)}','${c}','FS-NATIVE','${u(50)}',current_date);
    insert into production_jobs(id,company_id,job_number,order_id,profile_id,status,planned_quantity_kg) values('${u(53)}','${c}','FS-NATIVE','${u(52)}','${u(51)}','in_progress',67.037);
    insert into foundry_external_aluminium_sources(id,company_id,source_number,item_type,weight_kg,available_weight_kg,quantity,source_origin,status)
      values('${u(54)}','${c}','FS-NATIVE','aluminum_ingot',83.796,0,1,'SYNTHETIC native gate fixture','used');
    insert into foundry_batches(id,company_id,batch_number,furnace_number,furnace_name,batch_sequence,production_date,status,alloy,temper,
      billet_length_mm,billet_diameter_inch,billet_diameter_mm,billet_count,alloy_density_kg_m3,furnace_efficiency_percent,scrap_percentage,external_aluminium_percentage,
      billet_weight_density_kg,total_billet_weight_density_kg,required_furnace_charge_kg,scrap_aluminium_kg,external_aluminium_kg,ingot_kg,external_source_id)
      values('${heat}','${c}','FS-NATIVE-HEAT','FS-NATIVE','FS-NATIVE',1,current_date,'cast','6063','T5',1000,7,177.8,1,2700,80,0,100,
      67.037,67.037,83.796,0,83.796,83.796,'${u(54)}');
    insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,source_type,order_id,production_job_id)
      values('${u(31)}','${c}','${heat}',concat('FS-NATIVE-',to_char(current_date,'YYYYMMDD'),'-1-1'),1,7,177.8,1000,'6063','T5',67.037,'cast','in_house','${u(52)}','${u(53)}');
    commit;`);
  // Synthetic geometry: pi * (0.1778 / 2)^2 * 1 * 2700 = 67.037 kg rounded;
  // 67.037 / 0.80 = 83.796 kg charged. 83.796 - 67.037 - 1 = 15.759 kg loss.
  sql(asRole(production,`select public.record_foundry_cast_result('${heat}',1,67.037,1)`));
  assert.equal(sql(`select melt_loss_kg from foundry_cast_results where foundry_batch_id='${heat}'`),'15.759');
  let attempts=0;
  for(const [actor] of actors){
    for(const table of ['audit_logs','audit_logs_enterprise','compliance_audit_records','receipt_allocation_audits']){
      for(const statement of [`insert into public.${table} default values`,`update public.${table} set company_id='${c}' where false`,`delete from public.${table} where false`]){
        assert.throws(()=>sql(asRole(actor,statement)),/permission denied/i);attempts++;
      }
    }
  }
  assert.throws(()=>sql('set role anon; insert into audit_logs default values'),/permission denied/i);
  const spec=sql(asRole(quality,`select public.create_alloy_specification('6063','SYNTHETIC NATIVE TEST STANDARD; never for manufacturing','{"Si":{"min":0,"max":1}}')`));
  assert.match(spec,/^[0-9a-f-]{36}$/);
  assert.throws(()=>sql(asRole(quality,`select public.approve_alloy_specification('${spec}')`)),/different quality approver/i);
  sql(asRole(owner,`select public.approve_alloy_specification('${spec}')`));
  assert.equal(sql(asRole(foreign,'select count(*) from alloy_specifications')),'0');
  assert.throws(()=>sql(asRole(foreign,`select public.approve_alloy_specification('${spec}')`)),/not found for this company/i);
  assert.throws(()=>sql(asRole(production,`select public.create_alloy_specification('6063','SYNTHETIC NATIVE TEST STANDARD','{"Si":{"min":0,"max":1}}')`)),/Only quality/i);

  const lockExpression=`hashtextextended('${c}:chemistry:${request}',0)`;
  const barrier=pg.session();
  barrier.child.stdin.write(`begin; select pg_advisory_xact_lock(${lockExpression});\n\\echo FS_LOCK_READY\n`);
  let calls=[];
  let backends=[];
  const call=`select public.record_approved_foundry_chemistry('${heat}','${spec}','${request}','cast','{"Si":0.5}','SYNTHETIC NATIVE SAMPLE',null)`;
  try{
    for(let n=0;n<200&&!barrier.output().includes('FS_LOCK_READY');n++)await new Promise(resolve=>setTimeout(resolve,50));
    assert.ok(barrier.output().includes('FS_LOCK_READY'),'the local lock barrier must be observed');
    calls=[pg.session(),pg.session()];
    for(const session of calls)session.child.stdin.end(asRole(quality,call));
    for(let n=0;n<200;n++){
      backends=JSON.parse(sql(`select coalesce(json_agg(pid),'[]') from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and state='active' and wait_event_type='Lock' and query like '%record_approved_foundry_chemistry%'`));
      if(new Set(backends).size===2)break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(new Set(backends).size,2,'both requests must overlap in separate blocked PostgreSQL backends');
  }finally{
    barrier.child.stdin.end('rollback;\n\\q\n');
    await barrier.completed;
  }
  const results=await Promise.all(calls.map(session=>session.completed));
  assert.equal(results[0],results[1]);
  assert.equal(sql(`select count(*) from foundry_chemistry_tests where company_id='${c}' and recording_request_id='${request}'`),'1');
  assert.equal(sql(`select count(*) from audit_logs where company_id='${c}' and action='foundry_chemistry_recorded'`),'1');
  assert.throws(()=>sql(asRole(quality,call.replace('0.5','0.6'))),/different readings/i);
  sql(asRole(owner,`select public.approve_foundry_chemistry_test('${results[0]}')`));
  const materialGates=verifyFsMaterialGates(pg,spec);
  console.log(JSON.stringify({postgres_version:version,staff_roles_tested:15,staff_identities_tested:actors.length,direct_audit_refusals:attempts,anonymous_refused:true,foreign_specification_hidden:true,
    overlapping_backend_pids:backends,duplicate_submission_rows:1,duplicate_submission_audits:1,...materialGates}));
}

export function verifyFsMaterialGates(pg,spec) {
  const {sql}=pg;
  assert.equal(sql(`select name from companies where id='${c}'`),'FS native synthetic factory','Only the isolated native fixture is accepted');
  assert.equal(sql(`select private.fs_batch_chemistry_releasable('${heat}','${c}')`),'t');
  assert.throws(()=>sql(guardedMutation(`update foundry_billets set status='issued' where id='${u(31)}'`)),/Billet is held/i);
  assert.equal(sql(guardedMutation(`update foundry_batches set status='ready' where id='${heat}' returning status`)),'ready');
  assert.equal(sql(guardedMutation(`update foundry_batches set status='ready' where id='${heat}'; update foundry_billets set status='issued' where id='${u(31)}' returning status`)),'issued');
  const failed=sql(asRole(quality,`select public.record_approved_foundry_chemistry('${heat}','${spec}','${u(41)}','retest','{"Si":2}','SYNTHETIC FAILED SAMPLE',null)`));
  assert.equal(sql(`select result from foundry_chemistry_tests where id='${failed}'`),'fail');
  assert.throws(()=>sql(asRole(owner,`select public.approve_foundry_chemistry_test('${failed}')`)),/Failed chemistry/i);
  assert.equal(sql(`select private.fs_batch_chemistry_releasable('${heat}','${c}')`),'f');
  // 20261201200700 superseded the 'latest chemistry' wording; the guard must still refuse release on the failed latest sample.
  assert.throws(()=>sql(guardedMutation(`update foundry_batches set status='ready' where id='${heat}'`)),/latest (chemistry|cast assay)/i);
  assert.throws(()=>sql(guardedMutation(`update foundry_billets set status='issued' where id='${u(31)}'`)),/Billet is held/i);
  assert.equal(sql(`select status from foundry_batches where id='${heat}'`),'cast');
  assert.equal(sql(`select status from foundry_billets where id='${u(31)}'`),'cast');
  return {failed_chemistry_blocks_release:true,unreleased_heat_blocks_billet_use:true,heat_release_trigger_verified:true,billet_use_trigger_verified:true};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await verifyFsPostgres();
