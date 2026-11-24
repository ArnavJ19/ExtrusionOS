import assert from 'node:assert/strict';
import { fsPermissionMatrix as matrix } from './lib/fs-permission-matrix.mjs';

const u=n=>`f5200000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const c='f5170000-0000-4000-8000-000000000001',foreign='f5170000-0000-4000-8000-000000000002';
const profile='f5170000-0000-4000-8000-000000000051',job='f5170000-0000-4000-8000-000000000053',order='f5170000-0000-4000-8000-000000000052';
const quote=value=>`'${String(value).replaceAll("'","''")}'`;
const asRole=(actor,body)=>`begin; select set_config('request.jwt.claim.sub','${actor}',true),set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; ${body}; commit;`;
const silentAsRole=(actor,body)=>`begin; do $$ begin perform set_config('request.jwt.claim.sub','${actor}',true);perform set_config('request.jwt.claim.role','authenticated',true);end $$; set local role authenticated; ${body}; commit;`;

export async function verifyFsBatch2Postgres(pg){
  const {sql}=pg;
  assert.equal(sql(`select name from companies where id='${c}'`),'FS native synthetic factory','Use only the task-owned native fixture');
  const actors=matrix.roles.map((role,index)=>({id:u(index+10),role,company:c,active:true}));
  actors.push({id:u(30),role:'sales',company:c,active:false},{id:u(31),role:'owner',company:foreign,active:true});
  sql(`begin;set local session_replication_role=replica;
    ${actors.map(a=>`insert into auth.users(id,email) values('${a.id}','${a.id}@fs2.invalid');
      insert into app_users(id,company_id,full_name,email,role,is_active) values('${a.id}','${a.company}','Synthetic ${a.role}','${a.id}@fs2.invalid','${a.role}',${a.active});`).join('\n')}
    insert into order_items(id,company_id,order_id,profile_id,quantity_kg,manufacturing_weight_kg) values('${u(50)}','${c}','${order}','${profile}',100,100);
    insert into production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg) values('${c}','${job}','${u(50)}',67.037);
    commit;`);
  sql(`insert into inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock) values('${u(51)}','${c}','FS2-NATIVE','SYNTHETIC native ledger','packing_material','meter',10)`);
  sql(`insert into feature_flags(company_id,module_name,is_enabled)
    values('${c}','ai_assistant',true),('${foreign}','ai_assistant',true),('${c}','report_builder',true),('${foreign}','report_builder',true)
    on conflict (company_id,module_name) do update set is_enabled=true`);
  const hash=sql(silentAsRole(actors[0].id,"select public.get_staff_access_review()->>'hash'"));
  sql(silentAsRole(actors[0].id,`select public.sign_staff_access_review('${u(52)}','${hash}','SYNTHETIC native access review, not a factory sign-off')`));
  const columns=new Map();
  for(const table of Object.keys(matrix.direct_mutations))columns.set(table,sql(`select attname from pg_attribute where attrelid='public.${table}'::regclass and attnum>0 and not attisdropped order by attnum limit 1`));
  let denied=0,rpcChecks=0,rowChecks=0,writeChecks=0;
  for(const actor of actors){
    const checks=[];
    for(const [table,operations] of Object.entries(matrix.direct_mutations))for(const operation of operations){
      const column=columns.get(table);assert.match(column,/^[a-z_][a-z0-9_]*$/);
      const statement=operation==='insert'?`insert into public.${table} default values`:operation==='update'?`update public.${table} set ${column}=${column} where false`:`delete from public.${table} where false`;
      checks.push(`begin execute ${quote(statement)};raise exception 'Unexpected allowed mutation: ${actor.role} ${table} ${operation}';exception when insufficient_privilege then null;end;`);denied++;
    }
    for(const rpc of matrix.rpc_reads){
      checks.push(actor.active&&rpc.allowed.includes(actor.role)?`execute ${quote(rpc.sql)};`:
        `begin execute ${quote(rpc.sql)};raise exception 'Unexpected allowed RPC: ${actor.role}';exception when insufficient_privilege then null;end;`);rpcChecks++;
    }
    for (const rpc of matrix.rpc_write_boundaries) {
      if (actor.active && rpc.allowed.includes(actor.role)) {
        checks.push(`begin execute ${quote(rpc.sql)}; raise exception 'Invalid input was allowed'; exception when others then
          if position(${quote(rpc.invalid_input)} in lower(sqlerrm))=0 then raise; end if; end;`);
      } else {
        checks.push(`begin execute ${quote(rpc.sql)}; raise exception 'Unexpected allowed RPC: ${actor.role}'; exception when insufficient_privilege then null; end;`);
      }
      writeChecks++;
    }
    for(const [table,allowed] of Object.entries(matrix.reads)){
      const expected=actor.active&&actor.company===c&&allowed.includes(actor.role);
      checks.push(`if exists(select 1 from public.${table} where company_id='${c}') is distinct from ${expected} then raise exception 'Incorrect row visibility: ${actor.role} ${table}';end if;`);rowChecks++;
    }
    // Each DO executes as authenticated, never SECURITY DEFINER. Exceptions are
    // caught only for SQLSTATE 42501; a malformed statement cannot count as denied.
    sql(asRole(actor.id,`do $matrix$ begin ${checks.join('\n')} end $matrix$`));
  }
  assert.throws(()=>sql('begin;set local role anon;select public.get_staff_access_review();commit;'),/permission denied/i);

  const request=u(60),owner=actors[0].id;
  const payload=JSON.stringify({die_number:'FS2-NATIVE-CONCURRENT',profile_id:profile,ownership_type:'company_owned',die_status:'active',number_of_cavities:1});
  const lock=`hashtextextended('${c}:fs-die-create:${request}',0)`;
  const barrier=pg.session();barrier.child.stdin.write(`begin;select pg_advisory_xact_lock(${lock});\n\\echo FS2_BARRIER_READY\n`);
  let calls=[],backends=[];
  try{
    const start=Date.now();while(!barrier.output().includes('FS2_BARRIER_READY')){if(Date.now()-start>10000)throw Error('Native barrier did not start');await new Promise(r=>setTimeout(r,25));}
    const call=`select public.create_die_atomic('${request}',${quote(payload)}::jsonb)`;
    calls=[pg.session(),pg.session()];for(const session of calls)session.child.stdin.end(silentAsRole(owner,call));
    while(Date.now()-start<15000){
      backends=sql(`select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and wait_event='advisory' and query like '%${request}%' order by pid`).split(/\s+/).filter(Boolean).map(Number);
      if(new Set(backends).size===2)break;await new Promise(r=>setTimeout(r,25));
    }
    assert.equal(new Set(backends).size,2,'Two distinct native backends must overlap on the create request');
  }finally{barrier.child.stdin.end('rollback;\n\\q\n');await barrier.completed;}
  const result=await Promise.all(calls.map(session=>session.completed));assert.equal(result[0],result[1]);
  assert.equal(sql(`select count(*) from dies where company_id='${c}' and die_number='FS2-NATIVE-CONCURRENT'`),'1');
  assert.equal(sql(`select count(*) from audit_logs where company_id='${c}' and action='die_created' and metadata_json->>'request_id'='${request}'`),'1');
  const lotQuality=await verifyLinkedLotConcurrency(pg,actors);
  console.log(JSON.stringify({fs_batch:2,postgres_version:Number(sql("select current_setting('server_version_num')")),roles:matrix.roles.length,identities:actors.length,direct_mutation_refusals:denied,rpc_role_checks:rpcChecks,rpc_input_and_role_checks:writeChecks,row_visibility_checks:rowChecks,overlapping_backend_pids:backends,concurrent_die_rows:1,concurrent_die_audits:1,...lotQuality,scope:matrix.scope}));
}

async function verifyLinkedLotConcurrency(pg,actors){
  const {sql}=pg,owner=actors.find(a=>a.role==='owner').id,quality=actors.find(a=>a.role==='quality').id,production=actors.find(a=>a.role==='production_manager').id;
  const vendor=u(70),lot=u(71),billet=u(72),legacy=u(73),lab=u(74);
  sql(`begin;set local session_replication_role=replica;
    insert into vendors(id,company_id,vendor_name,vendor_type) values('${vendor}','${c}','SYNTHETIC source and laboratory','die_maker');
    insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status)
      values('${lot}','${c}','FS2-NATIVE-PHYSICAL','${vendor}',current_date,'6063','T5',1,7,177.8,1000,67.037,'received');
    insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
      values('${billet}','${c}','${lot}','outsourced','FS2-NATIVE-BILLET',1,7,177.8,1000,'6063','T5',67.037,'cast');
    insert into billet_batches(id,company_id,batch_number,supplier_id,alloy,temper,diameter_mm,length_mm,total_weight_kg,available_weight_kg,received_date,coa_document_url)
      values('${legacy}','${c}','FS2-NATIVE-LEGACY','${vendor}','6063','T5',177.8,1000,67.037,67.037,current_date,'https://example.invalid/synthetic-certificate');
    insert into lab_requests(id,company_id,request_number,sample_ref,material_kind,billet_batch_id,lab_vendor_id,tests,promised_date,status,decision,created_by)
      values('${lab}','${c}','FS2-NATIVE-LAB','SYNTHETIC SAMPLE','billet_batch','${legacy}','${vendor}','[]',current_date,'reviewed','release','${quality}');
    commit;`);
  sql(silentAsRole(owner,`select public.reconcile_billet_lot_identity('${legacy}',null,'${lot}','SYNTHETIC counted source evidence for a concurrency test')`));
  const change=pg.session();
  change.child.stdin.write(`begin;do $$ begin perform set_config('request.jwt.claim.sub','${quality}',true);end $$;
    update lab_requests set decision='nonconformance' where id='${lab}';select pg_backend_pid();\n\\echo FS2_LAB_HELD\n`);
  let issue,issueResult,waiter=[];
  try{
    const start=Date.now();while(!change.output().includes('FS2_LAB_HELD')){if(Date.now()-start>10000)throw Error('Laboratory mutation barrier did not start');await new Promise(r=>setTimeout(r,25));}
    issue=pg.session();issueResult=issue.completed.then(value=>({allowed:true,value}),error=>({allowed:false,error:error.message}));
    // Model the mutation inside the existing privileged allocation command,
    // retaining every production trigger and the authenticated actor.
    issue.child.stdin.end(`begin;do $$ begin perform set_config('request.jwt.claim.sub','${production}',true);end $$;
      update foundry_billets set status='allocated',order_id='${order}' where id='${billet}';commit;`);
    while(Date.now()-start<15000){
      waiter=sql(`select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and wait_event='advisory' and query like '%${billet}%'`).split(/\s+/).filter(Boolean).map(Number);
      if(waiter.length===1)break;await new Promise(r=>setTimeout(r,25));
    }
    assert.equal(waiter.length,1,'Physical allocation must wait while its laboratory decision is uncommitted');
    change.child.stdin.end('commit;\n\\q\n');await change.completed;
    const result=await issueResult;assert.equal(result.allowed,false);assert.match(result.error,/linked laboratory/i);
    assert.equal(sql(`select status from foundry_billets where id='${billet}'`),'cast');
    return {laboratory_failure_serializes_with_allocation:true,blocked_allocation_backend:waiter[0]};
  }finally{
    if(!change.child.stdin.writableEnded){change.child.stdin.end('rollback;\n\\q\n');await change.completed;}
    if(issueResult)await issueResult;
  }
}
