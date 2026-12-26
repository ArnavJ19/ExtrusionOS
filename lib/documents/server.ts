// Server only: reads the signed-in session. Never import this from a client component.
import { createClient } from "@/lib/supabase/server";
import { companyLogo } from "@/lib/pdf/logo-loader-node";
import { customerDocumentOrigin } from "@/lib/communications/customer-confirmation";
import { pdfDate } from "@/lib/pdf/format";
import type { SessionContext } from "@/types/app";
import { DEPARTMENT_BY_CODE } from "./departments";
import type { DocumentPrint, PrintLanguage } from "./pdf";
import type { InstanceView, TypeView } from "./views";
import { EMPTY_CONTENT } from "./values";

export type ReadResult<T> = { ok: true; data: T } | { ok: false; error: string; code: string };
export const NEEDS_UPGRADE = "The Reports & Documents Centre needs the database upgrade 20261222120000 to be applied first.";

/** One view of the document gateway. The database checks the person, the company and each document type. */
export async function readDocuments<T>(view: string, payload: Record<string, unknown> = {}): Promise<ReadResult<T>> {
  const { data, error } = await (await createClient()).rpc("document_read" as never, { p_view: view, p_payload: payload } as never);
  if (!error) return { ok: true, data: data as T };
  const code = error.code ?? "";
  if (["PGRST202", "42883", "42P01"].includes(code)) return { ok: false, code: "missing", error: NEEDS_UPGRADE };
  if (["22023", "42501"].includes(code)) return { ok: false, code, error: error.message };
  return { ok: false, code, error: "The documents could not be read. Refresh and try again." };
}

export type PrintContext = { company: DocumentPrint["company"]; origin: string };
export async function printContext(context: SessionContext, requestUrl: string): Promise<PrintContext> {
  const supabase = await createClient();
  const [{ data: c }, logo] = await Promise.all([supabase.from("companies").select("name, legal_name, gst_number, billing_address, city, state, pincode").eq("id", context.companyId).maybeSingle(), companyLogo(supabase, context.companyId)]);
  const place = [c?.billing_address, c?.city, c?.state, c?.pincode].filter(Boolean).join(", ");
  return { company: { name: c?.legal_name || c?.name || context.companyName, lines: [place, c?.gst_number ? `GSTIN ${c.gst_number}` : ""].filter(Boolean), logo }, origin: customerDocumentOrigin() ?? new URL(requestUrl).origin };
}

const typeOf = (t: { code: string; title: string; title_hi: string; department: string; route: DocumentPrint["type"]["route"]; safety: boolean }) => ({ code: t.code, title: t.title, titleHi: t.title_hi, department: DEPARTMENT_BY_CODE.get(t.department)?.label ?? t.department, route: t.route, safety: t.safety });

export function instancePrint(view: InstanceView, context: PrintContext, language: PrintLanguage, copies: string[]): DocumentPrint {
  const i = view.instance;
  const signed = ([["Submitted by", i.submitted_by, i.submitted_at], ["Verified by", i.verified_by, i.verified_at], ["Approved by", i.approved_by, i.approved_at]] as const).flatMap(([role, name, at]) => name && at ? [{ role, name, at }] : []);
  return {
    company: context.company, type: typeOf(view.type), template: { revision: view.template.revision, approvedAt: view.template.approved_at, competentName: view.template.competent_name }, spec: view.spec, content: view.content, entries: view.entries,
    // A QR code carries only a random token. Opening it needs a sign-in and the right to view the document.
    instance: { number: i.number, revision: i.revision, state: i.state, mode: i.mode, label: i.label, period: i.period_from ? [pdfDate(i.period_from), i.period_to && i.period_to !== i.period_from ? `to ${pdfDate(i.period_to)}` : "", i.shift ?? ""].filter(Boolean).join(" ") : null, missing: view.missing.length, failed: i.failed.length, createdAt: i.created_at, discrepancy: i.discrepancy, amendReason: i.amend_reason, paperIssuedTo: i.paper_issued_to },
    signed, scanUrl: new URL(`/documents/scan/${i.token}`, context.origin).href, language, copies, generatedAt: new Date()
  };
}

export function blankPrint(view: TypeView, context: PrintContext, language: PrintLanguage): DocumentPrint {
  return { company: context.company, type: typeOf(view.type), template: { revision: view.template.revision, approvedAt: view.template.approved_at, competentName: view.template.competent_name }, spec: view.spec, content: { ...(view.content ?? EMPTY_CONTENT), sop: view.type.sops }, entries: [], instance: null, signed: [], scanUrl: null, language, copies: [], generatedAt: new Date() };
}
