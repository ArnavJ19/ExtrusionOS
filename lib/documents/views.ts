// The shapes public.document_read returns, as the screens and the PDF loader use them.
import type { DocClass, DocRoute, DocSpec, DocState } from "./types.ts";
import type { DocContent, DocEntry, SopRef } from "./values.ts";

export type InstanceRow = {
  id: string; code: string; number: string; revision: number; mode: string; state: DocState; anchor_type: string; anchor_id: string | null; label: string | null; missing: number; failed: string[]; discrepancy: boolean; due_at: string | null; overdue: boolean;
  created_at: string; automatic: boolean; title: string; title_hi: string; department: string; class: DocClass; route: DocRoute; assigned_to: string | null; created_by: string; template_approved: boolean;
};
export type TypeRow = {
  id: string; code: string; title: string; title_hi: string; department: string; class: DocClass; anchor: string; area: string; route: DocRoute; safety: boolean; confidential: boolean; copies: number; active: boolean; revision: number; template_state: string; size: string;
  /** Only on the page of one document type. */
  sops?: SopRef[]; area_label?: string;
  favourite: boolean; can_fill: boolean; can_verify: boolean; can_approve: boolean; view_roles: string[]; triggers: string[]; last_generated: string | null; open: number;
};
export type Paged<T> = { total: number; items: T[] };
export type Missing = { block: string; section: string; field: string; label: string; kind: "source" | "record"; row: string | null };
export type Named = { id: string; name: string };
export type OverviewView = { counters: Record<string, number>; departments: { department: string; types: number; approved: number; open: number }[]; attention: InstanceRow[]; recent: InstanceRow[] };
export type SourceNote = { key: string; title: string; grain: string; source: string; calculation: string; missing: string; excludes: string; basis: string };
export type TypeView = { type: TypeRow; spec: DocSpec; template: { revision: number; state: string; approved_at: string | null; competent_name: string | null }; sources: SourceNote[]; anchor: { label: string; href: string } | null; documents: InstanceRow[]; machines: Named[]; people: Named[]; content?: DocContent };
export type InstanceView = {
  instance: InstanceRow & { row_version: number; token: string; period_from: string | null; period_to: string | null; shift: string | null; discrepancy_note: string | null; amend_reason: string | null; amends_id: string | null; superseded_by: string | null; paper_issued_to: string | null; paper_reason: string | null; paper_started_at: string | null; paper_completed_at: string | null;
    issued_at: string | null; submitted_at: string | null; verified_at: string | null; approved_at: string | null; submitted_by: string | null; verified_by: string | null; approved_by: string | null; is_submitter: boolean; is_verifier: boolean };
  type: TypeRow; spec: DocSpec; template: { revision: number; approved_at: string | null; competent_name: string | null }; content: DocContent; missing: Missing[]; entries: DocEntry[]; anchor: { label: string; href: string } | null;
  history: { from: string | null; to: string; by: string; reason: string | null; at: string }[]; changes: { label: string; row: string; old: string | null; new: string | null; by: string; reason: string | null; at: string }[];
  attachments: { id: string; path: string; name: string; mime: string; by: string; at: string }[]; prints: { id: string; state: string; copies: number; reprint: boolean; reason: string | null; by: string; at: string; destination: string }[];
  revisions: { id: string; revision: number; state: string }[]; printers: { id: string; name: string; paper: string }[]; people: Named[];
};
export type Destination = { id: string; name: string; department: string; kind: string; paper: string; location: string | null; active: boolean };
export type PrintRow = { id: string; instance_id: string; number: string; label: string | null; code: string; title: string; destination: string; paper: string; copies: number; labels: string[]; state: string; reprint: boolean; reason: string | null; by: string; at: string; confirmed_by: string | null; confirmed_at: string | null; error: string | null; attempts: number };
export type TemplateRow = { id: string; code: string; title: string; department: string; safety: boolean; revision: number; state: string; note: string | null; approved_at: string | null; active: boolean };
export type TemplateVersion = { id: string; revision: number; state: string; spec: DocSpec; note: string | null; created_by: string | null; created_at: string; submitted_at: string | null; approved_by: string | null; approved_at: string | null; approval_note: string | null; competent_name: string | null; competent_qualification: string | null; competent_on: string | null; documents: number };
export type TemplateView = { type: TypeRow; versions: TemplateVersion[]; lists: { key: string; cols: Record<string, string> }[]; datasets: { key: string; title: string; dims: string[]; cols: Record<string, string> }[]; calcs: Record<string, string> | null };
export type ConfigView = {
  triggers: { id: string; event: string; code: string; title: string; enabled: boolean; ready: boolean; notify_roles: string[]; due_minutes: number | null }[];
  gates: { key: string; label: string; anchor: string; requirements: { code: string; title: string; enabled: boolean; ready: boolean }[]; choices: { code: string; title: string }[] }[];
  failures: { id: string; event: string; code: string; title: string; error: string | null; attempts: number; at: string }[]; destinations: Destination[];
  tolerances: { id: string; stage: string; percent: number; effective_from: string; basis: string; proposed_by_name: string; technical_by_name: string | null; management_by_name: string | null; mine: boolean }[];
  standards: { id: string; metric: string; applies_to: string; standing: string; value: number; unit: string; effective_from: string; revision: number; evidence: string; set_by_name: string; approved_by_name: string | null; mine: boolean }[];
};
export type ScheduleView = { items: { id: string; code: string; title: string; cadence: string; every_days: number | null; roles: string[]; active: boolean; next_run_on: string; last_run_at: string | null; error: string | null; ready: boolean }[]; reports: { code: string; title: string; department: string }[]; can_edit: boolean };
export type OverrideView = { can_decide: boolean; items: { id: string; gate: string; label: string; reason: string; state: string; by: string; at: string; decided_by: string | null; note: string | null; mine: boolean; open: { code: string; title: string; state: string | null }[] }[] };
export type AuditRow = { at: string; who: string; what: string; detail: string | null; instance_id: string | null; number: string | null; code: string | null };
export type PackageView = { label: string; items: InstanceRow[]; withheld: number };
export type GenealogyView = { label: string; graph: { nodes: { key: string; type: string; id: string; label: string; depth: number; direction: "start" | "backward" | "forward" }[]; edges: { from: string; to: string; relation: string; kg: number | null }[]; unknown: { key: string; label: string; note: string }[]; truncated: boolean }; documents: InstanceRow[] };

/** Documents that travel together (§29), by the record a package is built for. */
export const PACKAGES: { key: string; label: string; anchor: "job" | "heat" | "inspection" | "dispatch"; codes: string[] }[] = [
  { key: "production", label: "Production order", anchor: "job", codes: ["SAL-14", "PPC-11", "PPC-12", "EXT-04", "EXT-06", "EXT-02", "EXT-10", "EXT-13", "EXT-26", "EXT-24", "QLT-24", "PKG-01", "PKG-09", "PPC-16"] },
  { key: "foundry", label: "Foundry batch", anchor: "heat", codes: ["FND-07", "FND-08", "FND-09", "FND-10", "FND-11", "FND-12", "FND-13", "FND-14", "FND-15", "FND-16", "FND-17", "FND-19"] },
  { key: "quality", label: "Quality", anchor: "inspection", codes: ["QLT-04", "QLT-02", "EXT-10", "EXT-13", "QLT-03", "QLT-05", "QLT-06", "QLT-07", "QLT-10", "QLT-11", "QLT-12", "QLT-13", "QLT-14", "QLT-15", "QLT-16", "QLT-17", "QLT-24", "QLT-23"] },
  { key: "dispatch", label: "Dispatch", anchor: "dispatch", codes: ["PKG-09", "PKG-04", "PKG-05", "PKG-10", "PKG-11", "PKG-12", "PKG-13", "PKG-14", "PKG-15", "PKG-17", "QLT-23", "QLT-24"] }
];
