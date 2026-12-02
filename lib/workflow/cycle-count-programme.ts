import { z } from "zod";

export const cycleProgrammeRoles = ["owner", "admin", "factory_manager", "inventory_manager"];
export const cycleProgrammeSchema = z.object({
  total: z.number().int().nonnegative(),
  schedules: z.array(z.object({
    id: z.uuid(), location: z.string(), interval_days: z.number().int(), next_due: z.iso.date(), enabled: z.boolean(),
    last_result: z.enum(["staff_unavailable", "empty_location", "split_location", "opened"]).nullable(),
    count_id: z.uuid().nullable(), count_status: z.string().nullable(),
    schedule_reason: z.enum(["interval", "data_health"]).nullable(),
  })),
  accuracy: z.array(z.object({ month: z.iso.date(), observed: z.number().int().positive(), matched: z.number().int().nonnegative() })),
});
