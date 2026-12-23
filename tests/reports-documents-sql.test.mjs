import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Reports & Documents Centre (migrations 20261222100000-120000). Synthetic data only.
let f, today;
test.before(async () => { f = await createBatch4Fixture(); today = (await f.db.query("select private.business_today()::text d")).rows[0].d; });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); await plan(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload = {}, actor = i.production) => f.ap("document_command", command, payload, actor);
const read = (view, payload = {}, actor = i.production) => f.ap("document_read", view, payload, actor);
const refused = async (promise, pattern) => { await assert.rejects(promise, e => { assert.match(e.message, pattern); return true; }); };
const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const approve = async (...codes) => { for (const code of codes) {
  const [v] = await rows("select v.id,t.safety_critical s from doc_template_versions v join doc_types t on t.id=v.type_id where t.company_id=$1 and t.code=$2 and v.state='review'", [i.company, code]);
  await cmd("template_approve", { id: v.id, note: "Reviewed against the paper form", ...(v.s ? { competent_name: "R. Synthetic", competent_qualification: "Test safety officer", competent_on: today } : {}) }, i.owner);
} };
/** The quality plan that gives EXT-10 and EXT-13 their characteristics. */
async function plan() {
  const id = f.next();
  await f.seed("insert into inspection_plans(id,company_id,profile_id,version,status,sampling_instruction,created_by,approved_by,approved_by_name,approved_at) values($1,$2,$3,1,'approved','First piece (synthetic)',$4,$5,'Fixture owner',now())", [id, i.company, i.profile2, i.quality, i.owner]);
  await f.seed("insert into inspection_plan_items(plan_id,company_id,seq,characteristic,unit,nominal,lower_limit,upper_limit) values($1,$2,1,'Overall width','mm',60,59.8,60.2),($1,$2,2,'Wall thickness','mm',1.5,1.4,1.6)", [id, i.company]);
}
const press = async () => { const id = f.next(); await f.seed("insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,$3,'extrusion_press','active',true)", [id, i.company, `Press ${id.slice(-4)}`]); return id; };
/** A reading in the middle of the limits on its line. */
const within = (d, b, r, x) => { const line = x.type === "num" && d.content.rows[b]?.find(l => l._key === r); return line && line.lower_limit != null && line.upper_limit != null ? (Number(line.lower_limit) + Number(line.upper_limit)) / 2 : undefined; };
/** Fills every value still missing that a person records. */
async function fill(id, actor = i.production, over = {}) {
  const d = await read("instance", { id }, actor), entries = [];
  const fields = new Map(d.spec.blocks.flatMap(b => (b.fields ?? b.extra ?? b.items ?? []).map(x => [`${b.k}/${x.k}`, b.t === "check" ? { type: "check" } : x])));
  const value = x => ({ text: "Synthetic", note: "Synthetic note", num: 12.5, int: 3, money: 10, date: today, time: "10:15", datetime: `${today}T10:15:00+05:30`, yn: true, pick: x.opts?.[0], check: "yes" })[x.type];
  const add = (b, r, k) => entries.push({ b, r, f: k, v: over[k] ?? within(d, b, r, fields.get(`${b}/${k}`)) ?? value(fields.get(`${b}/${k}`)) });
  for (const m of d.missing) {
    if (m.kind === "source") continue;
    if (m.field === "") for (const x of d.spec.blocks.find(b => b.k === m.block).extra.filter(x => x.req)) add(m.block, "n1", x.k);
    else add(m.block, m.row ? d.content.rows[m.block]?.find((r, n) => (r.label ?? `line ${n + 1}`) === m.row)?._key ?? "n1" : "", m.field);
  }
  const s = await cmd("save", { id, row_version: d.instance.row_version, entries }, actor);
  return { d: await read("instance", { id }, actor), s };
}

test("the register holds every document, each with a valid template that nobody has approved", async () => {
  const [n] = await rows("select count(*)::int n, count(*) filter (where class='analysis')::int analysis, count(distinct code)::int codes from doc_types where company_id=$1", [i.company]);
  assert.deepEqual(n, { n: 474, analysis: 83, codes: 474 });
  await f.db.query("select private.doc_check_spec(t.anchor,v.spec) from doc_types t join doc_template_versions v on v.type_id=t.id where t.company_id=$1", [i.company]);
  assert.equal((await rows("select 1 from doc_template_versions where state='approved'")).length, 0);
  assert.equal((await rows("select r.trigger_key,t.code from doc_trigger_rules r join doc_types t on t.id=r.type_id left join private.doc_trigger_catalog() c on c.key=r.trigger_key and c.anchor=t.anchor where c.key is null")).length, 0);
  assert.equal((await rows("select 1 from doc_gate_requirements r join doc_types t on t.id=r.type_id left join private.doc_gate_catalog() c on c.key=r.gate_key and c.anchor=t.anchor where c.key is null or r.enabled")).length, 0);
});

test("every document type reads its sources without an error, for periods and for a real record of each kind", async () => {
  const job = await f.job({ kg: 900, input: 1000, scrap: 60 });
  const types = await rows("select t.code,t.anchor,v.spec from doc_types t join doc_template_versions v on v.type_id=t.id where t.company_id=$1 order by 1", [i.company]);
  const anchors = await rows("select key,table_name from private.doc_anchor_catalog()"), record = {};
  for (const a of anchors) record[a.key] = (await rows(`select id from public.${a.table_name} where company_id=$1 limit 1`, [i.company]))[0]?.id ?? null;
  record.job = job;
  for (const t of types) {
    const { rows: [r] } = await f.db.query("select private.doc_values($1,$2,$3,$4,private.business_today()-30,private.business_today(),'Shift A',null,true) v", [i.company, t.spec, t.anchor, record[t.anchor] ?? null]).catch(e => { throw Error(`${t.code}: ${e.message}`); });
    assert.ok(r.v.values, t.code);
  }
  for (const a of anchors) await f.db.query("select private.doc_anchor_label($1,$2,$3)", [i.company, a.key, record[a.key]]).catch(e => { throw Error(`${a.key}: ${e.message}`); });
});

test("a document is numbered, filled, verified and approved by three different people; nothing incomplete passes", async () => {
  const job = await f.job({ kg: 500, status: "in_progress" });
  const made = await cmd("generate", { code: "EXT-10", anchor_id: job });
  assert.match(made.number, /^EXT-10-\d{4}-\d{6}$/);
  assert.equal((await cmd("generate", { code: "EXT-10", anchor_id: job })).duplicate, true);
  let d = await read("instance", { id: made.id });
  assert.equal(d.instance.state, "generated"); assert.ok(d.missing.length > 0); assert.equal(d.instance.missing, d.missing.length);
  await refused(cmd("submit", { id: made.id }), /required items are still missing/);
  const block = d.spec.blocks.find(b => b.t === "fields" && b.fields.some(x => !x.src)), num = d.spec.blocks.flatMap(b => (b.fields ?? []).map(x => ({ b: b.k, ...x }))).find(x => x.type === "num" && !x.src);
  await refused(cmd("save", { id: made.id, entries: [{ b: num.b, f: num.k, v: "about ten" }] }), /not a valid number/);
  await refused(cmd("save", { id: made.id, entries: [{ b: block.k, f: "no_such_field", v: "x" }] }), /no such field/);
  const bound = d.spec.blocks.flatMap(b => (b.fields ?? []).map(x => ({ b: b.k, ...x }))).find(x => x.src);
  await refused(cmd("save", { id: made.id, entries: [{ b: bound.b, f: bound.k, v: "typed over" }] }), /comes from its source record/);
  await refused(cmd("save", { id: made.id, row_version: 99, entries: [] }), /Someone else changed/);
  d = (await fill(made.id)).d;
  const source = d.missing.filter(m => m.kind === "source");
  if (source.length) { // complete the source record, never the form
    await f.seed("update production_jobs set die_id=$2, machine_id=$3 where id=$1", [job, i.die, await press()]);
    d = await read("instance", { id: made.id });
  }
  assert.deepEqual(d.missing, []);
  await cmd("submit", { id: made.id });
  await refused(cmd("save", { id: made.id, entries: [{ b: num.b, f: num.k, v: 1 }] }), /locked/);
  await refused(cmd("verify", { id: made.id, decision: "accepted" }), /may not do this/);
  await cmd("verify", { id: made.id, decision: "returned", note: "Check the weight per metre" }, i.quality);
  await cmd("save", { id: made.id, reason: "Weighed again", entries: [{ b: num.b, f: num.k, v: 0.97 }] });
  assert.equal((await read("instance", { id: made.id })).changes[0].reason, "Weighed again");
  await cmd("submit", { id: made.id });
  await cmd("verify", { id: made.id, decision: "accepted" }, i.quality);
  assert.equal((await read("instance", { id: made.id })).instance.state, "pending_approval");
  await refused(cmd("approve", { id: made.id, decision: "accepted" }, i.quality), /other than the verifier/);
  await refused(cmd("approve", { id: made.id, decision: "accepted" }, i.owner), /template of EXT-10 is not approved/);
  await approve("EXT-10");
  await cmd("approve", { id: made.id, decision: "accepted" }, i.owner);
  // The finished document keeps what was signed, even when the source record changes.
  await f.seed("update production_jobs set job_number='CHANGED-LATER' where id=$1", [job]);
  d = await read("instance", { id: made.id });
  assert.equal(d.instance.state, "approved"); assert.notEqual(d.content.values["job.job_number"], "CHANGED-LATER");
  await refused(f.raw("update doc_entries set value_number=1 where instance_id=$1 and value_number is not null", [made.id]), /locked/);
  await refused(f.raw("update doc_status_history set reason='x' where instance_id=$1", [made.id]), /cannot be changed/);
  await refused(cmd("cancel", { id: made.id, reason: "Not needed" }, i.quality), /Amend it instead/);

  const amended = await cmd("amend", { id: made.id, reason: "Weight per metre was misread" });
  assert.equal(amended.revision, 2); assert.equal(amended.number, made.number);
  await cmd("save", { id: amended.id, reason: "Weight per metre was misread", entries: [{ b: num.b, f: num.k, v: 0.95 }] });
  assert.equal((await read("instance", { id: made.id })).instance.state, "approved", "the original stands until the amendment is approved");
  await cmd("submit", { id: amended.id }); await cmd("verify", { id: amended.id, decision: "accepted" }, i.quality); await cmd("approve", { id: amended.id, decision: "accepted" }, i.owner);
  d = await read("instance", { id: made.id });
  assert.equal(d.instance.state, "superseded"); assert.equal(d.instance.superseded_by, amended.id); assert.equal(d.revisions.length, 2);
});

test("an inspection with nothing measured cannot be submitted", async () => {
  await f.seed("update inspection_plans set superseded_at=now() where company_id=$1", [i.company]);
  const job = await f.job({ kg: 500, status: "in_progress" }), made = await cmd("generate", { code: "EXT-10", anchor_id: job }), { d } = await fill(made.id);
  assert.deepEqual(d.missing.map(m => [m.section, m.kind, m.label]), [["Measured dimensions", "source", "At least one line from the ERP records"]]);
  await refused(cmd("submit", { id: made.id }), /missing|complete/i);
  assert.ok(["generated", "in_progress"].includes((await read("instance", { id: made.id })).instance.state));
});

test("a reading outside its limits cannot be called OK, and a failed check never opens a gate", async () => {
  await approve("EXT-10", "EXT-13"); await f.db.exec("reset role; update doc_gate_requirements set enabled=true where gate_key='job_complete'");
  const job = await f.job({ kg: 500, status: "in_progress" }), finish = async (code, over) => {
    const { id } = await cmd("generate", { code, anchor_id: job }); const { d } = await fill(id, i.production, over); return { id, d };
  };
  const { id: sheet } = await finish("EXT-13"); await cmd("submit", { id: sheet }); await cmd("verify", { id: sheet, decision: "accepted" }, i.quality);
  const { id, d } = await finish("EXT-10"), table = d.spec.blocks.find(b => b.list === "characteristics"), line = d.content.rows[table.k][0], measured = table.extra.find(x => x.type === "num"), result = table.extra.find(x => x.type === "pick");
  const put = async (k, v) => cmd("save", { id, row_version: (await read("instance", { id })).instance.row_version, reason: "Measured again", entries: [{ b: table.k, r: line._key, f: k, v }] });
  await put(measured.k, 61.5); await refused(cmd("submit", { id }), /cannot be marked OK: Overall width Measured: 61\.5 is outside 59\.8 to 60\.2/);
  await put(result.k, "Not OK"); await cmd("submit", { id });
  assert.deepEqual((await read("instance", { id })).instance.failed, ["Overall width Measured: 61.5 is outside 59.8 to 60.2", "Overall width Result: Not OK"]);
  await cmd("verify", { id, decision: "accepted" }, i.quality); await cmd("approve", { id, decision: "accepted" }, i.owner);
  const open = async () => { await f.db.exec("reset role"); return (await rows("select private.doc_gate_open_items($1,'job_complete','job',$2) x", [i.company, job]))[0].x.map(x => `${x.code} ${x.state}`); };
  assert.deepEqual(await open(), ["EXT-10 approved, but a check failed"]);
  const again = await cmd("amend", { id, reason: "Die corrected and measured again" }); const next = await read("instance", { id: again.id });
  for (const [k, v] of [[measured.k, 60], [result.k, "OK"]]) await cmd("save", { id: again.id, row_version: (await read("instance", { id: again.id })).instance.row_version, reason: "New first piece", entries: [{ b: table.k, r: line._key, f: k, v }] });
  assert.equal(next.instance.failed.length, 0);
  await cmd("submit", { id: again.id }); await cmd("verify", { id: again.id, decision: "accepted" }, i.quality); await cmd("approve", { id: again.id, decision: "accepted" }, i.owner);
  assert.deepEqual(await open(), []);
});

test("a control gate stops the work until its document is verified on an approved template; an override needs two people and works once", async () => {
  const job = await f.job({ kg: 500, status: "ready" });
  const machine = await press();
  await f.seed("update production_jobs set die_id=coalesce(die_id,$2), machine_id=$3 where id=$1", [job, i.die, machine]);
  await f.seed("insert into production_plan_slots(company_id,production_job_id,machine_id,status,planned_start_at,planned_end_at) values($1,$2,$3,'released',now(),now()+interval '4 hours')", [i.company, job, machine]);
  await refused(cmd("gate_set", { gate: "job_start", code: "EXT-06", enabled: true }, i.owner), /cannot guard/);
  await refused(cmd("gate_set", { gate: "job_start", code: "EXT-02", enabled: true }, i.owner), /Approve the template/);
  await approve("EXT-02"); await cmd("gate_set", { gate: "job_start", code: "EXT-02", enabled: true }, i.owner);
  const start = () => f.raw("update production_jobs set remarks='gate', status='in_progress' where id=$1", [job]);
  const open = async () => (await read("gate", { gate: "job_start", anchor_id: job })).open;
  await refused(start(), /Start an extrusion run is blocked. Still needed: EXT-02/);
  const made = await cmd("generate", { code: "EXT-02", anchor_id: job });
  assert.equal((await open())[0].state, "generated", "printing or generating never satisfies the gate");
  await refused(start(), /blocked/);
  await refused(cmd("override_request", { gate: "job_start", anchor_id: job, reason: "short" }), /at least 10/);
  const { id } = await cmd("override_request", { gate: "job_start", anchor_id: job, reason: "Customer truck is waiting at the gate" }, i.owner);
  await refused(cmd("override_decide", { id, accept: true, note: "Agreed" }, i.owner), /other than the requester/);
  await refused(cmd("override_decide", { id, accept: true, note: "Agreed" }, i.production), /Only the owner/);
  await cmd("override_decide", { id, accept: true, note: "Agreed on the phone" }, i.admin);
  await f.db.exec("savepoint gate_ok"); await start();
  assert.equal((await rows("select state from doc_gate_overrides where id=$1", [id]))[0].state, "used");
  await f.db.exec("rollback to savepoint gate_ok");
  await fill(made.id); const d = await read("instance", { id: made.id }); assert.deepEqual(d.missing, []);
  await cmd("submit", { id: made.id }); await cmd("verify", { id: made.id, decision: "accepted" }, i.quality);
  assert.deepEqual(await open(), []);
});

test("events make one document each, never block the shop floor, and failures can be seen and retried", async () => {
  await approve("MNT-01", "EXT-26");
  const machine = await press(), add = () => f.raw("insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,issue_description,status,reported_by) values($1,$2,'PRESS',$3,'press',private.business_today(),'Hydraulic leak','open','Synthetic')", [f.next(), i.company, machine]);
  await add();
  const [made] = await rows("select * from doc_instances where code='MNT-01'");
  assert.equal(made.trigger_key, "breakdown_open"); assert.equal(made.created_by === null || typeof made.created_by === "string", true);
  await f.db.query("select private.doc_fire($1,'breakdown_open',$2,null,null,null,null,$3)", [i.company, made.anchor_id, made.anchor_id]);
  assert.equal((await rows("select 1 from doc_instances where code='MNT-01'")).length, 1, "the same event never makes a second document");
  assert.ok((await rows("select 1 from notifications where condition_key like $1", [`doc:${made.id}%`])).length > 0);
  await f.seed("update doc_template_versions set spec=jsonb_set(spec,'{blocks,0,fields,0,src}','\"calc.boom.boom\"') where type_id=(select id from doc_types where company_id=$1 and code='EXT-26')", [i.company]);
  await f.seed("update doc_types set active=true where code='EXT-26'");
  await f.seed("update doc_generation_jobs set state='failed', last_error='The source was locked', instance_id=null where instance_id=$1", [made.id]);
  await f.seed("delete from doc_status_history where instance_id=$1", [made.id]); await f.seed("delete from doc_instances where id=$1", [made.id]);
  const config = await read("configuration", {}, i.owner);
  assert.equal(config.failures[0].code, "MNT-01");
  await cmd("retry", { id: config.failures[0].id }, i.owner);
  assert.equal((await rows("select 1 from doc_instances where code='MNT-01'")).length, 1);
});

/** Copies of the source tables carry only the document triggers, so each rule is tested by itself against a real record. */
async function probe() {
  const triggers = await rows("select t.*,a.table_name home from private.doc_trigger_catalog() t left join private.doc_anchor_catalog() a on a.key=t.anchor order by 1"), gates = await rows("select g.*,a.table_name home from private.doc_gate_catalog() g join private.doc_anchor_catalog() a on a.key=g.anchor order by 1");
  await f.db.exec("reset role; create schema probe");
  for (const t of new Set([...triggers, ...gates].map(x => x.table_name))) await f.db.exec(`create table probe.${t} as select * from public.${t} with no data; create trigger zz_doc_gate before insert or update on probe.${t} for each row execute function private.doc_gate_event(); create trigger zz_doc_source_event after insert or update on probe.${t} for each row execute function private.doc_source_event()`);
  const records = {};
  for (const home of new Set([...triggers, ...gates].map(x => x.home).filter(Boolean))) {
    let [r] = await rows(`select id from public.${home} where company_id=$1 limit 1`, [i.company]);
    if (!r) { // no fixture record of this kind: a bare one, enough to be documented
      const cols = await rows("select column_name n,data_type t,udt_name u from information_schema.columns where table_schema='public' and table_name=$1 and is_nullable='NO' and column_default is null and is_generated='NEVER' and is_identity='NO'", [home]);
      const id = f.next(), row = { id, company_id: i.company };
      for (const c of await rows("select conname n from pg_constraint where conrelid=$1::regclass and contype='c'", [`public.${home}`])) await f.db.exec(`alter table public.${home} drop constraint "${c.n}"`);
      for (const c of cols) if (!(c.n in row)) row[c.n] = c.t === "uuid" ? i.owner : /int|numeric|double/.test(c.t) ? 1 : c.t === "date" ? today : /^timestamp/.test(c.t) ? new Date().toISOString() : c.t === "boolean" ? false : c.t === "jsonb" ? {} : c.t === "ARRAY" ? [] : "Synthetic record";
      await f.db.exec("set session_replication_role=replica");
      await f.db.query(`insert into public.${home}(${Object.keys(row).join(",")}) select ${Object.keys(row).join(",")} from jsonb_populate_record(null::public.${home},$1)`, [JSON.stringify(row)]).catch(e => { throw Error(`${home}: ${e.message}`); });
      await f.db.exec("set session_replication_role=origin"); r = { id };
    }
    records[home] = r.id;
  }
  /** Puts a row in the probe table before the event, then makes the event happen. */
  const happen = async (x, id, extra = {}) => {
    const first = { id: f.next(), company_id: i.company, ...extra, [x.id_col]: id };
    const put = row => f.db.query(`insert into probe.${x.table_name} select * from jsonb_populate_record(null::probe.${x.table_name},$1)`, [JSON.stringify(row)]);
    if (!x.when_col) return put(first);
    await f.db.exec("set session_replication_role=replica"); await put({ ...first, [x.when_col]: x.vals[0] === "*" ? null : "before" }); await f.db.exec("set session_replication_role=origin");
    const value = x.vals[0] === "*" ? new Date().toISOString() : x.vals[0];
    await f.db.query(`update probe.${x.table_name} set ${x.when_col}=$1 where ${x.id_col}=$2`, [value, id]);
    return f.db.query(`update probe.${x.table_name} set ${x.when_col}=$1 where ${x.id_col}=$2`, [value, id]);
  };
  return { triggers, gates, records, happen };
}
const approveAll = where => f.db.exec(`set session_replication_role=replica; update doc_template_versions v set state='approved',approved_at=now() from doc_types t where t.id=v.type_id and ${where}; set session_replication_role=origin`);

test("every automatic trigger makes its documents, once, from its own event", async () => {
  const p = await probe(); await approveAll("exists (select 1 from doc_trigger_rules r where r.type_id=t.id)");
  const attached = new Set((await rows("select c.relname n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace s on s.oid=c.relnamespace where s.nspname='public' and t.tgname='zz_doc_source_event' and t.tgenabled='O'")).map(r => r.n));
  for (const t of p.triggers) {
    assert.ok(attached.has(t.table_name), `${t.table_name} has no document trigger`);
    const expected = (await rows("select t.code from doc_trigger_rules r join doc_types t on t.id=r.type_id where r.company_id=$1 and r.trigger_key=$2 and r.enabled order by 1", [i.company, t.key])).map(r => r.code);
    assert.ok(expected.length, `${t.key} makes no document`);
    const before = new Set((await rows("select id from doc_instances")).map(r => r.id));
    const machine = t.id_col === "machine_id" ? await press() : null;
    await f.db.exec("reset role");
    const id = machine ?? p.records[t.home] ?? f.next();
    await p.happen(t, id, { crew_role: "operator", period_start: new Date().toISOString(), shift_label: `Shift ${t.key}` });
    const made = (await rows("select i.id,t.code,i.trigger_key,i.anchor_id from doc_instances i join doc_types t on t.id=i.type_id")).filter(r => !before.has(r.id) && r.trigger_key === t.key);
    const failed = await rows("select t.code,j.last_error from doc_generation_jobs j join doc_types t on t.id=j.type_id where j.trigger_key=$1 and j.state='failed' and (j.anchor_id is null or j.anchor_id=$2)", [t.key, id]);
    assert.deepEqual(failed, [], t.key);
    assert.deepEqual(made.map(r => r.code).sort(), expected, t.key);
    if (t.anchor !== "shift") assert.ok(made.every(r => r.anchor_id === p.records[t.home]), `${t.key} is about another record`);
  }
});

test("every control gate stops its step until all its documents are finished, then lets it through", async () => {
  const p = await probe(); await approveAll("exists (select 1 from doc_gate_requirements r where r.type_id=t.id)");
  const attached = new Set((await rows("select c.relname n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace s on s.oid=c.relnamespace where s.nspname='public' and t.tgname='zz_doc_gate' and t.tgenabled='O'")).map(r => r.n));
  await f.db.exec("update doc_gate_requirements set enabled=true");
  for (const g of p.gates) {
    assert.ok(attached.has(g.table_name), `${g.table_name} has no gate`);
    const id = p.records[g.home], codes = (await rows("select t.code from doc_gate_requirements r join doc_types t on t.id=r.type_id where r.company_id=$1 and r.gate_key=$2 order by 1", [i.company, g.key])).map(r => r.code);
    assert.ok(codes.length, `${g.key} needs no document`);
    const step = async () => { await f.db.exec("savepoint step"); try { await p.happen(g, id); return null; } catch (e) { return e.message; } finally { await f.db.exec("rollback to savepoint step"); } };
    for (const code of codes) assert.match(await step() ?? "allowed", new RegExp(`is blocked\\. Still needed: .*${code}`), `${g.key} without ${code}`);
    for (const code of codes) {
      const made = await cmd("generate", { code, anchor_id: id }, i.owner);
      await f.db.exec("reset role");
      assert.match(await step() ?? "allowed", new RegExp(code), `${g.key}: making ${code} is not enough`);
      await f.db.exec("set session_replication_role=replica"); await f.db.query("update doc_instances set state='approved',missing_count=0,has_discrepancy=false where id=$1", [made.id]); await f.db.exec("set session_replication_role=origin");
    }
    assert.equal(await step(), null, g.key);
  }
});

test("a document names the released SOP of its area and keeps it once submitted", async () => {
  const area = (await rows("select sop_area from doc_types where company_id=$1 and code='EXT-10'", [i.company]))[0].sop_area, id = f.next(), job = await f.job({ kg: 300, status: "in_progress" });
  assert.equal((await rows("select 1 from doc_types t left join private.sop_areas() a on a.code=t.sop_area where a.code is null")).length, 0);
  const made = await cmd("generate", { code: "EXT-10", anchor_id: job });
  await f.seed("set session_replication_role=replica"); await f.seed("insert into operating_procedures(id,company_id,title,purpose,scope_label,owner_id,owner_name,review_due,created_by,department_area,routine_kind,prompts,request_payload) values($1,$2,'Synthetic extrusion procedure','Synthetic purpose','Press',$3,'Fixture owner',$4,$3,$5,'none','[]','{}')", [id, i.company, i.owner, today, area]);
  assert.equal((await read("type", { code: "EXT-10" })).type.sops.find(s => s.id === id).version, null);
  await f.seed("insert into procedure_versions(id,company_id,procedure_id,version_no,status,steps,change_summary,content_hash,author_id,author_name,reviewer_id,reviewer_name,submitted_at,released_at,effective_from,in_flight_policy) values($4,$1,$2,3,'released','[{\"text\":\"Synthetic step\"}]','Synthetic','x',$3,'Fixture owner',$5,'Fixture quality',now(),now(),$6,'keep_current')", [i.company, id, i.owner, f.next(), i.quality, today]); await f.seed("set session_replication_role=origin");
  assert.equal((await read("instance", { id: made.id })).content.sop.find(s => s.id === id).version, 3);
  await fill(made.id); await cmd("submit", { id: made.id });
  await f.seed("update operating_procedures set is_active=false where id=$1", [id]);
  assert.equal((await read("instance", { id: made.id })).content.sop.find(s => s.id === id).version, 3);
  assert.equal((await read("type", { code: "EXT-10" })).type.sops.some(s => s.id === id), false);
});

test("safety-critical documents stay unusable until a competent person is recorded", async () => {
  const [t] = await rows("select t.code,v.id from doc_types t join doc_template_versions v on v.type_id=t.id where t.company_id=$1 and t.safety_critical and t.anchor='permit' order by 1 limit 1", [i.company]);
  await refused(cmd("generate", { code: t.code, anchor_id: crypto.randomUUID() }), /competent person must review/);
  await refused(cmd("template_approve", { id: t.id, note: "Looks right to me" }, i.owner), /safety-critical/);
  await refused(cmd("template_approve", { id: t.id, note: "Looks right to me" }, i.production), /Only the owner/);
  const n = await cmd("template_bulk_approve", { department: "EHS", note: "Compared with the paper forms" }, i.owner);
  assert.ok(n.approved > 0);
  assert.equal((await rows("select 1 from doc_types t join doc_template_versions v on v.type_id=t.id and v.state='approved' where t.safety_critical")).length, 0, "bulk approval never touches a safety-critical template");
});

test("the designer accepts approved sources only, keeps old revisions and sends copies through review again", async () => {
  await refused(read("template", { code: "EXT-10" }), /template designer/);
  const { versions: [v] } = await read("template", { code: "EXT-10" }, i.owner);
  const edit = change => { const spec = structuredClone(v.spec); change(spec); return cmd("template_draft", { code: "EXT-10", spec, note: "Changed the heading" }, i.owner); };
  await refused(edit(s => { s.blocks[0].fields[0].src = "job.machine_id"; }), /not approved/);
  await refused(edit(s => { s.blocks[0].fields[0].src = "app_users.email"; }), /not approved/);
  await refused(edit(s => { s.blocks.push({ t: "table", k: "x1", title: "X", data: "select 1", cols: [{ c: "a" }], extra: [], blank: 0 }); }), /not approved/);
  await refused(edit(s => { s.script = "alert(1)"; }), /unknown part/);
  await approve("EXT-10");
  const { id } = await edit(s => { s.signers = ["Operator", "Quality"]; });
  await cmd("template_submit", { id }, i.owner);
  await refused(cmd("template_approve", { id, note: "Reviewed" }, i.owner), /other than the person who submitted/);
  await cmd("template_approve", { id, note: "Reviewed" }, i.admin);
  const after = await read("template", { code: "EXT-10" }, i.owner);
  assert.deepEqual(after.versions.map(x => [x.revision, x.state]), [[2, "approved"], [1, "retired"]]);
  await refused(f.raw("update doc_template_versions set spec='{\"blocks\":[]}' where id=$1", [id]), /cannot be edited/);
  await cmd("template_copy", { id: v.id, note: "Back to the first layout" }, i.owner);
  assert.deepEqual((await read("template", { code: "EXT-10" }, i.owner)).versions[0].spec, v.spec);
});

test("roles: finance and HR stay private, amounts are removed, viewers cannot change anything, other companies see nothing", async () => {
  await refused(read("type", { code: "FIN-01" }), /not found/); await refused(cmd("generate", { code: "FIN-01" }), /not found/);
  assert.equal((await read("library", { department: "FIN" })).total, 0); assert.equal((await read("library", { department: "FIN" }, i.accounts)).total, 20);
  assert.equal((await read("library", { department: "CST" }, i.quality)).total, 0);
  const all = await read("library", { limit: 100 }, i.owner); assert.equal(all.total, 474); assert.equal(all.items.length, 100);
  const quoteSpec = { v: 1, size: "A4", signers: [], blocks: [{ t: "fields", k: "a", title: "A", fields: [{ k: "o", label: "Order", type: "text", src: "order.order_number" }, { k: "v", label: "Value", type: "money", src: "order.order_value" }] }] };
  const order = (await f.order({ kg: 800 })).order;
  const [{ v }] = await rows("select private.doc_values($1,$2,'order',$3,null,null,null,null,false) v", [i.company, quoteSpec, order]);
  assert.deepEqual(v.hidden, ["order.order_value"]); assert.ok(!("order.order_value" in v.values));
  await cmd("generate", { code: "SAL-14", anchor_id: order }, i.sales);
  const direct = async (actor, sql) => { await f.db.exec("savepoint d; set local role authenticated"); try { await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]); return (await f.db.query(sql)).rows; } finally { await f.db.exec("rollback to savepoint d"); } };
  assert.equal((await direct(i.production, "select 1 from doc_types where department in ('FIN','CST')")).length, 0);
  assert.equal((await direct(i.dispatchUser, "select 1 from doc_instances where code='SAL-14'")).length, 0, "a dispatcher has no access to sales documents");
  assert.ok((await direct(i.sales, "select 1 from doc_instances where code='SAL-14'")).length === 1);
  assert.equal((await direct(i.foreign, "select 1 from doc_instances")).length, 0);
  await assert.rejects(direct(i.owner, "select 1 from doc_snapshots"), /permission denied/);
  await assert.rejects(direct(i.owner, "update doc_types set active=false"), /permission denied/);
  await assert.rejects(direct(i.owner, "select private.doc_rows(null,'select 1',null,null,null,null,null,false)"), /permission denied/);
  await refused(cmd("generate", { code: "SAL-14", anchor_id: order }, i.viewer), /only read/);
});

test("contingency numbers: issued with a reason, typed in later with the original times, duplicates questioned", async () => {
  const job = await f.job({ kg: 400, status: "in_progress" });
  await refused(cmd("contingency", { code: "EXT-13", quantity: 2, issued_to: "Shift A", reason: "Power cut" }, i.production), /contingency numbers/);
  const { ids, numbers } = await cmd("contingency", { code: "EXT-13", quantity: 3, issued_to: "Shift A supervisor", reason: "Power cut in the press shop" }, i.quality);
  assert.equal(new Set(numbers).size, 3);
  await refused(cmd("submit", { id: ids[0] }), /Link this contingency form/);
  await refused(cmd("link", { id: ids[0], anchor_id: job }), /started and completed/);
  await cmd("link", { id: ids[0], anchor_id: job, paper_started_at: `${today}T00:05:00+05:30`, paper_completed_at: `${today}T00:06:00+05:30` });
  await refused(cmd("link", { id: ids[1], anchor_id: job, paper_started_at: `${today}T00:05:00+05:30`, paper_completed_at: `${today}T00:06:00+05:30` }), /already covers this record/);
  const { d } = await fill(ids[0]); assert.ok(d.entries.every(e => e.source === "paper")); assert.ok(d.instance.paper_completed_at);
});

test("printing: queued is not printed; a person confirms; a reprint needs a supervisor and a reason", async () => {
  const job = await f.job({ kg: 400, status: "in_progress" });
  const made = await cmd("generate", { code: "EXT-13", anchor_id: job });
  const { id: printer } = await cmd("destination_save", { name: "Press shop office", department: "EXT", kind: "office", paper: "A4" }, i.owner);
  const { job_id } = await cmd("print", { id: made.id, destination_id: printer, copies: 2 });
  await refused(cmd("print_state", { id: job_id, state: "confirmed" }), /cannot change that way/);
  await cmd("print_state", { id: job_id, state: "opened" }); assert.equal((await read("instance", { id: made.id })).instance.state, "generated");
  await cmd("print_state", { id: job_id, state: "confirmed" });
  const d = await read("instance", { id: made.id }); assert.equal(d.instance.state, "issued"); assert.equal(d.prints[0].state, "confirmed");
  await refused(cmd("print", { id: made.id, destination_id: printer }), /supervisor must authorise/);
  await refused(cmd("print", { id: made.id, destination_id: printer }, i.quality), /reason for the reprint/);
  await cmd("print", { id: made.id, destination_id: printer, reason: "First copy got oil on it" }, i.quality);
  assert.deepEqual((await read("print_queue", { state: "queued,opened,failed,confirmed" }, i.owner)).items.map(x => x.reprint).sort(), [false, true]);
});

test("schedules report the last complete period, tell only permitted readers, and show failures", async () => {
  await refused(cmd("schedule_save", { code: "EXT-13", cadence: "daily" }, i.owner), /for a period/);
  const [s] = await rows("select s.id from doc_schedules s join doc_types t on t.id=s.type_id where t.company_id=$1 and t.code='RPR-03'", [i.company]);
  assert.equal((await cmd("schedule_save", { id: s.id, run_now: true }, i.owner)).instance_id, null);
  assert.match((await read("schedules", {}, i.owner)).items.find(x => x.code === "RPR-03").error, /not approved yet/);
  await approve("RPR-03");
  const { instance_id } = await cmd("schedule_save", { id: s.id, run_now: true, active: true }, i.owner);
  const d = await read("instance", { id: instance_id }, i.owner);
  assert.ok(d.instance.period_from.endsWith("-01")); assert.ok(d.instance.period_to < today); assert.deepEqual(d.missing, []);
  const next = (y, m, day) => rows("select private.doc_next_run('annual',null,make_date($1,$2,$3))::text d", [y, m, day]);
  assert.equal((await next(2026, 12, 23))[0].d, "2027-04-01"); assert.equal((await next(2027, 2, 1))[0].d, "2027-04-01");
});

test("reconciliation shows unexplained differences and judges them only against a tolerance two people signed", async () => {
  const job = await f.job({ kg: 900, scrap: 60, input: 1000 }), bare = await f.job({ kg: 300 });
  for (const id of [job]) for (const b of await rows("select id from foundry_billets where production_job_id=$1", [id])) await f.seed("insert into production_billet_issues(id,company_id,production_job_id,billet_id,issued_by) values($1,$2,$3,$4,$5)", [f.next(), i.company, id, b.id, i.production]);
  const line = async id => (await rows("select r.* from private.doc_reconcile($1,$2,$2,'extrusion') r join production_jobs j on j.job_number=r.label where j.id=$3", [i.company, today, id]))[0];
  let r = await line(job); assert.equal(Number(r.difference_kg), 40); assert.equal(r.result, "Difference. No approved tolerance");
  assert.equal((await line(bare)).result, "Not weighed");
  const { id } = await cmd("tolerance_propose", { stage: "extrusion", percent: 5, effective_from: today, basis: "Six weeks of weighed runs on both presses" }, i.quality);
  await refused(cmd("tolerance_sign", { id, as: "management" }, i.owner), /technical signature comes first/);
  await refused(cmd("tolerance_sign", { id, as: "technical" }, i.quality), /other than the proposer/);
  assert.equal((await line(job)).result, "Difference. No approved tolerance");
  const [m] = await rows("select id from app_users where company_id=$1 and role='production_manager' and is_active limit 1", [i.company]);
  await cmd("tolerance_sign", { id, as: "technical" }, m.id); await cmd("tolerance_sign", { id, as: "management" }, i.owner);
  r = await line(job); assert.equal(r.result, "Within approved tolerance"); assert.equal(Number(r.difference_kg), 40);
});

test("a production report counts each job once, whatever it is grouped by", async () => {
  await f.job({ kg: 900, scrap: 60 }); await f.job({ kg: 300 }); await f.job({ kg: 200, status: "cancelled" });
  await approve("RPR-01");
  const total = async code => { const d = await read("report", { code, from: today, to: today }, i.owner); const rowsOf = Object.values(d.content.rows)[0]; return rowsOf.reduce((s, x) => s + Number(x.output_kg), 0); };
  const day = await total("RPR-01"); assert.ok(day >= 1200);
  for (const code of ["RPR-06", "RPR-07", "RPR-08", "RPR-11", "RPR-12", "RPR-13", "RPR-14"]) assert.equal(await total(code), day, code);
  // Cost reports use the ERP's own job costing, whatever they are grouped by, and never cost a job with something missing.
  await f.db.exec("reset role"); const [spine] = await rows("select count(*)::int jobs, count(*) filter (where complete)::int costed, sum(total_cost) filter (where complete)::text cost from private.fs12_job_costs($1,$2,$2)", [i.company, today]);
  for (const code of ["CST-03", "CST-05", "CST-06", "CST-07"]) {
    const d = await read("report", { code, from: today, to: today }, i.accounts), lines = Object.values(d.content.rows)[0], sum = k => lines.reduce((s, x) => s + Number(x[k] ?? 0), 0);
    assert.deepEqual([sum("jobs"), sum("costed_jobs"), sum("total_cost").toFixed(2)], [spine.jobs, spine.costed, Number(spine.cost ?? 0).toFixed(2)], code);
  }
});

test("packages and genealogy collect the documents of one order and withhold what the reader may not see", async () => {
  const job = await f.job({ kg: 500, status: "in_progress" }); const [{ order_id }] = await rows("select order_id from production_jobs where id=$1", [job]);
  await cmd("generate", { code: "SAL-14", anchor_id: order_id }, i.sales); await cmd("generate", { code: "EXT-13", anchor_id: job });
  const own = await read("package", { anchor: "job", id: job, codes: "SAL-14,EXT-13" }, i.owner);
  assert.deepEqual(own.items.map(x => x.code), ["SAL-14", "EXT-13"]);
  const less = await read("package", { anchor: "job", id: job, codes: "SAL-14,EXT-13" }, i.dispatchUser);
  assert.equal(less.withheld, 1); assert.deepEqual(less.items.map(x => x.code), ["EXT-13"]);
  const g = await read("genealogy", { anchor: "order", id: order_id }, i.owner); assert.ok(g.graph.nodes.length >= 1); assert.equal(g.documents.length, 2);
});

test("a QR code opens the record only for someone signed in and allowed; downloads are logged", async () => {
  const order = (await f.order({ kg: 800 })).order, made = await cmd("generate", { code: "SAL-14", anchor_id: order }, i.sales);
  const { instance } = await read("instance", { id: made.id }, i.sales);
  assert.equal((await read("scan", { token: instance.token }, i.sales)).id, made.id);
  await refused(read("scan", { token: instance.token }, i.dispatchUser), /not found/); await refused(read("scan", { token: instance.token }, i.foreign), /not found/);
  await cmd("log", { id: made.id, action: "pdf" }, i.sales);
  const audit = await read("audit", { q: made.number }, i.owner);
  assert.ok(audit.items.some(x => x.what === "Opened by QR code")); assert.ok(audit.items.some(x => x.what === "Downloaded PDF"));
});

test("overview, lists and the hourly job run for every staff role", async () => {
  const people = await rows("select distinct on (role) id,role from app_users where company_id=$1 and is_active and role not like 'dealer%'", [i.company]);
  await refused(read("overview", {}, i.dealer), /not permitted|Authentication/);
  for (const p of people) for (const [view, payload] of [["overview", {}], ["library", { show: "recent" }], ["instances", { show: "decide" }], ["print_queue", {}], ["schedules", {}], ["overrides", {}], ["templates", {}]]) await read(view, payload, p.id).catch(e => { throw Error(`${p.role} ${view}: ${e.message}`); });
  const [{ v }] = await rows("select private.ap_job_execute($1,'documents.worker',null) v", [i.company]); assert.equal(v.details.failed, 0);
  assert.equal((await rows("select 1 from private.p15_security_checks() where state='fail' and check_key in ('rls_enabled','anon_relation_privileges')")).length, 0);
});

test("the screens name the same gates and shifts as the database", async () => {
  const { GATES, SHIFTS } = await import("../lib/documents/presentation.ts");
  assert.deepEqual(await rows("select key,label,anchor from private.doc_gate_catalog() order by key"), [...GATES].sort((a, b) => a.key.localeCompare(b.key)));
  const used = await rows("select distinct private.doc_shift_now('2026-12-01'::timestamptz + make_interval(hours=>h)) s from generate_series(0,23) h"); assert.equal(used.length, 3);
  for (const { s } of used) assert.ok(SHIFTS.includes(s), s);
});
