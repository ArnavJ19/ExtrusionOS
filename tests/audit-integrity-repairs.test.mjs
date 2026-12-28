import test from 'node:test';
import assert from 'node:assert/strict';
import { autoMapBank, buildStatementRows } from '../lib/financials/bank-statement.ts';
import { createCashFixture, cIds as i, nid, istDay } from '../scripts/lib/autopilot-batch3-fixture.mjs';
import { createPressFixture } from '../scripts/lib/autopilot-batch2-fixture.mjs';

test('bank direction handles deposits, withdrawals, suffixes and conflicts', () => {
  const header = ['Date', 'Narration', 'Amount', 'Type'];
  const parse = (amount, marker) => buildStatementRows([header, ['10/11/2026','Receipt',amount,marker]],0,autoMapBank(header),'DD/MM/YYYY');
  for (const marker of ['Deposit','Credit','CR']) assert.equal(parse('2500',marker).rows[0].credit,'2500.00');
  for (const marker of ['Withdrawal','Debit','DR']) assert.equal(parse('2500',marker).rows[0].debit,'2500.00');
  assert.equal(parse('2500 Dr','').rows[0].debit,'2500.00');
  assert.equal(parse('-2500','').rows[0].debit,'2500.00');
  for (const [amount,marker] of [['2500','Doubtful'],['2500 Dr','CR'],['-2500','Deposit']]) assert.equal(parse(amount,marker).errors.length,1);
});

test('database audit invariants with active transaction guards', async t => {
  const f = await createCashFixture();
  try {
    await t.test('casts reject both reported overbalances and include dross in loss', async () => {
      await f.start();
      try {
        const batch=nid(9101);
        await f.seed("insert into foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,production_date,status,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,billet_weight_density_kg,scrap_aluminium_kg,external_aluminium_kg) values($1,$2,'FIX-CAST','FA',1,current_date,'cast','6063','T5',1000,178,1,65.670,0,65.670)",[batch,i.company]);
        for (const [good,dross] of [[74.864,5],[62,4]]) {
          await assert.rejects(f.asUser('select public.record_foundry_cast_result($1,1,$2,$3)',[batch,good,dross],i.production),
            error => error.code === '23514' && /exceed the charge/.test(error.message));
        }
        await f.asUser('select public.record_foundry_cast_result($1,1,62,3)',[batch],i.production);
        assert.equal(Number((await f.one('select melt_loss_kg from foundry_cast_results where foundry_batch_id=$1',[batch])).melt_loss_kg),0.67);
      } finally { await f.rollback(); }
    });
    await t.test('invalid chemistry cannot be inserted or approved', async () => {
      await f.start();
      try {
        assert.equal((await f.one("select private.valid_chemistry_composition('{\"Al\":60,\"Si\":60}') ok")).ok,false);
        assert.equal((await f.one("select private.valid_chemistry_composition('{\"Al\":99,\"Si\":1}') ok")).ok,true);
        assert.equal((await f.one("select private.valid_chemistry_composition('{}') ok")).ok,false);
        const batch=nid(9110);
        await f.seed("insert into foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,production_date,status,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,billet_weight_density_kg,scrap_aluminium_kg,external_aluminium_kg) values($1,$2,'FIX-CHEM','FA',2,current_date,'cast','6063','T5',1000,178,1,65.670,0,65.670)",[batch,i.company]);
        const [spec]=await f.asUser("select public.create_alloy_specification('6063','SYNTHETIC AUDIT REGRESSION LIMITS; not manufacturing data',$1) id",[{Al:{min:98,max:100},Si:{min:0,max:2}}],i.quality);
        await f.asUser('select public.approve_alloy_specification($1)',[spec.id],i.owner);
        await assert.rejects(f.asUser("select public.record_foundry_chemistry_test($1,'cast',$2,'pass','TEST')",[batch,{Al:60,Si:60}],i.quality),/at most 100/);
        // Recreate a pre-migration record, then restore the production constraint.
        await f.seed('alter table foundry_chemistry_tests drop constraint chemistry_composition_possible');
        const [historic]=await f.seed("insert into foundry_chemistry_tests(company_id,foundry_batch_id,sample_stage,composition,result,tested_by,specification_id) values($1,$2,'cast',$3,'pass',$4,$5) returning id",[i.company,batch,{Al:60,Si:60},i.quality,spec.id]);
        await f.seed('alter table foundry_chemistry_tests add constraint chemistry_composition_possible check (private.valid_chemistry_composition(composition)) not valid');
        await assert.rejects(f.asUser('select public.approve_foundry_chemistry_test($1)',[historic.id],i.owner),/chemistry_composition_possible/);
        const [valid]=await f.asUser("select public.record_foundry_chemistry_test($1,'cast',$2,'pass','TEST') id",[batch,{Al:99,Si:1}],i.quality);
        await f.asUser('select public.approve_foundry_chemistry_test($1)',[valid.id],i.owner);
        assert.equal((await f.one("select has_function_privilege('authenticated','public.onboard_company_atomic(jsonb,jsonb)','execute') ok")).ok,false);
      } finally { await f.rollback(); }
    });
    await t.test('equal unreferenced receipts retain both occurrences and file replay is idempotent', async () => {
      await f.start();
      try {
        const rows=[1,2].map(line_no=>({line_no,txn_date:istDay(-1),narration:'Cash deposit',reference:null,credit:'2500.00',debit:null}));
        const payload={source_name:'receipts.csv',file_fingerprint:'a'.repeat(32),rows};
        const first=await f.call('ap_cash','bank_import',payload,i.accounts);
        assert.equal(first.new_lines,2);
        assert.equal(Number((await f.one('select sum(amount) total from bank_statement_lines where statement_id=$1',[first.statement_id])).total),5000);
        assert.equal((await f.call('ap_cash','bank_import',payload,i.accounts)).already_imported,true);
      } finally { await f.rollback(); }
    });
    await t.test('dashboard uses open reservation quantities', async () => {
      await f.start();
      try {
        const batch=nid(9102);
        await f.seed("insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,quantity_pieces,total_weight_kg,status,origin_type,qc_status) values($1,$2,$3,'Mill finish',100,100,100,'reserved','opening_balance','released')",[batch,i.company,i.profile2]);
        await f.seed("insert into profile_stock_reservations(company_id,profile_stock_batch_id,profile_id,order_id,reserved_weight_kg,reserved_length_m,reserved_pieces,status,created_by) values($1,$2,$3,$4,20,20,20,'active',$5)",[i.company,batch,i.profile2,i.order,i.owner]);
        const [r]=await f.asUser('select public.get_stock_snapshot() stock',[],i.owner);
        assert.equal(r.stock.reservedKg,20); assert.equal(r.stock.finishedKg,80);
      } finally { await f.rollback(); }
    });
    await t.test('packaging receipt updates both balances; rate-only edits do not add stock', async () => {
      await f.start();
      try {
        const material=nid(9103);
        await f.seed("insert into packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate) values($1,$2,'FIX-FILM','Film','stretch_film','meter',0,1)",[material,i.company]);
        const [purchase]=await f.asOwnerFor("insert into packaging_material_purchases(company_id,purchase_number,material_id,vendor_id,quantity,unit,rate,tax_amount,payment_status,total_amount) values($1,'FIX-PMP',$2,$3,100,'meter',10,0,'unpaid',1000) returning id",[i.company,material,i.vendor],i.productionManager);
        const balance=async()=>Object.values(await f.one(`
          select m.current_stock packaging,i.current_stock central,
            (select sum(private.fs_inventory_delta(movement_type,quantity)) from inventory_movements
              where company_id=i.company_id and inventory_item_id=i.id) ledger
          from packaging_materials m join inventory_items i on i.company_id=m.company_id and i.item_code='PKG-FIX-FILM'
          where m.id=$1`,[material])).map(Number);
        assert.deepEqual(await balance(),[100,100,100]);
        await f.asOwnerFor('update packaging_material_purchases set rate=11 where id=$1',[purchase.id],i.productionManager);
        assert.deepEqual(await balance(),[100,100,100]);
        await f.seed('update packaging_materials set current_stock=99 where id=$1',[material]);
        await assert.rejects(() => f.asOwnerFor('update packaging_material_purchases set quantity=101 where id=$1',[purchase.id],i.productionManager),
          error => error.code === '23514' && /Stock ledger disagrees with packaging/.test(error.message));
        assert.equal(Number((await f.one('select quantity from packaging_material_purchases where id=$1',[purchase.id])).quantity),100);
        assert.deepEqual(await balance(),[99,100,100]);
        await f.seed('update packaging_materials set current_stock=100 where id=$1',[material]);
        const job=nid(9112);
        await f.seed("insert into packaging_jobs(id,company_id,packaging_number,order_id,status,pieces,profile_weight_kg,profile_length_m) values($1,$2,'FIX-PACK',$3,'scheduled',1,1,1)",[job,i.company,i.order]);
        const [line]=await f.asOwnerFor('insert into packaging_job_materials(company_id,job_id,material_id,quantity_required,created_by) values($1,$2,$3,20,$4) returning id',[i.company,job,material,i.productionManager],i.productionManager);
        assert.deepEqual(await balance(),[80,80,80]);
        await assert.rejects(f.asOwnerFor('delete from packaging_material_purchases where id=$1',[purchase.id],i.productionManager),/already consumed/);
        await f.asOwnerFor('delete from packaging_job_materials where id=$1',[line.id],i.productionManager);
        assert.deepEqual(await balance(),[100,100,100]);
        await f.asOwnerFor('delete from packaging_material_purchases where id=$1',[purchase.id],i.productionManager);
        assert.deepEqual(await balance(),[0,0,0]);
      } finally { await f.rollback(); }
    });
  } finally { await f.close(); }
});

test('partial physical issue closes honestly and leaves unused allocations unconsumed', async () => {
  const f=await createPressFixture(); const {db,ids}=f;
  try {
    await f.start();
    await db.exec('set session_replication_role = replica');
    await db.query("update foundry_billets set status='allocated' where id=any($1)",[ids.billets.slice(1)]);
    await db.exec('set session_replication_role = origin');
    await f.asUser("select public.complete_production_job_atomic($1,57,10,60,3,'Partial issue verified')",[ids.jobA],ids.production);
    assert.equal((await f.one('select status from production_jobs where id=$1',[ids.jobA])).status,'completed');
    assert.equal(Number((await f.one("select count(*) n from foundry_billets where production_job_id=$1 and status='allocated'",[ids.jobA])).n),3);
    assert.equal(Number((await f.one("select count(*) n from foundry_billets where production_job_id=$1 and status='consumed'",[ids.jobA])).n),1);
    await f.rollback();
  } finally { await f.close(); }
});
