import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { localDatabase, sql } from "./lib/database-contracts-postgres.mjs";

localDatabase();
const id = n => `87000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1), press = id(12), oven = id(13), die = id(16), historical = id(22), active = id(23);
const date = sql("select private.business_today()-1");
assert.equal(sql(`select name from public.companies where id='${company}'`), "Press Performance Demo");
assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
const actor = n => `reset role; select set_config('request.jwt.claim.sub','${id(n)}',true),
  set_config('request.jwt.claims','{"sub":"${id(n)}","role":"authenticated"}',true); set local role authenticated;`;
const call = (rpc, command, params) => `public.${rpc}('${command}','${JSON.stringify(params).replaceAll("'", "''")}'::jsonb)`;
const run = (command, params) => call("fs_press_execution", command, params);
const asset = (command, params) => call("fs_asset_performance", command, params);
const guard = (command, expected) => `begin
  ${command};
  raise exception 'Expected error: ${expected}';
exception when others then
  if sqlerrm like 'Expected error:%' or position('${expected}' in sqlerrm)=0 then raise; end if;
end;`;
const verify = (name, body, who=3, keep=false) => {
  sql(`begin; ${actor(who)} ${body} ${keep && process.env.EOS_PRESS_KEEP_FIXTURES==="1" ? "commit" : "rollback"};`);
  console.log(`PASS ${name}`);
};

verify("Shift math clips overlapping stops once, uses weighed output, and carries the night shift over midnight", `
  do $$ declare r jsonb := ${run("shifts",{day:date,machine_id:press})}; y jsonb := r #> '{shifts,0}';
  begin
    if y is null or (y->>'planned_minutes')::numeric<>450 or (y->>'running_minutes')::numeric<>405
      or (y->>'oee')::numeric<>76 or (y->>'availability')::numeric<>90 or (y->>'performance')::numeric<>88.89
      or (y->>'quality')::numeric<>95 or (y#>>'{reasons,breakdown_hydraulic}')::numeric<>15
      or (y#>>'{reasons,planned_maintenance}')::numeric<>30 then raise exception 'Unexpected OEE %',y; end if;
    if (r#>>'{shifts,1,ends_at}')::timestamptz-(r#>>'{shifts,1,starts_at}')::timestamptz <> interval '8 hours'
      or r#>'{shifts,1,oee}' <> 'null' then raise exception 'Unexpected overnight shift %',r; end if;
  end $$;`);

verify("Signed-in claims scope the public reports and direct private evidence stays closed", `
  do $$ begin
    ${guard("perform count(*) from public.press_push_measurements","permission denied")}
    ${guard(`perform ${asset("pm.save",{})}`,"Not permitted")}
  end $$;
  ${actor(7)}
  do $$ begin
    if ${asset("machine",{machine_id:press})} is not null then raise exception 'Cross-company machine visible'; end if;
    if ${run("shifts",{day:date,machine_id:press})}->'shifts' <> '[]' then raise exception 'Cross-company shift visible'; end if;
    ${guard(`perform ${run("evidence",{job_id:active})}`,"Job unavailable")}
  end $$;
  ${actor(6)}
  do $$ begin ${guard(`perform ${run("shifts",{day:date})}`,"Not permitted")} end $$;`,4);

const session = id(50);
const firstPush = id(51);
const secondPush = id(52);
const stop = id(53);
const breakdown = id(54);
const recordPush = push => call("ap_press","push",{session_id:session,job_id:active,id:push});
verify("Press evidence is idempotent, stoppage rejects pushes, and a void reverses die usage", `
  select ${call("workstation_command","station.open",{id:session,machine_id:press})};
  do $$ declare r jsonb; begin
    r := ${recordPush(firstPush)};
    if r->>'state' <> 'recorded' then raise exception 'No push recorded %',r; end if;
    if ${recordPush(firstPush)}->>'state' <> 'replayed' then raise exception 'Push retry was not replayed'; end if;
    ${guard(`perform ${run("measure",{session_id:session,push_id:firstPush,gross_kg:53,good_kg:42})}`,"weighed billet")}
    perform ${run("measure",{session_id:session,push_id:firstPush,billet_length_mm:750,runout_length_m:23,butt_kg:5})};
    ${guard(`perform ${run("measure",{session_id:session,push_id:firstPush,gross_kg:44,good_kg:38})}`,"weighed billet")}
    perform ${run("measure",{session_id:session,push_id:firstPush,gross_kg:40,good_kg:38})};
    perform ${run("measure",{session_id:session,push_id:firstPush,gross_kg:40,good_kg:38})};
    ${guard(`perform ${run("measure",{session_id:session,push_id:firstPush,gross_kg:41,good_kg:38})}`,"voiding a mistaken push")}
    if (${run("station",{session_id:session,job_id:active})}#>>'{recent,0,good_kg}')::numeric<>38 then raise exception 'Missing measured push'; end if;
    perform ${run("stop",{session_id:session,id:stop,reason:"die_change",job_id:active})};
  end $$;
  reset role;
  update public.press_stops set starts_at=statement_timestamp()-interval '10 seconds' where id='${stop}';
  ${actor(4)}
  do $$ begin
    ${guard(`perform public.ap_press('push',jsonb_build_object('id','${secondPush}','session_id','${session}','job_id','${active}','client_at',statement_timestamp()+interval '10 seconds'))`,"Resume the press")}
    perform ${run("resume",{session_id:session,stop_id:stop})};
    perform ${run("resume",{session_id:session,stop_id:stop})};
  end $$;
  reset role;
  do $$ begin
    if (select billets_since_new from public.die_health_metrics where die_id='${die}')<>4 then raise exception 'Missing die counter'; end if;
  end $$;
  ${actor(4)}
  select ${call("ap_press","undo",{session_id:session,push_id:firstPush})};
  reset role;
  do $$ begin
    if (select billets_since_new from public.die_health_metrics where die_id='${die}')<>3 then raise exception 'Voided push counted'; end if;
  end $$;`,4);

verify("A hydraulic fault holds the running job, preserves the station queue and reaches the machine register", `
  select ${call("workstation_command","station.open",{id:session,machine_id:press})};
  select ${run("stop",{session_id:session,id:breakdown,reason:"hydraulic",note:"Pump pressure dropped",job_id:active})};
  select ${run("stop",{session_id:session,id:breakdown,reason:"hydraulic",note:"Pump pressure dropped",job_id:active})};
  do $$ begin
    if ${run("station",{session_id:session})}#>>'{breakdown,job_id}' is distinct from '${active}' then raise exception 'No linked job on station'; end if;
    if ${call("workstation_command","station.queue",{id:session})}#>>'{items,0,status}' <> 'on_hold' then raise exception 'Station cannot see held job'; end if;
  end $$;
  reset role;
  do $$ begin
    if (select status from public.production_jobs where id='${active}') <> 'on_hold' then raise exception 'Job was not held'; end if;
    if (select status from public.machines where id='${press}') <> 'breakdown' then raise exception 'Machine was not locked'; end if;
    if (select count(*) from public.press_breakdown_jobs where breakdown_id='${breakdown}')<>1 then raise exception 'Breakdown retry duplicated hold'; end if;
  end $$;
  ${actor(3)}
  do $$ begin
    if ${asset("machine",{machine_id:press})}#>>'{breakdowns,0,jobs,0,id}' is distinct from '${active}' then raise exception 'Machine summary missing held job'; end if;
  end $$;
  update public.breakdown_logs set status='resolved',end_time=clock_timestamp() where id='${breakdown}';
  select public.return_machine_to_service_atomic('${press}','Maintainer verified hydraulic pressure');
  reset role;
  do $$ begin
    if (select status from public.machines where id='${press}') <> 'active' or
       (select status from public.production_jobs where id='${active}') <> 'on_hold' then
      raise exception 'Return to service must leave the documented hold for operator review';
    end if;
  end $$;`,4);

const pm = {id:id(59),machine_id:press,asset_kind:"press",task:"Inspect hydraulic filter",basis:"calendar_days",interval_value:7,safety_critical:true,
  checklist:["Check differential pressure","Inspect seal and return line"]};
verify("Calendar work orders require the tablet checklist and replay a booked completion once", `
  create temporary table test_pm as select (${asset("pm.save",pm)}->>'id')::uuid plan_id;
  do $$ begin
    if ${asset("pm.save",pm)}->>'id' <> '${id(59)}' then raise exception 'Plan retry returned a new plan'; end if;
    ${guard(`perform ${asset("pm.save",{...pm,interval_value:30})}`,"used for different details")}
  end $$;
  reset role;
  insert into public.pm_work_orders(id,company_id,plan_id,status,window_start,window_end,created_by)
    select '${id(60)}','${company}',p.plan_id,'scheduled',now(),now()+interval '2 hours','${id(3)}' from test_pm p;
  ${actor(3)}
  do $$ declare p uuid := (select plan_id from test_pm); args jsonb; begin
    ${guard("perform public.ap_pm('complete',jsonb_build_object('plan_id',p,'note','Checked'))","Confirm each checklist")}
    args := jsonb_build_object('id','${id(61)}','plan_id',p,'note','Filter and seal verified','confirmed','["Check differential pressure","Inspect seal and return line"]'::jsonb);
    if public.fs_asset_performance('pm.complete',args)->>'id' <> '${id(60)}' then raise exception 'Wrong work order'; end if;
    if public.fs_asset_performance('pm.complete',args)->>'id' <> '${id(60)}' then raise exception 'Retry did not use the booked order'; end if;
  end $$;
  reset role;
  do $$ begin
    if (select count(*) from public.pm_work_orders where plan_id=(select plan_id from test_pm))<>1
      or (select cardinality(checklist_result) from public.pm_work_orders where id='${id(60)}')<>2 then raise exception 'Checklist evidence missing or duplicated'; end if;
  end $$;`);

const meter = {id:id(65),machine_id:id(14),day:date,stage:"melting",energy_type:"natural_gas",opening:2600,closing:2700,throughput_kg:600,
  throughput_reference:"Weighed heat register HEAT-DEMO-6063",gas_ncv_mj_sm3:36};
verify("Asset energy derives production-based intensity and applies the published gas factor", `
  select ${asset("energy.save",meter)};
  select ${asset("energy.save",meter)};
  do $$ declare a jsonb; b jsonb; begin
    ${guard(`perform ${asset("energy.save",{...meter,id:id(66),shift_name:"Unknown shift"})}`,"Choose a named shift")}
    ${guard(`perform ${asset("energy.save",{...meter,id:id(66)})}`,"already has a reading")}
    ${guard(`perform ${asset("energy.save",{...meter,id:id(67),machine_id:oven,stage:"ageing"})}`,"uses the measured production")}
    select x into a from jsonb_array_elements(${asset("energy",{day:date})}->'rows') x where x->>'stage'='melting';
    select x into b from jsonb_array_elements(${asset("energy",{day:date})}->'rows') x where x->>'stage'='press';
    if (a->>'estimated_kg_co2_per_tonne')::numeric<>336.6 or (a->>'units_per_tonne')::numeric<>166.67
      or (b->>'units_per_tonne')::numeric<>750 then raise exception 'Unexpected meter intensities %, %',a,b; end if;
    if (${asset("heat",{heat_id:id(37)})}->>'recycled_percent')::numeric<>40 then raise exception 'Heat charge share incorrect'; end if;
    if not exists(select 1 from jsonb_array_elements(${asset("energy",{day:date})}->'machines') x
      where (x->>'id')::uuid='${id(14)}' and x->'shifts' ? 'Day shift') then raise exception 'Furnace could not inherit the factory shift'; end if;
  end $$;`,3,true);

const stage = (name, kg, n) => asset("stage.save",{job_id:historical,id:id(n),stage:name,good_kg:kg,reference:`SCALE-${n}`});
verify("Post-press loss balances, and ageing release requires passing measured hardness", `
  do $$ begin
    ${guard(`perform ${stage("cutting",420,71)}`,"previous stage")}
    ${guard(`perform ${stage("stretching",457,71)}`,"Good output")}
    perform ${stage("stretching",440,71)};
    perform ${stage("cutting",420,72)};
  end $$;
  reset role;
  insert into public.treatment_batches(id,company_id,batch_number,recipe_id,machine_id,status,load_note,loaded_by,started_at,ended_at)
  values('${id(73)}','${company}','HT-DEMO-001','${id(25)}','${oven}','ended','Oven load for demo verification','${id(4)}',now()-interval '2 hours',now()-interval '1 hour');
  do $$ begin
    ${guard(`insert into public.treatment_inputs(id,company_id,batch_id,production_job_id,profile_id,alloy,temper,quantity_kg)
       values('${id(74)}','${company}','${id(73)}','${historical}','${id(11)}','6063','T5',421)`,"unallocated kilograms")}
  end $$;
  insert into public.treatment_inputs(id,company_id,batch_id,production_job_id,profile_id,alloy,temper,quantity_kg)
  values('${id(74)}','${company}','${id(73)}','${historical}','${id(11)}','6063','T5',420);
  ${actor(5)}
  select ${asset("hardness.save",{id:id(75),job_id:historical,input_id:id(74),hardness_webster:11,reference:"WEBSTER-DEMO-01"})};
  reset role;
  do $$ begin
    ${guard(`update public.treatment_inputs set accepted_kg=405,rejected_kg=15,retreat_kg=0 where id='${id(74)}'`,"passing post-cycle Webster")}
  end $$;
  ${actor(5)}
  select ${asset("hardness.save",{id:id(76),job_id:historical,input_id:id(74),hardness_webster:13.5,reference:"WEBSTER-DEMO-02"})};
  reset role;
  update public.treatment_inputs set accepted_kg=405,rejected_kg=15,retreat_kg=0 where id='${id(74)}';
  update public.treatment_batches set status='partially_released',reviewed_at=now(),reviewed_by='${id(5)}' where id='${id(73)}';
  ${actor(3)}
  do $$ declare r jsonb := ${asset("stages",{job_id:historical})}; begin
    if (r #>> '{stages,0,loss_kg}')::numeric<>16 or (r #>> '{stages,1,loss_kg}')::numeric<>20 or r #>> '{ageing,0,hardness,passed}'<>'true'
      then raise exception 'Incorrect downstream evidence %',r; end if;
  end $$;`,3,true);

const period = { period_start:`${date}T07:00:00+05:30`, period_end:`${date}T15:00:00+05:30` };
const request = id(80);
verify("The signed handover retains recorded press performance and requires a second supervisor", `
  ${actor(4)}
  do $$ begin
    ${guard(`perform ${call("shift_handover_command","handover.submit",{...period,request_id:request,shift_label:"Press Day Shift",note:"Operator draft"})}`,"supervisor must sign")}
  end $$;
  ${actor(3)}
  select ${call("shift_handover_command","handover.submit",{...period,request_id:request,shift_label:"Press Day Shift",note:"Hydraulic valve checked at shift change."})};
  do $$ begin
    ${guard(`perform ${call("shift_handover_command","handover.acknowledge",{handover_id:request,note:"Reviewed"})}`,"incoming supervisor")}
  end $$;
  ${actor(8)}
  select ${call("shift_handover_command","handover.acknowledge",{handover_id:request,note:"Shift weights and downtime reviewed"})};
  do $$ declare r jsonb := ${call("shift_handover_command","handover.load",{handover_id:request})}; begin
    if r->>'status'<>'acknowledged' or (r#>>'{summary,press,0,oee}')::numeric<>76 then raise exception 'Missing signed shift evidence %',r; end if;
  end $$;`,3,true);

const locker = spawn(process.env.EOS_PSQL || "psql", ["-w","-X","-qAt","--set=ON_ERROR_STOP=1","--dbname",localDatabase()], { windowsHide:true });
const messages = createInterface({ input: locker.stdout });
let lockerError = "";
locker.stderr.on("data", data => { lockerError += data; });
const closed = new Promise((resolve,reject) => {
  locker.once("error",reject);
  locker.once("close",resolve);
});
try {
  const holding = new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error("Independent job lock was not acquired.")),10000);
    messages.on("line", line => {
      if (line === "job-locked") { clearTimeout(timer); resolve(); }
    });
    void closed.then(code => { clearTimeout(timer); reject(new Error(`Locking session exited (${code}) ${lockerError}`)); }, reject);
  });
  locker.stdin.write(`begin; select id from public.production_jobs where id='${active}' for update; select 'job-locked';\n`);
  await holding;
  verify("A simultaneous job change refuses the breakdown atomically and leaves a retryable press", `
    select ${call("workstation_command","station.open",{id:session,machine_id:press})};
    do $$ begin
      ${guard(`perform ${run("stop",{session_id:session,id:breakdown,reason:"hydraulic",note:"Pump pressure dropped",job_id:active})}`,"running job changed")}
    end $$;
    reset role;
    do $$ begin
      if exists(select 1 from public.breakdown_logs where id='${breakdown}') or
        (select status from public.machines where id='${press}')<>'active' then raise exception 'Partial breakdown was retained'; end if;
    end $$;`,4);
} finally {
  locker.stdin.end("rollback;\n");
  await closed;
  messages.close();
}
