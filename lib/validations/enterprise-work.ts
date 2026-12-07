import { z } from "zod";

const optionalId = z.union([z.string().guid(), z.literal("")]).nullish().transform((value) => value || null);
const optionalDate = z.union([z.string().date(), z.literal("")]).nullish().transform((value) => value || null);
const title = z.string().trim().min(1, "Enter a title.").max(200);
const detail = z.string().trim().max(4000).nullish().transform((value) => value || null);

export const taskStatusSchema = z.enum(["open", "in_progress", "completed", "cancelled"]);

export const manualTaskSchema = z.object({
  title,
  description: detail,
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  status: taskStatusSchema.default("open"),
  assigned_to: optionalId,
  due_date: optionalDate,
  dealership_id: optionalId,
  related_entity_type: z.string().trim().max(80).nullish().transform((value) => value || null),
  related_entity_id: optionalId,
});

export const manualNotificationSchema = z.object({
  title,
  body: detail,
  severity: z.enum(["info", "success", "warning", "critical"]).default("info"),
  recipient_user_id: optionalId,
});
