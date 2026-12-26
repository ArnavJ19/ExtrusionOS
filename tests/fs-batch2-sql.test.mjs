import test from 'node:test';
import assert from 'node:assert/strict';
import { createCashFixture, cIds as i, nid, istDay } from '../scripts/lib/autopilot-batch3-fixture.mjs';
import { buildFsRoleChecks, fsPermissionMatrix, fsProtectedRelation } from '../scripts/lib/fs-permission-matrix.mjs';
import { roundHalfUp } from '../lib/calculations/pcda/rounding.ts';

test('FS-06 device revocation and authenticator reset are scoped and audited separately', async () => {
  const f = await createCashFixture();
  try {
    await f.start();
    const session = async (actor, aal = 'aal2') => {
      const id = f.nextId();
      await f.raw("insert into auth.sessions(id,user_id,aal,user_agent) values($1,$2,$3,'Synthetic device')", [id, actor, aal]);
      return id;
    };
    const owner = await session(i.owner);
    const staff = await session(i.accounts);
    const otherDevice = await session(i.accounts);
    const sales = await session(i.sales, 'aal1');
    const factor = f.nextId();
    await f.raw('insert into auth.mfa_factors(id,user_id) values($1,$2)', [factor, i.accounts]);

    const act = async (actor, device, sql, args = [], aal = 'aal2') => {
      const claims = { sub: actor, role: 'authenticated', session_id: device, aal };
      await f.db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims)]);
      try { return await f.asUser(sql, args, actor); }
      finally { await f.db.query("select set_config('request.jwt.claims','',true)"); }
    };
    const status = async (actor, device, aal = 'aal2') =>
      (await act(actor, device, 'select public.get_staff_session_status() status', [], aal))[0].status;
    const manage = async (actor, device, target, action, aal = 'aal2') =>
      (await act(actor, device, 'select public.manage_staff_account_security($1,$2,$3) receipt',
        [target, action, 'Approved staff security review'], aal))[0].receipt;
    const factors = async () => Number((await f.one('select count(*) n from auth.mfa_factors where user_id=$1', [i.accounts])).n);
    const denied = error => error.code === '42501';

    assert.equal(await status(i.accounts, staff), 'active');
    const devices = await act(i.accounts, staff, 'select * from public.list_staff_devices($1)', [i.accounts]);
    assert.equal(devices.length, 2);
    assert.equal(devices.filter(device => device.current_device).length, 1);
    assert.ok(devices.every(device => !Object.hasOwn(device, 'id')));
    await assert.rejects(() => act(i.sales, sales, 'select * from public.list_staff_devices($1)', [i.accounts], 'aal1'), denied);
    await assert.rejects(() => manage(i.sales, sales, i.accounts, 'sign_out_all', 'aal1'), denied);
    await assert.rejects(() => manage(i.owner, owner, i.foreign, 'reset_mfa'), denied);
    await assert.rejects(() => manage(i.owner, owner, i.owner, 'reset_mfa'), denied);

    assert.deepEqual(await manage(i.owner, owner, i.accounts, 'sign_out_all'), { sessions: 2, factors: 0 });
    assert.equal(await factors(), 1);
    for (const device of [staff, otherDevice]) {
      assert.equal(await status(i.accounts, device), 'revoked');
      await assert.rejects(() => act(i.accounts, device, 'select private.require_staff_session()'), denied);
    }
    assert.equal((await act(i.owner, owner, 'select * from public.list_staff_devices($1)', [i.accounts])).length, 0);

    const reverified = await session(i.accounts);
    assert.equal(await status(i.accounts, reverified), 'active');
    assert.deepEqual(await manage(i.owner, owner, i.accounts, 'reset_mfa'), { sessions: 1, factors: 1 });
    assert.equal(await factors(), 0);
    assert.equal(await status(i.accounts, reverified), 'revoked');
    assert.equal(await status(i.accounts, await session(i.accounts, 'aal1'), 'aal1'), 'mfa_required');

    const { rows: events } = await f.raw(`select action_type,previous_value,new_value from audit_logs_enterprise
      where company_id=$1 and entity_id=$2 and actor_user_id=$3 and action_type in ('staff_sign_out_all','staff_reset_mfa')
      order by action_type`, [i.company, i.accounts, i.owner]);
    assert.deepEqual(events.map(event => [event.action_type,event.previous_value.sessions,event.previous_value.authenticators ?? null,event.new_value.sessions]),
      [['staff_reset_mfa',1,1,0],['staff_sign_out_all',2,null,0]]);
  } finally {
    await f.rollback();
    await f.close();
  }
});

test('FS batch 2: all fifteen staff roles execute the denied-mutation and RPC matrix', { timeout: 300000 }, async () => {
  const f = await createCashFixture();
  try {
    await f.start();
    const identities = [];
    for (const [index, role] of fsPermissionMatrix.roles.entries()) {
      const id = nid(99800 + index);
      identities.push({ id, role });
      await f.seed('insert into auth.users(id,email) values($1,$2)', [id, `${role}@fs-matrix.invalid`]);
      // A dealer login works only with a dealership; without one every company rule refuses it (20261224700000).
      await f.seed('insert into app_users(id,company_id,full_name,email,role,is_active,dealer_id) values($1,$2,$3,$4,$3,true,$5)', [id, i.company, role, `${role}@fs-matrix.invalid`, role.startsWith('dealer_') ? nid(99899) : null]);
    }
    identities.push({ id: i.inactive, role: 'sales', active: false }, { id: i.foreign, role: 'owner' });
    await f.db.query(`insert into feature_flags(company_id,module_name,is_enabled)
      values($1,'ai_assistant',true),($2,'ai_assistant',true),($1,'report_builder',true),($2,'report_builder',true)
      on conflict (company_id,module_name) do update set is_enabled=true`, [i.company, i.foreignCompany]);
    await f.db.exec('commit');
    const directMutations = Object.values(fsPermissionMatrix.direct_mutations).flat().length;
    const readCommands = fsPermissionMatrix.rpc_reads.length;
    const writeCommands = fsPermissionMatrix.rpc_write_boundaries.length;
    assert.ok(directMutations >= 93 && readCommands >= 9 && writeCommands >= 7, "critical role coverage must retain the batch 5 baseline");
    assert.equal(identities.length, 17);
    const columns = new Map();
    for (const table of Object.keys(fsPermissionMatrix.direct_mutations)) {
      const relation = fsProtectedRelation(table);
      const row = await f.one(`select attname from pg_attribute where attrelid=$1::regclass and attnum>0
        and not attisdropped and attidentity='' and attgenerated='' order by attnum limit 1`, [relation]);
      columns.set(table, row.attname);
    }
    for (const identity of identities) {
      await f.start();
      try {
        const { sql, counts } = buildFsRoleChecks({ actor: identity, columns });
        await assert.doesNotReject(() => f.asUser(sql, [], identity.id), identity.role);
        assert.deepEqual(counts, {
          direct_mutation_refusals: directMutations,
          rpc_role_checks: readCommands,
          rpc_input_and_role_checks: writeCommands,
          row_visibility_checks: 0,
        }, identity.role);
      } finally {
        await f.rollback();
      }
    }
  } finally { await f.close(); }
});

test('FS batch 2: real history, source-key and authorization behavior', { timeout: 300000 }, async t => {
  const f=await createCashFixture();
  async function scenario(name, run) {
    await t.test(name,async()=>{await f.start();try {await run();} finally {await f.rollback();}});
  }
  try {
    await scenario('die and module commands derive identity, audit once, reject stale reviews and direct writes',async()=>{
      const payload={die_number:'FS2-SECURE-DIE',profile_id:i.profile2,ownership_type:'company_owned',die_status:'active',number_of_cavities:1,company_id:i.foreignCompany,created_by:i.foreign};
      const args=[nid(99730),payload];
      const id=(await f.asUser('select public.create_die_atomic($1,$2) id',args,i.productionManager))[0].id;
      assert.equal((await f.asUser('select public.create_die_atomic($1,$2) id',args,i.productionManager))[0].id,id);
      assert.deepEqual(await f.one('select company_id,created_by from dies where id=$1',[id]),{company_id:i.company,created_by:i.productionManager});
      assert.equal(Number((await f.one("select count(*) n from audit_logs where entity_id=$1 and action='die_created'",[id])).n),1);
      await assert.rejects(f.asUser('select public.create_die_atomic($1,$2)',[nid(99731),{...payload,die_status:'impossible'}],i.owner),/supported die status/i);
      await assert.rejects(f.asUser('select public.create_die_atomic($1,$2)',[nid(99732),payload],i.production),/Permission denied/i);
      await assert.rejects(f.asUser('select public.create_die_atomic($1,$2)',[args[0],{...payload,die_number:'CHANGED'}],i.owner),/different die details/i);
      const flag=(await f.asUser("select public.set_feature_flag('crm',true,false) result",[],i.owner))[0].result;
      assert.equal(flag.enabled_by,i.owner);assert.equal(flag.is_enabled,true);
      await assert.rejects(f.asUser("select public.set_feature_flag('crm',false,false)",[],i.admin),/changed after/i);
      await assert.rejects(f.asUser("select public.set_feature_flag('crm',false,true)",[],i.sales),/Only owner/i);
      await f.asUser("select public.set_feature_flag('crm',false,true)",[],i.admin);
    });
    await scenario('staff access reviews bind the entire current roster and refuse stale signatures',async()=>{
      const review=(await f.asUser('select public.get_staff_access_review() result',[],i.owner))[0].result;
      const request=nid(99735),note='Owner reviewed the complete synthetic staff access roster';
      await f.asUser('select public.sign_staff_access_review($1,$2,$3)',[request,review.hash,note],i.owner);
      await f.asUser('select public.sign_staff_access_review($1,$2,$3)',[request,review.hash,note],i.owner);
      assert.equal(Number((await f.one('select count(*) n from staff_access_reviews where id=$1',[request])).n),1);
      await f.asUser("select public.manage_staff_access($1,'deactivate',null,'Departure checked by the owner')",[i.sales],i.owner);
      await assert.rejects(f.asUser('select public.sign_staff_access_review($1,$2,$3)',[nid(99736),review.hash,note],i.owner),/Access changed/i);
      await assert.rejects(f.asUser('select public.sign_staff_access_review($1,$2,$3)',[nid(99737),review.hash,note],i.admin),/Only an owner/i);
      const page=(await f.asUser('select public.get_staff_access_review_page(1) result',[],i.owner))[0].result;
      assert.equal(page.users.length,10);assert.ok(page.user_count>10);
      assert.equal((await f.asUser('select id from staff_access_reviews where id=$1',[request],i.foreign)).length,0);
      await assert.rejects(f.raw('delete from staff_access_reviews where id=$1',[request]),/append-only/i);
    });
    await scenario('invitation resend rotates credentials and revoke is idempotent and company scoped',async()=>{
      await f.asUser('select public.ensure_staff_default_roles()',[],i.owner);
      const role=await f.one("select id from roles where company_id=$1 and role_key='sales'",[i.company]);
      const invite=nid(99740);
      await f.seed("insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at) values($1,$2,$3,'Synthetic invite','synthetic@fs.invalid',$4,$5,now()+interval '1 day')",[invite,i.company,role.id,'a'.repeat(64),i.owner]);
      const expiry=new Date(Date.now()+7*86400000).toISOString();
      await f.asUser("select public.manage_staff_invitation($1,'resend',$2,$3,$4)",[invite,'Reviewed the intended staff invitation','b'.repeat(64),expiry],i.owner);
      assert.equal((await f.one('select token_hash from invitations where id=$1',[invite])).token_hash,'b'.repeat(64));
      await assert.rejects(f.asUser("select public.manage_staff_invitation($1,'resend',$2,$3,$4)",[invite,'Reviewed the intended staff invitation','c'.repeat(64),expiry],i.owner),/30 seconds/i);
      await assert.rejects(f.asUser("select public.manage_staff_invitation($1,'revoke','Reviewed invitation removal')",[invite],i.admin),/Only an owner/i);
      await assert.rejects(f.asUser("select public.manage_staff_invitation($1,'revoke','Reviewed invitation removal')",[invite],i.foreign),/not found/i);
      await f.asUser("select public.manage_staff_invitation($1,'revoke','Reviewed invitation removal')",[invite],i.owner);
      await f.asUser("select public.manage_staff_invitation($1,'revoke','Reviewed invitation removal')",[invite],i.owner);
      assert.equal(Number((await f.one("select count(*) n from audit_logs where action='invitation_revoke' and entity_id=$1",[invite])).n),1);
      assert.equal((await f.one('select status from invitations where id=$1',[invite])).status,'revoked');
    });
    await scenario('production splits have exact keys and cannot over-plan the same order line',async()=>{
      const order=nid(99750),line=nid(99751);
      await f.confirmOrder({id:order,lines:[{id:line,kg:100}],number:'FS2-SPLIT-ORDER'});
      const plan={order_id:order,profile_id:i.profile2,die_id:i.die,source_record_id:order,source_line_id:line,status:'planned',planned_quantity_kg:60,pieces:10,length_per_piece_m:6,required_billet_count:0};
      const first=(await f.asUser('select public.save_production_job_atomic(null,$1,$2) id',[plan,[]],i.productionManager))[0].id;
      assert.equal(Number((await f.one('select planned_quantity_kg from production_job_lines where production_job_id=$1',[first])).planned_quantity_kg),60);
      await assert.rejects(f.asUser('select public.save_production_job_atomic(null,$1,$2)',[{...plan,planned_quantity_kg:41},[]],i.productionManager),/exceed.*order line/i);
      await f.asUser('select public.save_production_job_atomic(null,$1,$2)',[{...plan,planned_quantity_kg:40},[]],i.productionManager);
      assert.equal(Number((await f.one('select sum(planned_quantity_kg) kg from production_job_lines where order_item_id=$1',[line])).kg),100);
      await assert.rejects(f.raw('update production_jobs set source_line_id=$2 where id=$1',[first,nid(99759)]),/line|foreign|source/i);
      await assert.rejects(f.raw('update production_jobs set source_line_id=null where id=$1',[first]),/exact order line/i);
    });
    await scenario('stock events reconcile arithmetic, retain provisional opening evidence and fail atomically on drift',async()=>{
      const item=nid(99760);
      await f.seed("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock) values($1,$2,'FS2-STOCK','Synthetic packaging','packing_material','meter',100)",[item,i.company]);
      const post=async(delta,type,quantity)=>f.asOwnerFor(`with changed as (update inventory_items set current_stock=current_stock+$2 where id=$1 returning *)
        insert into inventory_movements(company_id,inventory_item_id,movement_type,quantity,unit,movement_date,created_by)
        select company_id,id,$3,$4,unit,current_date,$5 from changed returning id`,[item,delta,type,quantity,i.inventory],i.inventory);
      const movement=(await post(-5,'adjustment_out',5))[0].id;
      await post(2,'return_in',2);
      const account=await f.one('select id,observed_opening_quantity,opening_basis from stock_ledger_accounts where inventory_item_id=$1',[item]);
      assert.equal(Number(account.observed_opening_quantity),100);assert.equal(account.opening_basis,'observed_projection');
      assert.equal(Number((await f.one('select sum(quantity) kg from stock_movements where account_id=$1',[account.id])).kg),-3);
      await assert.rejects(f.raw('update stock_movements set quantity=1 where source_movement_id=$1',[movement]),/append-only|cannot be changed or deleted/i);
      // Phase 2: a balance change without a movement is refused at commit.
      await f.db.exec('savepoint p2_drift');
      await f.db.query('update inventory_items set current_stock=90 where id=$1',[item]);
      await assert.rejects(f.db.exec('set constraints fs_inventory_ledger_balance immediate'),/does not match the stock ledger/i);
      await f.db.exec('rollback to savepoint p2_drift; release savepoint p2_drift; set constraints fs_inventory_ledger_balance deferred');
      assert.equal(Number((await f.one('select current_stock from inventory_items where id=$1',[item])).current_stock),97);
      // The movement-backed postings above satisfy the same check.
      await f.db.exec('savepoint p2_ok; set constraints fs_inventory_ledger_balance immediate; set constraints fs_inventory_ledger_balance deferred; release savepoint p2_ok');
      // Drift recorded before that check existed (simulated with triggers off) is still contained and reported.
      await f.seed('update inventory_items set current_stock=90 where id=$1',[item]);
      await assert.rejects(post(-1,'adjustment_out',1),/ledger disagrees/i);
      assert.equal(Number((await f.one('select current_stock from inventory_items where id=$1',[item])).current_stock),90);
      const result=(await f.asUser("select public.get_stock_ledger_reconciliation(1,'FS2-STOCK') result",[],i.inventory))[0].result;
      assert.equal(result.rows[0].state,'balance_mismatch');assert.equal(Number(result.rows[0].ledger_balance),97);
    });
    await scenario('billet identity requires counted matching lots and makes linked laboratory holds reach allocation',async()=>{
      const legacy=nid(99770),lot=nid(99771),billet=nid(99772),lab=nid(99773);
      await f.seed(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status)
        values($1,$2,'FS2-PHYSICAL',$3,current_date,'6063','T5',1,7,178,1000,65.670,'received')`,[lot,i.company,i.vendor]);
      await f.seed(`insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
        values($1,$2,$3,'outsourced','FS2-BILLET',1,7,178,1000,'6063','T5',65.670,'cast')`,[billet,i.company,lot]);
      await f.seed(`insert into private.billet_batches(id,company_id,batch_number,supplier_id,alloy,temper,diameter_mm,length_mm,total_weight_kg,available_weight_kg,received_date,coa_document_url)
        values($1,$2,'FS2-LEGACY',$3,'6063','T5',178,1000,66,66,current_date,'https://example.invalid/synthetic-heat-certificate')`,[legacy,i.company,i.vendor]);
      await assert.rejects(f.asUser('select public.reconcile_billet_lot_identity($1,null,$2,$3)',[legacy,lot,'Source count and certificate reviewed'],i.inventory),/do not match/i);
      await f.seed('update private.billet_batches set total_weight_kg=65.670,available_weight_kg=65.670 where id=$1',[legacy]);
      const args=[legacy,lot,'Source count and certificate reviewed'];
      const linked=(await f.asUser('select public.reconcile_billet_lot_identity($1,null,$2,$3) id',args,i.inventory))[0].id;
      assert.equal((await f.asUser('select public.reconcile_billet_lot_identity($1,null,$2,$3) id',args,i.inventory))[0].id,linked);
      await assert.rejects(f.raw('update private.billet_batches set available_weight_kg=0 where id=$1',[legacy]),/historical/i);
      await f.seed("insert into lab_requests(id,company_id,request_number,sample_ref,material_kind,billet_batch_id,lab_vendor_id,tests,promised_date,status,created_by) values($1,$2,'FS2-LAB','FS2-SAMPLE','billet_batch',$3,$4,'[]',current_date+1,'requested',$5)",[lab,i.company,legacy,i.vendor,i.quality]);
      await assert.rejects(f.asOwnerFor("update foundry_billets set status='allocated',order_id=$2 where id=$1",[billet,i.order],i.productionManager),/linked laboratory/i);
    });
    await scenario('manual weighing requires an independent manager and approval expires when paired evidence changes',async()=>{
      const session=nid(99780),gross=nid(99781),tare=nid(99782),dispatch=nid(99783);
      await f.seed("insert into dispatches(id,company_id,dispatch_number,dispatch_date,order_id) values($1,$2,'FS2-WEIGH',current_date,$3)",[dispatch,i.company,i.order]);
      await f.seed("insert into weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,dispatch_id,instrument_ref,calibration_valid_until,tolerance_kg,status,gross_reading_id,tare_reading_id,net_kg,expected_kg,difference_kg,opened_by) values($1,$2,'FS2-WB','MH01AB1234','dispatch',$3,'SYNTHETIC SCALE',current_date+365,0,'paired',$4,$5,100,100,0,$6)",[session,i.company,dispatch,gross,tare,i.dispatch]);
      for(const [id,kind,weight] of [[gross,'gross',1000],[tare,'tare',900]])await f.seed("insert into weighing_readings(id,company_id,session_id,kind,weight_value,unit,weight_kg,read_at,source,stable,vehicle_registration_read,recorded_by) values($1,$2,$3,$4,$5,'kg',$5,now(),'manual',true,'MH01AB1234',$6)",[id,i.company,session,kind,weight,i.dispatch]);
      await assert.rejects(f.raw("update weighing_sessions set status='finalized' where id=$1",[session]),/independent manager approval/i);
      const evidence=(await f.asUser("select public.get_document_weighing_evidence('dispatch',$1) result",[dispatch],i.owner))[0].result;
      assert.equal(Number(evidence.net_kg),100);
      await assert.rejects(f.asUser('select public.approve_manual_weighing($1,$2,$3)',[session,evidence.source_hash,'Scale slip physically verified'],i.dispatch),/Only a responsible manager/i);
      await f.asUser('select public.approve_manual_weighing($1,$2,$3)',[session,evidence.source_hash,'Scale slip physically verified'],i.owner);
      await f.raw('update weighing_sessions set net_kg=101 where id=$1',[session]);
      await assert.rejects(f.raw("update weighing_sessions set status='finalized' where id=$1",[session]),/independent manager approval/i);
      await f.raw('update weighing_sessions set net_kg=100 where id=$1',[session]);
      await f.raw("update weighing_sessions set status='finalized' where id=$1",[session]);
      assert.equal((await f.one('select status from weighing_sessions where id=$1',[session])).status,'finalized');
    });
    await scenario('TypeScript and PostgreSQL agree on independent positive and negative half-tie arithmetic',async()=>{
      for(const [value,places] of [[1.005,2],[-1.005,2],[2.675,2],[0.0005,3],[-0.0005,3]]){
        const row=await f.one('select round($1::numeric,$2) value',[String(value),places]);assert.equal(roundHalfUp(value,places),Number(row.value));
      }
    });
    await scenario('business parents have RESTRICT instead of cascade; cancel preserves history',async()=>{
      const cascade=await f.one(`select count(*) n from pg_constraint where contype='f' and confdeltype='c'
        and confrelid in ('quotes'::regclass,'orders'::regclass,'production_jobs'::regclass,'foundry_batches'::regclass,
          'dispatches'::regclass,'invoices'::regclass,'payments'::regclass)`);
      assert.equal(Number(cascade.n),0);
      await assert.rejects(f.raw('delete from invoices where id=$1',[i.inv1]),/cannot be deleted|immutable|history/i);
      assert.equal(Number((await f.one('select count(*) n from invoices where id=$1',[i.inv1])).n),1);
    });
    await scenario('receipt amount stays immutable and a valid idempotent reversal appends its own fact',async()=>{
      const args=[i.inv1,{amount:123.45,payment_method:'cash',payment_date:istDay(),idempotency_key:nid(99701)}];
      const result=(await f.asUser('select public.record_payment_atomic($1,$2) result',args,i.accounts))[0].result;
      const id=result.payment_id;
      await assert.rejects(f.raw('update payments set amount=124 where id=$1',[id]),/immutable|receipt|payment/i);
      await assert.rejects(f.asUser('update payments set amount=124 where id=$1',[id],i.owner),/permission denied/i);
      const reversal=[id,'Cash receipt entered against the wrong document',nid(99702)];
      await f.asUser('select public.reverse_payment_atomic($1,$2,$3)',reversal,i.accounts);
      await f.asUser('select public.reverse_payment_atomic($1,$2,$3)',reversal,i.accounts);
      const recorded=await f.one('select amount,payment_id,reversed_by,reason from payment_reversals where payment_id=$1',[id]);
      assert.equal(Number(recorded.amount),123.45);
      assert.equal(recorded.payment_id,id);
      assert.equal(recorded.reversed_by,i.accounts);
      assert.equal(Number((await f.one('select count(*) n from payment_reversals where payment_id=$1',[id])).n),1);
      assert.equal(Number((await f.one('select amount_paid from invoices where id=$1',[i.inv1])).amount_paid),0);
      await assert.rejects(f.raw('delete from payment_reversals where payment_id=$1',[id]),/append-only/i);
      assert.equal((await f.asUser('select id from payment_reversals',[],i.dealer)).length,0);
      assert.equal((await f.asUser('select id from payment_reversals',[],i.foreign)).length,0);
    });
    await scenario('a goods invoice acquires exact generated packed keys; charges have no false bundle',async()=>{
      const order=nid(99710),line=nid(99711),dispatch=nid(99712),packed=nid(99713);
      await f.confirmOrder({id:order,lines:[{id:line,kg:100}],number:'FS2-KEY-ORDER'});
      await f.packDispatch({id:dispatch,order,lines:[{id:packed,item:line,kg:25,rate:300}]});
      await f.gateOut(dispatch);
      const args=[null,{order_id:order,dispatch_id:dispatch,customer_id:i.customer2,invoice_date:istDay(),status:'generated',place_of_supply_state_code:'27'},
        [{source_record_id:dispatch,source_line_id:packed,order_item_id:line,profile_id:i.profile2,quantity:25,unit_rate:300,line_total:7500,gst_percent:18,line_kind:'goods'}],true];
      const invoice=(await f.asUser('select public.save_invoice_atomic($1,$2,$3,$4) id',args,i.accounts))[0].id;
      await f.immediate();
      const row=await f.one('select packing_list_item_id,packing_dispatch_id,quantity,line_total from invoice_items where invoice_id=$1 and line_kind=\'goods\'',[invoice]);
      assert.equal(row.packing_list_item_id,packed);
      assert.equal(row.packing_dispatch_id,dispatch);
      assert.equal(Number(row.quantity),25);
      assert.equal(Number(row.line_total),7500);
      await assert.rejects(f.raw('delete from packing_list_items where id=$1',[packed]),/foreign key|invoice|packing/i);
      await assert.rejects(f.asUser('select public.save_invoice_atomic($1,$2,$3,$4)',[null,args[1],[{...args[2][0],quantity:26,line_total:7800}],true],i.accounts));
      const health=(await f.asUser('select public.get_fs_invoice_link_health(1,\'\') result',[],i.accounts))[0].result;
      assert.equal(health.total,0);
      await assert.rejects(f.asUser('select public.get_fs_invoice_link_health(1,\'\')',[],i.production),/Only accounts/i);
    });
  } finally {await f.close();}
});
