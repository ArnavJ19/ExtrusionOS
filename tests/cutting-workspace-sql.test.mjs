import test from 'node:test';import assert from 'node:assert/strict';import {createFactoryUpgradeFixture,cid} from '../scripts/lib/factory-upgrade-fixture.mjs';import {cuttingResultSchema} from '../lib/workflow/cutting-workspace.ts';import {balanceExplanationSchema} from '../lib/inventory/stock-balance.ts';
let f,line;const rule={name:'Saw review',saw_kerf_mm:3,trim_end_mm:0,cut_allowance_mm:0,min_remnant_mm:500};
test.before(async()=>{f=await createFactoryUpgradeFixture();const order=(await f.db.query('select create_direct_order_atomic($1,$2,$3) id',[{customer_id:f.ids.customer,order_date:'2026-10-29',priority:'normal'},[{profile_id:f.ids.profile,quantity_pieces:4,length_per_piece_m:2,expected_section_weight_kg_per_m:.8,net_rate:250,gst_percent:18,hsn_code:'760421',finishing_type:'mill_finish'}],cid(1000)])).rows[0].id;line=(await f.db.query('select id from order_items where order_id=$1',[order])).rows[0].id;});test.after(async()=>f?.close());
const run=async(c,p)=>cuttingResultSchema.parse(await f.command('cutting_workspace_command',c,p));const inputs=()=>run('inputs.load',{order_item_id:line,rule_id:cid(1001),page:1});
test('93: rules need an independent reviewer before generating cutting inputs',async()=>{await run('rule.create',{id:cid(1001),rule});await assert.rejects(inputs(),/independently approved/);await assert.rejects(run('rule.approve',{id:cid(1001)}),/Another authorized reviewer/);await f.actor(f.ids.admin);await run('rule.approve',{id:cid(1001)});await f.actor();assert.equal((await inputs()).remaining_pieces,4);});
test('93: planning creates no remnant stock; changed sources and bad actuals roll back',async()=>{const before=await inputs(),source=before.stock.find(s=>s.id===f.ids.batch);assert.equal((await f.db.query("select count(*)::int n from profile_stock_batches where origin_type='cutting_remnant'")).rows[0].n,0);
  const payload={id:cid(1002),order_item_id:line,rule_id:cid(1001),batch_id:f.ids.batch,page:1,fingerprint:source.fingerprint,cut_count:2,output_weight_kg:3.2,remnant_mm:1994,remnant_weight_kg:1.595,waste_mm:6,scrap_weight_kg:.005};
  await assert.rejects(run('cut.record',{...payload,output_weight_kg:4}),/do not reconcile/);assert.equal(Number((await f.db.query('select total_weight_kg from profile_stock_batches where id=$1',[f.ids.batch])).rows[0].total_weight_kg),960);
  await f.db.query("update profile_stock_batches set location='Changed source' where id=$1",[f.ids.batch]);await assert.rejects(run('cut.record',payload),/source or demand changed/);
});
test('93: actual usage consumes one bar once and retains measured QC-held output/remnant lineage',async()=>{const source=(await inputs()).stock.find(s=>s.id===f.ids.batch),payload={id:cid(1003),order_item_id:line,rule_id:cid(1001),batch_id:f.ids.batch,page:1,fingerprint:source.fingerprint,cut_count:2,output_weight_kg:3.2,remnant_mm:1994,remnant_weight_kg:1.595,waste_mm:6,scrap_weight_kg:.005};
  const first=await run('cut.record',payload),second=await run('cut.record',payload);assert.equal(first.output_batch_id,second.output_batch_id);assert.equal(second.replayed,true);
  const child=(await f.db.query('select * from profile_stock_batches where id=$1',[first.remnant_batch_id])).rows[0];assert.equal(child.origin_type,'cutting_remnant');assert.equal(child.qc_status,'on_hold');assert.equal(Number(child.piece_length_m),1.994);assert.equal(child.origin_reference,cid(1003));
  const balance=balanceExplanationSchema.parse(await f.command('profile_stock_balance_command','balance.explain',{batch_id:f.ids.batch}));assert.equal(balance.on_hand.weight_kg,955.2);assert.equal(balance.net_withdrawn.weight_kg,-4.8);assert.equal(balance.before_recorded_withdrawals.weight_kg,960);assert.equal(balance.withdrawals[0].kind,'cutting');
  const movements=(await f.db.query(`select movement_type,quantity::float8 kg,quantity_pieces::int pieces,length_m::float8 metres
    from public.stock_movements where source_type='cutting_run' and source_id=$1 order by movement_type`,[payload.id])).rows;
  assert.deepEqual(movements,[
    {movement_type:'cutting_input',kg:-4.8,pieces:-1,metres:-6},
    {movement_type:'cutting_output',kg:3.2,pieces:2,metres:4},
    {movement_type:'cutting_remnant',kg:1.595,pieces:1,metres:1.994},
    {movement_type:'scrap_receipt',kg:.005,pieces:0,metres:0}
  ]);
  assert.equal((await inputs()).remaining_pieces,2);await assert.rejects(run('cut.record',{...payload,cut_count:1}),/different observations/);
});

test("FS-64 posts a below-minimum remainder as weighed scrap on the same cutting run", async () => {
  const ruleId = cid(1004);
  const runId = cid(1005);
  await run("rule.create", { id: ruleId, rule: { ...rule, name: "Short-length cut", min_remnant_mm: 2000 } });
  await f.actor(f.ids.admin);
  await run("rule.approve", { id: ruleId });
  await f.actor();
  const input = await run("inputs.load", { order_item_id: line, rule_id: ruleId, page: 1 });
  const source = input.stock.find(stock => stock.id === f.ids.batch);
  assert.ok(source);
  const posted = await run("cut.record", {
    id: runId, order_item_id: line, rule_id: ruleId, batch_id: source.id, fingerprint: source.fingerprint, page: 1,
    cut_count: 2, output_weight_kg: 3.2, remnant_mm: 1994, remnant_weight_kg: 1.595, waste_mm: 6, scrap_weight_kg: 0.005,
  });
  assert.equal(posted.remnant_batch_id, null);
  const scrap = (await f.db.query(`select id,available_weight_kg from foundry_aluminium_scrap where cutting_run_id=$1`, [runId])).rows;
  assert.equal(scrap.length, 1);
  assert.equal(Number(scrap[0].available_weight_kg), 1.6);
  const yard = (await f.db.query(`select quantity_kg from scrap_stock_movements where lot_id=$1 and movement='generated'`, [scrap[0].id])).rows;
  assert.deepEqual(yard.map(row => Number(row.quantity_kg)), [1.6]);
  const movement = (await f.db.query(`select m.quantity,a.material_id from stock_movements m
    join stock_ledger_accounts a on (a.company_id,a.id)=(m.company_id,m.account_id)
    where m.source_type='cutting_actual_runs' and m.source_id=$1 and a.material_kind='scrap'`, [runId])).rows;
  assert.equal(movement.length, 1);
  assert.equal(movement[0].material_id, scrap[0].id);
  assert.equal(Number(movement[0].quantity), 1.6);
});
