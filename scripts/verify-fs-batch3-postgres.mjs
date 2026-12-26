import assert from 'node:assert/strict';
import { fsPermissionMatrix } from './lib/fs-permission-matrix.mjs';
import { verifyFsStorageMatrix } from './lib/fs-storage-matrix.mjs';

const id=n=>`d3300000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const company=id(1),foreignCompany=id(2),owner=id(10),production=id(14),profile=id(100),die=id(101);
const quote=value=>value==null?'null':typeof value==='number'?String(value):`'${(typeof value==='object'?JSON.stringify(value):String(value)).replaceAll("'","''")}'`;
const bind=(statement,parameters)=>statement.replace(/\$(\d+)/g,(_,index)=>quote(parameters[Number(index)-1]));
const asRole=(actor,statement,role='authenticated')=>`begin;do $$ begin
  perform set_config('request.jwt.claim.sub',${quote(actor??'')},true);
  perform set_config('request.jwt.claim.role',${quote(role)},true);end $$;set local role ${role};${statement};commit;`;

export async function verifyFsBatch3Postgres(pg){
  const {sql}=pg;
  assert.equal(sql(`select count(*) from companies where id='${company}'`),'0','Use a fresh local replay');
  const identities=fsPermissionMatrix.roles.map((role,index)=>({id:id(10+index),role,company}));
  identities.push({id:id(40),role:'sales',company,active:false},{id:id(41),role:'owner',company:foreignCompany});
  sql(`begin;set local session_replication_role=replica;
    insert into companies(id,name) values('${company}','SYNTHETIC FS3 native factory'),('${foreignCompany}','SYNTHETIC FS3 isolation');
    ${identities.map(actor=>`insert into auth.users(id,email) values('${actor.id}','${actor.id}@fs3.invalid');
      insert into app_users(id,company_id,full_name,email,role,is_active,dealer_id) values('${actor.id}','${actor.company}','Synthetic ${actor.role}','${actor.id}@fs3.invalid','${actor.role}',${actor.active!==false},${actor.role.startsWith('dealer_')?'gen_random_uuid()':'null'});`).join('\n')}
    insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m) values('${profile}','${company}','FS3-NATIVE','Synthetic native profile',1);
    insert into dies(id,company_id,die_number,profile_id,die_status) values('${die}','${company}','FS3-NATIVE-DIE','${profile}','active');commit;`);
  async function asUser(statement,parameters=[],actor=owner,role='authenticated'){
    let bound=bind(statement,parameters);
    if(/^(insert|update|delete)\b/i.test(bound)&&!/\breturning\b/i.test(bound))bound+=' returning 1 as marker';
    const result=sql(asRole(actor,`with fs3_result as (${bound}) select coalesce(jsonb_agg(fs3_result),'[]'::jsonb) from fs3_result`,role));
    return JSON.parse(result);
  }
  const seed=async(statement,parameters=[])=>sql(`begin;set local session_replication_role=replica;${bind(statement,parameters)};commit;`);
  sql('grant usage on schema storage to anon,authenticated;grant select,insert,update,delete on storage.objects to anon,authenticated;');
  let serial=500;
  const storage=await verifyFsStorageMatrix({company,foreignCompany,identities,
    sql:statement=>sql(`begin;\n${statement}\ncommit;`),nextId:()=>id(serial++)});
  const payload={nitriding_cycle_number:1,nitriding_date:'2026-11-17',status:'scheduled',case_depth_mm:0,company_id:foreignCompany,created_by:id(41)};
  const request=id(200);
  const lock=`hashtextextended('${company}:fs-nitriding:${request}',0)`;
  const duplicate=await overlap(pg,lock,request,asRole(production,`select public.record_die_nitriding_atomic('${request}','${die}',${quote(payload)}::jsonb)`));
  assert.equal(duplicate.results[0],duplicate.results[1]);
  assert.equal(sql(`select count(*) from die_nitriding_history where company_id='${company}'`),'1');
  assert.equal(sql(`select created_by from die_nitriding_history where company_id='${company}'`),production);
  assert.equal(sql(`select count(*) from audit_logs where company_id='${company}' and action='die_nitriding_recorded'`),'1');
  for(const actor of identities)await assert.rejects(()=>asUser('insert into die_nitriding_history default values',[],actor.id),/permission denied/i);
  await assert.rejects(()=>asUser('select public.record_die_nitriding_atomic($1,$2,$3)',[id(201),die,{...payload,case_depth_mm:-1}],owner),/Invalid nitriding/i);

  await asUser('select public.ensure_staff_default_roles()',[],owner);
  const role=sql(`select id from roles where company_id='${company}' and role_key='sales'`),invitation=id(300),user=id(301);
  await seed("insert into auth.users(id,email) values($1,'fs3-invited@example.invalid')",[user]);
  await seed("insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at) values($1,$2,$3,'SYNTHETIC invite','fs3-invited@example.invalid',$4,$5,now()+interval '1 day')",[invitation,company,role,'a'.repeat(64),owner]);
  const resend=pg.session();
  resend.child.stdin.write(`begin;do $$ begin perform set_config('request.jwt.claim.sub','${owner}',true);end $$;
    select public.manage_staff_invitation('${invitation}','resend','SYNTHETIC owner checked the current invitation','${'b'.repeat(64)}',now()+interval '1 day');\n\\echo FS3_ROTATED\n`);
  let acceptance,accepted,waiter=[];
  try{
    await until(()=>resend.output().includes('FS3_ROTATED'),'Invitation rotation barrier');
    acceptance=pg.session();accepted=acceptance.completed.then(value=>({allowed:true,value}),error=>({allowed:false,error:error.message}));
    acceptance.child.stdin.end(asRole('',`select public.accept_invitation_credential_atomic('${invitation}','${user}','${'a'.repeat(64)}')`,'service_role'));
    await until(()=>{waiter=sql(`select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and wait_event='advisory' and query like '%${invitation}%'`).split(/\s+/).filter(Boolean).map(Number);return waiter.length===1;},'Acceptance must wait for the concurrent invitation rotation');
    resend.child.stdin.end('commit;\n\\q\n');await resend.completed;
    const result=await accepted;assert.equal(result.allowed,true);assert.match(result.value,/credential_changed/);
    assert.equal(sql(`select count(*) from app_users where id='${user}'`),'0');
  }finally{
    if(!resend.child.stdin.writableEnded){resend.child.stdin.end('rollback;\n\\q\n');await resend.completed;}
    if(accepted)await accepted;
  }
  assert.equal((await asUser('select public.accept_invitation_credential_atomic($1,$2,$3) result',[invitation,user,'b'.repeat(64)],'','service_role'))[0].result.status,'accepted');
  assert.equal(sql(`select count(*) from audit_logs where company_id='${company}' and action='invitation_access_activated'`),'1');
  await assert.rejects(()=>asUser('select public.accept_invitation_atomic($1,$2)',[invitation,user],'','service_role'),/permission denied/i);
  assert.equal(sql("select has_function_privilege('authenticated','private.reconcile_billet_lot_identity(uuid,uuid,uuid,text)','execute')"),'f');

  const taskInput={title:'SYNTHETIC native linked task',related_entity_type:'dies',related_entity_id:die};
  const [{result:{id:linkedTask}}]=await asUser('select public.create_manual_task($1,$2) result',[id(400),taskInput],owner);
  assert.equal(sql(`select related_entity_type from tasks where id='${linkedTask}'`),'die');
  await assert.rejects(()=>asUser('select public.create_manual_task($1,$2)',[id(401),{...taskInput,related_entity_id:id(9999)}],owner),/does not exist in this company/i);
  assert.throws(()=>sql(`begin; update tasks set related_entity_id='${id(9999)}' where id='${linkedTask}'; commit;`),/does not exist in this company/i);
  const mapping=await verifyFsLotMappingConcurrency(pg);
  console.log(JSON.stringify({fs_batch:3,postgres_version:Number(sql("select current_setting('server_version_num')")),storage,
    nitriding_overlapping_backend_pids:duplicate.backends,nitriding_rows:1,nitriding_audits:1,
    invitation_acceptance_waited_for_rotation:true,blocked_acceptance_backend:waiter[0],stale_credential_refused:true,
    activation_audits:1,registered_missing_source_refused_at_commit:true,...mapping}));
}

export async function verifyFsLotMappingConcurrency(pg){
  const {sql}=pg,vendor=id(700),lot=id(701),billet=id(702),legacy=id(703),lab=id(704),quality=id(21);
  sql(`begin;set local session_replication_role=replica;
    insert into vendors(id,company_id,vendor_name,vendor_type) values('${vendor}','${company}','SYNTHETIC concurrency supplier','die_maker');
    insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status)
      values('${lot}','${company}','FS3-MAPPING-CONCURRENT', '${vendor}',current_date,'6063','T5',1,7,178,1000,65.670,'received');
    insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
      values('${billet}','${company}','${lot}','outsourced','FS3-MAPPING-BILLET',1,7,178,1000,'6063','T5',65.670,'cast');
    insert into private.billet_batches(id,company_id,batch_number,supplier_id,alloy,temper,diameter_mm,length_mm,total_weight_kg,available_weight_kg,received_date,coa_document_url)
      values('${legacy}','${company}','FS3-MAPPING-LEGACY','${vendor}','6063','T5',178,1000,65.670,65.670,current_date,'https://example.invalid/synthetic-certificate');
    insert into lab_requests(id,company_id,request_number,sample_ref,material_kind,billet_batch_id,lab_vendor_id,tests,promised_date,status,created_by)
      values('${lab}','${company}','FS3-MAPPING-LAB','FS3-MAPPING-SAMPLE','billet_batch','${legacy}','${vendor}','[]',current_date+1,'requested','${quality}');commit;`);
  const barrier=pg.session();
  barrier.child.stdin.write(`begin;select pg_advisory_xact_lock(hashtextextended('${company}:fs-lot-quality:${legacy}',0));\n\\echo FS3_LOT_BARRIER\n`);
  let mapping,edit,mapped,edited,waiting=[];
  try{
    await until(()=>barrier.output().includes('FS3_LOT_BARRIER'),'Lot mapping barrier');
    mapping=pg.session();mapped=mapping.completed.then(value=>({success:true,value}),error=>({success:false,error:error.message}));
    mapping.child.stdin.end(asRole(owner,`select public.reconcile_billet_lot_identity('${legacy}',null,'${lot}','SYNTHETIC counted lot evidence for concurrent mapping')`));
    await until(()=>sql(`select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%${legacy}%' and pid<>pg_backend_pid()`)>=1,'Mapping waits at its laboratory quality gate');
    edit=pg.session();edited=edit.completed.then(value=>({success:true,value}),error=>({success:false,error:error.message}));
    edit.child.stdin.end(`begin;do $$ begin perform set_config('request.jwt.claim.sub','${quality}',true);end $$;
      update lab_requests set material_note='SYNTHETIC concurrent laboratory note' where id='${lab}';commit;`);
    await until(()=>{
      waiting=sql(`select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and pid<>pg_backend_pid()
        and (query like '%${legacy}%' or query like '%${lab}%') order by pid`).split(/\s+/).filter(Boolean).map(Number);
      return new Set(waiting).size>=2;
    },'Both mapping and laboratory mutation must overlap');
    barrier.child.stdin.end('rollback;\n\\q\n');await barrier.completed;
    const outcomes=await Promise.all([mapped,edited]);
    for(const outcome of outcomes)assert.equal(outcome.success,true,outcome.error);
    assert.equal(sql(`select canonical_outsourced_batch_id from lab_requests where id='${lab}'`),lot);
    assert.equal(sql(`select material_note from lab_requests where id='${lab}'`),'SYNTHETIC concurrent laboratory note');
    assert.equal(sql(`select count(*) from billet_lot_identity_links where company_id='${company}' and legacy_billet_batch_id='${legacy}'`),'1');
    return {mapping_and_laboratory_edit_overlap_backend_pids:waiting,mapping_and_laboratory_edit_commit_without_deadlock:true};
  }finally{
    if(!barrier.child.stdin.writableEnded){barrier.child.stdin.end('rollback;\n\\q\n');await barrier.completed;}
    if(mapped)await mapped;if(edited)await edited;
  }
}

async function until(predicate,label){
  const start=Date.now();
  while(!predicate()){if(Date.now()-start>15000)throw Error(label+' timed out');await new Promise(resolve=>setTimeout(resolve,25));}
}
export async function overlap(pg,lock,request,statement,other=statement){
  const barrier=pg.session();barrier.child.stdin.write(`begin;select pg_advisory_xact_lock(${lock});\n\\echo FS3_BARRIER_READY\n`);
  let calls=[],backends=[];
  try{
    await until(()=>barrier.output().includes('FS3_BARRIER_READY'),'Advisory lock barrier');
    calls=[pg.session(),pg.session()];
    calls[0].child.stdin.end(statement);
    calls[1].child.stdin.end(other);
    await until(()=>{backends=pg.sql(`select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and wait_event='advisory' and query like '%${request}%' order by pid`).split(/\s+/).filter(Boolean).map(Number);return new Set(backends).size===2;},'Two independent submissions must overlap');
  }finally{barrier.child.stdin.end('rollback;\n\\q\n');await barrier.completed;}
  return {backends,results:await Promise.all(calls.map(call=>call.completed))};
}
