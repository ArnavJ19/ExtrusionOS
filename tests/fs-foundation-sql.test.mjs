import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCashFixture, cIds as i, nid } from '../scripts/lib/autopilot-batch3-fixture.mjs';

const limits = { Al: { min: 98, max: 100 }, Si: { min: 0, max: 1 }, Mg: { min: 0, max: 1 } };
const source = 'SYNTHETIC TEST LIMITS ONLY; never a manufacturing standard';
async function specification(f, actor = i.quality, approve = true, alloy = '6063', values = limits) {
  const [row] = await f.asUser('select public.create_alloy_specification($1,$2,$3) id', [alloy,source,values],actor);
  if (approve) await f.asUser('select public.approve_alloy_specification($1)', [row.id], i.owner);
  return row.id;
}
async function batch(f, n = 99001) {
  const id = nid(n);
  await f.seed(`insert into foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,production_date,status,alloy,temper,
    billet_length_mm,billet_diameter_mm,billet_count,billet_weight_density_kg,scrap_aluminium_kg,external_aluminium_kg)
    values($1,$2,$3,'FS-TEST',$4,current_date,'cast','6063','T5',1000,178,1,65.670,0,66.670)`, [id,i.company,`FS-HEAT-${n}`,n]);
  return id;
}
async function record(f, id, composition, actor = i.quality, claimed = 'pass') {
  return (await f.asUser("select public.record_foundry_chemistry_test($1,'cast',$2,$3,'SYNTHETIC') id",[id,composition,claimed],actor))[0].id;
}

test('FS batch 1: executable authorization, chemistry, reconciliation and release contracts', { timeout: 300000 }, async t => {
  const f = await createCashFixture();
  async function scenario(name, run) {
    await t.test(name, async () => { await f.start(); try { await run(); } finally { await f.rollback(); } });
  }
  try {
    await scenario('schema security contracts and one callable canonical overload', async () => {
      await f.db.exec(readFileSync(new URL('../sql/fs-schema-contracts.sql',import.meta.url),'utf8'));
      const rows = (await f.db.query(`select proname,count(*)::integer n from pg_proc where pronamespace='public'::regnamespace
        and has_function_privilege('authenticated',oid,'execute') group by proname having count(*)>1`)).rows;
      assert.deepEqual(rows,[]);
      for (const call of ["public.create_order_from_quote_with_dealer_workflow_atomic($1,null,current_date,null,'normal',0,null)",
        "public.create_order_from_quote_with_dealer_workflow_atomic($1,null,current_date,null,'normal',0,null,null,null)"]) {
        await assert.rejects(f.asUser(`select ${call}`,[nid(99999)],i.owner),/does not exist/i);
      }
      await assert.rejects(f.asUser("select private.post_dealer_receipt($1,$1,null,null,'[]',null,null,null)",[nid(99999)],i.dealer),/permission denied/i);
      await assert.rejects(f.asUser("select public.create_order_from_quote_with_dealer_workflow_atomic($1,null,current_date,null,'normal',0,null,null,null,1,now())",[nid(99999)],i.owner),/unavailable/i);
    });
    await scenario('every staff role is refused direct security-audit inserts, updates and deletes', async () => {
      for (const actor of [i.owner,i.admin,i.salesManager,i.sales,i.accounts,i.productionManager,i.production,i.quality,i.viewer,i.dispatch,i.dealer,i.inactive,i.foreign]) {
        for (const table of ['audit_logs','audit_logs_enterprise','receipt_allocation_audits','compliance_audit_records']) {
          await assert.rejects(f.asUser(`insert into public.${table} default values`,[],actor),/permission denied/i,`${actor} ${table} insert`);
          await assert.rejects(f.asUser(`delete from public.${table} where false`,[],actor),/permission denied/i,`${actor} ${table} delete`);
        }
        await assert.rejects(f.asUser("update audit_logs set action='forged' where false",[],actor),/permission denied/i);
      }
    });
    await scenario('staff policies have no recursion and self-service cannot escalate access', async () => {
      assert.ok((await f.asUser('select id from app_users',[],i.owner)).length>10);
      await assert.rejects(f.asUser("update app_users set role='owner' where id=$1",[i.production],i.production),/permission denied/i);
      await assert.rejects(f.asUser('update app_users set is_active=false where id=$1',[i.sales],i.owner),/permission denied/i);
      await f.asUser("update app_users set phone='9812345678' where id=$1",[i.production],i.production);
      assert.equal((await f.one('select phone from app_users where id=$1',[i.production])).phone,'9812345678');
    });
    await scenario('owner deactivation, idempotent retry, suspended RLS and reactivation are audited', async () => {
      const args=[i.sales,'deactivate',null,'Departed employee, owner reviewed'];
      await f.asUser('select public.manage_staff_access($1,$2,$3,$4)',args,i.owner);
      const retry=(await f.asUser('select public.manage_staff_access($1,$2,$3,$4) result',args,i.owner))[0].result;
      assert.equal(retry.unchanged,true);
      assert.equal((await f.one('select is_active from app_users where id=$1',[i.sales])).is_active,false);
      assert.equal((await f.asUser('select id from orders',[],i.sales)).length,0);
      assert.equal(Number((await f.one("select count(*) n from audit_logs where action='staff_access_deactivate' and entity_id=$1",[i.sales])).n),1);
      await f.asUser("select public.manage_staff_access($1,'reactivate',null,'Employment restored, owner reviewed')",[i.sales],i.owner);
      assert.equal((await f.one('select is_active from app_users where id=$1',[i.sales])).is_active,true);
    });
    await scenario('access changes reject self-removal, foreign targets, dealer escalation and short reasons', async () => {
      for (const [target,actor,action,role,reason] of [
        [i.owner,i.owner,'deactivate',null,'Reviewed access removal'],[i.foreign,i.owner,'deactivate',null,'Reviewed access removal'],
        [i.owner,i.admin,'change_role','viewer','Reviewed access removal'],[i.sales,i.production,'deactivate',null,'Reviewed access removal'],
        [i.sales,i.owner,'change_role','dealer_admin','Reviewed access change'],[i.sales,i.owner,'deactivate',null,'short']]) {
        await assert.rejects(f.asUser('select public.manage_staff_access($1,$2,$3,$4)',[target,action,role,reason],actor));
      }
      await f.asUser("select public.manage_staff_access($1,'change_role','viewer','Transfer to read only office work')",[i.sales],i.owner);
      assert.equal((await f.one('select role from app_users where id=$1',[i.sales])).role,'viewer');
    });
    await scenario('legacy automation has no client write path while real scheduled jobs still run', async () => {
      for (const table of ['automation_rules','automation_runs']) await assert.rejects(f.asUser(`insert into ${table} default values`,[],i.owner),/permission denied/i);
      const result = await f.call('ap_jobs','run_now',{job_key:'series.propose'},i.owner);
      assert.ok(result);
      assert.ok(Number((await f.one("select count(*) n from system_job_runs where job_key='series.propose'")).n)>0);
    });
    await scenario('alloy specifications have no seeded business limits and require independent approval', async () => {
      assert.equal(Number((await f.one('select count(*) n from alloy_specifications')).n),0);
      const id=await specification(f,i.quality,false);
      await assert.rejects(f.asUser('select public.approve_alloy_specification($1)',[id],i.quality),/different quality approver/i);
      await assert.rejects(f.asUser('select public.approve_alloy_specification($1)',[id],i.production),/Only quality/i);
      await f.asUser('select public.approve_alloy_specification($1)',[id],i.owner);
      await assert.rejects(f.asUser("update alloy_specifications set limits='{}' where id=$1",[id],i.owner),/permission denied/i);
      await assert.rejects(f.raw("update alloy_specifications set limits='{}' where id=$1",[id]),/immutable/i);
      await assert.rejects(f.asUser('select public.create_alloy_specification($1,$2,$3)',['6063',source,limits],i.sales),/Only quality/i);
      assert.equal((await f.asUser('select id from alloy_specifications',[],i.foreign)).length,0);
      assert.equal((await f.asUser('select id from alloy_specifications',[],i.dealer)).length,0);
    });
    await scenario('bad ranges and duplicate revision approval are refused', async () => {
      for(const invalid of [{Si:{min:2,max:1}},{Si:{min:0,max:101}},{Si:{min:0}},{Si:{min:'0',max:1}},{Al:{min:99,max:100},Si:{min:2,max:3}},{}]) {
        await assert.rejects(f.asUser('select public.create_alloy_specification($1,$2,$3)',['6063',source,invalid],i.quality),/ranges/i);
      }
      const id=await specification(f);
      await assert.rejects(f.asUser('select public.approve_alloy_specification($1)',[id],i.owner),/Only a draft/i);
    });
    await scenario('missing specs, impossible totals, missing and unapproved elements fail closed', async () => {
      const heat=await batch(f);
      await assert.rejects(record(f,heat,{Al:99,Si:1}),/specification missing|approve an applicable alloy specification/i);
      await specification(f);
      for(const composition of [{Al:60,Si:60},{Al:-1,Si:1},{Al:'99',Si:1},{}]) await assert.rejects(record(f,heat,composition),/chemistry_composition_possible|Measured percentage/i);
      await assert.rejects(record(f,heat,{Al:99,Si:1}),/Missing measured percentage for Mg|Provide every element required/);
      await assert.rejects(record(f,heat,{Al:98,Si:0.5,Mg:0.5,Fe:1}),/No approved limit for reported element Fe|reported elements lack an approved limit/);
    });
    await scenario('the server overrides claimed pass/fail and binds exact approved revision', async () => {
      const spec=await specification(f), heat=await batch(f);
      const failed=await record(f,heat,{Al:98,Si:2,Mg:0},i.quality,'pass');
      assert.equal((await f.one('select result from foundry_chemistry_tests where id=$1',[failed])).result,'fail');
      await assert.rejects(f.asUser('select public.approve_foundry_chemistry_test($1)',[failed],i.owner),/Failed chemistry/i);
      // Independently checked arithmetic: 98.8 + 0.5 + 0.7 = 100; all three ranges pass.
      const passed=await record(f,heat,{Al:98.8,Si:0.5,Mg:0.7},i.quality,'fail');
      const row=await f.one('select result,specification_id from foundry_chemistry_tests where id=$1',[passed]);
      assert.deepEqual(row,{result:'pass',specification_id:spec});
      await assert.rejects(f.asUser('select public.approve_foundry_chemistry_test($1)',[passed],i.quality),/different (person|quality user)/i);
      await f.asUser('select public.approve_foundry_chemistry_test($1)',[passed],i.owner);
      assert.equal((await f.one('select private.fs_batch_chemistry_releasable($1,$2) ok',[heat,i.company])).ok,true);
      await record(f,heat,{Al:98,Si:2,Mg:0});
      assert.equal((await f.one('select private.fs_batch_chemistry_releasable($1,$2) ok',[heat,i.company])).ok,false);
    });
    await scenario('chemistry submissions are idempotent, payload-bound and reject a stale reviewed specification', async () => {
      const spec=await specification(f),heat=await batch(f),request=nid(99300);
      const args=[heat,spec,request,'cast',{Al:99,Si:1,Mg:0},'TEST REF','Test evidence'];
      const call=async values=>(await f.asUser('select public.record_approved_foundry_chemistry($1,$2,$3,$4,$5,$6,$7) id',values,i.quality))[0].id;
      const id=await call(args);
      assert.equal(await call(args),id);
      assert.equal(Number((await f.one('select count(*) n from foundry_chemistry_tests where recording_request_id=$1',[request])).n),1);
      await assert.rejects(call([...args.slice(0,4),{Al:98,Si:1,Mg:1},...args.slice(5)]),/different readings/i);
      await specification(f);
      await assert.rejects(call([heat,spec,nid(99301),'cast',{Al:99,Si:1,Mg:0},'TEST REF','Test evidence']),/specification changed/i);
      assert.equal(await call(args),id,'a retry still resolves the originally recorded evidence after revision change');
    });
    await scenario('new approved specification supersedes older revision without rewriting its evidence', async () => {
      const old=await specification(f),heat=await batch(f);
      const sample=await record(f,heat,{Al:99,Si:1,Mg:0});
      await f.asUser('select public.approve_foundry_chemistry_test($1)',[sample],i.owner);
      const current=await specification(f);
      assert.notEqual(old,current);
      assert.equal((await f.one('select status from alloy_specifications where id=$1',[old])).status,'superseded');
      assert.equal((await f.one('select specification_id from foundry_chemistry_tests where id=$1',[sample])).specification_id,old);
      assert.equal((await f.one('select private.fs_batch_chemistry_releasable($1,$2) ok',[heat,i.company])).ok,false);
    });
    await scenario('real keys refuse nonexistent and cross-company die references; orphan report is scoped', async () => {
      await assert.rejects(f.raw('insert into die_health_metrics(company_id,die_id) values($1,$2)',[i.company,nid(99998)]),/foreign key/i);
      const foreignDie=nid(99997);
      await f.seed("insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m) values($1,$2,'FS-FOREIGN-PROFILE','Foreign fixture',1)",[nid(99996),i.foreignCompany]);
      await f.seed("insert into dies(id,company_id,die_number,profile_id) values($1,$2,'FS-FOREIGN-DIE',$3)",[foreignDie,i.foreignCompany,nid(99996)]);
      await assert.rejects(f.raw('insert into die_health_metrics(company_id,die_id) values($1,$2)',[i.company,foreignDie]),/foreign key/i);
      const rows=(await f.asUser('select public.get_fs_reference_health() data',[],i.owner))[0].data;
      assert.equal(rows.length,19);
      assert.ok(rows.every(row=>row.parent!==null));
      assert.ok(rows.some(row=>row.constraint==='fs_spare_usage_breakdown_fk'));
      assert.ok(rows.some(row=>row.constraint==='fs_expense_legacy_maintenance_fk' && row.parent==='breakdown_logs'));
      await assert.rejects(f.asUser('select public.get_fs_reference_health()',[],i.sales),/Only (an )?active owners?/i);
    });
    await scenario('packaging reconciliation pages on server and reports missing stock without inventing zero', async () => {
      for(let n=0;n<12;n++) await f.seed("insert into packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate) values($1,$2,$3,'FS test film','stretch_film','meter',100,1)",[nid(99100+n),i.company,`FS-${n.toString().padStart(2,'0')}`]);
      const first=(await f.asUser('select public.get_packaging_reconciliation(1,$1) data',['FS-'],i.owner))[0].data;
      const second=(await f.asUser('select public.get_packaging_reconciliation(2,$1) data',['FS-'],i.owner))[0].data;
      assert.equal(first.total,12); assert.equal(first.rows.length,10); assert.equal(second.rows.length,2);
      assert.equal(first.unresolved,12); assert.equal(first.rows[0].inventory_stock,null);
      assert.equal(first.rows[0].reconciliation_status,'missing_inventory');
      await assert.rejects(f.asUser('select public.get_packaging_reconciliation()',[],i.sales),/Permission denied/i);
    });
    await scenario('packaging issue and restore reconcile; drift refuses the entire source change', async () => {
      const material=nid(99200),job=nid(99201);
      await f.seed("insert into packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate) values($1,$2,'FS-GUARD','Guard film','stretch_film','meter',0,1)",[material,i.company]);
      await f.asOwnerFor("insert into packaging_material_purchases(company_id,purchase_number,material_id,vendor_id,quantity,unit,rate,tax_amount,payment_status,total_amount) values($1,'FS-PURCHASE',$2,$3,100,'meter',10,0,'unpaid',1000)",[i.company,material,i.vendor],i.productionManager);
      await f.seed("insert into packaging_jobs(id,company_id,packaging_number,order_id,status,pieces,profile_weight_kg,profile_length_m) values($1,$2,'FS-PACK',$3,'scheduled',1,1,1)",[job,i.company,i.order]);
      const insert='insert into packaging_job_materials(company_id,job_id,material_id,quantity_required,created_by) values($1,$2,$3,20,$4) returning id';
      const [line]=await f.asOwnerFor(insert,[i.company,job,material,i.productionManager],i.productionManager);
      const balances=async()=>Object.values(await f.one("select m.current_stock packaging,i.current_stock inventory from packaging_materials m join inventory_items i on i.company_id=m.company_id and i.item_code='PKG-FS-GUARD' where m.id=$1",[material])).map(Number);
      assert.deepEqual(await balances(),[80,80]);
      await f.asOwnerFor('delete from packaging_job_materials where id=$1',[line.id],i.productionManager);
      assert.deepEqual(await balances(),[100,100]);
      await f.seed("update inventory_items set current_stock=99 where company_id=$1 and item_code='PKG-FS-GUARD'",[i.company]);
      await assert.rejects(f.asOwnerFor(insert,[i.company,job,material,i.productionManager],i.productionManager),/balances disagree|Reconcile packaging and inventory/i);
      assert.deepEqual(await balances(),[100,99]);
      assert.equal(Number((await f.one('select count(*) n from packaging_job_materials where job_id=$1',[job])).n),0);
    });
    await scenario('data-center retention writes a server-authored audit and refuses arbitrary recovery targets', async () => {
      const payload={soft_delete_retention_days:90,export_retention_days:180,audit_log_retention_days:365,actor_id:i.foreign,company_id:i.foreignCompany};
      await f.asUser("select public.data_center_command('retention',$1)",[payload],i.owner);
      const log=await f.one("select actor_id,company_id,metadata_json from audit_logs where action='update_retention' order by created_at desc limit 1");
      assert.equal(log.actor_id,i.owner); assert.equal(log.company_id,i.company); assert.equal(log.metadata_json.actor_id,undefined);
      await assert.rejects(f.asUser("select public.data_center_command('retention',$1)",[payload],i.sales),/Only an active owner/i);
      await assert.rejects(f.asUser("select public.data_center_command('restore',$1)",[{table:'app_users',id:i.sales}],i.owner),/Unsupported recovery/i);
    });
    await scenario('release records require real applied ledger, owner approval and an exact version match', async () => {
      const state=(await f.asUser('select public.get_software_release_state() data',[],i.owner))[0].data;
      assert.equal(state.database_migration,null); assert.equal(state.approved_release,null);
      await assert.rejects(f.asUser('select public.record_software_release($1,$2,$3,$4)',['a'.repeat(40),'dpl_fixture','20261116094000','Reviewed synthetic release record'],i.owner),/ledger is unavailable/i);
      await f.db.exec("create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text); insert into supabase_migrations.schema_migrations values('20261116094000');");
      await assert.rejects(f.asUser('select public.record_software_release($1,$2,$3,$4)',['a'.repeat(40),'dpl_fixture','20261116093000','Reviewed synthetic release record'],i.owner),/differs/i);
      await assert.rejects(f.asUser('select public.record_software_release($1,$2,$3,$4)',['a'.repeat(40),'dpl_fixture','20261116094000','Reviewed synthetic release record'],i.admin),/Only an active owner/i);
      await f.asUser('select public.record_software_release($1,$2,$3,$4)',['a'.repeat(40),'dpl_fixture','20261116094000','Reviewed synthetic release record'],i.owner);
      const saved=(await f.asUser('select public.get_software_release_state() data',[],i.owner))[0].data;
      assert.equal(saved.approved_release.approved_by,i.owner); assert.equal(saved.approved_release.migration_version,saved.database_migration);
      await assert.rejects(f.asUser('select public.get_software_release_state()',[],i.dealer),/Permission denied/i);
    });
  } finally { await f.close(); }
});
