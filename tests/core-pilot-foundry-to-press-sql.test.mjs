import assert from "node:assert/strict";
import test from "node:test";
import { createPressFixture, pIds as ids, nid, istDay } from "../scripts/lib/autopilot-batch2-fixture.mjs";

// Use the same payload shape as the operational heat form. Fixture readings
// and procedure values are synthetic and are not factory operating parameters.
const heatPlan = {
  charge_basis: "weighed", furnace_number: "F-CORE-03", batch_sequence: 8010, alloy: "6063", temper: "T5",
  production_date: istDay(0), billet_length_mm: 900, billet_diameter_mm: 177.8, billet_diameter_inch: 7,
  billet_count: 4, scrap_percentage: 100, external_aluminium_percentage: 0, furnace_efficiency_percent: 95,
  scrap_id: null, external_source_id: null, status: "planned",
};

test("core pilot scenario 3: weighed heat, approved chemistry and release preserve a single billet lot identity", { timeout: 180000 }, async t => {
  const f = await createPressFixture();
  t.after(() => f.close());
  await f.start();
  const call = async (sql, args = [], actor = ids.productionManager) => (await f.asUser(sql, args, actor))[0];
  const create = () => call("select public.save_foundry_record('heat',$1,null,null,$2) id", [nid(8200), heatPlan]);
  const { id: heat } = await create();
  assert.equal((await create()).id, heat);
  const priv = await f.one("select has_table_privilege('authenticated','public.foundry_batches','update') can_update");
  assert.equal(priv.can_update, false);
  await assert.rejects(call("update public.foundry_batches set status='ready' where id=$1", [heat]), { code: "42501" });
  const row = () => f.one("select status,charge_basis,updated_at::text as version from foundry_batches where id=$1", [heat]);
  assert.equal((await row()).charge_basis, "weighed");
  assert.equal((await row()).status, "planned");
  const saveHeat = async (status, actor = ids.productionManager) => call("select public.save_foundry_record('heat',$1,$2,$3,$4) id",
    [f.nextId(), heat, (await row()).version, { status }], actor);
  await assert.rejects(saveHeat("cast"), /post a weighed charge sheet/i);
  await assert.rejects(saveHeat("cast", ids.sales), { code: "42501" });

  const { id: scrap } = await call("select public.save_foundry_record('scrap',$1,null,null,$2) id", [f.nextId(), {
    scrap_source: "in_house", weight_kg: 250, scrap_quality: "clean", alloy: "6063", status: "available", origin_reference: "Synthetic opening scrap",
  }]);
  await call("select public.record_foundry_lot_assay('scrap',$1,$2,$3) id", [scrap, { Si: 0.5 }, "Synthetic lot certificate"], ids.owner);
  await call("select public.approve_metal_balance_tolerance('melting',0.1,0,'Synthetic melt tolerance for fixtures')", [], ids.owner);
  const lines = [{ kind: "scrap", lot_id: scrap, kg: 250, reference: "Synthetic scale ticket CORE-03" }];
  const { result: preview } = await call("select public.foundry_charge_sheet($1,$2) result", [heat, lines]);
  const post = () => call("select public.foundry_charge_sheet($1,$2,$3,$4) result", [heat, lines, nid(8201), preview.fingerprint]);
  assert.equal((await post()).result.charged_kg, 250);
  assert.equal((await post()).result.posted, true);
  assert.equal((await row()).status, "melting");
  await saveHeat("cast");
  await assert.rejects(call("select public.record_measured_foundry_cast($1,4,240,0,8,3,'','Synthetic scale')", [heat]), /exceed the charge/i);
  await call("select public.record_measured_foundry_cast($1,4,240,0,8,2,'','Synthetic scale') id", [heat]);
  const cast = await f.one("select charged_kg,measured_good_weight_kg,dross_kg,melt_loss_kg,unexplained_kg from foundry_cast_results where foundry_batch_id=$1", [heat]);
  assert.deepEqual(Object.values(cast).map(Number), [250, 240, 8, 2, 0]);
  const { id: chemistry } = await call("select public.record_foundry_chemistry_test($1,'cast',$2,'pass',$3) id", [heat, { Si: 0.5 }, "Synthetic cast sample"], ids.quality);
  await assert.rejects(call("select public.approve_foundry_chemistry_test($1)", [chemistry], ids.quality), /different (person|quality user)/i);
  await call("select public.approve_foundry_chemistry_test($1)", [chemistry], ids.owner);
  await assert.rejects(saveHeat("ready"), /homogenising run/i);

  const oven = nid(8210), recipe = nid(8211);
  // Approved fixture master data only. The actual run observations and review
  // below use staff commands, with all operational guards active.
  await f.db.query("insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,'Synthetic oven','aging_oven','active',true)", [oven, ids.company]);
  await f.db.query(`insert into treatment_recipes(id,company_id,recipe_code,revision,name,process,alloys,target_temper,temp_min_c,temp_max_c,soak_min_minutes,soak_max_minutes,min_readings,status,created_by,approved_by,approved_at)
    values($1,$2,'synthetic_heat',1,'Synthetic procedure','homogenising',array['6063'],'T5',510,550,30,60,2,'approved',$3,$4,now())`, [recipe, ids.company, ids.quality, ids.owner]);
  const sampleAt = minutesAgo => new Date(Date.now() - minutesAgo * 60000).toISOString();
  const started = sampleAt(50);
  const { id: run } = await call("select public.load_foundry_homogenising($1,$2,$3,$4,$5) id", [heat, recipe, oven, started, "Synthetic run sheet"], ids.production);
  await call("select public.observe_foundry_homogenising($1,$2,$3,$4)", [run, sampleAt(45), 535, "Synthetic temperature 1"], ids.production);
  await call("select public.observe_foundry_homogenising($1,$2,$3,$4)", [run, sampleAt(10), 538, "Synthetic temperature 2"], ids.production);
  await call("select public.close_foundry_homogenising($1,'end',$2,'')", [run, sampleAt(5)], ids.production);
  await assert.rejects(call("select public.close_foundry_homogenising($1,'release',null,$2)", [run, "Synthetic review"], ids.production), { code: "42501" });
  await call("select public.close_foundry_homogenising($1,'release',null,$2)", [run, "Synthetic independent quality review"], ids.quality);
  await saveHeat("ready");
  assert.equal((await row()).status, "ready");
  const billets = (await f.db.query("select id,measured_weight_kg,status from foundry_billets where company_id=$1 and foundry_batch_id=$2 order by billet_number", [ids.company, heat])).rows;
  assert.deepEqual(billets.map(b => [Number(b.measured_weight_kg), b.status]), Array.from({ length: 4 }, () => [60, "cast"]));
  assert.equal((await f.one("select count(*)::int n from foundry_charge_sheets where company_id=$1 and heat_id=$2", [ids.company, heat])).n, 1);
  assert.ok((await f.one("select count(*)::int n from audit_logs where company_id=$1 and entity_id=$2 and action='foundry_record_updated'", [ids.company, heat])).n >= 2);

  await t.test("the newly cast billets supply a real partial press run and its finished bundle", async () => {
    const press = nid(8220), die = nid(8221), profile = nid(8223);
    // Synthetic compatible machine and die masters. The new order, allocation,
    // slot release, issue and press output are all real staff transactions.
    await f.db.query("insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,drawing_approval_status,billet_diameter_required_inch,pieces_per_bundle) values($1,$2,'CORE-03','Synthetic section',0.95,'6063','T5','approved',7,10)", [profile, ids.company]);
    await f.db.query("insert into machines(id,company_id,machine_name,machine_type,status,is_active,press_capacity_ton) values($1,$2,'Synthetic shared test press','extrusion_press','active',true,1500)", [press, ids.company]);
    await f.db.query("insert into dies(id,company_id,die_number,profile_id,die_status,die_type,billet_diameter_required_inch) values($1,$2,'D-CORE-03',$3,'active','solid',7)", [die, ids.company, profile]);
    const { id: order } = await call("select public.create_direct_order_atomic($1,$2,$3) id", [
      { customer_id: ids.customer, order_date: istDay(0), priority: "normal" },
      [{ profile_id: profile, quantity_pieces: 260, length_per_piece_m: 6, expected_section_weight_kg_per_m: 0.95,
        net_rate: 250, gst_percent: 18, hsn_code: "760421", finishing_type: "mill_finish" }], f.nextId(),
    ], ids.owner);
    const { id: orderLine } = await f.one("select id from order_items where order_id=$1", [order]);
    const billetIds = billets.map(b => b.id);
    const allocate = (billetId, actor = ids.productionManager) => call("select public.allocate_billet_to_order($1,$2)", [billetId, order], actor);
    await assert.rejects(allocate(billetIds[0], ids.sales), { code: "42501" });
    for (const billetId of billetIds) {
      const state = await f.one("select status,order_id from foundry_billets where id=$1", [billetId]);
      if (state.status === "cast") await allocate(billetId);
      else assert.deepEqual(state, { status: "allocated", order_id: order });
    }
    const { id: job } = await call("select public.save_production_job_atomic(null,$1,$2::uuid[]) id", [{
      order_id: order, profile_id: profile, die_id: die, machine_id: press,
      source_record_id: order, source_line_id: orderLine, status: "planned", planned_quantity_kg: 228,
      pieces: 40, length_per_piece_m: 6, required_billet_count: 4,
    }, billetIds]);
    await f.db.query(`insert into factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by)
      values($1,$2,extract(isodow from private.ist_today()),'Synthetic shift','00:00','23:59',500,$3)`, [ids.company, press, ids.owner]);
    const { id: slot } = await call("select public.save_production_schedule_slot_atomic(null,$1) id", [{
      production_job_id: job, machine_id: press, planned_start_at: `${istDay(0)}T09:00:00+05:30`, planned_end_at: `${istDay(0)}T11:00:00+05:30`,
      shift: "Synthetic shift", sequence_number: 0, capacity_kg: 228, status: "scheduled",
    }]);
    await call("select public.release_production_schedule_slot_atomic($1)", [slot]);
    await assert.rejects(call("select public.transition_production_job_atomic($1,'in_progress',null)", [job], ids.production), /issue.*billet/i);
    const issue = () => call("select public.issue_production_billets($1,$2::uuid[]) n", [job, billetIds], ids.productionManager);
    assert.equal((await issue()).n, 4);
    await assert.rejects(issue(), /allocated/i);
    await call("select public.transition_production_job_atomic($1,'in_progress',null)", [job], ids.production);
    const session = nid(8222);
    await f.db.query("insert into workstation_sessions(id,company_id,operator_id,machine_id,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [session, ids.company, ids.production, press]);
    for (const [index, offset] of [8, 6, 4, 2].entries()) {
      const push = { id: nid(8230 + index), session_id: session, job_id: job, client_at: sampleAt(offset) };
      assert.equal((await f.press("push", push, ids.production)).state, "recorded");
      assert.equal((await f.press("push", push, ids.production)).state, "replayed");
    }
    const pressInput = (await f.db.query("select billet_id,billet_kg from production_push_events where production_job_id=$1 and kind='push' order by seq", [job])).rows;
    assert.deepEqual(new Set(pressInput.map(row => row.billet_id)), new Set(billetIds));
    assert.equal(pressInput.reduce((sum, item) => sum + Number(item.billet_kg), 0), 240);
    assert.equal((await f.press("expected", { job_id: job }, ids.production)).state, "ready");
    const proposal = await f.one("select id from proposals where proposal_type='production.expected_output' and target_key=$1 and status='open'", [job]);
    await f.call("ap_proposals", "decide", { id: proposal.id, decision: "accept" }, ids.production);
    const made = await f.one("select status,actual_quantity_kg,actual_pieces from production_jobs where id=$1", [job]);
    assert.deepEqual([made.status, Number(made.actual_quantity_kg), Number(made.actual_pieces)], ["completed", 228, 40]);
    assert.equal(Number((await f.one("select sum(weight_kg) kg from production_scrap_lines where production_job_id=$1", [job])).kg), 12);
    assert.equal((await f.one("select count(*)::int n from production_billet_issues where production_job_id=$1 and billet_id=any($2)", [job, billetIds])).n, 4);
    assert.equal((await f.one("select count(*)::int n from foundry_billets where foundry_batch_id=$1 and production_job_id=$2 and status='consumed'", [heat, job])).n, 4);

    const tag = nid(8240), wrapper = nid(8241), central = nid(8242), inspection = nid(8243);
    const observation = { id: tag, order_id: order, source_kind: "production", source_line_id: job,
      bundle_number: "BUNDLE-CORE-03", number_of_pieces: 10, net_length_m: 60, gross_weight_kg: 58, tare_weight_kg: 1 };
    const recordBundle = (actor = ids.owner) => call("select public.physical_bundle_command('bundle.record',$1) result", [observation], actor);
    await assert.rejects(recordBundle(ids.sales), { code: "42501" });
    await call("select public.save_quality_inspection($1,null,null,$2)", [inspection, {
      production_job_id: job, profile_id: profile, batch_number: "CORE-03-QC", quantity_checked_kg: 228,
      status: "approved", surface_finish_ok: true, inspection_date: new Date().toISOString(),
    }], ids.quality);
    const packing = await f.one("select id from packaging_jobs where company_id=$1 and production_job_id=$2", [ids.company, job]);
    // Opening-count master evidence, representing independently checked wrapping stock.
    await f.db.exec("savepoint pilot_opening_master; set local session_replication_role=replica");
    try {
      await f.db.query("insert into packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate) values($1,$2,'CORE-03-WRAP','Synthetic film','stretch_film','meter',100,1)", [wrapper, ids.company]);
      await f.db.query("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock) values($1,$2,'PKG-CORE-03-WRAP','Synthetic film','packing_material','meter',100)", [central, ids.company]);
      await f.db.exec("set local session_replication_role=origin; release savepoint pilot_opening_master");
    } catch (error) {
      await f.db.exec("rollback to savepoint pilot_opening_master; release savepoint pilot_opening_master");
      throw error;
    }
    await call("select public.save_packaging_job_atomic($1,$2,$3::jsonb) id", [packing.id, {
      order_id: order, production_job_id: job, status: "completed", pieces: 40, profile_weight_kg: 228, profile_length_m: 240,
    }, JSON.stringify([{ material_id: wrapper, quantity_required: 1 }])], ids.production);
    assert.equal(Number((await f.one("select current_stock from inventory_items where id=$1", [central])).current_stock), 99);
    await recordBundle();
    await recordBundle();
    const bundled = await f.one("select order_id,source_line_id,bundle_number,gross_weight_kg-tare_weight_kg as kg from prepared_physical_bundles where id=$1", [tag]);
    assert.deepEqual([bundled.order_id, bundled.source_line_id, bundled.bundle_number, Number(bundled.kg)], [order, job, observation.bundle_number, 57]);
    const trace = (await call("select public.get_metal_trace('heat',$1::text) result", [heat], ids.quality)).result;
    const tracedBundle = trace.rows.find(item => item.bundle_id === tag);
    assert.ok(tracedBundle, "the heat's forward trace includes the exact prepared bundle");
    assert.ok(tracedBundle.jobs.some(item => item.sources.some(source => source.heat_id === heat)), "the bundle resolves the original cast heat");
    await assert.rejects(call("select public.get_metal_trace('heat',$1::text) result", [heat], ids.foreign), /does not identify one company record/i);
  });
});
