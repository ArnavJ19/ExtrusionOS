import { z } from "zod";

const loadingRoles = ["owner", "admin", "factory_manager", "inventory_manager", "dispatch_manager", "dispatch"];

export function canLoadDispatch(role: string, dealerId?: string | null) {
  return !dealerId && loadingRoles.includes(role);
}

export const loadingGateSchema = z.object({
  status: z.string(),
  approved_at: z.string().nullable(),
  weight: z.object({
    expected: z.number().int().nonnegative(),
    loaded: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(),
    packed_gross_kg: z.number().nullable(),
    weighbridge_net_kg: z.number().nullable(),
    difference_kg: z.number().nullable(),
    tolerance_kg: z.number().nullable(),
    policy_revision: z.number().int().nullable(),
    state: z.enum(["incomplete", "manual_approval_pending", "weighing_pending", "weighing_vehicle_mismatch", "tolerance_pending", "outside_tolerance", "within_tolerance"]),
  }),
  rows: z.array(z.object({
    id: z.string().uuid(),
    bundle_number: z.string(),
    gross_weight_kg: z.number(),
    scan_id: z.string().uuid().nullable(),
    loaded_at: z.string().nullable(),
    loaded_by: z.string().nullable(),
  })),
});

export type DispatchLoadingGate = z.infer<typeof loadingGateSchema>;
