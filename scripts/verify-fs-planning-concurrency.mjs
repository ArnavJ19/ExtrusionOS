import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { localDatabase, sql } from "./lib/database-contracts-postgres.mjs";

const database = localDatabase();
assert.match(new URL(database).pathname, /^\/fs_planning_[a-z_]+$/, "Use a fresh disposable planning database.");
assert.equal(sql("select count(*) from public.companies"), "0", "Use an empty replay with no company data.");
const uid = index => `f5600000-0000-4000-8000-${String(index).padStart(12,"0")}`;
const value = index => `'${uid(index)}'`;

sql(`
  begin;
  set local session_replication_role = replica;
  insert into public.companies(id,name) values(${value(1)},'Synthetic planning verification');
  insert into auth.users(id,email) values(${value(2)},'planning-check@example.invalid');
  insert into public.app_users(id,company_id,email,full_name,role,is_active)
    values(${value(2)},${value(1)},'planning-check@example.invalid','Synthetic planner','production_manager',true);
  insert into public.customers(id,company_id,customer_name) values(${value(3)},${value(1)},'Synthetic windows');
  insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,billet_diameter_required_inch)
    values(${value(4)},${value(1)},'OM-CONCUR','Sliding track',0.95,'6063',7);
  insert into public.machines(id,company_id,machine_name,machine_type,status,is_active) values
    (${value(5)},${value(1)},'Press East','extrusion_press','active',true),
    (${value(6)},${value(1)},'Press West','extrusion_press','active',true);
  insert into public.dies(id,company_id,die_number,profile_id,die_status,billet_diameter_required_inch) values
    (${value(7)},${value(1)},'D-EAST',${value(4)},'active',7),(${value(8)},${value(1)},'D-WEST',${value(4)},'active',7);
  insert into public.orders(id,company_id,order_number,customer_id,order_date) values
    (${value(9)},${value(1)},'SO-EAST',${value(3)},private.ist_today()),
    (${value(10)},${value(1)},'SO-WEST',${value(3)},private.ist_today());
  insert into public.production_jobs(id,company_id,order_id,profile_id,die_id,machine_id,planned_quantity_kg,status,job_number) values
    (${value(11)},${value(1)},${value(9)},${value(4)},${value(7)},${value(5)},400,'planned','JOB-EAST'),
    (${value(12)},${value(1)},${value(10)},${value(4)},${value(8)},${value(6)},400,'planned','JOB-WEST');
  insert into public.billet_batches(id,company_id,batch_number,alloy,temper,diameter_mm,total_weight_kg,available_weight_kg,received_date,status)
    values(${value(13)},${value(1)},'STOCK-6063','6063','T5',177.8,750,750,private.ist_today(),'available');
  insert into public.factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by)
    select ${value(1)},m,d,'A','06:00','14:00',1000,${value(2)} from unnest(array[${value(5)},${value(6)}]::uuid[]) m cross join generate_series(1,7) d;
  insert into public.press_recipe_revisions(company_id,profile_id,machine_id,revision,settings,standard_kg_per_hour,
    standard_recovery_percent,die_change_minutes,note,status,created_by,approved_by,approved_at)
    select ${value(1)},${value(4)},m,1,'{}',300,80,20,'Synthetic concurrency fixture','approved',${value(2)},${value(2)},now()
    from unnest(array[${value(5)},${value(6)}]::uuid[]) m;
  commit;
`);

function psql(script, name) {
  const child = spawn(process.env.EOS_PSQL || "psql", ["-XqAt", "--set=ON_ERROR_STOP=on", "--dbname", database], {
    windowsHide: true, env: { ...process.env, PGAPPNAME: name }
  });
  let output = "", error = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { error += chunk; });
  const completed = new Promise((resolve,reject) => {
    child.once("error",reject);
    child.once("close",code => resolve({ code, output, error }));
  });
  child.stdin.end(script);
  return completed;
}

const request = (job,press) => `
  begin;
  select set_config('request.jwt.claim.sub',${value(2)},true),set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  select public.save_production_schedule_slot_atomic(null,jsonb_build_object(
    'production_job_id',${value(job)}::uuid,'machine_id',${value(press)}::uuid,'planned_start_at',
    ((now() at time zone 'Asia/Kolkata')::date+1+time '06:00') at time zone 'Asia/Kolkata','planned_end_at',
    ((now() at time zone 'Asia/Kolkata')::date+1+time '08:00') at time zone 'Asia/Kolkata','shift','A','sequence_number',0,'capacity_kg',400,'status','scheduled'));
`;

const east = psql(request(11,5) + "select pg_sleep(10); commit;", "fs-planning-first");
let firstHasLock = false;
const deadline = performance.now() + 15000;
while (!firstHasLock && performance.now() < deadline) {
  firstHasLock = sql(`select exists (select 1 from pg_stat_activity where application_name = 'fs-planning-first' and wait_event = 'PgSleep')`) === "t";
  if (!firstHasLock) await setTimeout(250);
}
assert.ok(firstHasLock, "The first booking must be written before starting the competing session.");
const west = psql(request(12,6) + "commit;", "fs-planning-second");
const results = await Promise.all([east,west]);
assert.equal(results[0].code,0,results[0].error);
assert.notEqual(results[1].code,0);
assert.match(results[1].error,/Compatible billet stock is insufficient after existing press commitments/);
assert.equal(sql("select count(*) from public.production_plan_slots where status='scheduled'"),"1");
console.log("Two authenticated sessions attempted 1,000 kg of billet commitments against 750 kg of free stock. The second write was rejected after the first committed.");
