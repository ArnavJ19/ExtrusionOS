// Synthetic shop-floor records for the screen fixture (FS-33/34/35/59/60/87), entered through the real gateway as the
// people who would enter them. Shared by scripts/fs-shop-floor-preview.mjs and scripts/fs-shop-floor-capture.mjs.
import sharp from "sharp";

export async function seedShopFloor(fx) {
  const i = fx.ids;
  const P1 = "0f5f0000-0000-4000-8000-000000000101", P2 = "0f5f0000-0000-4000-8000-000000000102", P3 = "0f5f0000-0000-4000-8000-000000000103";
  const uuid = () => crypto.randomUUID();
  const data = await (async () => {
    const f = fx.f, fl = (command, payload, actor) => f.call("ap_floor", command, payload, actor);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.production, "Ramesh Yadav"]);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.backup, "Suresh Kumar"]);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.factory, "Anil Mehta (Factory Manager)"]);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.productionManager, "Vikram Singh (Production)"]);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.quality, "Pooja Sharma (QC)"]);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.inventory, "Deepak Rao (Stores)"]);
    await f.seed("update app_users set full_name=$2 where id=$1", [i.dispatchUser, "Imran Khan (Dispatch)"]);
    await f.seed(`insert into machines(id,company_id,machine_name,machine_type,status,is_active) values ($1,$4,'Press 1 (1460 T)','extrusion_press','active',true),
      ($2,$4,'Press 2 (1100 T)','extrusion_press','active',true),($3,$4,'Press 3 (880 T)','extrusion_press','active',true)`, [P1, P2, P3, i.company]);
    // FS-33: PINs and a badge.
    await fl("pin_set", { pin: "4826" }, i.backup);
    await fl("pin_set", { pin: "5831" }, i.production);
    const badge = await fl("badge_issue", { user_id: i.backup }, i.factory);
    // FS-59: help calls — history for the report, then the live ones.
    const hist = async (dept, machine, ago, ack, done) => {
      const c = await fl("help_raise", { request_id: uuid(), department: dept, station: "press", machine_id: machine }, i.production);
      await f.seed(`update floor_help_calls set raised_at=now()-make_interval(mins=>$2), acknowledged_at=now()-make_interval(mins=>$2)+make_interval(mins=>$3), acknowledged_by=$5,
        resolved_at=now()-make_interval(mins=>$2)+make_interval(mins=>$4), resolved_by=$5, status='resolved', resolution='Fixed and press restarted' where id=$1`, [c.id, ago, ack, done, i.factory]);
    };
    await hist("maintenance", P1, 3000, 4, 38); await hist("maintenance", P2, 2600, 11, 65); await hist("die_shop", P3, 2000, 6, 25); await hist("quality", P1, 1500, 3, 14); await hist("material", P2, 900, 9, 20);
    const m1 = await fl("help_raise", { request_id: uuid(), department: "maintenance", station: "press", machine_id: P1, note: "Container seal leaking" }, i.production);
    await f.seed("update floor_help_calls set raised_at=now()-interval '7 minutes' where id=$1", [m1.id]);
    const d2 = await fl("help_raise", { request_id: uuid(), department: "die_shop", station: "press", machine_id: P2, note: "Die D-2045-A pick-up marks" }, i.production);
    await f.seed("update floor_help_calls set raised_at=now()-interval '12 minutes' where id=$1", [d2.id]);
    await fl("help_ack", { id: d2.id }, i.productionManager);
    const q3 = await fl("help_raise", { request_id: uuid(), department: "quality", station: "qc_bench", note: "Hardness check on OM-2045 batch" }, i.production);
    await f.seed("update floor_help_calls set raised_at=now()-interval '3 minutes' where id=$1", [q3.id]);
    // FS-60: incidents.
    const near = await fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "high", area: "Furnace charging platform", description: "Wet scrap from the rain-soaked bin was about to be charged; operator stopped the loader in time." ,
      immediate_action: "Bin moved under shed, scrap left to dry" }, i.production);
    const aid = await fl("incident_report", { request_id: uuid(), kind: "first_aid", severity: "high", area: "Press 2 die oven", machine_id: P2, description: "Operator touched hot die bolster while changing die without heat gloves.",
      injured_person: "Suresh Kumar", immediate_action: "Burn gel applied, cooled under running water" }, i.backup);
    await fl("incident_investigate", { id: aid.id, root_cause_category: "ppe", root_cause: "Heat gloves are kept in the store, not at the die oven, so they were not at hand during the die change." }, i.factory);
    await fl("incident_action", { id: aid.id, title: "Mount glove rack with 2 pairs at each die oven", assigned_to: i.productionManager, due_date: new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 10) }, i.factory);
    const photo = `${i.company}/safety_incident/${aid.id}/${uuid()}.jpg`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#57534e"/><stop offset="1" stop-color="#1c1917"/></linearGradient></defs>
      <rect width="800" height="600" fill="url(#g)"/><rect x="180" y="170" width="440" height="260" rx="18" fill="#a8a29e" stroke="#f97316" stroke-width="10"/><circle cx="400" cy="300" r="70" fill="#292524"/>
      <text x="400" y="520" font-family="Arial" font-size="34" fill="#fafaf9" text-anchor="middle">Synthetic photo: die oven, Press 2</text></svg>`;
    fx.storage[`floor-media/${photo}`] = new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer());
    await f.db.query("insert into storage.objects(bucket_id,name) values('floor-media',$1)", [photo]);
    await fl("add_media", { parent_kind: "safety_incident", parent_id: aid.id, kind: "photo", storage_path: photo, mime_type: "image/jpeg", size_bytes: fx.storage[`floor-media/${photo}`].length }, i.backup);
    const dmg = await fl("incident_report", { request_id: uuid(), kind: "property_damage", severity: "medium", area: "Ageing oven", description: "Trolley hit the oven door frame; door seal damaged." }, i.production);
    await f.seed("update safety_incidents set occurred_at=now()-interval '9 days', reported_at=now()-interval '9 days' where id=$1", [dmg.id]);
    await fl("incident_investigate", { id: dmg.id, root_cause_category: "unsafe_condition", root_cause: "No floor marking for the trolley lane at the oven door." }, i.factory);
    await fl("incident_close", { id: dmg.id, closure_note: "Lane painted and a buffer stop fitted at the door frame." }, i.factory);
    // Permits.
    const from = new Date(Date.now() + 10 * 60000).toISOString(), until = new Date(Date.now() + 4 * 3600e3).toISOString();
    const hot = await f.call("ap_floor", "permit_request", { permit_type: "hot_work", area: "Press 1 container housing", machine_id: P1, work_description: "Weld crack on container housing bracket",
      workers: ["Suresh Kumar (welder)", "Ajay"], precautions: { combustibles_cleared: true, extinguisher_ready: true, fire_watch_named: false, cylinders_secured: true, sparks_screened: false }, valid_from: from, valid_until: until }, i.productionManager);
    const elec = await f.call("ap_floor", "permit_request", { permit_type: "electrical_isolation", area: "Press 3 main pump motor", machine_id: P3, work_description: "Replace pump motor coupling",
      workers: ["Ravi (electrician)"], isolation_points: "MCC panel 3, breaker Q12; hydraulic accumulator dump valve V4", valid_from: new Date(Date.now() - 30 * 60000).toISOString(), valid_until: new Date(Date.now() + 3 * 3600e3).toISOString() }, i.production);
    await f.call("ap_floor", "permit_issue", { id: elec.id, precautions: { supply_isolated: true, lock_and_tag_applied: true, zero_voltage_verified: true, stored_energy_released: true, keys_with_holder: true } }, i.factory);
    await f.call("ap_floor", "permit_sign_on", { id: elec.id }, i.production);
    // Daily checks: furnace failed, Press 1 OK.
    const tpls = (await fl("checklist_templates", {}, i.production)).templates;
    const furnace = tpls.find(t => t.code === "furnace_daily"), press = tpls.find(t => t.code === "press_daily");
    await fl("checklist_submit", { request_id: uuid(), template_id: furnace.id, answers: { ...Object.fromEntries(furnace.items.map(x => [x.key, "ok"])), charge_dry: "not_ok" }, notes: { charge_dry: "Rain water in scrap bin 3" } }, i.production);
    await fl("checklist_submit", { request_id: uuid(), template_id: press.id, machine_id: P1, answers: Object.fromEntries(press.items.map(x => [x.key, "ok"])) }, i.backup);
    // PPE.
    await fl("ppe_issue", { employee_user_id: i.backup, item: "heat_gloves", size: "L", quantity: 2, replace_after_days: 5 }, i.inventory);
    await fl("ppe_issue", { employee_name: "Ajay (contract)", item: "safety_shoes", size: "9", replace_after_days: 365 }, i.inventory);
    await fl("ppe_issue", { employee_user_id: i.production, item: "aluminised_apron", quantity: 1, replace_after_days: 180 }, i.factory);
    // FS-34: a refused offline entry (no injured person named) from the dispatch phone.
    await f.call("ap_offline", "submit", { request_id: uuid(), rpc: "ap_floor", command: "incident_report", queued_at: new Date(Date.now() - 40 * 60000).toISOString(),
      payload: { request_id: uuid(), kind: "injury", severity: "medium", area: "Gate", description: "Driver slipped from the truck bed while tying bundles." } }, i.dispatchUser);
    // A breakdown for the FS-87 photo / voice screen.
    const bd = f.next();
    await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status) values($1,$2,$3::text,$3::uuid,'extrusion_press',current_date,now()-interval '40 minutes','Main cylinder seal leaking','open')`, [bd, i.company, P1]);
    return { aid: aid.id, near: near.id, hot: hot.id, elec: elec.id, badge: badge.badge_code, breakdown: bd };
  })();
  return data;
}

export function shopFloorScreens(fx, data) {
  const i = fx.ids;
  const u = (screen, user, extra = "") => `${fx.base}/?screen=${screen}&user=${user}${extra}`;
  return {
    hub: u("hub", i.production), stationHi: u("station", i.production, "&station=press&lang=hi&bi=1"), furnace: u("station", i.production, "&station=furnace"),
    help: u("help", i.factory), helpDb: u("help-db", i.factory), incidentNew: u("incident-new", i.production, "&lang=hi&bi=1"), checks: u("checks", i.production),
    pin: u("pin", i.factory, "&badges=1"), labels: u("labels", i.factory), sync: u("sync", i.factory), safety: u("safety", i.factory), incidents: u("incidents", i.viewer),
    incident: u("incident", i.factory, `&id=${data.aid}`), permits: u("permits", i.factory), permitIssue: u("permit", i.factory, `&id=${data.hot}`), permitActive: u("permit", i.factory, `&id=${data.elec}`),
    checkDb: u("check-db", i.factory), ppe: u("ppe", i.inventory), wall: u("wall", i.factory), breakdown: u("breakdown", i.productionManager, `&id=${data.breakdown}`)
  };
}
