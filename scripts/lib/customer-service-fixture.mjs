import { replayMigrationChain } from "./migration-chain-replay.mjs";
import { PDFDocument } from "pdf-lib";

const id = n => `fa000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const serviceIds = {
  company: id(1), another: id(2), owner: id(3), quality: id(4), dealerAdmin: id(5), dealerStaff: id(6),
  secondDealer: id(7), buyer: id(8), secondBuyer: id(9), viewer: id(10), outsider: id(11),
  dealer: id(20), dealerTwo: id(21), customer: id(30), customerTwo: id(31), customerOther: id(32),
  order: id(40), orderSecond: id(41), orderOther: id(42), quote: id(43), quoteSecond: id(44),
  profile: id(50), profileTwo: id(51), stock: id(52), stockDealer: id(53), stockOther: id(54),
  invoice: id(60), invoiceSecond: id(61), dispatch: id(62), pendingDispatch: id(63), tender: id(70),
  obligation: id(71), pdf: id(72), renewedPdf: id(73), drawing: id(74), certificate: id(75), shade: id(76),
  photo: id(77), complaint: id(78), reorder: id(79), dealerRequest: id(80), export: id(81), exportPdf: id(82),
  secondDispatch: id(86), packing: id(87), packingSecond: id(88)
};
const i = serviceIds;
export const serviceRoles = {
  [i.owner]: ["owner", "Meera Shah", i.company, null],
  [i.quality]: ["quality", "Anil Rao", i.company, null],
  [i.dealerAdmin]: ["dealer_admin", "Dev Patel", i.company, i.dealer],
  [i.dealerStaff]: ["dealer_staff", "Ria Patel", i.company, i.dealer],
  [i.secondDealer]: ["dealer_admin", "Other dealer", i.company, i.dealerTwo],
  [i.outsider]: ["owner", "Other staff", i.another, null]
};
export const serviceUsers = Object.fromEntries([
  ...Object.entries(serviceRoles).map(([uid, [, name]]) => [uid, name]),
  [i.buyer, "Asha Sharma"], [i.secondBuyer, "Second customer"], [i.viewer, "Read-only portal user"]
]);
export const fixtureTwo = { dispatch: id(83), order: id(84), invoice: id(85) };

export async function createServiceSamplePdf() {
  const doc = await PDFDocument.create();
  doc.setTitle("Synthetic ExtrusionOS evidence");
  doc.addPage([420, 180]).drawText("ExtrusionOS pilot document", { x: 32, y: 120, size: 20 });
  return Buffer.from(await doc.save());
}

export async function createCustomerServiceFixture() {
  const replay = await replayMigrationChain();
  const { db } = replay;
  if (replay.failures.length) throw new Error(JSON.stringify(replay.failures));
  const q = (text, args = []) => db.query(text, args);
  const result = async (text, args) => (await q(text, args)).rows[0];
  const scope = (purpose, entity, file, extension = "pdf") => `${i.company}/${purpose}/${entity}/${file}.${extension}`;
  const blobs = new Map();
  const sample = await createServiceSamplePdf();
  async function upload(path, contents = sample) {
    if (blobs.has(path)) return false;
    await q("insert into storage.objects(bucket_id,name) values('customer-service-private',$1)", [path]);
    blobs.set(path, contents);
    return true;
  }
  const paths = {
    compliance: scope("compliance", i.obligation, i.pdf), renewal: scope("compliance", i.obligation, i.renewedPdf),
    drawing: scope("publication", i.order, i.drawing), certificate: scope("publication", i.order, i.certificate),
    shade: scope("publication", i.order, i.shade), photo: scope("complaint", `${i.buyer}/${i.order}`, i.photo, "png"),
    export: scope("export", i.export, i.exportPdf)
  };
  const rpcNames = new Set(["portal_self_service_command", "fs_customer_service", "fs_service_staff_orders", "fs_dealer_service",
    "fs_dealer_service_admin", "fs_compliance_vault", "fs_customer_integration_admin", "fs_commercial_register",
    "fs_customer_api_request", "fs_customer_webhook_worker", "get_unread_notification_count", "ap_navigation"]);
  const typed = {
    fs_customer_api_request: ["text","text","uuid","uuid","int"],
    fs_customer_webhook_worker: ["text","uuid","uuid","text"],
    fs_commercial_register: ["text","text","jsonb"]
  };
  async function rpc(actor, fn, ...args) {
    if (!rpcNames.has(fn)) throw Error("Unknown fixture RPC");
    const role = actor === "service_role" ? actor : actor ? "authenticated" : "anon";
    const types = typed[fn] ?? ["text","jsonb"];
    return db.transaction(async tx => {
      await tx.exec(`set local role ${role}`);
      await tx.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role',$2,true)",
        [actor && actor !== "service_role" ? actor : "", role]);
      const params = args.map((_, n) => `$${n + 1}::${types[n]}`).join(",");
      return (await tx.query(`select public.${fn}(${params}) value`, args)).rows[0].value;
    });
  }
  try {
    await q("insert into companies(id,name,gst_state_code) values($1,'Omalco Pilot','24'),($2,'Separate test company','24')", [i.company, i.another]);
    await q("insert into dealers(id,company_id,dealer_code,dealer_name) values($1,$3,'DL-101','Westline Fabricators'),($2,$3,'DL-202','Eastline Dealer')",
      [i.dealer, i.dealerTwo, i.company]);
    for (const [uid, name] of Object.entries(serviceUsers)) {
      const email = `${name.toLowerCase().replaceAll(" ", ".")}@example.test`;
      await q("insert into auth.users(id,email) values($1,$2)", [uid, email]);
      const staff = serviceRoles[uid];
      if (staff) {
        const [role, , company, dealer] = staff;
        await q("insert into app_users(id,company_id,full_name,email,role,dealer_id) values($1,$2,$3,$4,$5,$6)",
          [uid, company, name, email, role, dealer]);
      }
    }
    for (const [customer, company, name, number] of [
      [i.customer, i.company, "Westline Fabricators", "1"], [i.customerTwo, i.company, "Eastline Components", "2"],
      [i.customerOther, i.another, "Private Other Customer", "3"]
    ]) {
      await q(`insert into customers(id,company_id,customer_name,company_name,customer_type,shipping_address,notes)
        values($1,$2,$3,$3,'dealer','Industrial Estate, Gujarat','INTERNAL-NOTE-'||$4)`, [customer, company, name, number]);
    }
    for (const [uid, customer, role] of [[i.buyer, i.customer, "customer_owner"], [i.secondBuyer, i.customerTwo, "customer_owner"],
      [i.viewer, i.customer, "viewer"]]) {
      await q(`insert into portal_users(id,company_id,customer_id,email,full_name,role)
        select $1,$2,$3,email,$4,$5 from auth.users where id=$1`, [uid, i.company, customer, serviceUsers[uid], role]);
    }
    await q(`insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,application_category)
      values($1,$3,'OM-450','45 mm frame section',1.25,'sliding_window'),($2,$3,'OM-612','60 mm sash section',0.8,'door')`, [i.profile, i.profileTwo, i.company]);
    // Load historical test documents. The test operations use the restored triggers and permissions.
    await db.exec("set session_replication_role=replica");
    try {
      for (const [quote, customer, label] of [[i.quote, i.customer, "QT-260184"], [i.quoteSecond, i.customerTwo, "QT-260199"]]) {
        await q("insert into quotes(id,company_id,quote_number,customer_id,quote_date,status) values($1,$2,$3,$4,current_date-12,'customer_approved')",
          [quote, i.company, label, customer]);
      }
      for (const [order, company, customer, quote, label, stage] of [
        [i.order, i.company, i.customer, i.quote, "SO-260348", "dispatched"],
        [i.orderSecond, i.company, i.customerTwo, i.quoteSecond, "SO-260401", "order_confirmed"],
        [i.orderOther, i.another, i.customerOther, null, "SO-PRIVATE", "order_confirmed"]
      ]) {
        await q(`insert into orders(id,company_id,customer_id,quote_id,order_number,order_date,expected_dispatch_date,current_stage,notes)
          values($1,$2,$3,$4,$5,current_date-12,current_date+3,$6,'INTERNAL-COST-NOTE')`, [order, company, customer, quote, label, stage]);
      }
      await q(`insert into order_items(company_id,order_id,profile_id,item_description,quantity_kg,quantity_pieces,length_per_piece_m)
        values($1,$2,$3,'45 mm mill-finish frame',400,64,5)`, [i.company, i.order, i.profile]);
      for (const [stage, days] of [["order_confirmed", 12], ["extruded", 7], ["packing", 4], ["dispatched", 2]]) {
        await q(`insert into order_stage_history(company_id,order_id,stage,changed_at,remarks)
          values($1,$2,$3,now()-make_interval(days=>$4),'INTERNAL-STAGE-REMARK')`, [i.company, i.order, stage, days]);
      }
      for (const [dispatch, order, number, actual] of [[i.dispatch, i.order, "DS-260192", true], [i.pendingDispatch, i.order, "DS-PENDING-PRIVATE", false],
        [i.secondDispatch, i.orderSecond, "DS-PRIVATE", true]]) {
        await q(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,actual_dispatched_at,driver_phone)
          values($1,$2,$3,$4,current_date-2,case when $5 then 'in_transit' else 'pending' end,400,
            case when $5 then now()-interval '2 days' end,'INTERNAL-DRIVER-PHONE')`, [dispatch, i.company, order, number, actual]);
      }
      for (const [invoice, customer, order, dispatch, packing, label] of [
        [i.invoice, i.customer, i.order, i.dispatch, i.packing, "INV-260782"],
        [i.invoiceSecond, i.customerTwo, i.orderSecond, i.secondDispatch, i.packingSecond, "INV-PRIVATE"]
      ]) {
        await q(`insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,notes)
          values($1,$2,$3,$4,$5,64,407,7,'INTERNAL-PACKING-NOTE')`, [packing, i.company, dispatch, i.profile,
          packing === i.packing ? "BDL-0701" : "BDL-0702"]);
        await q(`insert into invoices(id,company_id,customer_id,order_id,dispatch_id,invoice_number,invoice_date,due_date,status,
          subtotal,tax_total,grand_total,amount_paid,supplier_state_code,place_of_supply_state_code,cgst_amount,sgst_amount,supplier_snapshot,customer_snapshot)
          values($1,$2,$3,$4,$5,$6,greatest(private.ist_today()-2,date_trunc('quarter',private.ist_today())::date),current_date+15,'generated',
            100000,18000,118000,25000,'24','24',9000,9000,$7,$8)`, [invoice, i.company, customer, order, dispatch, label,
          { company_name: "Omalco Pilot", billing_address: "Industrial Estate, Gujarat", notes: "INTERNAL-SUPPLIER-NOTE" },
          { company_name: "Westline Fabricators", billing_address: "Ring Road, Gujarat", notes: "INTERNAL-CUSTOMER-NOTE" }]);
        await q(`insert into invoice_items(company_id,invoice_id,item_description,hsn_code,quantity,unit_rate,line_total,gst_percent,source_record_id,source_line_id)
          values($1,$2,'45 mm frame sections','7604',400,250,100000,18,$3,$4)`, [i.company, invoice, dispatch, packing]);
      }
    } finally {
      await db.exec("set session_replication_role=origin");
    }
    for (const [batch, dealer, kg] of [[i.stock, null, 820], [i.stockDealer, i.dealer, 130], [i.stockOther, i.dealerTwo, 950]]) {
      await q(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,quantity_pieces,total_weight_kg,status,qc_status,dealer_id)
        values($1,$2,$3,'mill_finish',$4::numeric/1.25,100,$4,'available','not_required',$5)`, [batch, i.company, i.profile, kg, dealer]);
    }
    await q(`insert into tenders(id,company_id,tender_number,tender_title,issuing_authority,sector,submission_deadline,status)
      values($1,$2,'TND-26053','Terminal glazing profiles','Regional Transit Authority','infrastructure',current_date+15,'won')`, [i.tender, i.company]);
    for (const path of Object.values(paths)) await upload(path);
    await rpc(i.owner, "fs_dealer_service_admin", "account", { dealer: i.dealer, customer: i.customer, slab: "Trade Gold" });
    await rpc(i.owner, "fs_dealer_service_admin", "account", { dealer: i.dealerTwo, customer: i.customerTwo, slab: "Trade Silver" });
    await rpc(i.owner, "fs_dealer_service_admin", "rate", { dealer: i.dealer, profile: i.profile, rate: 288 });
    await rpc(i.owner, "fs_dealer_service_admin", "rate", { dealer: i.dealer, profile: i.profileTwo, rate: 302 });
    await rpc(i.owner, "fs_dealer_service_admin", "rate", { dealer: i.dealerTwo, profile: i.profile, rate: 318 });
    const today = await result("select private.ist_today()::text today,date_trunc('quarter',private.ist_today())::date::text quarter,(private.ist_today()+30)::text expires");
    await rpc(i.owner, "fs_dealer_service_admin", "scheme", { dealer: i.dealer, quarter: today.quarter,
      target: 150000, discount: 2, slabs: [{ kg: 100, discount: 1.5 }, { kg: 250, discount: 3 }] });
    const expiry = await result("select (now()+interval '15 days')::text until");
    await rpc(i.owner, "fs_service_staff_orders", "pay.save", { order_id: i.order, id: i.invoice, amount: 93000,
      url: "https://checkout.example.test/pay/pilot", expires_at: expiry.until });
    const file = (kind, label, path) => rpc(i.owner, "fs_service_staff_orders", "file.publish", { order_id: i.order, kind, label, path });
    const drawing = await file("drawing", "45 mm frame drawing", paths.drawing);
    await file("shade", "Champagne anodised sample", paths.shade);
    const certificate = await file("test_certificate", "Material test certificate MTC-07", paths.certificate);
    const compliance = { id: i.obligation, owner: i.quality, title: "Weighbridge calibration", lead_days: 60,
      reference: "WB-2026-041", expires_on: today.expires, version: 0, path: paths.compliance };
    await rpc(i.owner, "fs_compliance_vault", "save", compliance);
    const exportInput = { order: i.order, country: "United Arab Emirates", incoterm: "FOB", mode: "sea", status: "packing",
      payment: "advance_received", currency: "USD", value: 8650, loading: "Mundra", discharge: "Jebel Ali" };
    const issueInvoice = number => result(`insert into invoices(id,company_id,customer_id,invoice_number,invoice_date,status,
      subtotal,grand_total,place_of_supply_state_code) values($1,$2,$3,$4,current_date,'generated',50,50,'24')
      returning id,invoice_number`,
    [fixtureTwo.invoice, i.company, i.customer, number]);
    return { db, q, result, rpc, paths, scope, upload, blobs, issueInvoice,
      today: today.today, drawing: drawing.id, certificate: certificate.id,
      compliance, exportInput, close: () => db.close() };
  } catch (error) {
    await db.close();
    throw error;
  }
}
