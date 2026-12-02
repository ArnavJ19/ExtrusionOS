// Cost, KPIs and management reporting (FS-12/38/74/77/123/132/133): command schemas for the database gateways
// public.fs_costing and public.fs_mis. The database re-checks every command and takes the company, the actor and the
// role from the session; these schemas only refuse malformed input early and list the roles each screen is for.
import { z } from "zod";
import { BUDGET_METRICS, type BudgetMeasure } from "../calculations/costing.ts";

const uuid = z.string().uuid();
const page = z.number().int().min(1).max(1000).optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const month = z.string().regex(/^\d{4}-\d{2}$/, "Choose a month");
const clean = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const text = (min: number, max: number, label: string) => z.string().trim().min(min, `${label}: at least ${min} characters`).max(max, `${label}: at most ${max} characters`).refine(clean, `${label}: remove control characters`);
const period = { from: day.optional(), to: day.optional() };

/** Cost, margin and supplier rates: owner, admin and accounts only (the SQL twin is public.fs_costing). */
export const COST_ROLES = ["owner", "admin", "accounts"] as const;
/** Changing a profile's standard recovery. */
export const RECOVERY_DECIDERS = ["owner", "admin"] as const;
export const MIS_ROLES = ["owner", "admin", "accounts"] as const;

export const JOB_STATES = { all: "All jobs", complete: "Cost complete", incomplete: "Cost incomplete", loss: "Loss-making" } as const;
export const JOB_SORTS = { completed_on: "Completed", job_number: "Job", good_kg: "Good kg", cost_per_kg: "Cost per kg", margin: "Margin" } as const;
export const PROFIT_DIMENSIONS = { order: "Order", customer: "Customer", profile: "Profile", die: "Die", press: "Press" } as const;
export const RATE_KINDS = { press_hour: "Press hour rate (INR/h)", electricity_kwh: "Electricity (INR/kWh)", scrap_credit_kg: "Recoverable scrap credit (INR/kg)" } as const;
type Keys<T> = [keyof T & string, ...(keyof T & string)[]];
const keys = <T extends object>(o: T) => Object.keys(o) as Keys<T>;

export const costingCommands = {
  overview: z.object(period).strict(),
  jobs: z.object({ ...period, page, search: z.string().max(80).optional(), state: z.enum(keys(JOB_STATES)).optional(), sort: z.enum(keys(JOB_SORTS)).optional(), direction: z.enum(["asc", "desc"]).optional() }).strict(),
  job: z.object({ job_id: uuid }).strict(),
  profit: z.object({ ...period, page, dimension: z.enum(keys(PROFIT_DIMENSIONS)).optional(), sort: z.enum(["margin", "margin_percent", "revenue", "kg"]).optional() }).strict(),
  variance: z.object({ ...period, page }).strict(),
  decide_suggestion: z.object({ profile_id: uuid, decision: z.enum(["apply", "dismiss"]), percent: z.number().finite().min(40, "At least 40%").max(100, "At most 100%").optional(), note: text(3, 300, "Note").optional() }).strict(),
  rates: z.object({}).strict(),
  set_rate: z.object({ kind: z.enum(keys(RATE_KINDS)), machine_id: uuid.optional(), rate: z.number().finite().min(0, "Rates cannot be negative").max(10_000_000, "Rate too large"), effective_from: day.optional(), note: text(3, 300, "Note").optional() }).strict(),
  energy: z.object({ month: month.optional() }).strict(),
};

export const misCommands = {
  budget: z.object({ fy_start: day.optional() }).strict(),
  save_budget: z.object({
    rows: z.array(z.object({ month: day, metric: z.enum(BUDGET_METRICS as [BudgetMeasure, ...BudgetMeasure[]]), target: z.number().finite().min(0, "Targets cannot be negative").nullable() }).strict()).min(1, "Enter a target").max(60),
    reason: text(5, 300, "Reason")
  }).strict(),
  packs: z.object({ page }).strict(),
  pack: z.object({ id: uuid }).strict(),
  generate: z.object({ month }).strict(),
};

export const COSTING_COMMANDS = { fs_costing: costingCommands, fs_mis: misCommands } as const;
export type CostingGateway = keyof typeof COSTING_COMMANDS;
export const COSTING_READS = new Set(["overview", "jobs", "job", "profit", "variance", "rates", "energy", "budget", "packs", "pack"]);
export const COSTING_PATHS: Record<CostingGateway, string[]> = { fs_costing: ["/insights/costing"], fs_mis: ["/insights/mis"] };
