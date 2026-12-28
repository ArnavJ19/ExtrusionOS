import assert from "node:assert/strict";
import test from "node:test";
import { floorShiftJobsSchema, floorStationWorkSchema } from "../lib/floor/shift-jobs.ts";
import { MEDIA_PARENTS, STATION_WORK } from "../lib/floor/shop-floor.ts";
import { createNov7Fixture, nids as i } from "../scripts/lib/nov-batch7-fixture.mjs";

let f;
test.before(async () => { f = await createNov7Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const query = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const denied = error => error.code === "42501";

test("the current press shift uses actual slot times and dated legacy assignments", async () => {
  const [duplicate, current, upcoming] = [f.nextId(), f.nextId(), f.nextId()];
  const at = "2026-12-05T21:45:00Z";
  await f.seed("delete from public.factory_calendar_settings where company_id = $1", [i.company]);
  await f.seed("update public.production_plan_slots set status = 'cancelled' where company_id = $1", [i.company]);
  await f.seed(`update public.production_jobs set machine_id = $2, planned_date = '2026-12-05', shift = 'C', status = 'ready'
    where id in ($1, $3, $4)`, [i.job1, i.press1, i.job2, i.job3]);
  await f.seed(`insert into public.production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,status)
    values ($1,$4,$5,$7,'2026-12-05T23:00:00Z','2026-12-05T23:15:00Z','scheduled'),
      ($2,$4,$5,$7,'2026-12-05T21:30:00Z','2026-12-05T22:00:00Z','released'),
      ($3,$4,$6,$7,'2026-12-06T00:30:00Z','2026-12-06T01:00:00Z','scheduled')`,
    [duplicate, current, upcoming, i.company, i.job1, i.job3, i.press2]);

  const [row] = await query("select private.floor_shift_jobs($1,$2,$3) snapshot", [i.company, i.production, at]);
  const snapshot = floorShiftJobsSchema.parse(row.snapshot);
  assert.equal(snapshot.shift.code, "C");
  assert.equal(snapshot.shift.shift_date, "2026-12-05");
  assert.equal(Date.parse(snapshot.shift.ends_at), Date.parse("2026-12-06T00:30:00Z"));
  assert.deepEqual(snapshot.jobs.map(job => [job.id, job.machine_id]), [[i.job2, i.press1], [i.job1, i.press2]]);
  assert.deepEqual(Object.keys(row.snapshot.jobs[0]).sort(), ["id", "job_number", "machine_id", "machine_name", "status"]);

  for (const user of [i.viewer, i.sales, i.dealer]) {
    await assert.rejects(() => f.asUser("select public.get_floor_shift_jobs()", [], user), denied);
  }
  await assert.rejects(() => f.asUser("select private.floor_shift_jobs($1,$2,$3)", [i.company, i.production, at], i.production), denied);
  const [allowed] = await f.asUser("select public.get_floor_shift_jobs() snapshot", [], i.production);
  const [foreign] = await f.asUser("select public.get_floor_shift_jobs() snapshot", [], i.foreign);
  assert.equal(allowed.snapshot.company_id, i.company);
  assert.equal(foreign.snapshot.company_id, i.foreignCompany);
  assert.equal(foreign.snapshot.jobs.some(job => [i.job1, i.job2].includes(job.id)), false);
});

test("confirmed feedback creates one task and protects its screenshot by company and suggestion access", async () => {
  const preview = await f.prepare({ action: "suggestion.submit", category: "other", source_path: "/floor/press",
    description: "Show the current shift next to each press." }, i.production);
  const id = preview.request_id;
  const task = () => query("select assigned_to, status, completed_at from public.tasks where company_id = $1 and related_entity_type = 'improvement_suggestion' and related_entity_id = $2", [i.company, id]);
  assert.deepEqual(await task(), []);
  assert.equal((await f.commit(preview, i.production)).state, "confirmed");
  assert.equal((await f.commit(preview, i.production)).state, "confirmed");
  assert.deepEqual(await task(), [{ assigned_to: i.owner, status: "open", completed_at: null }]);

  // The local replay models Storage objects, so give its request role the object grants used by the service.
  await f.db.exec("grant usage on schema storage to authenticated; grant select, insert, update, delete on storage.objects to authenticated");
  const path = `${i.company}/${id}/screenshot`;
  const upload = (actor, name = path) => f.asUser("insert into storage.objects(bucket_id, name) values ('improvement-screenshots', $1)", [name], actor);
  const show = actor => f.asUser("select name from storage.objects where bucket_id = 'improvement-screenshots' and name = $1", [path], actor);
  for (const user of [i.owner, i.production2, i.dealer, i.foreign]) await assert.rejects(() => upload(user), denied);
  await assert.rejects(() => upload(i.production, `${i.company}/${f.nextId()}/screenshot`), denied);
  await upload(i.production);
  for (const user of [i.owner, i.quality, i.production]) assert.deepEqual(await show(user), [{ name: path }]);
  for (const user of [i.production2, i.dispatchManager, i.viewer, i.dealer, i.foreign]) assert.deepEqual(await show(user), []);
  assert.deepEqual(await f.asUser("delete from storage.objects where name = $1 returning name", [path], i.production), []);

  const reassign = await f.apply({ action: "suggestion.reassign", id, owner_id: i.dispatchManager, note: "Dispatch will follow up with the operator." }, i.owner);
  assert.equal(reassign.state, "confirmed");
  assert.deepEqual(await task(), [{ assigned_to: i.dispatchManager, status: "open", completed_at: null }]);
  assert.deepEqual(await show(i.dispatchManager), [{ name: path }]);
  const decline = await f.apply({ action: "suggestion.respond", id, status: "declined",
    response: "The factory already displays this information at the press.", decline_reason: "The station sheet shows the same information." }, i.dispatchManager);
  assert.equal(decline.state, "confirmed");
  const [complete] = await task();
  assert.equal(complete.status, "completed");
  assert.ok(complete.completed_at);
});

test("floor entry timing counts actual saved events, late submissions and missing device times by station", async () => {
  const call = async (fn, command, payload) => (await f.asUser(`select public.${fn}($1,$2) result`, [command, payload], i.production))[0].result;
  const help = async (station, minutesAgo) => {
    const [row] = await query("select statement_timestamp() - make_interval(mins=>$1) as queued_at", [minutesAgo]);
    return call("ap_offline", "submit", { rpc: "ap_floor", command: "help_raise", request_id: f.nextId(), queued_at: row.queued_at,
      payload: { station, request_id: f.nextId(), department: "material" } });
  };
  assert.equal((await help("saw", 15)).state, "applied");
  assert.equal((await help("saw", 90)).result.already_open, true);
  assert.equal((await help("stores", 61)).state, "applied");
  await call("ap_floor", "help_raise", { station: "gate", request_id: f.nextId(), department: "material" });
  await f.seed(`insert into public.production_push_events(id,company_id,production_job_id,machine_id,kind,source,seq,operator_id,event_at,client_at,recorded_at)
    select id,$1,$2,$3,'push',source,seq,$4,now()-interval '5 minutes',now()-interval '5 minutes'-delay,now()-interval '5 minutes'
    from (values ($5::uuid,'tap',1,interval '1 hour'),($6::uuid,'tap',2,interval '61 minutes'),
      ($7::uuid,'tap',3,null),($8::uuid,'tap',4,interval '-1 minute'),($9::uuid,'backfill',5,interval '30 minutes')) t(id,source,seq,delay)`,
  [i.company, i.job1, i.press1, i.production, ...Array.from({ length: 5 }, () => f.nextId())]);

  const read = async actor => (await f.asUser("select public.get_floor_capture_timeliness() report", [], actor))[0].report;
  const { rows } = await read(i.factory);
  const counts = (station, kind = "help_call") => {
    const row = rows.find(entry => entry.station === station && entry.kind === kind);
    return [row.recorded, row.timed, row.within_hour];
  };
  assert.equal(rows.length, 9);
  assert.deepEqual(counts("saw"), [1, 1, 1]);
  assert.deepEqual(counts("stores"), [1, 1, 0]);
  assert.deepEqual(counts("gate"), [1, 0, 0]);
  assert.deepEqual(counts("packing"), [0, 0, 0]);
  assert.deepEqual(counts("press", "press_tap"), [4, 2, 1]);
  assert.equal((await read(i.foreign)).rows.every(row => row.recorded === 0), true);
  for (const actor of [i.production, i.sales, i.dealer, i.viewer]) await assert.rejects(() => read(actor), denied);
});

test("FS-34 each station lists its own work for this shift, for the roles that do it", async () => {
  const at = "2026-12-05T21:45:00Z";
  await f.seed("delete from public.factory_calendar_settings where company_id = $1", [i.company]);
  await f.seed("update public.production_plan_slots set status = 'cancelled' where company_id = $1", [i.company]);
  await f.seed("update public.production_jobs set machine_id = $2, planned_date = '2026-12-05', shift = 'C', status = 'in_progress' where id = $1", [i.job1, i.press1]);
  await f.seed("update public.production_jobs set machine_id = $2, planned_date = '2026-12-05', shift = 'C', status = 'ready' where id = $1", [i.job2, i.press1]);
  const [now, later, gone, inside, foreign] = [f.nextId(), f.nextId(), f.nextId(), f.nextId(), f.nextId()];
  await f.seed(`insert into public.foundry_batches(id,company_id,batch_number,production_date,status,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,batch_sequence,furnace_name,furnace_number) values
    ($1,$4,'HEAT-NOW','2026-12-05','planned','6063','T5',500,152,10,1,'Furnace 1','F1'),($2,$4,'HEAT-LATER','2026-12-09','planned','6063','T5',500,152,10,1,'Furnace 1','F1'),($3,$4,'HEAT-DONE','2026-12-05','ready','6063','T5',500,152,10,1,'Furnace 1','F1'),($5,$6,'HEAT-OTHER','2026-12-05','planned','6063','T5',500,152,10,1,'Furnace 1','F1')`,
    [now, later, gone, i.company, foreign, i.foreignCompany]);
  await f.seed(`insert into public.gate_visits(id,company_id,kind,name,purpose,vehicle,entered_by) values($1,$2,'vehicle','Driver','Collect sections','GJ01AB1234',$3)`, [inside, i.company, i.owner]);
  const list = async station => {
    const [row] = await query("select private.floor_station_work($1,$2,$3,$4) work", [i.company, i.production, station, at]);
    return floorStationWorkSchema.parse(row.work);
  };
  assert.deepEqual((await list("saw")).items.map(item => [item.kind, item.id]), [["job", i.job1]]);
  assert.deepEqual((await list("stores")).items.filter(item => item.kind === "material").map(item => item.id), [i.job2]);
  const furnace = (await list("furnace")).items.map(item => item.id);
  assert.ok(furnace.includes(now) && !furnace.includes(later) && !furnace.includes(gone) && !furnace.includes(foreign));
  assert.ok((await list("gate")).items.some(item => item.id === inside && item.number === "GJ01AB1234"));
  for (const station of ["ageing", "qc_bench", "packing"]) await list(station);

  const people = { owner: i.owner, production: i.production, viewer: i.viewer, sales: i.sales };
  for (const [station, work] of Object.entries(STATION_WORK)) {
    if (station === "press") continue;
    for (const [role, user] of Object.entries(people)) {
      const call = () => f.asUser("select public.get_floor_station_work($1) work", [station], user);
      if (work.roles.includes(role)) assert.equal((await call())[0].work.station, station);
      else await assert.rejects(call, denied, `${role} ${station}`);
    }
    await assert.rejects(() => f.asUser("select public.get_floor_station_work($1)", [station], i.dealer), denied);
  }
  await assert.rejects(() => f.asUser("select public.get_floor_station_work('press')", [], i.owner), denied);
});

test("FS-87 the app and the database accept photos on the same records, and only on the company's own", async () => {
  const rows = await query("select parent_kind, table_name from private.fs_media_parents order by 1");
  assert.deepEqual(rows.map(row => row.parent_kind), [...MEDIA_PARENTS].sort());
  const [check] = await query("select pg_get_constraintdef(oid) text from pg_constraint where conname = 'fs87_floor_media_parent'");
  for (const { parent_kind: kind, table_name: table } of rows) {
    assert.ok(check.text.includes(`'${kind}'`), kind);
    const [answer] = await query("select private.fsf_parent_ok($1,$2,$3) ok, to_regclass('public.' || $4) is not null known", [i.company, kind, f.nextId(), table]);
    assert.deepEqual(answer, { ok: false, known: true }, kind);
  }
  const [die] = await query("select id from public.dies where company_id = $1 limit 1", [i.company]);
  const own = await query("select private.fsf_parent_ok($1,'die',$3) own, private.fsf_parent_ok($2,'die',$3) other", [i.company, i.foreignCompany, die.id]);
  assert.deepEqual(own[0], { own: true, other: false });
});
