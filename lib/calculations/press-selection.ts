// Which extrusion press suits a profile, and the settings to start from.
//
// For each press: extrusion ratio, flow stress at temperature and strain rate, breakthrough force, exit temperature,
// ram speed, billet length and good output per hour. The planner sees every press; the result is a recommendation only.
//
// Method
//   Flow stress   hyperbolic-sine law, Z = strain rate x exp(Q / RT), sigma = asinh((Z / A)^(1/n)) / alpha
//   Pressure      p = sigma x (Kx x (0.8 + 1.5 ln R) + 2L / D), direct extrusion with container friction
//   Shape factor  Kx = 0.98 + 0.02 x (perimeter / perimeter of an equal circle)^2.25
//   Ram speed     exit speed / extrusion ratio
//   Exit temp     billet temperature + deformation heat kept in the metal
// These are starting values. A die trial and the recorded press readings decide the approved recipe.
import { ALUMINIUM_DENSITY_KG_M3 } from "./billet-length.ts";

export type PressSpec = {
  machine_id: string; machine_name: string; machine_code?: string | null; capacity_ton: number | null; billet_diameter_mm: number | null;
  container_diameter_mm?: number | null; min_billet_mm?: number | null; max_billet_mm?: number | null; butt_mm?: number | null;
  runout_m?: number | null; front_crop_m?: number | null; back_crop_m?: number | null; step_mm?: number | null; die_change_minutes?: number | null;
};
export type PressProfile = {
  kg_per_m: number | null; ccd_mm: number | null; wall_mm: number | null; perimeter_mm?: number | null; section: string | null;
  complexity?: string | null; alloy: string | null; cavities?: number | null; cut_length_m?: number | null;
  exit_speed_range?: string | null; billet_temperature_range?: string | null; needs_check?: boolean;
  compatible_presses?: string[] | null; // names or codes; empty means any press
};
export type PressOption = {
  machine_id: string; machine_name: string; suitable: boolean; blockers: string[]; cautions: string[];
  billet_diameter_mm: number; billet_length_mm: number; cavities: number; recorded_cavities: number; extrusion_ratio: number;
  exit_speed_m_min: number; ram_speed_mm_s: number; ram_speed_range: string; ram_limited_by: "surface" | "temperature" | "force" | "press";
  flow_stress_mpa: number; shape_factor: number; pressure_mpa: number; force_ton: number; load_percent: number;
  billet_temperature_c: number; container_temperature_c: number; die_temperature_c: number; exit_temperature_c: number;
  cut_length_m: number; pieces_per_push: number; runout_m: number; push_seconds: number; cycle_seconds: number; kg_per_hour: number; recovery_percent: number;
  die_change_minutes: number; hours: number | null; assumed: string[];
};
export type PressRecommendation =
  | { ok: true; recommended: string | null; reason: string; options: PressOption[]; skipped: string[] }
  | { ok: false; missing: string[]; message: string };

// Used until the press's own figure is entered under Press billet limits. Every one used is listed in `assumed`.
export const PRESS_ASSUMPTIONS = {
  container_clearance: 1.05, min_billet_ratio: 1.6, max_billet_ratio: 4.5, butt_ratio: 0.15, runout_m: 30, front_crop_m: 0.5, back_crop_m: 0.7,
  step_mm: 10, dead_cycle_s: 30, max_ram_mm_s: 15, availability: 0.85, die_change_minutes: 20, standard_length_m: 5.8
} as const;
const MAX_LOAD = 0.9;          // keep a tenth of the tonnage in hand at breakthrough
const MAX_EXIT_C = 550;        // above this 6xxx surfaces tear and grains coarsen
const MAX_RATIO = 90, MIN_RATIO = 10;
const MAX_CAVITIES = 8;
const HOLLOW_FORCE = 1.15;     // extra pressure to split and weld the metal in a porthole die
const HEAT_KEPT = 0.7;
const COOLER_BILLET_C = 20;    // how far below the usual billet range the calculation may go to keep the exit cool
// Diameter of the circle that encloses n equal circles, in circle diameters.
const PACK = [0, 1, 2, 2.155, 2.414, 2.701, 3, 3, 3.304];
const ALLOYS: Record<string, { alpha: number; n: number; q: number; lnA: number; speed: number }> = {
  "6063": { alpha: 0.04, n: 5.385, q: 141550, lnA: 22.5, speed: 1 },
  "6061": { alpha: 0.045, n: 3.55, q: 145000, lnA: 19.3, speed: 0.5 },
  "6082": { alpha: 0.045, n: 2.976, q: 153000, lnA: 19.29, speed: 0.45 }
};

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const circle = (diameter: number) => Math.PI / 4 * diameter ** 2;
const positive = (value: number | null | undefined) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
const asinh = (x: number) => Math.log(x + Math.sqrt(x * x + 1));

function range(text: string | null | undefined): [number, number] | null {
  const found = /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/.exec(text ?? "");
  return found && Number(found[2]) >= Number(found[1]) ? [Number(found[1]), Number(found[2])] : null;
}

export function flowStress(alloy: string, temperatureC: number, strainRate: number) {
  const a = ALLOYS[alloy];
  const lnZ = Math.log(Math.max(strainRate, 1e-3)) + a.q / (8.314 * (temperatureC + 273.15));
  return asinh(Math.exp((lnZ - a.lnA) / a.n)) / a.alpha;
}

export function shapeFactor(perimeterMm: number, areaMm2: number) {
  // Published for perimeter ratios of 1 to 6, so longer, thinner sections are held at 6.
  const ratio = Math.min(6, Math.max(1, perimeterMm / (2 * Math.sqrt(Math.PI * areaMm2))));
  return 0.98 + 0.02 * ratio ** 2.25;
}

function targetExitSpeed(profile: PressProfile, hollow: boolean, semi: boolean, alloySpeed: number) {
  const [low, high] = range(profile.exit_speed_range) ?? (hollow ? [10, 30] : semi ? [10, 25] : [15, 40]);
  const wall = positive(profile.wall_mm);
  let place = 0.55;
  if (wall && wall < 0.9) place -= 0.3; else if (wall && wall < 1.2) place -= 0.15;
  if (profile.complexity === "complex") place -= 0.1;
  if (profile.complexity === "very_complex") place -= 0.2;
  return { low: low * alloySpeed, high: high * alloySpeed, target: (low + (high - low) * Math.max(0, place)) * alloySpeed };
}

function evaluate(profile: PressProfile, press: PressSpec, kg: number | null): PressOption & { difficulty: number } {
  const A = PRESS_ASSUMPTIONS;
  const assumed: string[] = [];
  const own = (value: number | null | undefined, fallback: number, label: string, zeroOk = false) => {
    if (positive(value) || (zeroOk && value === 0)) return value as number;
    assumed.push(label); return fallback;
  };
  const billetD = press.billet_diameter_mm!;
  const bore = own(press.container_diameter_mm, round(billetD * A.container_clearance, 0), "container bore");
  const minL = own(press.min_billet_mm, Math.ceil(billetD * A.min_billet_ratio / 10) * 10, "shortest billet");
  const maxL = own(press.max_billet_mm, Math.floor(billetD * A.max_billet_ratio / 10) * 10, "longest billet");
  const butt = own(press.butt_mm, Math.round(billetD * A.butt_ratio), "butt length", true);
  const runout = own(press.runout_m, A.runout_m, "run-out table");
  const crops = own(press.front_crop_m, A.front_crop_m, "front crop", true) + own(press.back_crop_m, A.back_crop_m, "back crop", true);
  const dieChange = own(press.die_change_minutes, A.die_change_minutes, "die change time", true);
  assumed.push("dead cycle time", "top ram speed", "press availability");
  const step = positive(press.step_mm) ?? A.step_mm;

  const alloy = String(profile.alloy).trim().toUpperCase();
  const law = ALLOYS[alloy];
  const area = profile.kg_per_m! / ALUMINIUM_DENSITY_KG_M3 * 1e6;
  const section = (profile.section ?? "").toLowerCase();
  const hollow = section === "hollow", semi = section === "semi_hollow";
  const wall = positive(profile.wall_mm);
  const ccd = profile.ccd_mm!;
  const boreArea = circle(bore);
  const blockers: string[] = [], cautions: string[] = [];
  let difficulty = 0;
  const caution = (text: string, weight: number) => { cautions.push(text); difficulty += weight; };

  // The schedule refuses a press the profile does not list, so it is never recommended.
  const allowed = profile.compatible_presses ?? [];
  if (allowed.length && !allowed.includes(press.machine_name) && !(press.machine_code && allowed.includes(press.machine_code))) blockers.push("The profile does not list it as a compatible press.");

  // Cavities: the die record when it says more than one, otherwise the fewest that keep the ratio workable.
  const needed = Math.max(1, Math.ceil(boreArea / area / MAX_RATIO));
  const recorded = Math.max(1, Math.round(positive(profile.cavities) ?? 1));
  const cavities = recorded > 1 ? recorded : Math.min(needed, MAX_CAVITIES);
  if (recorded === 1 && cavities > 1) caution(`Needs a die with at least ${cavities} cavities; the die record shows 1.`, 0.5);
  const ratio = boreArea / (area * cavities);
  if (ratio > MAX_RATIO * 1.35) blockers.push(`Extrusion ratio ${round(ratio, 0)} is too high for this container.`);
  else if (ratio > MAX_RATIO * 1.001) caution(`Extrusion ratio ${round(ratio, 0)} is high.`, 1);
  if (ratio < MIN_RATIO) caution(`Extrusion ratio ${round(ratio, 1)} is low; check strength and weld seams.`, 1);

  const layout = ccd * (PACK[cavities] ?? PACK[MAX_CAVITIES]);
  const plainFace = bore * (hollow ? 0.8 : 0.85);
  if (layout > bore * 1.3) blockers.push(`${round(layout, 0)} mm across is too wide for the ${round(bore, 0)} mm container.`);
  else if (layout > plainFace) caution(`${round(layout, 0)} mm across needs a spreader (feeder) die on the ${round(bore, 0)} mm container.`, 1 + 10 * (layout - plainFace) / bore);

  const perimeter = positive(profile.perimeter_mm) ?? (wall ? 2 * area / Math.min(wall, Math.sqrt(area)) : 0);
  if (!perimeter) caution("No wall thickness is recorded, so the force is estimated from the size.", 0);
  const kx = shapeFactor(perimeter || Math.PI * ccd, area) * (hollow ? HOLLOW_FORCE : semi ? 1.05 : 1);

  const billetRange = range(profile.billet_temperature_range) ?? (hollow || semi ? [460, 490] : [440, 480]);
  const strain = 0.8 + 1.5 * Math.log(ratio);
  const state = (exitMmin: number, billetC: number, upsetMm: number) => {
    const ram = exitMmin * 1000 / 60 / ratio;
    const rate = 6 * ram * Math.log(ratio) / bore;
    const sigma = flowStress(alloy, billetC, rate);
    const die = sigma * kx * strain;
    const pressure = die + sigma * 2 * upsetMm / bore;
    return { ram, sigma, pressure, exitC: billetC + HEAT_KEPT * die / (ALUMINIUM_DENSITY_KG_M3 * 1.05e-3), load: pressure * boreArea / 9806.65 / press.capacity_ton! };
  };

  const speed = targetExitSpeed(profile, hollow, semi, law.speed);
  const wantedCut = positive(profile.cut_length_m) ?? A.standard_length_m;
  // A heavy section may not give one full piece per billet. Then the longest single piece is used, and said so.
  const longest = Math.floor(Math.min(runout - crops, ((maxL * circle(billetD) / boreArea - butt) * boreArea / 1000 / (area * cavities)) - crops) * 10) / 10;
  const cut = Math.min(wantedCut, longest);
  if (cut < wantedCut) {
    if (cut < 1) blockers.push("One billet does not give a usable length.");
    else caution(`One billet gives a piece of up to ${cut} m, short of the ${wantedCut} m cut length.`, 1 + (wantedCut - cut) / wantedCut);
  }
  // Billet temperatures to try. A cooler billet leaves room for speed when the exit runs hot; a hotter one needs less force.
  const middle = (billetRange[0] + billetRange[1]) / 2;
  const temperatures: number[] = [];
  for (let t = billetRange[0] - COOLER_BILLET_C; t <= billetRange[1]; t += 10) temperatures.push(t);
  const topExit = A.max_ram_mm_s * ratio * 60 / 1000;
  const wantedExit = Math.min(speed.target, topExit);
  // Fastest safe speed at one billet temperature. Load and exit temperature both rise with speed, so halving finds it.
  const fastest = (billetC: number, upset: number) => {
    const safe = (exit: number) => { const s = state(exit, billetC, upset); return s.load <= MAX_LOAD && s.exitC <= MAX_EXIT_C; };
    if (safe(wantedExit)) return wantedExit;
    let low = Math.min(speed.low, wantedExit), high = wantedExit;
    if (!safe(low)) return low;
    for (let i = 0; i < 6; i++) { const mid = (low + high) / 2; if (safe(mid)) low = mid; else high = mid; }
    return low;
  };
  const over = (s: { load: number; exitC: number }) => Math.max(0, s.load - MAX_LOAD) * 10 + Math.max(0, s.exitC - MAX_EXIT_C) / 10;
  const solve = (length: number) => {
    const upset = length * circle(billetD) / boreArea;
    let exit = 0, billetC = middle, now = state(speed.low, middle, upset), found = false;
    for (const t of temperatures) {
      const e = fastest(t, upset), s = state(e, t, upset);
      const gain = over(now) - over(s);
      if (!found || gain > 1e-6 || (gain > -1e-6 && (e > exit + 0.5 || (e > exit - 0.5 && Math.abs(t - middle) < Math.abs(billetC - middle))))) { exit = e; billetC = t; now = s; found = true; }
    }
    // What stops it going faster: try a little more speed and see which limit it meets.
    const next = state(exit + 1, billetC, upset);
    const limited: PressOption["ram_limited_by"] = exit < wantedExit - 1e-9 ? (next.load > MAX_LOAD ? "force" : "temperature") : wantedExit < speed.target ? "press" : "surface";
    const buttMm = Math.min(butt, upset);
    const extruded = (upset - buttMm) * boreArea / 1000 / (area * cavities);
    const pieces = Math.max(0, Math.floor((extruded - crops) / cut + 1e-9)) * cavities;
    const goodKg = pieces * cut * profile.kg_per_m!;
    const billetKg = ALUMINIUM_DENSITY_KG_M3 * circle(billetD) * length / 1e9;
    const pushS = (upset - buttMm) / now.ram;
    const cycleS = pushS + A.dead_cycle_s;
    return { length, exit, limited, billetC, ...now, extruded, pieces, pushS, cycleS, recovery: goodKg / billetKg * 100, rate: goodKg / cycleS * 3600 * A.availability };
  };
  const all = [];
  for (let length = minL; length <= maxL + 1e-9; length += step) all.push(solve(length));
  if (!all.length) all.push(solve(maxL));
  const fits = all.filter(o => o.extruded <= runout + 1e-9 && o.pieces > 0);
  const safe = fits.filter(o => o.load <= MAX_LOAD);
  const usable = safe.length ? safe : fits.length ? fits : all.slice(0, 1);
  const bestRecovery = Math.max(...usable.map(o => o.recovery));
  // The fastest billet among those that waste no more than two points over the best recovery.
  const best = usable.filter(o => o.recovery >= bestRecovery - 2).reduce((a, b) => b.rate > a.rate ? b : a);

  if (!fits.length && cut >= 1) blockers.push(`Even the shortest billet runs past the ${runout} m run-out table.`);
  if (best.load > 1) blockers.push(`Needs about ${round(best.load * press.capacity_ton!, 0)} t, more than this press has.`);
  else if (best.load > MAX_LOAD + 0.005) caution(`Uses ${round(best.load * 100, 0)}% of the tonnage at breakthrough.`, 1);
  if (best.exitC > MAX_EXIT_C + 5) caution(`Exit temperature may reach ${round(best.exitC, 0)} °C; run slower.`, 1);

  const ramOf = (exit: number) => round(Math.min(A.max_ram_mm_s, exit * 1000 / 60 / ratio), 1);
  return {
    machine_id: press.machine_id, machine_name: press.machine_name, suitable: !blockers.length, blockers, cautions,
    billet_diameter_mm: billetD, billet_length_mm: round(best.length, 1), cavities, recorded_cavities: recorded, extrusion_ratio: round(ratio, 1),
    exit_speed_m_min: round(best.exit, 1), ram_speed_mm_s: round(best.ram, 2), ram_speed_range: `${ramOf(speed.low)}-${ramOf(best.limited === "surface" ? Math.min(speed.high, best.exit * 1.25) : best.exit)} mm/s`, ram_limited_by: best.limited,
    flow_stress_mpa: round(best.sigma, 1), shape_factor: round(kx, 2), pressure_mpa: round(best.pressure, 0),
    force_ton: round(best.load * press.capacity_ton!, 0), load_percent: round(best.load * 100, 0),
    billet_temperature_c: best.billetC, container_temperature_c: best.billetC - 35, die_temperature_c: best.billetC - 15, exit_temperature_c: round(best.exitC, 0),
    cut_length_m: cut, pieces_per_push: best.pieces, runout_m: round(best.extruded, 1), push_seconds: round(best.pushS, 0), cycle_seconds: round(best.cycleS, 0),
    kg_per_hour: round(best.rate, 0), recovery_percent: round(best.recovery, 1), die_change_minutes: dieChange,
    hours: kg && best.rate > 0 ? round(kg / best.rate + dieChange / 60, 1) : null, assumed, difficulty: round(difficulty, 2)
  };
}

export function recommendPress(profile: PressProfile, presses: PressSpec[], kg: number | null = null): PressRecommendation {
  const missing: string[] = [];
  if (!positive(profile.kg_per_m)) missing.push("section weight");
  if (!positive(profile.ccd_mm)) missing.push("overall size (circumscribing circle)");
  const alloy = String(profile.alloy ?? "").trim().toUpperCase();
  if (!alloy) missing.push("alloy");
  if (missing.length) return { ok: false, missing, message: `Add the ${missing.join(", ")} on the profile to get a press recommendation.` };
  if (!ALLOYS[alloy]) return { ok: false, missing: [], message: `There is no press calculation for alloy ${alloy} yet.` };
  if (profile.needs_check) return { ok: false, missing: [], message: "This profile's catalogue weight or size is flagged for checking. Correct it to get a press recommendation." };
  const ready = presses.filter(p => positive(p.capacity_ton) && positive(p.billet_diameter_mm));
  const skipped = presses.filter(p => !ready.includes(p)).map(p => p.machine_name);
  if (!ready.length) return { ok: false, missing: ["press capacity and billet diameter"], message: "Enter the capacity and billet diameter of each press in Machines." };
  const capacity = new Map(ready.map(p => [p.machine_id, p.capacity_ton!]));
  const options = ready.map(p => evaluate(profile, p, kg));
  // Easier fit first. When both fit about equally, the press that gives more good metal for its size and wastes less,
  // so the big press is not spent on small work.
  const value = (o: PressOption) => o.kg_per_hour * (o.recovery_percent / 100) ** 2 / capacity.get(o.machine_id)! ** 0.7;
  const easier = (a: { difficulty: number }, b: { difficulty: number }) => Math.abs(a.difficulty - b.difficulty) > 0.25 ? a.difficulty - b.difficulty : 0;
  const ranked = [...options].sort((a, b) => Number(b.suitable) - Number(a.suitable) || easier(a, b) || value(b) - value(a));
  const best = ranked[0], other = ranked[1];
  if (!best.suitable) return { ok: true, recommended: null, reason: "No press suits this profile as recorded. See the reasons below.", options: ranked, skipped };
  let reason = `Needs about ${best.force_ton} t (${best.load_percent}% of the press) and gives about ${best.kg_per_hour} kg/hour.`;
  if (other) {
    if (!other.suitable) reason += ` ${other.machine_name} does not suit it: ${other.blockers[0]}`;
    else if (easier(best, other) < 0) reason += ` ${other.machine_name} can run it with care: ${other.cautions.find(c => !best.cautions.includes(c)) ?? other.cautions[0]}`;
    else if (other.recovery_percent < best.recovery_percent - 3) reason += ` ${other.machine_name} wastes more metal (${other.recovery_percent}% recovery against ${best.recovery_percent}%).`;
    else if (other.kg_per_hour > best.kg_per_hour) reason += ` ${other.machine_name} is faster (${other.kg_per_hour} kg/hour) but its time is better kept for larger sections.`;
    else reason += ` ${other.machine_name} gives about ${other.kg_per_hour} kg/hour.`;
  }
  return { ok: true, recommended: best.machine_id, reason, options: ranked, skipped };
}
