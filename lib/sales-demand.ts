import { z } from "zod";

export const salesReferenceSchema = z.object({
  source_name: z.string().optional(),
  rate_id: z.string().uuid().nullish(),
  rate: z.number().positive().nullish(),
  rate_date: z.string().nullish(),
  business_date: z.string()
});
export type SalesReference = z.infer<typeof salesReferenceSchema>;

export type QuoteOpportunity = { id: string; name: string; stage: string; enquiry_id: string | null };
export const salesDemandRoles = ["owner", "admin", "sales_manager", "sales", "accounts"];
