import type { DocState } from "./types.ts";

export const STATE_LABEL: Record<DocState, string> = { draft: "Draft", generated: "To complete", issued: "Issued", in_progress: "In progress", submitted: "Submitted", pending_verification: "To verify", verified: "Verified", pending_approval: "To approve", approved: "Approved", returned: "Returned for correction", rejected: "Rejected", on_hold: "On hold", cancelled: "Cancelled", superseded: "Superseded", archived: "Archived" };
/** Colour families of the shared Badge. Only a verified or approved document is ever green. */
export const STATE_TONE: Record<DocState, string> = { draft: "draft", generated: "pending", issued: "pending", in_progress: "in_progress", submitted: "submitted", pending_verification: "pending", verified: "approved", pending_approval: "pending", approved: "approved", returned: "correction", rejected: "rejected", on_hold: "on_hold", cancelled: "cancelled", superseded: "superseded", archived: "archived" };
export const EDITABLE_STATES: DocState[] = ["draft", "generated", "issued", "in_progress", "returned"];
export const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Administrator", sales_manager: "Sales manager", sales: "Sales", production_manager: "Production manager", production: "Production", factory_manager: "Factory manager", dispatch_manager: "Dispatch manager", dispatch: "Dispatch", inventory_manager: "Stores manager", accounts: "Accounts", quality: "Quality", viewer: "Viewer" };
export const CADENCE_LABEL: Record<string, string> = { shift_end: "End of each shift", daily: "Daily", weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", annual: "Every financial year", custom: "Every few days" };
export const STAGE_LABEL: Record<string, string> = { foundry: "Foundry", billet: "Billets", extrusion: "Extrusion", ageing: "Ageing", secondary: "Secondary operations", packing: "Packing", fg: "Finished goods", dispatch: "Dispatch" };

export function when(value: string | null | undefined, time = true) {
  if (!value) return "";
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00+05:30` : value);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata", ...(time && value.length > 10 ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}) }).format(date);
}
/** Today on the factory's calendar, as YYYY-MM-DD. */
export const istToday = (offset = 0) => new Date(Date.now() + 19800000 + offset * 86400000).toISOString().slice(0, 10);

export type CentreLink = { href: string; label: string; only?: "admin" | "boss" | "audit" };
export type CentreGroup = { label: string; links: CentreLink[] };
export const CENTRE_NAV: CentreGroup[] = [
  { label: "Work", links: [{ href: "/documents", label: "Overview" }, { href: "/documents/pending", label: "Pending documents" }, { href: "/documents/approvals", label: "Document approvals" }, { href: "/documents/print-queue", label: "Print queue" }, { href: "/documents/generated", label: "Generated documents" }] },
  { label: "Library", links: [{ href: "/documents/library", label: "Report library" }, { href: "/documents/library?class=form", label: "Operational forms" }, { href: "/documents/library?class=card", label: "Manufacturing job cards" }, { href: "/documents/library?class=register", label: "Registers and logbooks" }, { href: "/documents/library?class=inspect", label: "Inspection sheets" }, { href: "/documents/library?class=move", label: "Material movement" }, { href: "/documents/library?class=approve", label: "Approvals and authorisations" }, { href: "/documents/library?class=tag", label: "Tags and labels" }, { href: "/documents/library?class=mgmt", label: "Management reports" }, { href: "/documents/library?class=analysis", label: "Analytical reports" }, { href: "/documents/library?class=sop", label: "SOP compliance" }] },
  { label: "Records", links: [{ href: "/documents/packages", label: "Packages and genealogy" }, { href: "/documents/archive", label: "Document archive" }, { href: "/documents/audit", label: "Document audit", only: "audit" }] },
  { label: "Set-up", links: [{ href: "/documents/schedules", label: "Scheduled reports" }, { href: "/documents/templates", label: "Document templates" }, { href: "/documents/configuration", label: "Configuration", only: "boss" }] }
];
export function centreNav(role: string): CentreGroup[] {
  const may = { admin: ["owner", "admin"], boss: ["owner", "admin", "factory_manager", "production_manager", "quality"], audit: ["owner", "admin", "factory_manager", "quality"] };
  return CENTRE_NAV.map(g => ({ ...g, links: g.links.filter(l => !l.only || may[l.only].includes(role)) })).filter(g => g.links.length);
}

/** Steps that a document can hold back. Mirrors private.doc_gate_catalog(); a test keeps the two equal. */
export const GATES: { key: string; label: string; anchor: string }[] = [
  { key: "job_start", label: "Start an extrusion run", anchor: "job" }, { key: "job_complete", label: "Complete an extrusion run", anchor: "job" }, { key: "heat_cast", label: "Cast a melt batch", anchor: "heat" }, { key: "heat_release", label: "Release billets", anchor: "heat" },
  { key: "billet_issue", label: "Issue a billet to a job", anchor: "job" }, { key: "die_issue", label: "Issue a die", anchor: "die_prep" }, { key: "ageing_start", label: "Start an ageing cycle", anchor: "ageing" }, { key: "ageing_release", label: "Release an ageing batch", anchor: "ageing" },
  { key: "packing_finish", label: "Finish a packing job", anchor: "packing" }, { key: "dispatch_leave", label: "Send a dispatch", anchor: "dispatch" }, { key: "machine_restart", label: "Return a machine to work after a breakdown", anchor: "breakdown" }, { key: "ncr_close", label: "Close a non-conformance", anchor: "ncr" }
];
/** The names scheduled and automatic documents use for a shift (private.doc_shift_now). */
export const SHIFTS = ["Shift A (06:00-14:00)", "Shift B (14:00-22:00)", "Shift C (22:00-06:00)", "General"];
