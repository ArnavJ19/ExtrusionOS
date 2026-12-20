import { z } from "zod";

// Phase 14 (§45): the configurator's manufacturing output checked against the controlled ExtrusionOS records.
// Shapes returned by public.configurator_integration_command (migration 20261215800000). Read only.

/** The sixteen integrations §45 names, in the order the database returns them. */
export const INTEGRATION_KEYS = [
  "profile_master", "drawing_revisions", "hardware_library", "glass_specifications", "system_rules", "bom", "cutting_lists", "optimization",
  "inventory", "hardware_procurement", "costing", "quotations", "manufacturing_orders", "installation_documentation", "customer_projects", "warranty"
] as const;

export const INTEGRATION_STATES = ["linked", "gap", "not_recorded", "not_in_release"] as const;
export type IntegrationState = (typeof INTEGRATION_STATES)[number];

export const FINDING_AREAS = ["engineering", "materials", "manufacturing", "commercial"] as const;
export type FindingArea = (typeof FINDING_AREAS)[number];

/** Every finding code the database can return, with what to do about it. */
export const FINDING_ACTIONS: Record<string, string> = {
  profile_unlinked: "Pick the profile from the profile master in the template, then recalculate.",
  profile_inactive: "Replace the profile with a live one, or reactivate it in the profile master.",
  profile_drawing_unapproved: "Approve the profile drawing before releasing fabrication output.",
  profile_weight_drift: "Recalculate so the cut list uses the profile master's section weight.",
  profile_code_drift: "Recalculate so the cut list carries the profile master's code.",
  hardware_unlinked: "Choose the item from the hardware library, then recalculate.",
  hardware_inactive: "Replace the hardware item or reactivate it in the library.",
  glass_unlinked: "Choose the glass from the glass specifications, then recalculate.",
  glass_inactive: "Replace the glass or reactivate its specification.",
  glass_thickness_drift: "Recalculate so the glass list uses the specification's thickness.",
  cut_list_missing: "Calculate the configuration to produce its cut list.",
  quote_missing: "Create or link the quotation from the configuration's quote page.",
  quote_deleted: "Link the configuration to a live quotation.",
  customer_mismatch: "Make the configuration's customer the same as its quotation and order.",
  order_link_stale: "Refresh the order lines from the changed configuration, or revert the change.",
  order_without_lines: "Create the order lines from the configuration.",
  not_handed_off: "Release the output and hand it off to production."
};

export const STATE_LABEL: Record<IntegrationState, string> = {
  linked: "Linked", gap: "Gap", not_recorded: "Not recorded", not_in_release: "Not in this release"
};

const finding = z.object({
  configuration_id: z.string().guid(), configuration_number: z.string().nullable(), code: z.string(), area: z.enum(FINDING_AREAS),
  severity: z.enum(["high", "medium", "low"]), subject: z.string().nullable(), message: z.string(), href: z.string().startsWith("/")
});

export const integrationMapSchema = z.object({
  configuration: z.object({ id: z.string().guid(), number: z.string().nullable(), project: z.string().nullable(), status: z.string().nullable(),
    width_mm: z.number(), height_mm: z.number(), quantity: z.number() }),
  findings: z.array(finding),
  integrations: z.array(z.object({ key: z.enum(INTEGRATION_KEYS), label: z.string(), href: z.string().startsWith("/"), state: z.enum(INTEGRATION_STATES), detail: z.string() })).length(16),
  released: z.boolean()
});
export type IntegrationMap = z.infer<typeof integrationMapSchema>;

const areaCount = z.object({ findings: z.number(), configurations: z.number(), high: z.number() });
export const integritySummarySchema = z.object({
  areas: z.object({ engineering: areaCount.optional(), materials: areaCount.optional(), manufacturing: areaCount.optional(), commercial: areaCount.optional() }),
  total: z.number(), page: z.number(), checked: z.number(), weight_tolerance_percent: z.number(), read_at: z.string(),
  rows: z.array(z.object({ configuration_id: z.string().guid(), number: z.string().nullable(), project: z.string().nullable(), status: z.string().nullable(),
    findings: z.number(), high: z.number(), codes: z.array(z.string()), href: z.string().startsWith("/") })).max(10)
});
export type IntegritySummary = z.infer<typeof integritySummarySchema>;


export const integrationCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("summary"), page: z.number().int().min(1).max(1000).optional(), search: z.string().trim().max(80).optional(), area: z.enum(FINDING_AREAS).optional() }).strict(),
  z.object({ command: z.literal("configuration"), configuration_id: z.string().guid() }).strict()
]);
