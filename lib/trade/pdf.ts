// Printed dealer documents, reports and labels on the shared ExtrusionOS document engine.
import { PDFDocument, rgb } from "pdf-lib";
import { PdfDocumentWriter, collectStrings, type DocumentIdentity, type PdfTableColumn, type PdfTableRow } from "../pdf/document-kit.ts";
import { PdfTextKit, type PdfFontLoader } from "../pdf/unicode-text.ts";
import { qrRuns } from "../pdf/qr-modules.ts";
import { numberToWordsINR } from "../utils/number-to-words.ts";
import { DOC_TYPES, day, feet, money, qty, stateName, when, words } from "./model.ts";
import { reportTotals, type ReportColumn, type TradeReport } from "./reports.ts";
import { numberToHindiWordsINR } from "../utils/number-to-hindi-words.ts";
import { dbText } from "./db-text.ts";
import { tr, type TradeLang } from "./text.ts";

type Doc = Record<string, any>;
/** The words of a printed page in one language. Names, numbers and typed text never pass through it. */
export const speak = (lang: TradeLang) => ({ lang, t: (text: string, vars?: Record<string, unknown>) => tr(lang, text, vars), w: (v: string | null | undefined) => tr(lang, words(v)) });
export type Say = ReturnType<typeof speak>;
export const engineWords = ({ lang, t }: Say): Partial<DocumentIdentity> => lang === "en" ? {} : { footerNote: t("This is a computer-generated document."), labels: { generated: at => t("Generated {at}", { at }), page: (n, of) => t("Page {n} of {of}", { n, of }), forName: name => t("For {a}", { a: name }), continued: a => t("{a} (continued)", { a }) } };
/** A tax document keeps its legal title in English beside the Hindi one. */
const heading = ({ lang, t }: Say, english: string, legal: boolean) => { const own = t(english); return lang === "en" || own === english ? english : legal ? `${own} / ${english}` : own; };
const plain = (v: unknown) => money(v as number).replace("₹", "").trim();
const lines = (...v: (string | null | undefined | false)[]) => v.filter((x): x is string => Boolean(x && x.trim()));
const PRICED = ["quotation", "proforma", "order", "invoice", "credit_note", "purchase_order"];
const CUSTOMER_FACING = ["quotation", "proforma", "order", "invoice", "credit_note", "challan"];
const SIGNERS: Record<string, string[]> = {
  receipt: ["Verified by", "Store supervisor", "Approved by"], transfer: ["Dispatched by", "Driver", "Received by"], count: ["Counted by", "Recounted by", "Approved by"], adjustment: ["Requested by", "Approved by"], cut: ["Cut by", "Checked by"], issue: ["Issued by", "Received by"],
  customer_return: ["Received by", "Inspected by"], supplier_return: ["Prepared by", "Approved by", "Received by supplier"], challan: ["Handed over by", "Received by"], dispute: ["Store", "Supplying side"], replenishment: ["Requested by", "Approved by"], requisition: ["Requested by", "Approved by"], purchase_order: ["Prepared by", "Authorised signatory"],
  quotation: ["Authorised signatory"], proforma: ["Authorised signatory"], order: ["Customer", "Authorised signatory"], invoice: ["Receiver", "Authorised signatory"], credit_note: ["Authorised signatory"], enquiry: ["Recorded by"],
};
/** What the number at the head of the page is called; a tax document must show it plainly. */
const NUMBERS: Record<string, string> = { invoice: "Invoice number", credit_note: "Credit note number", challan: "Challan number", order: "Order number", purchase_order: "Order number" };
const item = (l: Doc) => lines([l.sku, l.name].filter(Boolean).join(" · ") || l.description, [l.finish, l.colour].filter(Boolean).join(", ")).join("\n");
const len = (l: Doc) => l.length_mm ? `${qty(l.length_mm, "", 1)} mm\n${feet(l.length_mm)}` : "—";

function table(d: Doc, picking: boolean, { t, w }: Say): { columns: PdfTableColumn[]; rows: PdfTableRow[] } {
  const L: Doc[] = d.lines, col = (header: string, width: number, right = false): PdfTableColumn => ({ header: t(header), width, align: right ? "right" : "left" });
  if (picking) return { columns: [col("#", 5), col("Rack", 18), col("Bundle", 24), col("Product", 26), col("Length", 14), col("Take", 10, true), col("Picked", 10)], rows: (d.reservations as Doc[]).map((r, i) => [i + 1, r.location ?? t("No rack"), r.lot_code, r.sku, len(r), qty(r.qty), r.status === "active" ? "" : w(r.status)]) };
  if (d.doc_type === "receipt") return { columns: [col("#", 5), col("Product", 32), col("Length", 13), col("Expected", 11, true), col("Received", 11, true), col("kg", 11, true), col("Condition", 13), col("Decision and difference", 26)],
    rows: L.map(l => [l.line_no, item(l), len(l), qty(l.data?.expected?.qty), qty(l.qty), qty(l.kg), w(l.condition), lines(w(l.disposition), (l.data?.discrepancies ?? []).map(w).join(", "), l.description).join("\n")]) };
  if (d.doc_type === "count") return { columns: [col("#", 5), col("Location", 16), col("Bundle", 22), col("Product", 22), col("Length", 13), col("System", 10, true), col("Counted", 10, true), col("Recount", 10, true), col("Finding", 22)],
    rows: L.map(l => [l.line_no, l.location ?? "—", l.lot_code ?? t("Unidentified"), item(l), len(l), d.blind ? "" : qty(l.qty), qty(l.data?.counted_qty).replace("—", ""), qty(l.data?.recount_qty).replace("—", ""), lines(l.status === "variance" && t("Differs"), l.data?.investigation, l.description).join("\n")]) };
  if (d.doc_type === "transfer") return { columns: [col("#", 5), col("Bundle", 24), col("Product", 26), col("HSN", 9), col("Length", 14), col("Sent", 10, true), col("kg", 12, true), col("Received", 11, true), col("Note", 20)], rows: L.map(l => [l.line_no, l.lot_code, item(l), l.hsn_code, len(l), qty(l.qty), qty(l.kg), d.posted_at ? qty(l.qty_received) : "", lines(l.condition === "damaged" && t("Damaged"), l.description).join("\n")]) };
  if (PRICED.includes(d.doc_type) && d.show_money) return { columns: [col("#", 4), col("Description", 34), col("HSN", 9), col("Length", 13), col("Qty", 9, true), col("kg", 10, true), { ...col("Rate", 13, true), wrap: true }, col("Disc %", 8, true), col("GST %", 8, true), col("Taxable", 14, true)],
    rows: L.map(l => [l.line_no, lines(item(l), l.sku ? l.description : null).join("\n"), l.hsn_code, len(l), l.status === "charge" ? "" : qty(l.qty), qty(l.billed_kg ?? l.kg), l.rate === null ? "—" : `${plain(l.rate)}\n${t("per {a}", { a: w(l.rate_basis).toLowerCase() })}`, Number(l.discount_pct) ? qty(l.discount_pct) : "", qty(l.gst_percent), plain(l.taxable)]) };
  const code = ["challan", "supplier_return"].includes(d.doc_type);
  return { columns: [col("#", 5), col("Product", code ? 30 : 38), ...(code ? [col("HSN", 9)] : []), col("Bundle", 24), col("Length", 14), col("Quantity", 12, true), col("kg", 12, true), col("Status", 18)], rows: L.map(l => [l.line_no, item(l), ...(code ? [l.hsn_code ?? "—"] : []), l.lot_code ?? "—", len(l), qty(l.qty), qty(l.billed_kg ?? l.kg), w(l.disposition ?? l.status)]) };
}

export async function tradeDocumentPdf(d: Doc, loadFont: PdfFontLoader, options: { picking?: boolean; generatedAt?: Date; lang?: TradeLang } = {}): Promise<Uint8Array> {
  const say = speak(options.lang ?? "en"), { t, w } = say, info = DOC_TYPES[d.doc_type], e: Doc = d.entity ?? {}, facing = CUSTOMER_FACING.includes(d.doc_type), debit = d.doc_type === "invoice" && d.source_kind === "debit_note", party: Doc = d.data?.party ?? {}, picking = Boolean(options.picking);
  const title = heading(say, picking ? "MATERIAL PICKING LIST" : debit ? "DEBIT NOTE" : d.doc_type === "invoice" && e.gst_registered === false ? "BILL OF SUPPLY" : info?.print ?? "DOCUMENT", ["invoice", "credit_note", "challan"].includes(d.doc_type));
  const identity: DocumentIdentity = { title, number: d.doc_no, issuer: { name: e.legal_name ?? d.unit?.name ?? "Dealer", lines: lines(e.address, e.gstin && `GSTIN ${e.gstin}`, [e.phone, e.email].filter(Boolean).join(" · ")) },
    meta: [[t(debit ? "Debit note number" : NUMBERS[d.doc_type] ?? "Number"), d.doc_no], [t("Date"), day(d.doc_date)], [t("Site"), d.site], [t("Valid until"), d.valid_until ? day(d.valid_until) : null], [t("Due"), d.due_at ? day(d.due_at) : null], [t(debit ? "Original invoice" : "Reference"), d.source_ref], [t("Invoice date"), (debit || d.doc_type === "credit_note") && d.parent_date ? day(d.parent_date) : null], [facing ? "" : t("Status"), facing ? null : w(d.status)]], generatedAt: options.generatedAt, subject: title, ...engineWords(say),
    stamp: d.status === "cancelled" || d.status === "reversed" ? { text: w(d.status).toUpperCase(), tone: "void" } : ["draft", "approval"].includes(d.status) ? { text: t("Not approved").toUpperCase(), tone: "warning" } : null };
  const pdf = await PdfDocumentWriter.create(identity, loadFont, [d, w(d.status), title]);
  const place = d.place_of_supply ?? party.state;
  const to = lines(party.address, d.party_phone, party.gstin ? `GSTIN ${party.gstin}` : facing && d.doc_type !== "challan" && t("Unregistered / retail"), facing && place && t("Place of supply {a}", { a: `${place} ${stateName(place)}` }));
  if (d.doc_type === "transfer") pdf.panels([{ label: t("From"), title: d.site }, { label: t("To"), title: d.to_site, lines: lines(d.data?.vehicle && t("Vehicle {a}", { a: d.data.vehicle }), d.data?.driver) }]);
  else if (d.party_name || facing) pdf.panels([{ label: ["purchase_order", "supplier_return", "dispute", "receipt"].includes(d.doc_type) ? t("Supplier") : t("Customer"), title: d.party_name, lines: to }, ...(party.delivery || d.data?.vehicle || d.data?.collected_by ? [{ label: t("Delivery"), lines: lines(party.delivery, d.data?.vehicle && t("Vehicle {a}", { a: d.data.vehicle }), d.data?.transporter, d.data?.lr_number && t("LR {a}", { a: d.data.lr_number }), d.data?.eway_bill && t("E-way bill {a}", { a: d.data.eway_bill }), d.data?.collected_by && t("Collected by {a}", { a: d.data.collected_by })) }] : [])]);
  const fields = (list: [string, any][], columns: 1 | 2) => pdf.fields(list.map(([k, v]) => [t(k), v]), { columns });
  if (d.doc_type === "cut") fields([["Source bundle", d.data.lot_code], ["Stock length", `${qty(d.data.stock_length_mm)} mm`], ["Stock pieces", d.data.stock_pieces], ["Saw kerf", `${qty(d.data.kerf_mm)} mm`], ["Remainder per piece", `${qty(d.data.remainder_mm)} mm`], ["Smallest usable remnant", `${qty(d.data.min_remnant_mm)} mm`], ["Saw loss", `${qty(d.data.saw_loss_kg)} kg`], ["Cut list", (d.data.cuts ?? []).map((x: Doc) => `${x.length_mm} mm x ${x.qty}`).join(", ")]], 2);
  if (d.doc_type === "adjustment") fields([["Bundle", d.data.lot_code], ["Recorded", `${qty(d.data.old_qty)} · ${qty(d.data.old_kg)} kg`], ["Correct", `${qty(d.data.new_qty)} · ${qty(d.data.new_kg)} kg`], ["Requested by", d.created_by_name], ["Approved by", d.approved_by_name], ["Approved", when(d.approved_at)]], 2);
  if (d.doc_type === "count") fields([["Scope", w(d.data.scope)], ["Method", d.data.blind ? t("Blind count") : t("Open count")], ["Opened by", d.created_by_name], ["Approved by", d.approved_by_name]], 2);
  if (d.doc_type === "dispute") { const r = d.data?.response; fields([["Severity", w(d.data?.severity)], ["Root cause", r?.root_cause], ["Corrective action", r?.corrective_action], ["Resolution", w(r?.resolution)]], 1); }
  if (d.doc_type === "enquiry") { const asked = (d.messages ?? []).filter((m: Doc) => m.direction === "in" && m.body); if (asked.length) { pdf.sectionTitle(t("What the customer asked for")); for (const m of asked) pdf.paragraph(String(m.body)); pdf.space(6); } }
  const grid = table(d, picking, say);
  pdf.table(grid.columns, grid.rows, { emptyText: picking ? t("Nothing is reserved for this order yet.") : t("No lines."), blank: picking || d.doc_type === "count" ? "" : undefined });
  const pieces = d.lines.filter((l: Doc) => l.kind === "profile").reduce((n: number, l: Doc) => n + Number(l.qty ?? 0), 0), weight = d.lines.reduce((n: number, l: Doc) => n + Number(l.billed_kg ?? l.kg ?? 0), 0);
  if (PRICED.includes(d.doc_type) && d.show_money && !picking) {
    const ut = d.tax_treatment === "cgst_utgst";
    pdf.totals([{ label: weight > 0 ? t("Goods ({a} pieces, {b} kg)", { a: qty(pieces), b: qty(weight) }) : t("Goods"), value: plain(d.subtotal) }, ...(Number(d.charges_total) ? [{ label: t("Charges"), value: plain(d.charges_total) }] : []), ...(Number(d.discount_total) ? [{ label: t("Discount"), value: `- ${plain(d.discount_total)}` }] : []), { label: t("Taxable value"), value: plain(d.taxable) },
      ...(Number(d.igst) ? [{ label: d.doc_type === "purchase_order" ? "GST" : "IGST", value: plain(d.igst) }] : []), ...(Number(d.cgst) ? [{ label: "CGST", value: plain(d.cgst) }, { label: ut ? "UTGST" : "SGST", value: plain(d.sgst) }] : []), { label: t("Total (INR)"), value: plain(d.grand_total), emphasis: true },
      ...(d.doc_type === "invoice" ? [{ label: t("Received"), value: plain(d.paid_total), muted: true }, ...(Number(d.credited_total) ? [{ label: t("Credited"), value: plain(d.credited_total), muted: true }] : []), { label: t("Balance"), value: plain(d.due_amount), muted: true }] : [])]);
    pdf.amountInWords((say.lang === "hi" ? numberToHindiWordsINR : numberToWordsINR)(Number(d.grand_total ?? 0)), t("Amount in words"));
    if (d.doc_type === "invoice" && e.gst_registered !== false) { pdf.paragraph(t("Tax payable on reverse charge: No")); pdf.space(6); }
    if (["quotation", "proforma"].includes(d.doc_type)) pdf.notice(d.doc_type === "proforma" ? t("This proforma is not a tax invoice and does not hold stock.") : t("Prices hold until the validity date, subject to stock at the time of order."));
    if (e.bank_details && ["quotation", "proforma", "invoice", "order"].includes(d.doc_type)) { pdf.sectionTitle(t("Bank details")); for (const line of String(e.bank_details).split("\n")) pdf.paragraph(line); pdf.space(6); }
    if (e.terms && facing) { pdf.sectionTitle(t("Terms")); pdf.list(String(e.terms).split("\n").filter(Boolean)); pdf.space(6); }
  } else if (weight > 0 && !d.blind && d.doc_type !== "cut") pdf.paragraph(t("Total {a} pieces, {b} kg", { a: qty(pieces), b: qty(weight) }), { bold: true });
  if (weight > 0 && !(PRICED.includes(d.doc_type) && d.show_money && !picking)) pdf.space(6);
  if (d.note) { pdf.sectionTitle(facing ? t("Note") : t("Reason or note")); pdf.paragraph(d.note); pdf.space(6); }
  if (!facing && d.approvals?.some((a: Doc) => a.decided_at)) { pdf.sectionTitle(t("Approvals")); for (const a of d.approvals.filter((x: Doc) => x.decided_at)) pdf.paragraph(t(a.status === "rejected" ? "{a}: rejected by {b} on {c}{d}" : "{a}: approved by {b} on {c}{d}", { a: w(a.kind), b: a.decided_by, c: when(a.decided_at), d: a.note ? `. ${a.note}` : "" })); pdf.space(6); }
  pdf.signatures((picking ? ["Picked by", "Checked by"] : SIGNERS[d.doc_type] ?? ["Prepared by", "Checked by"]).map(x => t(x)), facing ? { forName: e.legal_name ?? d.unit?.name } : {});
  return pdf.finish();
}

export function reportCell(kind: ReportColumn["kind"], v: unknown, lang: TradeLang = "en"): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (kind) {
    case "money": return plain(v); case "kg": case "qty": case "int": return qty(v as number); case "length": return qty(v as number, "", 1); case "percent": return `${qty(v as number, "", 1)} %`;
    case "date": return day(String(v)); case "datetime": return when(String(v)); case "yesno": return tr(lang, v ? "Yes" : "No"); case "words": return tr(lang, words(String(v))); default: return lang === "en" ? String(v) : dbText(lang, String(v), true);
  }
}
const WIDE: Partial<Record<ReportColumn["kind"], number>> = { text: 16, words: 11, datetime: 16, date: 11, money: 13, kg: 11, qty: 9, int: 8, percent: 9, length: 10, yesno: 8 };
export async function tradeReportPdf(report: Extract<TradeReport, { mode: "data" }>, result: { rows: Doc[]; as_of: string; from: string; to: string; site: string | null }, issuer: { name: string; lines?: string[] }, filters: [string, string][], loadFont: PdfFontLoader, lang: TradeLang = "en"): Promise<Uint8Array> {
  const say = speak(lang), { t } = say;
  const numeric = (c: ReportColumn) => ["money", "kg", "qty", "int", "percent", "length"].includes(c.kind);
  const cells = result.rows.map(r => report.columns.map(c => reportCell(c.kind, r[c.k], lang))), totals = reportTotals(report.columns, result.rows);
  const pdf = await PdfDocumentWriter.create({ title: t(report.title).toUpperCase(), ...engineWords(say), issuer, orientation: report.landscape ? "landscape" : "portrait", meta: [[t("Period"), report.filters.includes("period") ? t("{a} to {b}", { a: day(result.from), b: day(result.to) }) : null], [t("Live records at"), when(result.as_of)], [t("Site"), result.site ?? t("All permitted sites")], ...filters], subject: t(report.title) }, loadFont, [cells, filters, t(report.title)]);
  const rows: PdfTableRow[] = cells;
  if (Object.keys(totals).length && rows.length) rows.push({ kind: "total", cells: report.columns.map((c, i) => c.k in totals ? reportCell(c.kind, totals[c.k]) : i === 0 ? t("Total") : "") });
  pdf.table(report.columns.map(c => ({ header: t(c.label), width: WIDE[c.kind] ?? 12, align: numeric(c) ? "right" : "left" })), rows, { size: 7, emptyText: t("No records match these choices.") });
  if (result.rows.length >= 5000) pdf.notice(t("The report stops at 5,000 rows. Narrow the dates or filters for the rest."), "warning");
  pdf.signatures([t("Prepared by"), t("Checked by")]);
  return pdf.finish();
}

export const LABEL_SIZES = { "100x50": [100, 50], "75x50": [75, 50], "50x25": [50, 25], a4: [99, 57] } as const;
export type LabelSize = keyof typeof LABEL_SIZES;
export type TradeLabel = { code: string; sku: string; name: string; finish: string | null; length_mm: number | null; qty: number; uom: string; kg: number; weight_basis: string; batch: string | null; site: string; token: string };
/** One label a page for thermal printers, or ten to an A4 sheet. The QR holds only the link to the record, never a quantity. */
export async function tradeLabelsPdf(labels: TradeLabel[], size: LabelSize, base: string, loadFont: PdfFontLoader): Promise<Uint8Array> {
  const mm = 72 / 25.4, [w, h] = LABEL_SIZES[size].map(v => v * mm), pdf = await PDFDocument.create(), kit = await PdfTextKit.create(pdf, loadFont, collectStrings(labels)), ink = rgb(0.05, 0.05, 0.07);
  const sheet = size === "a4", perPage = sheet ? 10 : 1; let page = pdf.addPage(sheet ? [595.28, 841.89] : [w, h]);
  labels.forEach((l, i) => {
    if (i && i % perPage === 0) page = pdf.addPage(sheet ? [595.28, 841.89] : [w, h]);
    const slot = i % perPage, x = sheet ? 17 + (slot % 2) * w : 0, y = sheet ? 841.89 - 17 - (Math.floor(slot / 2) + 1) * h : 0, pad = 2.5 * mm, q = Math.min(h - pad * 2, w * 0.4);
    if (sheet) page.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(0.8, 0.8, 0.8), borderWidth: 0.4 });
    const qr = qrRuns(`${base}/ims/scan/${l.token}`, "M");
    if (qr) { const m = q / qr.size; for (const r of qr.runs) page.drawRectangle({ x: x + pad + r.x * m, y: y + h - pad - (r.y + 1) * m, width: r.w * m, height: m, color: ink }); }
    const tx = x + pad * 2 + q, tw = w - q - pad * 3, small = h < 30 * mm; let ty = y + h - pad;
    const put = (t: string, s: number, bold = false) => { let v = t, sz = s; while (sz > 4.5 && kit.measure(v, sz, bold) > tw) sz -= 0.5; while (v.length > 3 && kit.measure(v, sz, bold) > tw) v = v.slice(0, -1); ty -= s * 1.05; if (ty > y + 1) kit.draw(page, v, { x: tx, y: ty, size: sz, bold, color: ink }); ty -= s * 0.22; };
    put(l.sku, small ? 10 : 17, true); if (!small) put([l.name, l.finish].filter(Boolean).join(" · "), 8);
    if (l.length_mm) put(`${qty(l.length_mm, "mm", 1)} / ${feet(l.length_mm)}`, small ? 6.5 : 11, true);
    put(`${qty(l.qty, l.uom)}${l.kg > 0 ? ` · ${qty(l.kg, "kg")}${l.weight_basis === "theoretical" ? " (theoretical)" : ""}` : ""}`, small ? 6 : 10);
    put(l.code, small ? 6 : 9, true); if (!small) put([l.batch && `Batch ${l.batch}`, l.site].filter(Boolean).join(" · "), 7);
  });
  pdf.setTitle("Bundle labels"); pdf.setCreator("ExtrusionOS");
  return pdf.save();
}
