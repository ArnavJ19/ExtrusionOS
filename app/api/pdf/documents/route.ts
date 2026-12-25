import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { zipStored, XLSX_MIME } from "@/lib/exports/xlsx";
import { documentCsv, documentWorkbook, packageRegister, type ExportHead } from "@/lib/documents/export";
import { renderDocuments, standing, type DocumentPrint } from "@/lib/documents/pdf";
import { sampleContent } from "@/lib/documents/sample";
import { blankPrint, instancePrint, printContext, readDocuments } from "@/lib/documents/server";
import { PACKAGES, type InstanceView, type PackageView, type TemplateView, type TypeView } from "@/lib/documents/views";
import { logEvent } from "@/lib/observability/log";

// Reports & Documents Centre downloads. One document or several (id), a blank form (code), a live report (code, from, to)
// or a package (package, id). Every document is read through the gateway, so one a person may not open is never included.
const guid = z.string().guid(), code = z.string().regex(/^[A-Z]{2,3}-\d{2}$/), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({ id: z.string().max(1900).optional(), code: code.optional(), from: day.optional(), to: day.optional(), shift: z.string().max(40).optional(), machine: guid.optional(), version: guid.optional(), package: z.enum(PACKAGES.map(p => p.key) as [string, ...string[]]).optional(),
  format: z.enum(["pdf", "xlsx", "csv", "zip"]).default("pdf"), lang: z.enum(["en", "both"]).default("both"), copies: z.coerce.number().int().min(1).max(5).optional(), dl: z.literal("1").optional() });
const COPIES = ["Original", "Duplicate", "Triplicate", "Quadruplicate", "Extra copy"], MAX = 50;
const MIME = { pdf: "application/pdf", xlsx: XLSX_MIME, csv: "text/csv; charset=utf-8", zip: "application/zip" };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
const safeName = (value: string) => value.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100);

export async function GET(request: Request) {
  const context = await getSessionContext();
  if (context.dealerId) return fail(403, "Permission denied");
  const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return fail(400, "Check the link and try again.");
  const q = parsed.data;
  const send = (bytes: Uint8Array | string, name: string) => new NextResponse(typeof bytes === "string" ? bytes : Buffer.from(bytes), { headers: { "Content-Type": MIME[q.format], "Content-Disposition": `${q.format === "pdf" && !q.dl ? "inline" : "attachment"}; filename="${safeName(name)}.${q.format}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  const supabase = await createClient();
  const log = async (payload: Record<string, unknown>) => { const { error } = await supabase.rpc("document_command" as never, { p_command: "log", p_payload: payload } as never); if (error) throw new Error("audit"); };
  try {
    const print = await printContext(context, request.url), copies = q.copies ? COPIES.slice(0, q.copies) : [];

    // Preview of one template revision with synthetic test data. Only the owner and administrators can read it.
    if (q.code && q.version) {
      const read = await readDocuments<TemplateView>("template", { code: q.code }), version = read.ok ? read.data.versions.find(v => v.id === q.version) : null;
      if (!read.ok || !version) return fail(read.ok ? 404 : 403, read.ok ? "That revision was not found." : read.error);
      const doc = blankPrint({ type: read.data.type, spec: version.spec, template: { revision: version.revision, state: version.state, approved_at: null, competent_name: null }, sources: [], anchor: null, documents: [], machines: [], people: [] }, print, q.lang);
      return send(await renderDocuments([{ ...doc, ...sampleContent(version.spec), type: { ...doc.type, safety: true } }], nodeFontLoader), `${q.code}-rev-${version.revision}-specimen`);
    }

    if (q.code) {
      const live = Boolean(q.from && q.to), read = await readDocuments<TypeView>(live ? "report" : "type", { code: q.code, ...(live ? { from: q.from, to: q.to, shift: q.shift, machine_id: q.machine } : {}) });
      if (!read.ok) return fail(read.code === "42501" ? 403 : 404, read.error);
      const doc = blankPrint(read.data, print, q.lang), name = `${q.code}${live ? `-${q.from}-${q.to}` : "-blank"}`;
      if (live) doc.instance = null;
      await log({ code: q.code, action: live ? q.format === "zip" ? "package" : q.format : "blank", ...(live ? { detail: `${q.from} to ${q.to}` } : {}) });
      const head: ExportHead = [["Document", doc.type.title], ["Template", `OEX-${q.code} Rev ${doc.template.revision}`], ["Status", standing(doc).status], ...(live ? [["Period", `${q.from} to ${q.to}`] as [string, string]] : []), ...read.data.sources.flatMap((s): ExportHead => [[`${s.title}: source`, s.source], [`${s.title}: calculation`, s.calculation], [`${s.title}: missing data`, s.missing], [`${s.title}: left out`, s.excludes]])];
      if (q.format === "xlsx") return send(documentWorkbook(doc.type.title, head, doc.spec, doc.content, []), name);
      if (q.format === "csv") return send(documentCsv(head, doc.spec, doc.content, []), name);
      return send(await renderDocuments([doc], nodeFontLoader), name);
    }

    if (!q.id) return fail(400, "Choose a document.");
    let ids = [...new Set(q.id.split(","))], label = "documents", register: PackageView | null = null;
    if (ids.some(x => !guid.safeParse(x).success)) return fail(400, "Check the link and try again.");
    if (q.package) {
      const pack = PACKAGES.find(p => p.key === q.package)!, read = await readDocuments<PackageView>("package", { anchor: pack.anchor, id: ids[0], codes: pack.codes.join(",") });
      if (!read.ok) return fail(404, read.error);
      register = read.data; label = `${pack.key}-package-${read.data.label}`; ids = read.data.items.map(i => i.id);
      if (!ids.length) return fail(404, "No documents have been created for this record yet.");
      if (q.format === "xlsx") { await log({ action: "package", detail: label }); return send(packageRegister(read.data.label, read.data.items), label); }
    }
    if (ids.length > MAX) return fail(413, `Choose at most ${MAX} documents at a time.`);
    const views: InstanceView[] = [];
    for (let n = 0; n < ids.length; n += 8) for (const read of await Promise.all(ids.slice(n, n + 8).map(id => readDocuments<InstanceView>("instance", { id })))) { if (!read.ok) return fail(read.code === "42501" ? 403 : 404, read.error); views.push(read.data); }
    if (q.format === "xlsx" || q.format === "csv") {
      const v = views[0], doc = instancePrint(v, print, q.lang, []), head: ExportHead = [["Document", v.instance.title], ["Number", `${v.instance.number} Rev ${v.instance.revision}`], ["Template", `OEX-${v.instance.code} Rev ${v.template.revision}`], ["Status", standing(doc).status], ["Record", v.instance.label ?? ""], ["Items missing", String(v.missing.length)]];
      await log({ id: v.instance.id, action: q.format });
      return send(q.format === "xlsx" ? documentWorkbook(v.instance.title, head, v.spec, v.content, v.entries) : documentCsv(head, v.spec, v.content, v.entries), v.instance.number);
    }
    const docs: DocumentPrint[] = views.map(v => instancePrint(v, print, q.lang, copies));
    for (const v of views) await log({ id: v.instance.id, action: register ? "package" : "pdf", ...(register ? { detail: label } : {}) });
    if (q.format === "zip") {
      const files: [string, Uint8Array][] = [];
      for (const [n, doc] of docs.entries()) files.push([`${String(n + 1).padStart(2, "0")}-${safeName(`${views[n].instance.number}-${doc.type.title}`)}.pdf`, await renderDocuments([doc], nodeFontLoader)]);
      if (register) files.push(["00-register.xlsx", packageRegister(register.label, register.items)]);
      return send(zipStored(files), label);
    }
    return send(await renderDocuments(docs, nodeFontLoader), views.length === 1 ? views[0].instance.number : label);
  } catch (error) {
    logEvent("error", "documents.render_failed", { format: q.format, code: q.code, message: error instanceof Error ? error.message : "unknown" });
    return fail(500, "The file could not be made. Nothing was changed. Try again.");
  }
}
