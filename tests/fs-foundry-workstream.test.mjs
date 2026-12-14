import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { instrumentPacket, normalizeFoundryAlloy, parseFoundryCsv } from "../lib/foundry/workstream.ts";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

const id = n => `61000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1);
const owner = id(2);
const operator = id(3);
const quality = id(4);
const heat = id(10);
const scrap = id(11);
const external = id(12);
let database;

async function as(actor) {
  await database.exec("reset role");
  await database.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
  await database.exec("set role authenticated");
}

async function one(query, args) {
  return (await database.query(query, args)).rows[0];
}

before(async () => {
  const replay = await replayMigrationChain();
  database = replay.db;
  assert.deepEqual(replay.failures, []);
  await database.exec("set session_replication_role=replica");
  await database.query("insert into public.companies(id,name) values($1,'Omalco Test')", [company]);
  await database.query("insert into public.companies(id,name) values($1,'Isolation Test')", [id(100)]);
  for (const [actor, role] of [[owner, "owner"], [operator, "production_manager"], [quality, "quality"], [id(5), "sales"]]) {
    await database.query("insert into auth.users(id,email) values($1,$2)", [actor, `${role}@example.test`]);
    await database.query("insert into public.app_users(id,company_id,full_name,email,role) values($1,$2,$3,$4,$5)",
      [actor, company, role, `${role}@example.test`, role]);
  }
  await database.query("insert into auth.users(id,email) values($1,'other-owner@example.test')", [id(101)]);
  await database.query("insert into public.app_users(id,company_id,full_name,email,role) values($1,$2,'Other Owner','other-owner@example.test','owner')", [id(101), id(100)]);
  await database.exec("set session_replication_role=origin");
  await database.query(`insert into public.foundry_batches(id,company_id,furnace_number,production_date,alloy,temper,billet_length_mm,
    billet_diameter_mm,billet_diameter_inch,billet_count,status,charge_basis)
    values($1,$2,'F1',private.ist_today(),'6063','T5',1000,101.6,4,2,'planned','weighed')`, [heat, company]);
  await database.query(`insert into public.foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,scrap_quality,status,alloy)
    values($1,$2,'T-SCRAP','in_house',40,'clean','available','6063')`, [scrap, company]);
  await database.query(`insert into public.foundry_external_aluminium_sources(id,company_id,source_number,item_type,weight_kg,quantity,source_origin,alloy)
    values($1,$2,'T-INGOT','aluminum_ingot',50,10,'Test origin','1050')`, [external, company]);
});
after(async () => { if (database) await database.close(); });

test("imports single-sample and limit files without accepting ambiguous or duplicate rows", () => {
  assert.deepEqual(parseFoundryCsv("Element,Percent\r\nSi,0.32\r\nMg,0.65", "assay"), { Si: 0.32, Mg: 0.65 });
  assert.deepEqual(parseFoundryCsv("Si;0.2;0.6;0.02", "limits"), { Si: { min: 0.2, max: 0.6, review_band: 0.02 } });
  assert.throws(() => parseFoundryCsv("Si,0.3\nSi,0.4", "assay"), /row 2/);
  assert.throws(() => parseFoundryCsv("Si,0,32", "assay"), /two columns/);
  assert.equal(normalizeFoundryAlloy("aa 6063"), "6063");
  assert.equal(instrumentPacket.safeParse({ device_id: id(22), packet_id: "read-12", subject_id: heat, subject_kind: "heat",
    measured_at: "2026-11-30T08:00:00+05:30", readings: { weight_kg: 20 } }).success, true);
});

test("charge posting is atomic, idempotent and scoped, with missing assay coverage visible", async () => {
  await as(owner);
  await one("select public.record_foundry_lot_assay('scrap',$1,$2,'Test grade certificate')", [scrap, { Si: 0.4, Mg: 0.6 }]);
  await as(operator);
  const lines = [{ kind: "scrap", lot_id: scrap, kg: 30, reference: "test scale slip 30" },
    { kind: "external", lot_id: external, kg: 30, reference: "test scale slip 31" }];
  const { preview } = await one("select public.foundry_charge_sheet($1,$2) preview", [heat, JSON.stringify(lines)]);
  assert.equal(preview.charged_kg, 60);
  assert.deepEqual(preview.prediction.Si, { percent: null, covered_kg: 30 });
  await assert.rejects(one("select public.foundry_charge_sheet($1,$2,$3,$4)", [heat, JSON.stringify(lines), id(20), "x".repeat(64)]), /Lot evidence changed/);
  const before = await one("select status from public.foundry_batches where id=$1", [heat]);
  assert.equal(before.status, "planned");
  await one("select public.foundry_charge_sheet($1,$2,$3,$4)", [heat, JSON.stringify(lines), id(20), preview.fingerprint]);
  const { posted } = await one("select public.foundry_charge_sheet($1,$2,$3,$4) posted", [heat, JSON.stringify(lines), id(20), preview.fingerprint]);
  assert.deepEqual(posted, { posted: true, charged_kg: 60 });
  assert.equal((await one("select status from public.foundry_batches where id=$1", [heat])).status, "melting");
  const result = await one("select count(*) n,sum(quantity_kg) kg from public.scrap_stock_movements where lot_id=$1", [scrap]);
  assert.equal(Number(result.n), 2);
  assert.equal(Number(result.kg), 10);
  await as(id(5));
  const hidden = await one("select count(*) n from public.foundry_charge_sheets");
  assert.equal(Number(hidden.n), 0);
  await assert.rejects(one("select public.foundry_charge_sheet($1,$2)", [heat, JSON.stringify(lines)]), /authorised company user/);
  await as(id(101));
  const otherTenant = await one("select count(*) n from public.scrap_stock_movements");
  assert.equal(Number(otherTenant.n), 0);
  await assert.rejects(one("select public.foundry_charge_sheet($1,$2)", [heat, JSON.stringify(lines)]), /unavailable for this company/);
});

test("chemistry is computed on the server and the earlier result is held until independent review", async () => {
  await as(owner);
  const { spec } = await one("select public.draft_foundry_alloy_spec('6063','Test alloy document',$1) spec",
    [{ Si: { min: 0.2, max: 0.6, review_band: 0.02 }, Mg: { min: 0.45, max: 0.9 } }]);
  await assert.rejects(one("select public.approve_foundry_alloy_spec($1)", [spec]), /Another quality approver/);
  await one("select public.approve_metal_balance_tolerance('melting',0.1,0,'Test tolerance reference')");
  await as(quality);
  await one("select public.approve_foundry_alloy_spec($1)", [spec]);
  // Setup: the heat is already cast (foundry tables take staff writes only through their commands).
  await database.exec("reset role");
  await database.query("update public.foundry_batches set status='cast' where id=$1", [heat]);
  await as(operator);
  await assert.rejects(one("select public.record_measured_foundry_cast($1,2,44,0,3,15,'','test slip')", [heat]), /exceed the charge/);
  await one("select public.record_measured_foundry_cast($1,2,44,0,3,13,'','test slip')", [heat]);
  await assert.rejects(one("select public.record_foundry_chemistry_test($1,'cast',$2,'pass')", [heat, { Si: 60, Mg: 60 }]), /at most 100/);
  const { sample } = await one("select public.record_foundry_chemistry_test($1,'cast',$2,'pass') sample", [heat, { Si: 0.8, Mg: 0.63 }]);
  assert.equal((await one("select result from public.foundry_chemistry_tests where id=$1", [sample])).result, "fail");
  await as(quality);
  await assert.rejects(one("select public.review_foundry_sample($1,null)", [sample]), /Failed chemistry/);
  const { borderline } = await one("select public.record_foundry_sample($1,$2,'retest',$3,'test original','') borderline",
    [heat, spec, { Si: 0.59, Mg: 0.64 }]);
  await assert.rejects(one("select public.review_foundry_sample($1,'Test approval evidence')", [borderline]), /different quality user/);
  await as(owner);
  await assert.rejects(one("select public.review_foundry_sample($1,null)", [borderline]), /concession reason/);
  await one("select public.review_foundry_sample($1,'Reviewed against the borderline procedure')", [borderline]);
  assert.equal((await one("select result from public.foundry_chemistry_tests where id=$1", [borderline])).result, "borderline");
  // AUD-001: every recorded sample and every approval leaves exactly one canonical audit row,
  // whichever writer (manual RPC, file/instrument capture) produced it. Failed attempts leave none.
  await database.exec("reset role");
  const audits = (await database.query(
    "select action, entity_id, actor_id from public.audit_logs where company_id=$1 and action like 'foundry_chemistry_%' order by created_at, action",
    [company])).rows;
  assert.deepEqual(audits.filter(a => a.action === "foundry_chemistry_recorded").map(a => a.entity_id).sort(), [sample, borderline].sort());
  assert.deepEqual(audits.filter(a => a.action === "foundry_chemistry_approved").map(a => [a.entity_id, a.actor_id]), [[borderline, owner]]);
  await as(owner);
  await assert.rejects(database.query("update public.foundry_batches set status='ready' where id=$1", [heat]), /permission denied/);
  const { version } = await one("select updated_at::text version from public.foundry_batches where id=$1", [heat]);
  await assert.rejects(one("select public.save_foundry_record('heat',$1,$2,$3,$4)", [id(60), heat, version, { status: "ready" }]), /homogenising/);
});

test("an indexed sale uses the weighed bin once and carries the accounts TCS amount to the invoice", async () => {
  await database.exec("reset role");
  await database.query("update public.companies set state='Maharashtra',gst_number='27AAACZ1234C1Z5' where id=$1", [company]);
  await database.query("insert into public.customers(id,company_id,customer_name,state) values($1,$2,'Test scrap buyer','Maharashtra')",
    [id(30), company]);
  await database.query("insert into public.sales_metal_references(company_id,source_name,updated_by) values($1,'Approved test billet index',$2)",
    [company, owner]);
  await database.query(`insert into public.costing_rates(id,company_id,rate_type,basis,rate,effective_from,status,created_by,created_by_name,
    approved_by,approved_by_name,approved_at) values($1,$2,'billet','per_kg',250,private.ist_today(),'approved',$3,'Operator',$4,'Owner',now())`,
    [id(31), company, operator, owner]);
  await as(owner);
  const { result: stock } = await one("select public.ap_scrap_sale('stock','{}') result");
  const grade = stock.grades.find(row => row.code === "MIXED").grade_id;
  const { result: offer } = await one("select public.record_indexed_scrap_offer($1,$2,4,current_date+5,-20,'Test scrap offer') result", [grade, id(30)]);
  assert.equal(offer.rate_per_kg, 230);
  assert.equal(offer.metal_rate_evidence.source_name, "Approved test billet index");
  const { result: sale } = await one("select public.ap_scrap_sale('accept_offer',jsonb_build_object('offer_id',$1::uuid)) result", [offer.id]);
  await one("select public.weigh_scrap_sale_from_lot($1,$2,1004,1000,'Test WB slip','MH12TEST01')", [sale.id, scrap]);
  await assert.rejects(one("select public.weigh_scrap_sale_from_lot($1,$2,1004,1000,'Test WB slip','MH12TEST01')", [sale.id, scrap]), /no longer open/);
  await one("select public.record_scrap_sale_tcs($1,10,'Approved synthetic accounts decision')", [sale.id]);
  const { result: invoiced } = await one("select public.ap_scrap_sale('invoice',jsonb_build_object('id',$1::uuid)) result", [sale.id]);
  assert.equal(invoiced.net_kg, 4);
  assert.equal(invoiced.taxable_value, 920);
  assert.equal(invoiced.invoice_total, 1095.6);
  assert.equal(invoiced.tcs_amount, 10);
  await assert.rejects(one("select public.record_scrap_sale_tcs($1,5,'Updated test decision')", [sale.id]), /before invoicing/);
  const movement = await one("select sum(quantity_kg) net from public.scrap_stock_movements where lot_id=$1 and movement='sale'", [scrap]);
  assert.equal(Number(movement.net), -4);

  const { result: linkedOffer } = await one("select public.record_indexed_scrap_offer($1,$2,5,current_date+5,-20,'Linked scale test') result",
    [grade,id(30)]);
  const { result: linkedSale } = await one("select public.ap_scrap_sale('accept_offer',jsonb_build_object('offer_id',$1::uuid)) result",
    [linkedOffer.id]);
  const { result: session } = await one("select public.fs_scrap_sale_weighbridge('open',$1) result",[{
    sale_id:linkedSale.id,vehicle:"MH12TEST02",instrument:"Synthetic scale",calibration:"2099-01-01",
  }]);
  await assert.rejects(one("select public.weigh_scrap_sale_from_lot($1,$2,1005,1000,'Test slip','MH12TEST02')",
    [linkedSale.id,scrap]),/active weighbridge session/);
  await database.exec("reset role");
  await database.query(`insert into public.weighing_readings(id,company_id,session_id,kind,weight_value,unit,weight_kg,read_at,source,slip_ref,stable,vehicle_registration_read,recorded_by)
    values ($1,$3,$4,'gross',1005,'kg',1005,now(),'manual','WB-LINKED',true,'MH12TEST02',$5),
      ($2,$3,$4,'tare',1000,'kg',1000,now()-interval '10 minutes','manual','WB-LINKED',true,'MH12TEST02',$5)`,
  [id(43),id(44),company,session.session_id,owner]);
  await database.query(`update public.weighing_sessions set status='paired',gross_reading_id=$1,tare_reading_id=$2,net_kg=5 where id=$3`,
    [id(43),id(44),session.session_id]);
  await as(owner);
  const request = { sale_id:linkedSale.id,lot_id:scrap,session_id:session.session_id };
  await assert.rejects(one("select public.fs_scrap_sale_weighbridge('post',$1)",[request]),/different manager/);
  const { result: paired } = await one("select public.fs_scrap_sale_weighbridge('read',$1) result",[{sale_id:linkedSale.id}]);
  await assert.rejects(one("select public.fs_approve_document_weighing($1,$2,'Synthetic scale slip checked')",
    [session.session_id,paired.version]),/another manager/i);
  await database.exec("reset role");
  await database.query("insert into auth.users(id,email) values($1,'scrap-admin@example.test')",[id(45)]);
  await database.query("insert into public.app_users(id,company_id,full_name,email,role) values($1,$2,'Scale reviewer','scrap-admin@example.test','admin')",
    [id(45),company]);
  await as(id(45));
  await one("select public.fs_approve_document_weighing($1,$2,'Synthetic scale slip checked')",[session.session_id,paired.version]);
  await as(owner);
  const { result: posted } = await one("select public.fs_scrap_sale_weighbridge('post',$1) result",[request]);
  assert.equal(posted.state,"finalized");
  const { result: retry } = await one("select public.fs_scrap_sale_weighbridge('post',$1) result",[request]);
  assert.equal(retry.session_id,session.session_id);
  await database.exec("reset role");
  const linked = await one("select net_kg,weighing_session_id from public.scrap_sales where id=$1",[linkedSale.id]);
  assert.equal(Number(linked.net_kg),5);
  assert.equal(linked.weighing_session_id,session.session_id);
  assert.equal(Number((await one("select sum(quantity_kg) net from public.scrap_stock_movements where lot_id=$1 and movement='sale'",[scrap])).net),-9);
});
