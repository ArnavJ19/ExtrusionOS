import { z } from "zod";

export const GO_LIVE_READINESS_PATH = "/settings/go-live";

const roles = {
  owner: "Owner",
  admin: "Administrator",
  sales: "Sales",
  accounts: "Accounts",
  production_manager: "Production manager",
  production: "Press operator",
  quality: "Quality",
  inventory_manager: "Stores",
  dispatch: "Dispatch",
  dealer_admin: "Dealer administrator",
  dealer_staff: "Dealer staff",
  viewer: "Viewer",
  portal_customer: "Portal customer"
};

const externalChecks = {
  gst_sandbox: { label: "GST sandbox", description: "Record the e-invoice and e-way bill test references.", href: "/invoices/einvoice" },
  tally_export: { label: "Tally export and import", description: "Record the reconciled test voucher or trial balance reference.", href: "/invoices/tally" },
  weighbridge: { label: "Weighbridge trial", description: "Record the calibrated test ticket and its matched shipment or receipt.", href: "/foundry/instruments" },
  staging: { label: "Dedicated staging environment", description: "Reference the staging deployment and the role-account setup." },
  parallel_run: { label: "Factory parallel run", description: "Reference the signed reconciliation of stock, metal and cash." },
  backup_restore: { label: "Backup restore drill", description: "Reference the restore receipt and the application and balance checks after recovery." }
};

type ExternalCheckKey = keyof typeof externalChecks;
const evidenceKeys = new Set<string>([
  ...Object.keys(roles).map(role => `role:${role}`),
  ...Object.keys(externalChecks)
]);
const evidenceKey = z.string().refine(key => evidenceKeys.has(key), "Choose a valid readiness check");
const evidenceId = z.string().guid();
const reference = z.string().trim().min(5).max(500).regex(/^[^\p{Cc}]+$/u);

export const goLiveEvidenceInput = z.object({
  id: evidenceId,
  previousId: evidenceId.nullable(),
  checkKey: evidenceKey,
  passed: z.boolean(),
  checkedOn: z.string().date(),
  reference
}).strict();

const evidenceSchema = z.object({
  id: evidenceId,
  check_key: evidenceKey,
  passed: z.boolean(),
  checked_on: z.string().date(),
  reference,
  recorded_at: z.string().datetime({ offset: true }),
  recorded_by: z.string().nullable()
});

const count = z.number().int().nonnegative();
const totals = z.object({ total: count, complete: count }).refine(row => row.complete <= row.total);
const masters = {
  profiles: { label: "Profile weights and drawings", href: "/profiles/database" },
  dies: { label: "Dies mapped to active profiles", href: "/dies/database" },
  alloys: { label: "Alloys with approved chemistry limits", href: "/quality/alloy-specifications" },
  customers: { label: "Customer GST and credit terms", href: "/customers/database" },
  presses: { label: "Presses with shift capacity", href: "/production/capacity" }
};

export const goLiveReadinessSchema = z.object({
  business_day: z.string().date(),
  roles: z.record(z.string(), z.object({ active: count, invited: count })),
  masters: z.object({ profiles: totals, dies: totals, alloys: totals, customers: totals, presses: totals }),
  opening: z.object({ status: z.enum(["draft", "signed_off"]), cutover_date: z.string().date(), signed: z.boolean() }).nullable(),
  evidence: z.array(evidenceSchema)
});

type ReadinessSnapshot = z.infer<typeof goLiveReadinessSchema>;
export type GoLiveEvidence = z.infer<typeof evidenceSchema>;

export type ReadinessCheck = {
  key: string;
  label: string;
  description: string;
  ready: boolean;
  href?: string;
  manual?: boolean;
  evidence?: GoLiveEvidence;
};

type ReadinessSection = { title: string; checks: ReadinessCheck[] };

export function buildReadinessChecklist(snapshot: ReadinessSnapshot) {
  const evidence = new Map(snapshot.evidence.map(row => [row.check_key, row]));
  const roleChecks = Object.entries(roles).map(([role, label]): ReadinessCheck => {
    const key = `role:${role}`;
    const account = snapshot.roles[role];
    const entry = evidence.get(key);
    const active = account?.active ?? 0;
    const invited = account?.invited ?? 0;
    let description = "Create an account and record the role walkthrough.";
    if (active) description = `${active} active ${active === 1 ? "account" : "accounts"}. ${entry?.passed ? "Walkthrough recorded." : "Walkthrough sign-off pending."}`;
    else if (invited) description = `${invited} ${invited === 1 ? "invitation" : "invitations"} awaiting acceptance. An active account is required.`;
    return { key, label, description, ready: active > 0 && entry?.passed === true, manual: true, evidence: entry };
  });

  const masterChecks = (Object.keys(masters) as (keyof typeof masters)[]).map((key): ReadinessCheck => {
    const { total, complete } = snapshot.masters[key];
    return {
      key, ...masters[key], ready: total > 0 && complete === total,
      description: total ? `${complete} of ${total} active records complete.` : "No active records to check."
    };
  });

  function externalCheck(key: ExternalCheckKey): ReadinessCheck {
    const entry = evidence.get(key);
    return { key, ...externalChecks[key], ready: entry?.passed === true, manual: true, evidence: entry };
  }

  const opening = snapshot.opening;
  const sections: ReadinessSection[] = [
    { title: "Access and training", checks: roleChecks },
    { title: "Master data", checks: masterChecks },
    { title: "Opening balances", checks: [{
      key: "opening", label: "Signed cutover plan", href: "/settings/data/cutover", ready: opening?.signed === true,
      description: opening ? `Cutover on ${opening.cutover_date}. ${opening.signed ? "Sign-off and accounting lock recorded." : "Sign-off and accounting lock required."}` : "Start the opening-balance plan."
    }] },
    { title: "Integrations", checks: [externalCheck("gst_sandbox"), externalCheck("tally_export"), externalCheck("weighbridge")] },
    { title: "Pilot and recovery", checks: [externalCheck("staging"), externalCheck("parallel_run"), externalCheck("backup_restore")] }
  ];
  const checks = sections.flatMap(section => section.checks);
  const complete = checks.filter(check => check.ready).length;
  return { sections, complete, total: checks.length, percent: Math.floor(complete * 100 / checks.length) };
}
