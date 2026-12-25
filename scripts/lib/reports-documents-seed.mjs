import { ids as i } from "./fs-batch4-fixture.mjs";

/** Synthetic documents in every state, made through the real commands by different people. Returns the ids of the screens. */
export async function seedDocuments(f, today) {
  const cmd = (command, payload, actor = i.production) => f.ap("document_command", command, payload, actor), read = (view, payload, actor = i.production) => f.ap("document_read", view, payload, actor);
  const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
  const approve = async code => { const [v] = await rows("select v.id,t.safety_critical s from doc_template_versions v join doc_types t on t.id=v.type_id where t.company_id=$1 and t.code=$2 and v.state='review'", [i.company, code]);
    await cmd("template_approve", { id: v.id, note: "Synthetic review for testing", ...(v.s ? { competent_name: "R. Synthetic", competent_qualification: "Test safety officer", competent_on: today } : {}) }, i.owner); };
  for (const code of ["EXT-02", "EXT-10", "EXT-13", "EXT-26", "QLT-12", "PPC-12", "RPR-06", "FND-25", "EXT-24"]) await approve(code);
  async function fill(id, actor = i.production) {
    const d = await read("instance", { id }, actor), entries = [];
    const value = x => ({ text: "Synthetic", note: "Synthetic note", num: 12.5, int: 3, money: 10, date: today, time: "10:15", datetime: `${today}T04:15:00+05:30`, yn: true, pick: x.opts?.[0], check: "yes" })[x.type];
    const within = (b, r, x) => { const l = x?.type === "num" && d.content.rows[b.k]?.find(y => y._key === r); return l && l.lower_limit != null && l.upper_limit != null ? (Number(l.lower_limit) + Number(l.upper_limit)) / 2 : undefined; };
    const add = (b, r, x) => entries.push({ b: b.k, r, f: x.k, v: within(b, r, x) ?? value(b.t === "check" ? { type: "check" } : x) });
    for (const m of d.missing) { if (m.kind === "source") continue; const b = d.spec.blocks.find(x => x.k === m.block), parts = b.fields ?? b.extra ?? b.items; if (m.field === "") for (const x of parts.filter(y => y.req)) add(b, "n1", x); else add(b, m.row ? d.content.rows[m.block]?.find((r, n) => (r.label ?? `line ${n + 1}`) === m.row)?._key ?? "n1" : "", parts.find(x => x.k === m.field)); }
    await cmd("save", { id, row_version: d.instance.row_version, entries }, actor); return read("instance", { id }, actor);
  }
  const plan = f.next(); await f.seed("insert into inspection_plans(id,company_id,profile_id,version,status,sampling_instruction,created_by,approved_by,approved_by_name,approved_at) values($1,$2,$3,1,'approved','First piece and every fifth billet (synthetic)',$4,$5,'Fixture owner',now())", [plan, i.company, i.profile2, i.quality, i.owner]);
  await f.seed("insert into inspection_plan_items(plan_id,company_id,seq,characteristic,unit,method,nominal,lower_limit,upper_limit) values($1,$2,1,'Overall width','mm','Vernier',60,59.8,60.2),($1,$2,2,'Wall thickness','mm','Micrometer',1.5,1.4,1.6),($1,$2,3,'Straightness','mm','Straight edge',0,0,1.5)", [plan, i.company]);
  const press = f.next(); await f.seed("insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,'Test press 1','extrusion_press','active',true)", [press, i.company]);
  const jobs = []; for (const kg of [900, 640, 1200]) jobs.push(await f.job({ kg, input: kg * 1.12, scrap: kg * 0.08 }));
  await f.seed("update production_jobs set machine_id=$1 where id=any($2::uuid[])", [press, jobs]);
  const out = { jobs, press }, make = async (code, anchor_id, extra = {}, actor = i.production) => (await cmd("generate", { code, ...(anchor_id ? { anchor_id } : {}), ...extra }, actor)).id;
  out.open = await make("EXT-10", jobs[0]); out.returned = await make("EXT-10", jobs[1]); out.approved = await make("EXT-10", jobs[2]); out.waiting = await make("EXT-13", jobs[0]); out.card = await make("EXT-02", jobs[0]); out.recon = await make("EXT-26", jobs[0]);
  for (const id of [out.returned, out.approved, out.waiting]) { const d = await fill(id); if (!d.missing.length) await cmd("submit", { id }); }
  const state = async id => (await read("instance", { id })).instance.state;
  if (await state(out.returned) === "pending_verification") await cmd("verify", { id: out.returned, decision: "returned", note: "Wall thickness at point 3 is not recorded" }, i.quality);
  if (await state(out.approved) === "pending_verification") { await cmd("verify", { id: out.approved, decision: "accepted" }, i.quality); if (await state(out.approved) === "pending_approval") await cmd("approve", { id: out.approved, decision: "accepted" }, i.factory); }
  await cmd("discrepancy", { id: out.card, on: true, note: "Billet count on paper is one more than issued" });
  const { id: printer } = await cmd("destination_save", { name: "Press office printer", department: "EXT", kind: "office", paper: "A4", location: "Shift office" }, i.owner);
  await cmd("print", { id: out.card, destination_id: printer, copies: 2 });
  await cmd("contingency", { code: "EXT-10", quantity: 2, issued_to: "Press shift in-charge", reason: "Kept at the press for network failures" }, i.productionManager);
  await cmd("schedule_save", { code: "RPR-06", cadence: "daily", recipient_roles: ["owner", "factory_manager"] }, i.owner);
  await cmd("tolerance_propose", { stage: "extrusion", percent: 1.5, effective_from: today, basis: "Synthetic weighing trial for testing" }, i.productionManager);
  await cmd("standard_set", { metric: "Extrusion recovery", applies_to: "Test press 1", standing: "proposed", value: 82, unit: "%", effective_from: today, evidence: "Synthetic trial for testing only" }, i.quality);
  await cmd("favourite", { code: "EXT-02", on: true }, i.owner);
  out.token = (await read("instance", { id: out.card })).instance.token;
  return out;
}
