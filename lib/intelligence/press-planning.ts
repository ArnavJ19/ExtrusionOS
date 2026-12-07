import { z } from "zod";

export const PRESS_PLANNING_MANAGERS = ["owner", "admin", "factory_manager", "production_manager"] as const;
export const PRESS_PLANNING_ROLES = [...PRESS_PLANNING_MANAGERS, "production", "quality", "inventory_manager"] as const;
export const OVEN_OPERATORS = [...PRESS_PLANNING_MANAGERS, "production"] as const;

const uuid = z.string().guid();
const page = z.number().int().min(1).max(100000).optional();
const number = (min: number, max: number) => z.number().finite().min(min).max(max);
const integer = (min: number, max: number) => number(min, max).int();
const text = (min: number, max: number) => z.string().trim().min(min).max(max).regex(/^[^\u0000-\u001f\u007f]+$/);

export const RECIPE_NUMBERS = [
  ["billet_temperature_c", "Billet temperature (°C)", 1, 800, 0.1],
  ["container_temperature_c", "Container temperature (°C)", 1, 800, 0.1],
  ["die_temperature_c", "Die temperature (°C)", 1, 800, 0.1],
  ["billet_length_mm", "Billet length (mm)", 1, 10000, 0.1],
  ["ram_speed_mm_s", "Ram speed (mm/s)", 0.001, 1000, 0.001],
  ["exit_temperature_c", "Exit temperature (°C)", 1, 800, 0.1],
  ["puller_force_kn", "Puller force (kN)", 0, 10000, 0.01],
  ["stretch_percent", "Stretch (%)", 0, 100, 0.01]
] as const;

const settings = z.object({
  billet_temperature_c: number(1, 800),
  container_temperature_c: number(1, 800),
  die_temperature_c: number(1, 800),
  billet_length_mm: number(1, 10000),
  ram_speed_mm_s: number(0.001, 1000),
  exit_temperature_c: number(1, 800),
  puller_force_kn: number(0, 10000),
  stretch_percent: number(0, 100),
  quench_type: text(2, 80),
  cut_plan: text(2, 300)
}).strict();
export type RecipeSettings = z.infer<typeof settings>;

export const TOOL_KINDS = {
  container: "Container", liner: "Container liner", stem: "Stem", dummy_block: "Dummy block",
  bolster: "Bolster", backer: "Backer", die_ring: "Die ring"
} as const;
export type ToolKind = keyof typeof TOOL_KINDS;

const pair = { profile_id: uuid, machine_id: uuid };
const service = z.object({ id: uuid, note: text(5, 300) }).strict();
const scan = { preparation_id: uuid, die_scan: text(1, 160) };

export const pressPlanningCommands = {
  "recipe.get": z.object(pair).strict(),
  "recipe.job": z.object({ job_id: uuid }).strict(),
  "recipe.draft": z.object({
    ...pair, settings, ageing_recipe_id: uuid.optional(), source_job_id: uuid.optional(),
    standard_kg_per_hour: number(0.01, 100000), standard_recovery_percent: number(0.01, 100),
    die_change_minutes: integer(0, 480), note: text(5, 300)
  }).strict(),
  "recipe.approve": z.object({ id: uuid }).strict(),
  "recipe.actuals": z.object({ job_id: uuid, settings, ageing_recipe_id: uuid.optional() }).strict(),
  "tools.list": z.object({ machine_id: uuid.optional(), page, search: text(1, 80).optional(), history: z.boolean().optional() }).strict(),
  "tools.install": z.object({
    machine_id: uuid, code: text(1, 60), kind: z.enum(Object.keys(TOOL_KINDS) as [ToolKind, ...ToolKind[]]),
    installed_at: z.string().datetime({ offset: true }).optional(), inspection_pushes: integer(1, 10000000).optional(),
    inspection_days: integer(1, 3650).optional(), replacement_pushes: integer(1, 10000000).optional(), note: text(5, 300)
  }).strict().refine(v => v.inspection_pushes !== undefined || v.inspection_days !== undefined, "Set an inspection interval in pushes or days."),
  "tools.inspect": service,
  "tools.remove": service,
  "schedule.suggest": z.object({ job_id: uuid, machine_id: uuid, day: z.string().date().optional() }).strict()
};

export const dieOvenCommands = {
  queue: z.object({ page }).strict(),
  history: z.object({ die_id: uuid }).strict(),
  standards: z.object({}).strict(),
  limit: z.object({ standard_id: uuid, max_oven_minutes: integer(1, 1440), reason: text(5, 300) }).strict(),
  load: z.object({ ...scan, oven: text(1, 60) }).strict(),
  unload: z.object({ ...scan, temperature_c: number(1, 800) }).strict()
};
