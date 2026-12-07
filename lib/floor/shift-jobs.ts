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

export function currentFloorShiftJobs(value: unknown, companyId: string, userId: string, now: number): FloorShiftJobs | null {
  const parsed = floorShiftJobsSchema.safeParse(value);
  if (!parsed.success) return null;
  const snapshot = parsed.data;
  if (snapshot.company_id !== companyId || snapshot.user_id !== userId || !snapshot.shift) return null;
  const start = Date.parse(snapshot.shift.starts_at);
  const end = Date.parse(snapshot.shift.ends_at);
  const saved = Date.parse(snapshot.fetched_at);
  return start <= saved && saved < end && start <= now && now < end ? snapshot : null;
}
