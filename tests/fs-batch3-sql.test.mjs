import test from 'node:test';
import assert from 'node:assert/strict';
import { createCashFixture, cIds as i, nid } from '../scripts/lib/autopilot-batch3-fixture.mjs';
import { entityTypes } from '../lib/entities/registry.ts';

test('FS batch 3 executable credential, physical stock, source and permission contracts',{timeout:300000},async t=>{
  const f=await createCashFixture();
  const scenario=(name,run)=>t.test(name,async()=>{await f.start();try{await run();}finally{await f.rollback();}});
  async function checkedReference(statement,parameters){
    await f.db.exec('savepoint fs3_reference_check');
    try{await f.raw(statement,parameters);await f.immediate();await f.db.exec('release savepoint fs3_reference_check');}
    catch(error){await f.db.exec('rollback to savepoint fs3_reference_check; release savepoint fs3_reference_check');throw error;}
  }
  async function physicalLot(offset=0){
    const lot=nid(99600+offset),billet=nid(99601+offset);
    await f.seed(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status)
      values($1,$2,$3,$4,current_date,'6063','T5',1,7,178,1000,65.670,'received')`,[lot,i.company,`FS3-PHYSICAL-${offset}`,i.vendor]);
    await f.seed(`insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
      values($1,$2,$3,'outsourced',$4,1,7,178,1000,'6063','T5',65.670,'cast')`,[billet,i.company,lot,`FS3-BILLET-${offset}`]);
    return {lot,billet};
  }
  try{
    await scenario('FS-06 acceptance binds the current credential, exact identity and immutable activation audit',async()=>{
      await f.asUser('select public.ensure_staff_default_roles()',[],i.owner);
      const role=await f.one("select id from roles where company_id=$1 and role_key='sales'",[i.company]);
      const invitation=nid(99500),user=nid(99501);
      await f.seed("insert into auth.users(id,email) values($1,'fs3-invite@example.invalid')",[user]);
      await f.seed("insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at) values($1,$2,$3,'FS3 Synthetic invite','fs3-invite@example.invalid',$4,$5,now()+interval '1 day')",[invitation,i.company,role.id,'a'.repeat(64),i.owner]);
      await f.asUser("select public.manage_staff_invitation($1,'resend','Owner checked the current invitation',$2,now()+interval '1 day')",[invitation,'b'.repeat(64)],i.owner);
      const stale=(await f.asService('select public.accept_invitation_credential_atomic($1,$2,$3) result',[invitation,user,'a'.repeat(64)]))[0].result;
      assert.equal(stale.status,'credential_changed');assert.equal((await f.one('select count(*) n from app_users where id=$1',[user])).n,0);
      const wrong=(await f.asService('select public.accept_invitation_credential_atomic($1,$2,$3) result',[invitation,i.sales,'b'.repeat(64)]))[0].result;
      assert.equal(wrong.status,'invalid_identity');
      const valid=(await f.asService('select public.accept_invitation_credential_atomic($1,$2,$3) result',[invitation,user,'b'.repeat(64)]))[0].result;
      assert.equal(valid.status,'accepted');
      await f.asService('select public.accept_invitation_credential_atomic($1,$2,$3)',[invitation,user,'b'.repeat(64)]);
      assert.equal(Number((await f.one("select count(*) n from audit_logs where entity_id=$1 and action='invitation_access_activated'",[invitation])).n),1);
      await assert.rejects(f.asService('select public.accept_invitation_atomic($1,$2)',[invitation,user]),/permission denied/i);
      await assert.rejects(f.asUser('select public.accept_invitation_credential_atomic($1,$2,$3)',[invitation,user,'b'.repeat(64)],i.owner),/permission denied/i);
    });
    await scenario('FS-89 nitriding derives identity, preserves zero, rejects bad sources and retries without duplication',async()=>{
      const input={nitriding_cycle_number:1,nitriding_date:'2026-11-17',status:'scheduled',case_depth_mm:0,company_id:i.foreignCompany,created_by:i.foreign};
      const args=[nid(99510),i.die,input];
      const id=(await f.asUser('select public.record_die_nitriding_atomic($1,$2,$3) id',args,i.productionManager))[0].id;
      assert.equal((await f.asUser('select public.record_die_nitriding_atomic($1,$2,$3) id',args,i.productionManager))[0].id,id);
      const saved=await f.one('select company_id,created_by,case_depth_mm from die_nitriding_history where id=$1',[id]);
      assert.equal(saved.company_id,i.company);assert.equal(saved.created_by,i.productionManager);assert.equal(Number(saved.case_depth_mm),0);
      await assert.rejects(f.asUser('select public.record_die_nitriding_atomic($1,$2,$3)',[args[0],i.die,{...input,case_depth_mm:1}],i.productionManager),/different nitriding/i);
      await assert.rejects(f.asUser('select public.record_die_nitriding_atomic($1,$2,$3)',[nid(99511),i.die,{...input,nitriding_temperature_c:-1}],i.owner),/Invalid nitriding/i);
      await assert.rejects(f.asUser('select public.record_die_nitriding_atomic($1,$2,$3)',[nid(99512),nid(99999),input],i.owner),/not found/i);
      for(const actor of [i.sales,i.production,i.quality,i.dealer,i.inactive]) await assert.rejects(f.asUser('select public.record_die_nitriding_atomic($1,$2,$3)',[nid(99513),i.die,input],actor),/Only production/i);
      for(const actor of [i.owner,i.admin,i.productionManager,i.foreign]) await assert.rejects(f.asUser('insert into die_nitriding_history default values',[],actor),/permission denied/i);
    });
    await scenario('FS-08 allocations retain metal; measured corrections and issues post exactly once to the shared ledger',async()=>{
      const {billet}=await physicalLot();
      await f.asOwnerFor('update foundry_billets set measured_weight_kg=66 where id=$1',[billet],i.productionManager);
      const account=await f.one('select id,observed_opening_quantity from stock_ledger_accounts where foundry_billet_id=$1',[billet]);
      assert.equal(Number(account.observed_opening_quantity),65.670);
      assert.equal(Number((await f.one('select sum(quantity) q from stock_movements where account_id=$1',[account.id])).q),0.330);
      await f.asOwnerFor("update foundry_billets set status='allocated',order_id=$2 where id=$1",[billet,i.order],i.productionManager);
      assert.equal(Number((await f.one('select count(*) n from billet_stock_events where foundry_billet_id=$1',[billet])).n),1);
      // Model the source transaction under an actual actor with every trigger enabled.
      await f.asOwnerFor("update foundry_billets set status='issued' where id=$1",[billet],i.productionManager);
      const movements=(await f.db.query('select quantity,movement_type,actor_id,owner_type from stock_movements where account_id=$1 order by recorded_at,id',[account.id])).rows;
      assert.deepEqual(movements.map(row=>Number(row.quantity)),[0.330,-66]);assert.equal(movements[1].movement_type,'issue');assert.equal(movements[1].actor_id,i.productionManager);
      assert.equal(movements[1].owner_type,'unverified');
      await f.asOwnerFor("update foundry_billets set status='issued' where id=$1",[billet],i.productionManager);
      assert.equal(Number((await f.one('select count(*) n from billet_stock_events where foundry_billet_id=$1',[billet])).n),2);
      const review=(await f.asUser("select public.get_physical_billet_stock_reconciliation(1,'FS3-BILLET') result",[],i.inventory))[0].result;
      assert.equal(Number(review.rows[0].ledger_balance),0);assert.equal(Number(review.rows[0].current_quantity),0);assert.equal(review.rows[0].weight_basis,'measured_weight');
      await assert.rejects(f.raw('delete from billet_stock_events where foundry_billet_id=$1',[billet]),/append-only/i);
      assert.equal((await f.asUser('select id from billet_stock_events',[],i.dealer)).length,0);
      assert.equal((await f.asUser('select id from billet_stock_events',[],i.foreign)).length,0);
    });
    await scenario('FS-109 reviewed mapping attaches laboratory records to physical lots without creating stock',async()=>{
      const {lot,billet}=await physicalLot();const legacy=nid(99520),lab=nid(99521);
      await f.seed("insert into private.billet_batches(id,company_id,batch_number,supplier_id,alloy,temper,diameter_mm,length_mm,total_weight_kg,available_weight_kg,received_date,coa_document_url) values($1,$2,'FS3-LEGACY',$3,'6063','T5',178,1000,65.670,65.670,current_date,'https://example.invalid/synthetic-certificate')",[legacy,i.company,i.vendor]);
      await f.seed("insert into lab_requests(id,company_id,request_number,sample_ref,material_kind,billet_batch_id,lab_vendor_id,tests,promised_date,status,created_by) values($1,$2,'FS3-LAB','FS3-SAMPLE','billet_batch',$3,$4,'[]',current_date+1,'requested',$5)",[lab,i.company,legacy,i.vendor,i.quality]);
      await f.asUser('select public.reconcile_billet_lot_identity($1,null,$2,$3)',[legacy,lot,'Certificate and physical source verified for synthetic fixture'],i.inventory);
      assert.equal((await f.one('select canonical_outsourced_batch_id from lab_requests where id=$1',[lab])).canonical_outsourced_batch_id,lot);
      assert.equal(Number((await f.one('select count(*) n from foundry_billets where outsourced_batch_id=$1',[lot])).n),1);
      const review=(await f.asUser("select public.get_billet_identity_reconciliation(1,'FS3-LEGACY') result",[],i.quality))[0].result.rows[0];
      assert.equal(review.linked_quality_state,'laboratory_hold');
      assert.equal(review.latest_lab_request_id,lab);
      assert.equal(Number(review.physical_available_kg),65.670);
      assert.equal(Number(review.physical_unallocated_kg),65.670);
      const task=nid(99522);
      await f.asOwnerFor("insert into tasks(id,company_id,title,related_entity_type,related_entity_id,created_by) values($1,$2,'Synthetic lot task','outsourced_billet_batches',$3,$4)",[task,i.company,lot,i.owner],i.owner);
      await f.immediate();
      assert.equal((await f.one('select related_entity_type from tasks where id=$1',[task])).related_entity_type,'outsourced_billet_batch');
      await assert.rejects(checkedReference('update tasks set related_entity_id=$2 where id=$1',[task,nid(99999)]),/linked Purchased billet lot/i);
      await assert.rejects(f.raw('update lab_requests set canonical_outsourced_batch_id=$2 where id=$1',[lab,nid(99999)]),/reviewed legacy identity/i);
      await assert.rejects(f.asOwnerFor("update foundry_billets set status='allocated',order_id=$2 where id=$1",[billet,i.order],i.productionManager),/linked laboratory/i);
      await assert.rejects(f.raw('delete from lab_requests where id=$1',[lab]), /laboratory history.*retained/i);
      await assert.rejects(f.raw('update foundry_billets set outsourced_batch_id=null where id=$1',[billet]), /source lot is immutable/i);
      await assert.rejects(f.asUser('select private.reconcile_billet_lot_identity($1,null,$2,$3)',[legacy,lot,'Attempted bypass of the public lock ordering'],i.owner),/permission denied/i);
    });
    await scenario('FS-113 started jobs retain the original line; unchanged notes and unresolved-source review remain usable',async()=>{
      const order=nid(99525),line=nid(99526),otherLine=nid(99527),stock=nid(99528);
      await f.confirmOrder({id:order,lines:[{id:line,kg:100},{id:otherLine,kg:100}],number:'FS3-PROTECTED-LINES'});
      const plan={order_id:order,profile_id:i.profile2,die_id:i.die,source_record_id:order,source_line_id:line,status:'planned',planned_quantity_kg:60,pieces:10,length_per_piece_m:6,required_billet_count:0};
      const job=(await f.asUser('select public.save_production_job_atomic(null,$1,$2) id',[plan,[]],i.productionManager))[0].id;
      const split=(await f.asUser('select public.save_production_job_atomic(null,$1,$2) id',[{...plan,planned_quantity_kg:20},[]],i.productionManager))[0].id;
      await assert.rejects(f.asOwnerFor('update order_items set quantity_kg=79.500 where id=$1',[line],i.owner), /80.*kg committed/i);
      await f.asOwnerFor('update order_items set quantity_kg=80 where id=$1',[line],i.owner);
      assert.equal(Number((await f.one('select planned_quantity_kg from production_job_lines where production_job_id=$1',[split])).planned_quantity_kg),20);
      await f.seed("insert into profile_stock_batches(id,company_id,profile_id,production_job_id,bundle_number,finish,length_m,quantity_pieces,total_weight_kg) values($1,$2,$3,$4,'FS3-SOURCE-PROTECTION','mill_finish',6,10,50)",[stock,i.company,i.profile2,job]);
      await assert.rejects(f.raw('update production_jobs set source_line_id=$2 where id=$1',[job,otherLine]),/physical or inspection history/i);
      await f.raw("update production_jobs set remarks='Unchanged genealogy; scheduling note' where id=$1",[job]);
      assert.equal((await f.one('select source_line_id from production_jobs where id=$1',[job])).source_line_id,line);
      const health=(await f.asUser("select public.get_production_line_link_health(1,'FS3-PROTECTED','desc') result",[],i.owner))[0].result;
      assert.equal(health.total,0);
      const {job_number:jobNumber}=await f.one('select job_number from production_jobs where id=$1',[job]);
      await f.raw('update production_job_lines set planned_quantity_kg=59 where production_job_id=$1',[job]);
      const drift=(await f.asUser("select public.get_production_line_link_health(1,$1,'desc') result",[jobNumber],i.owner))[0].result;
      assert.equal(drift.total,1);
      assert.equal(drift.rows[0].issue,'quantity_mismatch');
      assert.equal(drift.rows[0].source_line_id,line);
      await assert.rejects(f.asUser("select public.get_production_line_link_health(0,'')",[],i.owner),/Invalid source review/i);
      await assert.rejects(f.asUser("select public.get_production_line_link_health(1,'')",[],i.sales),/restricted/i);
    });
    await scenario('FS-117 database registry matches shared links, normalizes aliases and refuses forged company sources',async()=>{
      const rows=(await f.asUser('select type_key,table_name,display_label,page_url_pattern from entity_types order by type_key',[],i.owner));
      assert.deepEqual(rows,entityTypes.map(entry=>({type_key:entry.type,table_name:entry.table,display_label:entry.label,page_url_pattern:entry.url})).sort((a,b)=>a.type_key.localeCompare(b.type_key)));
      const task=nid(99530);
      await f.asOwnerFor("insert into tasks(id,company_id,title,related_entity_type,related_entity_id,created_by) values($1,$2,'Synthetic linked task','orders',$3,$4)",[task,i.company,i.order,i.owner],i.owner);
      await f.immediate();
      assert.equal((await f.one('select related_entity_type from tasks where id=$1',[task])).related_entity_type,'order');
      await assert.rejects(checkedReference('update tasks set related_entity_id=$2 where id=$1',[task,nid(99999)]),/does not exist in this company/i);
      await assert.rejects(checkedReference('update tasks set company_id=$2 where id=$1',[task,i.foreignCompany]),/does not exist in this company/i);
      await f.seed('update orders set deleted_at=now() where id=$1',[i.order2]);
      await assert.rejects(checkedReference('update tasks set related_entity_id=$2 where id=$1',[task,i.order2]),/does not exist in this company/i);
      await assert.rejects(f.asUser("update entity_types set page_url_pattern='https://attacker.invalid' where type_key='order'",[],i.owner),/permission denied/i);
      const health=(await f.asUser("select public.get_entity_reference_health(1,'order') result",[],i.owner))[0].result;
      assert.equal(health.rows[0].state,'valid');
      await f.seed('update tasks set related_entity_id=$2 where id=$1',[task,nid(99998)]);
      await f.raw("update tasks set description='Unrelated historical note' where id=$1",[task]);
      assert.equal((await f.asUser("select public.get_entity_reference_health(1,'order') result",[],i.owner))[0].result.rows[0].state,'missing_source');
      await assert.rejects(f.asUser("select public.get_entity_reference_health(1,'')",[],i.dealer),/restricted/i);
      await assert.rejects(f.asUser("select public.get_entity_reference_health(1,'','invalid')",[],i.owner),/Invalid reference review/i);
    });
    await scenario('FS-117 document records keep their source type and validate the linked record on commit',async()=>{
      const doc=nid(99531),technicalDoc=nid(99532);
      const addCompanyDocument=`insert into documents(id,company_id,related_entity_type,related_entity_id,document_type,file_name,file_url)
        values($1,$2,'company',$3,'other','Synthetic evidence.pdf','SYNTHETIC/doc.pdf')`;
      await checkedReference(addCompanyDocument,[doc,i.company,i.company]);
      await assert.rejects(checkedReference('update documents set related_entity_id=$2 where id=$1',[doc,i.foreignCompany]), /linked Company.*this company/i);
      await checkedReference(`insert into technical_documents(id,company_id,linked_entity_type,linked_entity_id,document_type,file_name,file_url)
        values($1,$2,'aluminium_profiles',$3,'profile_drawing','Synthetic section.pdf','SYNTHETIC/section.pdf')`,[technicalDoc,i.company,i.profile2]);
      await assert.rejects(checkedReference('update technical_documents set linked_entity_id=$2 where id=$1',[technicalDoc,nid(99998)]), /linked Profile.*this company/i);
      const registered=(await f.asUser("select public.get_entity_reference_health(1,'aluminium_profiles') result",[],i.owner))[0].result;
      assert.ok(registered.rows.some(row=>row.id===technicalDoc && row.entity_type==='aluminium_profiles' && row.canonical_type==='profile' && row.state==='valid'));
      await f.seed('update technical_documents set linked_entity_id=$2 where id=$1',[technicalDoc,nid(99998)]);
      const historical=(await f.asUser("select public.get_entity_reference_health(1,'aluminium_profiles') result",[],i.owner))[0].result;
      assert.ok(historical.rows.some(row=>row.id===technicalDoc && row.state==='missing_source'));
    });
    await scenario('FS-116 only clean allowlisted constraints validate and the database authors the evidence',async()=>{
      await f.raw('alter table die_trials drop constraint fs_die_trials_die_fk');
      await f.raw('alter table die_trials add constraint fs_die_trials_die_fk foreign key(company_id,die_id) references dies(company_id,id) on delete restrict not valid');
      const result=(await f.asUser('select public.validate_fs_reference_constraints($1) result',['Owner reviewed the source reconciliation'],i.owner))[0].result;
      assert.ok(result.validated.includes('fs_die_trials_die_fk'));assert.equal(result.maintenance_mapping_required,false);
      assert.equal((await f.one("select convalidated from pg_constraint where conname='fs_die_trials_die_fk'")).convalidated,true);
      await assert.rejects(f.asUser('select public.validate_fs_reference_constraints($1)',['Owner reviewed source reconciliation'],i.sales),/Only an active owner/i);
      await assert.rejects(f.asUser('select public.validate_fs_reference_constraints($1)',['short'],i.owner),/reconciliation evidence/i);
    });
  }finally{await f.close();}
});
