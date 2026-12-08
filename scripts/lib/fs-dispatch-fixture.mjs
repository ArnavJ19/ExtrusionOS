import { createHash } from "node:crypto";
import { dIds, istDay } from "./autopilot-batch4-fixture.mjs";

export const truck = "MH12AB1234";
export const tag = "BND-011";
export const hash = value => createHash("sha256").update(value).digest("hex");

export async function openLoad(f) {
  const order = await f.order({ number: "SO-DISPATCH-011" });
  const job = await f.readyJob({ order: order.order, line: order.line, kg: 570 });
  const bundle = await f.bundle({ order: order.order, job, tag });
  const session = await f.ap("ap_dispatch", "start", {
    order_id: order.order, vehicle_number: truck, transporter_id: dIds.transporter, lr_number: "LR-011",
  });
  return { ...order, job, bundle, session };
}

export async function pairedWeight(f, dispatch, { net = 120, expected = 120, plate = truck } = {}) {
  const session = f.next();
  const gross = f.next();
  const tare = f.next();
  await f.raw(`insert into weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,dispatch_id,
    instrument_ref,calibration_valid_until,tolerance_kg,opened_by) values($1,$2,$7,$3,'dispatch',$4,'WB Fixture',$5,2,$6)`,
    [session,dIds.company,plate,dispatch,istDay(2),dIds.dispatchUser,`WB-${session.slice(-8)}`]);
  await f.raw(`insert into weighing_readings(id,company_id,session_id,kind,weight_value,unit,weight_kg,read_at,source,slip_ref,stable,vehicle_registration_read,recorded_by)
    values ($1,$3,$4,'gross',$5,'kg',$5,now(),'manual','SLIP-011',true,$6,$7),
      ($2,$3,$4,'tare',9000,'kg',9000,now()-interval '10 minutes','manual','SLIP-010',true,$6,$7)`,
    [gross,tare,dIds.company,session,9000 + net,plate,dIds.dispatchUser]);
  await f.raw(`update weighing_sessions set status='paired',gross_reading_id=$1,tare_reading_id=$2,net_kg=$3,
    expected_kg=$4,difference_kg=$3::numeric-$4::numeric where id=$5`, [gross,tare,net,expected,session]);
  return session;
}

export async function finishWeight(f, session, dispatch) {
  const read = (await f.asUser("select public.fs_document_weighing('dispatch',$1) data", [dispatch]))[0].data;
  await f.asUser("select public.fs_approve_document_weighing($1,$2,$3)", [session,read.version,"Reviewed the weighbridge slip and calibration."], dIds.dispatchManager);
  await f.raw("update weighing_sessions set status='finalized',finalized_at=now(),finalized_by=$1 where id=$2", [dIds.dispatchManager,session]);
}

export async function stageDispatchWeight(f, dispatch, labels, { plate = truck } = {}) {
  for (const label of labels) {
    await f.asUser("select public.scan_dispatch_bundle($1,$2)", [dispatch, label], dIds.dispatchUser);
  }
  const [gate] = await f.asUser("select public.get_dispatch_loading_gate($1) data", [dispatch], dIds.dispatchUser);
  const gross = gate.data.weight.packed_gross_kg;
  await f.asUser("select public.approve_metal_tolerance($1,'dispatch',2,0,'Synthetic approved loading tolerance')",
    [f.next()], dIds.owner);
  return pairedWeight(f, dispatch, { net: gross, expected: gross, plate });
}

export async function verifyAndActivateDispatch(f, dispatch, labels, options) {
  const weighing = await stageDispatchWeight(f, dispatch, labels, options);
  await finishWeight(f, weighing, dispatch);
  await f.asUser("select public.transition_dispatch_delivery_atomic($1,'dispatched',null,null)",
    [dispatch], dIds.dispatchUser);
}

export async function attachLoadPhoto(f, dispatch) {
  const file = `${dIds.company}/${dispatch}/${f.next()}`;
  await f.raw("insert into storage.objects(bucket_id,name) values('shipment-evidence',$1)", [file]);
  return (await f.asService("select public.fs_record_shipment_evidence($1,$2,$3,'load_photo',$4,'image/png') id",
    [dIds.company,dIds.dispatchUser,dispatch,file]))[0].id;
}

export async function recordArrival(f, dispatch, plate = truck) {
  return f.call("fs_gate_register","arrive",{ kind:"vehicle", name:"Demo driver", purpose:"Outbound delivery", vehicle:plate, dispatch_id:dispatch },dIds.dispatchUser);
}

/** Writes the scanned load through the verified loading writer, then scans, weighs and activates it (the dispatch leaves). */
export async function shipVerified(f, sessionId, labels, options) {
  const dispatch = await f.writeDispatch(sessionId, dIds.dispatchUser, { verified: true });
  await verifyAndActivateDispatch(f, dispatch, labels, options);
  return dispatch;
}

/** Takes an activated dispatch through the gate: vehicle arrival, load photo and the verified gate-out. By default the
 *  e-way bill and LR number are on file; pass `documents: false` to leave with the e-way bill acknowledged missing. */
export async function gateOutDispatch(f, dispatch, plate = truck, { documents = true, ...extra } = {}) {
  await recordArrival(f, dispatch, plate);
  await attachLoadPhoto(f, dispatch);
  if (documents) await f.db.query("update dispatches set eway_bill_number=coalesce(nullif(btrim(eway_bill_number),''),'351234567890'), lr_number=coalesce(nullif(btrim(lr_number),''),'LR-'||dispatch_number) where id=$1", [dispatch]);
  const [{ dispatch_number: document }] = (await f.db.query("select dispatch_number from dispatches where id=$1", [dispatch])).rows;
  return f.call("ap_dispatch", "gate_out", { dispatch_id: dispatch, vehicle_number: plate, document_reference: document,
    ...(documents ? {} : { eway_reason: "E-way bill generated from the portal app" }), ...extra }, dIds.dispatchUser);
}
