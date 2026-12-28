import { istAt, istDay } from "./autopilot-batch10-fixture.mjs";
import { ids as i } from "./fs-batch4-fixture.mjs";

// Synthetic costing scenario for the Cost, KPIs and management reporting workstream (FS-12/38/74/77/123/132/133).
// Every number below is worked out by hand in tests/fs-cost-kpi-reporting-sql.test.mjs. Yesterday (IST) on one press:
//   Job A: 900 kg out, 1000 kg billet (600 kg from a purchased lot at INR 250/kg, 400 kg cast in-house at the approved
//          INR 245/kg billet rate), 5 pushes 15 minutes apart = 4500 s, die INR 1,20,000 over 60 t, 12 packing units at
//          INR 20, 50 kg recoverable + 10 kg unrecoverable scrap, freight INR 5,000 billed, INR 1,000 other cost (ex GST),
//          order invoiced INR 3,00,000 less a INR 10,000 credit note, from a quotation line costed at 1000 kg.
//   Job B: 300 kg out, 330 kg billet on the job record, 2 pushes = 1200 s, a die with no cost (cost incomplete).
//   One electricity reading for the press that day: 500 kWh, INR 4,000, shared 4500 : 1200 by press time.
export async function seedCosting(f, { press: pressId = null } = {}) {
  const day = istDay(-1);
  const press = pressId ?? await f.press({ name: "Press 2 (1800 T)", code: "P2" });
  const dieA = f.next(), dieB = f.next();
  await f.seed(`insert into dies(id,company_id,die_number,profile_id,die_type,die_status,die_cost,die_life_tons,ownership_type) values
    ($1,$3,'D-FS12-A',$4,'solid','active',120000,60,'company_owned'),($2,$3,'D-FS12-B',$4,'solid','active',null,null,'company_owned')`, [dieA, dieB, i.company, i.profile2]);

  // Quotation line the order came from (estimate).
  const quote = await f.quote({ status: "customer_approved", kg: 1000, value: 320000, daysAgo: 12 });
  const qitem = (await f.db.query("select id from quote_items where quote_id=$1", [quote])).rows[0].id;
  const a = await f.order({ kg: 900 });
  await f.seed("update orders set quote_id=$2, order_number=$3 where id=$1", [a.order, quote, "SO-FS12-A"]);
  await f.seed("update order_items set quote_item_id=$2 where id=$1", [a.line, qitem]);
  await f.seed(`insert into order_quote_snapshots(order_id,company_id,quote_id,revision_number,quote_snapshot,line_snapshots) values($1,$2,$3,1,(select to_jsonb(q) from quotes q where q.id=$3),$4)`, [a.order, i.company, quote,
    JSON.stringify([{ id: qitem, quote_id: quote, total_weight_kg: 1000, raw_material_cost: 240000, conversion_cost: 40000, finishing_cost: 0, die_amortization_amount: 2000, packing_charge: 500,
      transport_charge: 4000, other_charges: 0, line_total_before_gst: 320000, expected_recovery_percent: 92, scrap_allowance_percent: 6 }])]);
  const b = await f.order({ kg: 300 });
  await f.seed("update orders set order_number=$2 where id=$1", [b.order, "SO-FS12-B"]);

  const jobA = f.next(), jobB = f.next();
  const done = istAt(-1, "18:00");
  await f.seed(`insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,die_id,machine_id,status,planned_date,planned_quantity_kg,actual_quantity_kg,input_billet_weight,completed_at,job_number)
    values($1,$2,$3,$4,$5,$6,$7,'completed',$8,900,900,null,$9,'JOB-FS12-A'),($10,$2,$11,$12,$5,$13,$7,'completed',$8,300,300,330,$9,'JOB-FS12-B')`,
    [jobA, i.company, a.order, a.line, i.profile2, dieA, press, day, done, jobB, b.order, b.line, dieB]);
  // Billets issued to job A: one purchased lot with a price, one cast in-house.
  const lot = f.next();
  await f.seed(`insert into outsourced_billet_batches(id,company_id,batch_number,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,price_per_kg,received_date,status)
    values($1,$2,'OB-FS12-1','6063','T5',10,7,177.8,800,600,250,$3,'received')`, [lot, i.company, istDay(-10)]);
  await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,outsourced_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,measured_weight_kg,production_job_id,status,source_type)
    values($1,$2,null,$3,'BL-FS12-1',1,7,177.8,800,'6063','T5',605,600,$4,'consumed','outsourced'),($5,$2,$6,null,'BL-FS12-2',2,7,177.8,800,'6063','T5',402,400,$4,'consumed','in_house')`,
    [f.next(), i.company, lot, jobA, f.next(), f.next()]);
  // Pushes: A 10:00-11:00 every 15 minutes (4 gaps of 900 s + mean 900 s); B 12:00 and 12:10 (600 s + 600 s).
  await f.pushes({ job: jobA, machine: press, die: dieA, at: ["10:00", "10:15", "10:30", "10:45", "11:00"].map(t => istAt(-1, t)) });
  await f.pushes({ job: jobB, machine: press, die: dieB, at: ["12:00", "12:10"].map(t => istAt(-1, t)) });
  // Scrap on A: 50 kg butt end (recoverable), 10 kg unrecoverable.
  const scrap = f.next();
  await f.seed("insert into scrap_records(id,company_id,production_job_id,profile_id,scrap_type,weight_kg,recorded_date) values($1,$2,$3,$4,'process_scrap',60,$5)", [scrap, i.company, jobA, i.profile2, day]);
  await f.seed(`insert into production_scrap_lines(company_id,scrap_record_id,production_job_id,category,weight_kg,recoverable) values($1,$2,$3,'butt_end',50,true),($1,$2,$3,'unrecoverable_loss',10,false)`, [i.company, scrap, jobA]);
  // Packing: 100 units bought for INR 2,000 (INR 20 each); 15 issued, 3 restored.
  const material = f.next(), pack = f.next();
  await f.seed("insert into packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate) values($1,$2,'PK-FS12','Stretch film','stretch_film','roll',85,1)", [material, i.company]);
  await f.seed(`insert into packaging_material_purchases(company_id,purchase_number,material_id,vendor_id,received_date,quantity,unit,rate,base_amount,total_amount) values($1,'PMP-FS12',$2,$3,$4,100,'roll',20,2000,2360)`,
    [i.company, material, i.vendor, istDay(-20)]);
  await f.seed("insert into packaging_jobs(id,company_id,packaging_number,order_id,production_job_id,status) values($1,$2,'PK-FS12-1',$3,$4,'completed')", [pack, i.company, a.order, jobA]);
  await f.seed("insert into packaging_material_movements(company_id,packaging_job_id,material_id,movement_type,quantity) values($1,$2,$3,'issue',15),($1,$2,$3,'restore',3)", [i.company, pack, material]);
  // Freight on A's dispatch (billed INR 5,000 over a chosen INR 5,400) and another cost booked to the job (INR 1,180 incl. INR 180 GST).
  const dispatch = f.next();
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles,actual_dispatched_at) values($1,$2,$3,'DC-FS12-A',private.business_today(),'dispatched',900,3,now())",
    [dispatch, i.company, a.order]);
  await f.seed(`insert into freight_decisions(company_id,target_kind,target_id,status,decision,weight_kg,proposed_amount,chosen_amount,billed_amount,billed_source,billed_at,decided_by) values($1,'dispatch',$2,'current','accepted',900,5400,5400,5000,'entered',now(),$3)`,
    [i.company, dispatch, i.owner]);
  await f.seed(`insert into expense_ledger(company_id,expense_number,expense_category,description,total_amount,tax_amount,approval_status,source_record_id,created_by,invoice_date,currency)
    values($1,'EXP-FS12-1','repairs','Die polishing for JOB-FS12-A',1180,180,'approved',$2,$3,$4,'INR')`, [i.company, jobA, i.accounts2, day]);
  // Revenue: INR 3,00,000 invoiced on A's order, INR 10,000 credited.
  const invoice = f.next();
  await f.seed(`insert into invoices(id,company_id,customer_id,order_id,dispatch_id,invoice_number,invoice_date,due_date,status,subtotal,tax_total,grand_total,amount_paid,issued_at)
    values($1,$2,$3,$4,$5,'OMX/26-27/FS12',private.business_today(),private.business_today()+30,'sent',300000,54000,354000,0,now())`, [invoice, i.company, i.customer2, a.order, dispatch]);
  await f.seed(`insert into credit_notes(company_id,invoice_id,dispatch_id,credit_note_number,credit_date,reason,subtotal,tax_total,grand_total,status,idempotency_key)
    values($1,$2,$3,'CN-FS12-1',private.business_today(),'Short length',10000,1800,11800,'issued',gen_random_uuid())`, [i.company, invoice, dispatch]);
  await f.seed("update invoices set credited_amount=11800 where id=$1", [invoice]);
  // Energy for the day, named by the press code as the energy screen stores it.
  const reading = f.next();
  await f.seed("insert into energy_readings(id,company_id,machine_id,reading_date,energy_type,consumption,unit,rate_per_unit,total_cost,production_kg,cost_per_kg) values($1,$2,'P2',$3,'electricity',500,'kWh',8,4000,1000,4)",
    [reading, i.company, day]);
  // Press-hour rate from a week ago and a recoverable-scrap credit rate.
  await f.seed("insert into job_cost_rates(company_id,kind,machine_id,rate,effective_from,created_by) values($1,'press_hour',$2,4000,private.business_today()-7,$3),($1,'scrap_credit_kg',null,150,private.business_today()-7,$3)",
    [i.company, press, i.owner]);
  return { day, press, dieA, dieB, quote, qitem, orderA: a.order, orderB: b.order, jobA, jobB, lot, dispatch, invoice, reading, material };
}

/** Ten completed runs of one profile, 1000 kg billet each, good output 850..868 kg (recovery 85.0..86.8%, median 85.9%). */
export async function seedRuns(f, { profile, count = 10, startDaysAgo = 30 }) {
  const jobs = [];
  for (let n = 0; n < count; n++) {
    const id = f.next();
    await f.seed(`insert into production_jobs(id,company_id,order_id,profile_id,status,planned_date,planned_quantity_kg,actual_quantity_kg,completed_at,job_number)
      values($1,$2,$7,$3,'completed',private.business_today()-$4::int,900,$5,now()-make_interval(days=>$4::int),$6)`, [id, i.company, profile, startDaysAgo - n, 850 + n * 2, `JOB-RUN-${id.slice(-4)}`, i.order]);
    await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,measured_weight_kg,production_job_id,status)
      values($1,$2,$3,$4,1,7,177.8,800,'6063','T5',1000,1000,$5,'consumed')`, [f.next(), i.company, f.next(), `BL-RUN-${id.slice(-4)}`, id]);
    jobs.push(id);
  }
  return jobs;
}
