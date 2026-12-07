// Order lifecycle Phase 8 exception screens on a replayed local database with synthetic records only: a press breakdown
// (critical, jobs on the press), a PO intake that differs from its quotation, a shipped dispatch whose e-way bill was
// acknowledged missing at the gate, a late job and a breakdown whose log was removed (needs a check). Prints the screen
// URLs. Usage: node --experimental-strip-types scripts/olo-phase8-preview.mjs
import { createOloPhase8BrowserFixture } from "./lib/olo-phase8-browser-fixture.mjs";

process.env.OLO_PHASE8_FIXTURE_PORT ??= "4196";
const fx = await createOloPhase8BrowserFixture();
await fx.start();
const i = fx.ids;
const P1 = "0e8f0000-0000-4000-8000-000000000001";
const data = await fx.run(async () => {
  const f = fx.f;
  await f.seed("insert into machines(id,company_id,machine_name,machine_type,status,is_active,press_capacity_ton) values($1,$2,'Press A (1500 T)','extrusion_press','active',true,1500)", [P1, i.company]);
  // Jobs on the press, one of them late.
  const o = await f.order({ kg: 800, number: "SO-P8-0101" });
  const job = f.next(), slot = f.next();
  await f.seed(`insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,die_id,machine_id,status,planned_date,planned_quantity_kg,job_number)
    values($1,$2,$3,$4,$5,$6,$7,'in_progress',current_date,800,'JOB-P8-0101')`, [job, i.company, o.order, o.line, i.profile2, i.die, P1]);
  await f.seed(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,sequence_number,status) values($1,$2,$3,$4,now()-interval '12 hours',now()-interval '5 hours',1,'scheduled')`,
    [slot, i.company, job, P1]);
  const b = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status) values($1,$2,$3::text,$3::uuid,'extrusion_press',current_date,now()-interval '40 minutes','Main cylinder seal leaking, ram cannot hold pressure','open')`,
    [b, i.company, P1]);
  // A PO that differs from its quotation.
  const quote = f.next(), intake = f.next();
  await f.seed("insert into quotes(id,company_id,quote_number,customer_id,quote_date,valid_until,status) values($1,$2,'QT-P8-0201',$3,current_date,current_date+30,'customer_approved')", [quote, i.company, i.customer2]);
  await f.seed("insert into quote_items(company_id,quote_id,profile_id,quantity_pieces,length_per_piece_m,section_weight_kg_per_m,total_weight_kg) values($1,$2,$3,100,6,0.95,570)", [i.company, quote, i.profile2]);
  await f.seed(`insert into po_intakes(id,company_id,intake_number,customer_id,customer_po_ref,source_text,source_checksum,created_by,quote_id,status) values($1,$2,'POI-P8-0201',$3,'SF/PO/2211','Pasted customer PO text','${"c".repeat(64)}',$4,$5,'review')`,
    [intake, i.company, i.customer2, i.sales, quote]);
  await f.seed("insert into po_intake_lines(company_id,intake_id,seq,source_line,raw_text,state,extracted,profile_id,quantity,quantity_unit,issues) values($1,$2,1,1,'OM-2045 sliding track 700 kg','matched','{}',$3,700,'kg','[]')", [i.company, intake, i.profile2]);
  // A dispatch that left with its e-way bill acknowledged missing.
  const s = await f.order({ kg: 570, number: "SO-P8-0301" });
  const sj = await f.readyJob({ order: s.order, line: s.line, kg: 570, number: "JOB-P8-0301" });
  for (const tag of ["P8-B1", "P8-B2"]) await f.bundle({ order: s.order, job: sj, tag });
  const ss = await f.call("ap_dispatch", "start", { order_id: s.order, vehicle_number: "MH12AB1234", transporter_id: i.transporter }, i.dispatchUser);
  for (const tag of ["P8-B1", "P8-B2"]) await f.call("ap_dispatch", "scan", { session_id: ss.id, tag }, i.dispatchUser);
  const d = await f.writeDispatch(ss.id);
  await f.call("ap_dispatch", "complete", { id: ss.id, dispatch_id: d }, i.dispatchUser);
  await f.seed("insert into dispatch_gate_exits(company_id,dispatch_id,vehicle_number,vehicle_check,eway_state,eway_reason,recorded_by) values($1,$2,'MH12AB1234','matched','missing_acknowledged','EWB portal down at 18:40, generating on arrival',$3)", [i.company, d, i.dispatchUser]);
  // A breakdown whose log was removed: the record stays open and needs a check.
  const gone = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status) values($1,$2,$3::text,$3::uuid,'puller',current_date,now()-interval '1 day','Puller gripper jaw cracked','open')`,
    [gone, i.company, P1]);
  await f.db.query("select private.olo_evaluate_exceptions($1,null)", [i.company]);
  await f.seed("delete from breakdown_logs where id=$1", [gone]);
  await f.db.query("select private.olo_evaluate_exceptions($1,null)", [i.company]);
  const ex = (await f.db.query("select id, code from olo_exceptions where company_id=$1 order by opened_at", [i.company])).rows;
  return { breakdown: ex.find(x => x.code === "press_breakdown")?.id, missing: ex.filter(x => x.code === "press_breakdown")[1]?.id, order: s.order };
});
const u = (screen, user, extra = "") => `${fx.base}/?screen=${screen}&user=${user}${extra}`;
console.log(JSON.stringify({ base: fx.base, screens: [u("overview", i.factory), u("database", i.viewer, "&view=open&sort=severity"), u("detail", i.production, `&id=${data.breakdown}`),
  u("detail", i.factory, `&id=${data.missing}`)] }, null, 2));
process.on("SIGINT", async () => { await fx.close(); process.exit(0); });
