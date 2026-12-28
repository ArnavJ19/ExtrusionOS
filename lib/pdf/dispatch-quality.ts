import type { z } from "zod";
import type { createClient } from "@/lib/supabase/server";
import { certificateReady, dispatchReport } from "@/lib/quality/workstream";
import { PdfDocumentWriter, type DocumentIdentity } from "@/lib/pdf/document-kit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { formatDate, formatWeight } from "@/lib/utils/format";

export const dispatchCertificateReaders = ["owner", "admin", "quality", "factory_manager", "dispatch_manager", "accounts"];

type Client = Awaited<ReturnType<typeof createClient>>;
type Report = z.infer<typeof dispatchReport>;

export async function fetchDispatchQualityReport(db: Client, id: string) {
  const result = await db.rpc("get_quality_dispatch_report", { p_dispatch:id });
  return { report:dispatchReport.safeParse(result.data),error:result.error };
}

export async function buildDispatchQualityPdf(data: Report, issuer: DocumentIdentity["issuer"], certificate: boolean, verificationHref: string | null = null) {
  if (certificate && !certificateReady(data)) return null;
  const traced = data.bundles.filter(row => row.evidence.complete).length;
  const doc = await PdfDocumentWriter.create({
    title: certificate ? "MILL TEST CERTIFICATE" : "PRODUCT GENEALOGY REPORT", issuer, number: data.dispatch,
    meta: [["Customer", data.customer], ["Dispatch date", formatDate(data.date)]],
    stamp: data.bundles.some(row => row.held) ? { text: "RECALL HOLD", tone: "warning" }
      : traced < data.bundles.length || !traced ? { text: "TRACE INCOMPLETE", tone: "warning" } : undefined,
  }, nodeFontLoader, data);
  doc.paragraph(`${traced} of ${data.bundles.length} packed bundles have a keyed path to heat chemistry.`);
  const columns = [
    { header: "Observation", width: 162 }, { header: "Recorded value", width: 218 },
    { header: "Result", width: 135 },
  ];
  for (const bundle of data.bundles) {
    doc.paragraph(`${bundle.bundle}  |  ${bundle.profile || "Profile unavailable"}  |  ${formatWeight(bundle.weight_kg)}`, { bold: true });
    const readings: string[][] = [];
    for (const heat of bundle.evidence.heats) {
      readings.push([`Heat ${heat.heat_number}`, [heat.alloy, heat.temper, formatDate(heat.tested_at)].filter(Boolean).join(" / "), heat.result || "Chemistry pending"]);
      for (const [element, value] of Object.entries(heat.composition ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (value != null) readings.push([element, `${value}%`, "Composition"]);
      }
    }
    for (const qc of bundle.evidence.qc) {
      readings.push(["Approved inspection", [formatDate(qc.inspected_at), qc.standard_reference, qc.revision, qc.specification_temper, qc.surface_class].filter(Boolean).join(" / "), "Pass"]);
      if (typeof qc.readings.hardness_webster === "number") readings.push(["Webster hardness", String(qc.readings.hardness_webster), "HW"]);
      if (typeof qc.readings.weight_kg_per_m === "number") readings.push(["Weight per metre", String(qc.readings.weight_kg_per_m), "kg/m"]);
      for (const item of qc.characteristics) {
        const limits = [item.lower_limit, item.upper_limit].filter(value => value != null).join(" to ");
        const observed = item.observed == null ? item.visual_ok ? "Visual pass" : "Pending" : `${item.observed} ${item.unit ?? ""}`.trim();
        readings.push([item.characteristic, observed, [item.outcome, limits].filter(Boolean).join(" / ")]);
      }
    }
    doc.table(columns, readings, { emptyText: "No verified quality or heat readings are linked to this bundle." });
  }
  doc.verifyPrintedReference(verificationHref);
  return doc.finish();
}
