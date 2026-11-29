import { ids } from "./fs-phase4-fixture.mjs";
export { ids } from "./fs-phase4-fixture.mjs";
export { istAt } from "./autopilot-batch10-fixture.mjs";

export const recipeSettings = {
  billet_temperature_c: 465, container_temperature_c: 425, die_temperature_c: 440,
  billet_length_mm: 650, ram_speed_mm_s: 5.2, exit_temperature_c: 515,
  quench_type: "Forced air", puller_force_kn: 8, stretch_percent: 0.8,
  cut_plan: "6 m stock lengths"
};

export function recipePayload(press, profile = ids.profile2, extra = {}) {
  return {
    profile_id: profile, machine_id: press, settings: recipeSettings, standard_kg_per_hour: 300,
    standard_recovery_percent: 80, die_change_minutes: 20, note: "Synthetic approved trial measurements", ...extra
  };
}

export async function approveRecipe(f, press, profile = ids.profile2, extra = {}) {
  const draft = await f.ap("fs_press_planning", "recipe.draft", recipePayload(press, profile, extra), ids.productionManager);
  return (await f.ap("fs_press_planning", "recipe.approve", { id: draft.draft.id }, ids.productionManager)).standard;
}

export async function setBilletSize(f, inch = 7) {
  await f.seed("update aluminium_profiles set billet_diameter_required_inch=$2 where id=$1", [ids.profile2, inch]);
  await f.seed("update dies set billet_diameter_required_inch=$2 where id=$1", [ids.die, inch]);
}

export async function ovenFixture(f, { press = null, kiln = "DIE-OVEN-02" } = {}) {
  const machine = press ?? await f.press({ name: "Press 1800T" });
  await f.shifts(machine, 1500);
  const j = await f.job({ machine, kg: 600, plannedIn: 1, due: 4 });
  const preparation = f.next(), standard = f.next(), slot = f.next();
  await f.seed(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,shift,status)
    values($1,$2,$3,$4,(private.ist_today()+1+time '10:00') at time zone 'Asia/Kolkata',(private.ist_today()+1+time '13:00') at time zone 'Asia/Kolkata',600,'A','scheduled')`,
  [slot, ids.company, j.job, machine]);
  await f.seed(`insert into die_preheat_standards(id,company_id,name,min_temperature_c,max_temperature_c,min_soak_minutes,max_hold_minutes,sop_reference,approved_by)
    values($1,$2,'Synthetic die preheat standard',420,460,20,60,'SYNTHETIC-SOP-01',$3)`, [standard, ids.company, ids.productionManager]);
  await f.seed(`insert into die_preparations(id,company_id,production_job_id,die_id,machine_id,status,checked_at,prepared_at)
    values($1,$2,$3,$4,$5,'prepared',now(),now())`, [preparation, ids.company, j.job, ids.die, machine]);
  const die = (await f.db.query("select die_number from dies where id=$1", [ids.die])).rows[0].die_number;
  return { ...j, preparation, standard, slot, machine, kiln, die };
}
