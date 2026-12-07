import test from "node:test";
import assert from "node:assert/strict";
import { createDispatchFixture, dIds as i, istDay } from "../scripts/lib/autopilot-batch4-fixture.mjs";
import { openLoad, stageDispatchWeight, finishWeight, attachLoadPhoto, recordArrival, truck, hash, tag } from "../scripts/lib/fs-dispatch-fixture.mjs";
import { submitGstDocument } from "../lib/compliance/gst-provider.ts";
import { documentVerificationLink, parseDocumentVerification, readPrintedDocumentLink } from "../lib/pdf/verification.ts";
import { confirmationCodeHash } from "../lib/communications/customer-confirmation.ts";

let f;
const sql = async (query, args) => (await f.db.query(query, args)).rows[0];
const actorRpc = async (query, args, actor) => (await f.asUser(query,args,actor))[0].value;
const providerRpc = async (query, args) => (await f.asService(query,args))[0].value;
const gate = (mode, payload) => f.ap("ap_dispatch", mode, payload);
const activate = dispatch => actorRpc("select public.transition_dispatch_delivery_atomic($1,'dispatched',null,null) value", [dispatch], i.dispatchUser);

test.before(async () => { f = await createDispatchFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => f.start());
test.afterEach(async () => f.rollback());

test("verified loading checks the captured manifest, posts one exact dispatch, and supports retry", async () => {
  const { session, order } = await openLoad(f);
  assert.equal((await gate("scan", {session_id:session.id,tag})).state,"loaded");
  assert.equal((await gate("scan", {session_id:session.id,tag})).state,"already_loaded");
  await assert.rejects(f.writeDispatch(session.id,i.dispatchUser,{verified:true,change:{number_of_pieces:21}}), /bundle list changed/i);
  assert.equal(Number((await sql("select count(*) c from dispatches where order_id=$1",[order])).c),0);
  const dispatch = await f.writeDispatch(session.id,i.dispatchUser,{verified:true});
  const pending = await sql(`select s.status,d.delivery_status,d.actual_dispatched_at
    from loading_sessions s join dispatches d on d.id=$2 where s.id=$1`, [session.id, dispatch]);
  assert.deepEqual(pending, { status: "open", delivery_status: "pending", actual_dispatched_at: null });
  assert.equal(await f.writeDispatch(session.id, i.dispatchUser, { verified: true }), dispatch);
  await assert.rejects(activate(dispatch), /Scan every bundle/);
  const weighing = await stageDispatchWeight(f, dispatch, [tag]);
  await finishWeight(f, weighing, dispatch);
  await activate(dispatch);
  assert.equal(await f.writeDispatch(session.id, i.dispatchUser, { verified: true }), dispatch);
  const snapshot = await sql(`select s.status,s.require_release_evidence,d.number_of_bundles,d.total_weight_kg,d.delivery_status
    from loading_sessions s join dispatches d on d.id=s.dispatch_id where s.id=$1`,[session.id]);
  assert.deepEqual(snapshot, {status:"completed",require_release_evidence:true,number_of_bundles:1,total_weight_kg:"114.000",delivery_status:"dispatched"});
  assert.equal(await actorRpc("select public.fs_complete_loading($1,'{}','[]') value",[session.id],i.dispatchUser),dispatch);
  await assert.rejects(actorRpc("select public.fs_complete_loading($1,'{}','[]') value",[session.id],i.foreign),/not found/i);
  await assert.rejects(actorRpc("select public.transition_dispatch_delivery_atomic($1,'in_transit',null,null) value",[dispatch],i.dispatchUser),/verified vehicle release/i);
});

test("a finance-held scanned load remains open until its dispatch is cleared", async () => {
  const { session, order } = await openLoad(f);
  await f.call("dispatch_finance_command", "terms.set", {
    scope: "order", order_id: order, terms: "payment_before_dispatch", reason: "Agreed in the order confirmation"
  }, i.accounts);
  await gate("scan", { session_id: session.id, tag });
  const dispatch = await f.writeDispatch(session.id, i.dispatchUser, { verified: true });
  const held = await sql(`select s.status, s.require_release_evidence, d.delivery_status, d.actual_dispatched_at
    from loading_sessions s join dispatches d on d.id=$2 where s.id=$1`, [session.id, dispatch]);
  assert.deepEqual(held, { status: "open", require_release_evidence: true, delivery_status: "pending", actual_dispatched_at: null });
  assert.equal((await gate("bundles_for_dispatch", { id: session.id })).already_dispatched, dispatch);
  assert.equal(await f.writeDispatch(session.id, i.dispatchUser, { verified: true }), dispatch);
  assert.equal(Number((await sql("select count(*) c from dispatches where order_id=$1", [order])).c), 1);
  const weighing = await stageDispatchWeight(f, dispatch, [tag]);
  await finishWeight(f, weighing, dispatch);
  await assert.rejects(activate(dispatch), /Finance clearance is needed/);
  await f.call("dispatch_finance_command", "release", {
    dispatch_id: dispatch, basis: "payment_confirmed", reference: "UTR-TEST-001", note: "Payment confirmed in the bank statement"
  }, i.accounts);
  await activate(dispatch);
  assert.equal(await f.writeDispatch(session.id, i.dispatchUser, { verified: true }), dispatch);
  assert.equal((await sql("select status from loading_sessions where id=$1", [session.id])).status, "completed");
});

test("the gate rejects incomplete evidence, snapshots weighing and documents, and closes one vehicle visit", async () => {
  const { session } = await openLoad(f);
  await gate("scan",{session_id:session.id,tag});
  const dispatch = await f.writeDispatch(session.id,i.dispatchUser,{verified:true});
  const out = {dispatch_id:dispatch,vehicle_number:truck,eway_reason:"Existing company policy permits this synthetic load."};
  await assert.rejects(gate("gate_out",out), /not loaded and waiting/i);
  const weighing = await stageDispatchWeight(f, dispatch, [tag]);
  const proof = await actorRpc("select public.fs_document_weighing('dispatch',$1) value",[dispatch],i.owner);
  assert.equal(proof.net_kg,120);
  assert.equal(proof.manual,true);
  await assert.rejects(actorRpc("select public.fs_approve_document_weighing($1,$2,$3) value",
    [weighing,"stale","Reviewed the recorded slip."],i.dispatchManager),/readings changed/i);
  await assert.rejects(actorRpc("select public.fs_document_weighing('dispatch',$1) value",[dispatch],i.foreign),/not found/i);
  await finishWeight(f,weighing,dispatch);
  await activate(dispatch);
  await f.writeDispatch(session.id, i.dispatchUser, { verified: true });
  const visit = await recordArrival(f, dispatch);
  await assert.rejects(recordArrival(f,dispatch),/already has an open gate visit/i);
  await assert.rejects(gate("gate_out",{...out,document_reference:"UNRELATED-011"}),/issued invoice or delivery challan/i);
  const number = (await sql("select dispatch_number from dispatches where id=$1",[dispatch])).dispatch_number;
  await assert.rejects(gate("gate_out",{...out,document_reference:number}),/attach a photo/i);
  assert.equal((await sql("select exited_at from gate_visits where id=$1",[visit.id])).exited_at,null);
  await attachLoadPhoto(f,dispatch);
  assert.equal((await gate("gate_out",{...out,document_reference:number})).state,"out");
  assert.equal((await gate("gate_out",{...out,document_reference:number})).state,"already_out");
  const exit = await sql("select weighing_session_id,gate_visit_id,document_reference from dispatch_gate_exits where dispatch_id=$1",[dispatch]);
  assert.deepEqual(exit,{weighing_session_id:weighing,gate_visit_id:visit.id,document_reference:number});
  assert.ok((await sql("select exited_at from gate_visits where id=$1",[visit.id])).exited_at);
});

test("issuing an allocated billet by scan records and issues it once", async () => {
  const order = await f.order({number:"SO-BILLET-SCAN"});
  const job = await f.readyJob({order:order.order,line:order.line,kg:100});
  const heat = f.next();
  const billet = f.next();
  const date = istDay();
  const label = `F1-${date.replaceAll("-","")}-11-1`;
  await f.seed("update production_jobs set status='ready' where id=$1",[job]);
  await f.seed(`insert into foundry_batches(id,company_id,batch_number,heat_number,furnace_number,batch_sequence,production_date,alloy,temper,
    billet_length_mm,billet_diameter_mm,billet_diameter_inch,billet_count,billet_weight_density_kg,status)
    values($1,$2,'CAST-011','HEAT-011','F1',11,$3,'6063','T6',750,177.8,7,1,100,'cast')`,[heat,i.company,date]);
  await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,
    billet_length_mm,alloy,temper,weight_kg,production_job_id,order_id,status)
    values($1,$2,$3,$4,1,7,177.8,750,'6063','T6',100,$5,$6,'allocated')`,[billet,i.company,heat,label,job,order.order]);
  const issue = (code,actor = i.owner) => actorRpc("select fs_issue_scanned_billet($1,$2) value",[job,code],actor);
  await assert.rejects(issue(label,i.dispatchUser),/permitted|permission/i);
  await assert.rejects(issue("WRONG-011"),/not allocated/i);
  await assert.rejects(issue(label),/approved.*chemistry|released heat/i);
  const specification = await actorRpc("select public.draft_foundry_alloy_spec('6063','Synthetic approved standard',$1) value", [{ Si: { min: 0.2, max: 0.6 } }], i.owner);
  await actorRpc("select public.approve_foundry_alloy_spec($1) value", [specification], i.quality);
  const sample = await actorRpc("select public.record_foundry_sample($1,$2,'cast',$3,'Synthetic sample','') value", [heat, specification, { Si: 0.4 }], i.owner);
  await actorRpc("select public.review_foundry_sample($1,null) value", [sample], i.quality);
  await f.seed("update foundry_batches set status='ready' where id=$1", [heat]);
  assert.match((await issue(label)).message,/issued to the press/i);
  assert.match((await issue(label)).message,/already issued/i);
  assert.equal((await sql("select status from foundry_billets where id=$1",[billet])).status,"issued");
  assert.equal(Number((await sql("select count(*) c from scan_events where entity_id=$1 and action_type='issued_to_production'",[billet])).c),1);
});

test("customer delivery confirmation requires a code, stores acknowledgement once and updates the right dispatch", async () => {
  const { session } = await openLoad(f);
  await gate("scan",{session_id:session.id,tag});
  const dispatch = await f.writeDispatch(session.id, i.dispatchUser, { verified: true });
  const weighing = await stageDispatchWeight(f, dispatch, [tag]);
  await finishWeight(f, weighing, dispatch);
  await activate(dispatch);
  await f.writeDispatch(session.id, i.dispatchUser, { verified: true });
  await recordArrival(f, dispatch);
  await attachLoadPhoto(f, dispatch);
  const number = (await sql("select dispatch_number from dispatches where id=$1", [dispatch])).dispatch_number;
  assert.equal((await gate("gate_out", {
    dispatch_id: dispatch, vehicle_number: truck, eway_reason: "Synthetic dispatch for delivery confirmation",
    document_reference: number,
  })).state, "out");
  await f.seed("update customers set email='receiving@example.invalid' where id=$1",[i.customer2]);
  const token = hash("synthetic confirmation reference");
  const code = hash("synthetic six-digit OTP digest");
  await assert.rejects(actorRpc("select public.fs_begin_customer_confirmation($1,$2,'delivery',$3,$4) value",
    [i.company,i.dispatchUser,dispatch,token],i.dispatchUser),/permission denied/i);
  const created = await providerRpc("select public.fs_begin_customer_confirmation($1,$2,'delivery',$3,$4) value",
    [i.company,i.dispatchUser,dispatch,token]);
  assert.equal(created.email,"receiving@example.invalid");
  const confirm = (op, digest = null, name = null) => providerRpc("select public.fs_customer_confirmation($1,$2,$3,$4) value",[op,token,digest,name]);
  const before = await confirm("view");
  assert.equal(before.snapshot.kg,114);
  assert.equal(Object.hasOwn(before.snapshot,"email"),false);
  assert.equal((await confirm("confirm",code,"Demo Customer")).state,"code_expired");
  assert.equal((await confirm("send_code",code)).state,"code_ready");
  assert.equal((await confirm("send_code",code)).state,"wait");
  assert.equal((await confirm("confirm",hash("wrong"),"Demo Customer")).state,"wrong_code");
  assert.equal((await confirm("confirm",code,"Demo Customer")).state,"confirmed");
  assert.equal((await confirm("confirm",code,"A second name")).state,"confirmed");
  const record = await sql("select delivery_status from dispatches where id=$1",[dispatch]);
  assert.equal(record.delivery_status,"delivered");
  const saved = await actorRpc("select public.fs_customer_confirmation_status('delivery',$1) value",[dispatch],i.dispatchUser);
  assert.equal(saved.confirmed_name,"Demo Customer");
});

test("only the current quotation revision can be accepted with a code", async () => {
  const quote = f.next();
  await f.seed("update customers set email='buyer@example.invalid' where id=$1",[i.customer2]);
  await f.seed(`insert into quotes(id,company_id,quote_number,customer_id,quote_date,valid_until,status,subtotal,total_before_gst,
      gst_percent,gst_amount,grand_total,revision_number,created_by)
    values($1,$2,'Q-DISPATCH-011',$3,$4,$5,'sent',23000,23000,18,4140,27140,1,$6)`, [quote,i.company,i.customer2,istDay(),istDay(4),i.sales]);
  await f.seed(`insert into quote_items(id,company_id,quote_id,profile_id,item_description,quantity_pieces,length_per_piece_m,
    section_weight_kg_per_m,total_weight_kg,billet_rate_per_kg,conversion_charge_per_kg,gst_percent,hsn_code,
    drawing_approval_status,costing_complete,revision_number,expected_recovery_percent,margin_percent)
    values($1,$2,$3,$4,'Sliding track',100,6,0.95,570,230,35,18,'7604','Approved',true,1,90,10)`,[f.next(),i.company,quote,i.profile2]);
  const token = hash("synthetic quotation token");
  const code = hash("synthetic quote OTP digest");
  await providerRpc("select public.fs_begin_customer_confirmation($1,$2,'quote',$3,$4) value",[i.company,i.sales,quote,token]);
  const confirm = (op, digest = null, name = null, reference = token) =>
    providerRpc("select public.fs_customer_confirmation($1,$2,$3,$4) value",[op,reference,digest,name]);
  const review = (await confirm("view")).snapshot;
  assert.equal(review.total,27140);
  assert.equal(review.lines[0].description,"Sliding track");
  assert.equal(Object.hasOwn(review,"margin_percent"),false);
  await confirm("send_code",code);
  await f.seed("update quotes set revision_number=2,total_before_gst=24000,grand_total=28320 where id=$1",[quote]);
  assert.equal((await confirm("confirm",code,"Fixture customer")).state,"changed");
  await f.seed("update customer_confirmations set issued_at=now()-interval '2 minutes' where quote_id=$1",[quote]);
  const revisionToken = hash("current synthetic quote token");
  await providerRpc("select public.fs_begin_customer_confirmation($1,$2,'quote',$3,$4) value",[i.company,i.sales,quote,revisionToken]);
  assert.equal((await confirm("view",null,null,revisionToken)).snapshot.revision,2);
  await confirm("send_code",code,null,revisionToken);
  assert.equal((await confirm("confirm",code,"Fixture customer",revisionToken)).state,"confirmed");
  assert.equal((await sql("select status from quotes where id=$1",[quote])).status,"customer_approved");
  assert.equal((await confirm("view")).state,"unavailable");
});

test("accounts can export the outward document register, and a plant operator cannot", async () => {
  const [source] = await f.seed("update invoices set invoice_date=$2,issued_at=now() where id=$1 returning invoice_number,subtotal",[i.inv1,istDay()]);
  const get = (view, actor) => actorRpc("select public.fs_outward_gst_register($1,$2,$3) value",[istDay(),istDay(),view],actor);
  const documents = await get("documents",i.accounts);
  assert.ok(documents.some(row=>row.document_number === source.invoice_number && row.taxable === Number(source.subtotal)),JSON.stringify(documents));
  assert.ok(Array.isArray(await get("hsn",i.accounts)));
  await assert.rejects(get("documents",i.dispatchUser),/not permitted/i);
});

test("the GST adapter uses a stable idempotency key and rejects mismatched receipts", async () => {
  const calls = [];
  const config = {mode:"sandbox",url:new URL("https://sandbox.example.invalid/gst"),token:"synthetic"};
  const provider = async (_url, request) => {
    const body = JSON.parse(request.body);
    calls.push(request.headers["idempotency-key"]);
    return new Response(JSON.stringify({...body,eway:{number:"123456789012",state:"active",vehicle:truck,
      issued_at:"2026-12-01T10:00:00+05:30",valid_until:"2026-12-02T10:00:00+05:30"}}));
  };
  for (let j=0;j<2;j++) {
    const receipt = await submitGstDocument(config,i.company,"generate_eway",i.dispatch,"INV-011",{distance:75},provider);
    assert.equal(receipt.eway.number,"123456789012");
  }
  assert.equal(calls[0],calls[1]);
  await assert.rejects(submitGstDocument(config,i.company,"generate_eway",i.dispatch,"INV-011",{},async () =>
    new Response(JSON.stringify({mode:"production",operation:"generate_eway",document_number:"INV-OTHER",request_id:hash("other")}))), /different document/);
});

test("printed references and email codes are bound to their own record and token", () => {
  const secret = "test-only-signing-key-at-least-32-characters";
  const ref = ["quote",i.company,i.order,3];
  const origin = "https://app.example.invalid";
  const link = documentVerificationLink(ref,origin,secret);
  const token = new URL(link).pathname.split("/").pop();
  assert.deepEqual(parseDocumentVerification(token,secret),ref);
  assert.deepEqual(readPrintedDocumentLink(link,origin,secret),ref);
  assert.equal(readPrintedDocumentLink(link,"https://different.example.invalid",secret),null);
  assert.equal(readPrintedDocumentLink(link + "?id=other",origin,secret),null);
  const [body,signature] = token.split(".");
  assert.equal(parseDocumentVerification(`${body}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`,secret),null);
  assert.notEqual(confirmationCodeHash(hash("first"),"012345",secret),confirmationCodeHash(hash("second"),"012345",secret));
});
