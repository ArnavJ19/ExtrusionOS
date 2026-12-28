import { z } from "zod";

const timestamp = z.string().datetime({ offset: true });
export const floorShiftJobsSchema = z.object({
  company_id: z.string().guid(),
  user_id: z.string().guid(),
  fetched_at: timestamp,
  shift: z.object({
    code: z.string(),
    shift_date: z.string().date(),
    starts_at: timestamp,
    ends_at: timestamp,
  }).nullable(),
  truncated: z.boolean(),
  jobs: z.array(z.object({
    id: z.string().guid(),
    job_number: z.string(),
    status: z.enum(["planned", "ready", "released", "in_progress", "on_hold"]),
    machine_id: z.string().guid(),
    machine_name: z.string(),
  })).max(100),
});

export type FloorShiftJobs = z.infer<typeof floorShiftJobsSchema>;

/** What each station other than the press works on this shift (public.get_floor_station_work). */
export const floorStationWorkSchema = z.object({
  company_id: z.string().guid(),
  user_id: z.string().guid(),
  station: z.enum(["saw", "ageing", "qc_bench", "packing", "gate", "furnace", "stores"]),
  fetched_at: timestamp,
  shift: floorShiftJobsSchema.shape.shift,
  total: z.number().int().nonnegative(),
  items: z.array(z.object({
    kind: z.enum(["job", "material", "delivery", "treatment", "inspection", "packing", "dispatch", "visit", "heat"]),
    id: z.string().guid(), number: z.string(), detail: z.string(), place: z.string(),
    status: z.enum(["planned", "ready", "released", "in_progress", "inside", "loaded", "running", "ended", "interrupted", "pending", "rework", "scheduled", "melting"]),
  })).max(50),
});
export type FloorStationWork = z.infer<typeof floorStationWorkSchema>;
export type WorkStation = FloorStationWork["station"];

/** The guarded screen that opens one piece of work. */
export function stationWorkHref(item: Pick<FloorStationWork["items"][number], "kind" | "id">): string {
  switch (item.kind) {
    case "job": case "material": return `/production/${item.id}`;
    case "treatment": return `/tasks/specialist/treatment/${item.id}`;
    case "inspection": return `/quality/${item.id}`;
    case "packing": return `/packaging/${item.id}`;
    case "dispatch": return `/dispatches/${item.id}`;
    case "heat": return `/foundry/${item.id}`;
    case "delivery": case "visit": return "/dispatches/gate/visits";
  }
}

export function currentFloorShiftJobs(value: unknown, companyId: string, userId: string, now: number): FloorShiftJobs | null {
  const parsed = floorShiftJobsSchema.safeParse(value);
  return parsed.success ? duringItsShift(parsed.data, companyId, userId, now) : null;
}

export function currentFloorStationWork(value: unknown, station: WorkStation, companyId: string, userId: string, now: number): FloorStationWork | null {
  const parsed = floorStationWorkSchema.safeParse(value);
  return parsed.success && parsed.data.station === station ? duringItsShift(parsed.data, companyId, userId, now) : null;
}

/** A saved list belongs to one employee of one company and is dropped when its shift ends. */
function duringItsShift<T extends Pick<FloorShiftJobs, "company_id" | "user_id" | "fetched_at" | "shift">>(snapshot: T, companyId: string, userId: string, now: number): T | null {
  if (snapshot.company_id !== companyId || snapshot.user_id !== userId || !snapshot.shift) return null;
  const start = Date.parse(snapshot.shift.starts_at);
  const end = Date.parse(snapshot.shift.ends_at);
  const saved = Date.parse(snapshot.fetched_at);
  return start <= saved && saved < end && start <= now && now < end ? snapshot : null;
}
