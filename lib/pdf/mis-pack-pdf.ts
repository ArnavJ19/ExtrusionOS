// FS-74: the monthly MIS pack as a PDF on the shared document engine. It prints the stored pack only (public.mis_packs),
// section by section from lib/reports/mis-pack, so the PDF, the screen and the dictionary agree. Internal document.
import { type PdfFontLoader } from "./unicode-text.ts";
import { nodeFontLoader } from "./font-loader-node.ts";
import { PdfDocumentWriter, type PdfTableRow } from "./document-kit.ts";
import { pdfDateTime } from "./format.ts";
import { misChange, misSections, misValue, monthLabel, type MisPackData, type MisRow } from "../reports/mis-pack.ts";

export type MisPackDocument = { pack: MisPackData; version: number; generatedAt: string; generatedBy: string | null; source: string; logo?: Uint8Array | null };

/** One table row per measure: actual, budget, against budget, last year, against last year. */
export function misPdfRows(rows: MisRow[]): PdfTableRow[] {
  return rows.map(r => [
    r.label,
    r.actual === null ? r.actualText ?? "Not captured" : misValue(r.actual, r.unit),
    r.budget === undefined ? "" : misValue(r.budget, r.unit),
    r.vsBudget === undefined ? "" : misChange(r.vsBudget),
    r.lastYear === undefined ? "" : misValue(r.lastYear, r.unit),
    r.vsLastYear === undefined ? "" : misChange(r.vsLastYear)
  ]);
}

export async function buildMisPackPdf(doc: MisPackDocument, loadFont: PdfFontLoader = nodeFontLoader) {
  const pack = doc.pack;
  const writer = await PdfDocumentWriter.create({
    title: "MONTHLY MIS PACK",
    number: `${monthLabel(pack.month)}${doc.version > 1 ? ` · v${doc.version}` : ""}`,
    logo: doc.logo ?? null,
    issuer: { name: pack.company?.name || "Omalco Extrusion", lines: ["Internal management information. Not statutory accounts."] },
    meta: [["Month", `${pack.from} to ${pack.to}`], ["Last year", pack.last_year ? `${pack.last_year.from} to ${pack.last_year.to}` : null],
      ["Generated", pdfDateTime(new Date(doc.generatedAt))], ["By", doc.generatedBy ?? (doc.source === "scheduled" ? "Scheduled (first working day)" : null)]],
    subject: `MIS pack ${monthLabel(pack.month)}`
  }, loadFont, pack);
  for (const section of misSections(pack)) {
    writer.sectionTitle(section.title, 60);
    if (section.note) writer.paragraph(section.note, { size: 8 });
    writer.table([
      { header: "Measure", width: 34 }, { header: "Actual", width: 16, align: "right" }, { header: "Budget", width: 14, align: "right" },
      { header: "vs budget", width: 9, align: "right" }, { header: "Last year", width: 16, align: "right" }, { header: "vs LY", width: 11, align: "right" }
    ], misPdfRows(section.rows), { size: 8 });
  }
  if (pack.exceptions?.length) {
    writer.sectionTitle("Top exceptions at generation", 40);
    writer.table([{ header: "Exception", width: 70 }, { header: "Count", width: 30, align: "right" }],
      pack.exceptions.map(e => [e.label, `${e.count}${e.kg ? ` (${e.kg} kg)` : ""}`]), { size: 8 });
  }
  writer.space(6);
  writer.paragraph(pack.definitions ?? "Every figure from the KPI dictionary.", { size: 7 });
  return writer.finish();
}
