// The printed movement ledger, as the earlier Om Udyog system made it: totals, movements by type beside movements per day, every movement, and the stock left of each product.
import { PDF_COLORS, PdfDocumentWriter, type PdfTableRow } from "../pdf/document-kit.ts";
import type { PdfFontLoader } from "../pdf/unicode-text.ts";
import { dbText } from "./db-text.ts";
import { day, when } from "./model.ts";
import { ledgerType, movementNo, shortReference } from "./movement-ledger.ts";
import { engineWords, speak } from "./pdf.ts";
import type { TradeLang } from "./text.ts";

type Row = Record<string, any>;
const num = (v: unknown, digits = 0) => Number(v ?? 0).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits }), pcs = (v: unknown) => Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const signed = (v: unknown, digits = 0) => { const n = Number(v ?? 0); return Math.abs(n) < 0.0005 ? num(0, digits) : `${n > 0 ? "+" : "-"}${digits ? num(Math.abs(n), digits) : pcs(Math.abs(n))}`; };
const tone = (v: unknown) => Number(v ?? 0) > 0 ? PDF_COLORS.positive : Number(v ?? 0) < 0 ? PDF_COLORS.void : undefined;
const niceMax = (v: number) => { if (v <= 5) return Math.max(1, Math.ceil(v)); const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= v) ?? v; };

export async function movementLedgerPdf(d: Row, loadFont: PdfFontLoader, options: { lang?: TradeLang; period?: string; by?: string; generatedAt?: Date } = {}): Promise<Uint8Array> {
  const say = speak(options.lang ?? "en"), { t } = say, m = d.totals, range = d.from === d.to ? day(d.from) : t("{a} to {b}", { a: day(d.from), b: day(d.to) }), kind = (k: string) => ledgerType(k, say.lang), title = t("Movement ledger").toUpperCase(), net = Number(m.kg_in) - Number(m.kg_out);
  const place = (r: Row) => r.from && r.to ? `${r.from} → ${r.to}` : r.to ? t("Into {a}", { a: r.to }) : r.from ? t("Out of {a}", { a: r.from }) : "", left = (r: Row) => r.left_kg !== null && r.left_kg !== undefined ? num(r.left_kg, 2) : r.left_qty !== null && r.left_qty !== undefined ? t("{a} units", { a: pcs(r.left_qty) }) : "—";
  const pdf = await PdfDocumentWriter.create({ title, orientation: "landscape", issuer: { name: d.entity?.legal_name ?? "Dealer", lines: [d.entity?.address, d.entity?.gstin && `GSTIN ${d.entity.gstin}`] }, meta: [[t("Period"), options.period ? `${t(options.period)} (${range})` : range], [t("Site"), d.site ?? t("All warehouses")], [t("Type"), d.type ? kind(d.type) : t("All movement types")], [t("Printed by"), options.by]], subject: title, generatedAt: options.generatedAt, ...engineWords(say) }, loadFont, [d, title, "→ − + ₹"]);

  // Four totals
  const cards: [string, string, string, ReturnType<typeof tone>][] = [[t("Movements"), num(m.count), t("{a} type(s)", { a: d.types.length }), undefined], [t("Pieces in"), `+${pcs(m.pieces_in)}`, t("{a} kg in", { a: num(m.kg_in, 2) }), PDF_COLORS.positive], [t("Pieces out"), `-${pcs(m.pieces_out)}`, t("{a} kg out", { a: num(m.kg_out, 2) }), Number(m.pieces_out) ? PDF_COLORS.void : undefined], [t("Net weight"), `${signed(net, 2)} kg`, "", undefined]], gap = 10, width = (pdf.contentWidth - gap * 3) / 4;
  pdf.ensure(54); cards.forEach(([label, value, sub, color], i) => { const x = pdf.left + i * (width + gap), top = pdf.y; pdf.rect(x, top - 46, width, 46, { border: PDF_COLORS.rule }); pdf.rect(x, top - 46, 3, 46, { fill: color ?? PDF_COLORS.ink }); pdf.text(label.toUpperCase(), x + 11, top - 12, { size: 6.8, bold: true, color: PDF_COLORS.muted }); pdf.text(value, x + 11, top - 27, { size: 13, bold: true, color: color ?? PDF_COLORS.ink }); if (sub) pdf.text(sub, x + 11, top - 39, { size: 7.5, color: PDF_COLORS.muted }); }); pdf.y -= 58;

  // Movements by type, with the days beside it when a chart reads well (two days to two months)
  const chart = d.days.length > 1 && d.days.length <= 62, chartWidth = 300, types: PdfTableRow[] = d.types.map((x: Row) => [kind(x.kind), num(x.count), Number(x.pieces_in) ? `+${pcs(x.pieces_in)}` : "0", Number(x.pieces_out) ? `-${pcs(x.pieces_out)}` : "0", Number(x.kg_in) ? `+${num(x.kg_in, 2)}` : "0.00", Number(x.kg_out) ? `-${num(x.kg_out, 2)}` : "0.00", `${signed(Number(x.kg_in) - Number(x.kg_out), 2)} kg`]);
  if (types.length) types.push({ kind: "total", cells: [t("Total"), num(m.count), `+${pcs(m.pieces_in)}`, `-${pcs(m.pieces_out)}`, `+${num(m.kg_in, 2)}`, `-${num(m.kg_out, 2)}`, `${signed(net, 2)} kg`] });
  pdf.sectionTitle(t("By movement type"), Math.min(30 + types.length * 18, 260)); pdf.ensure(Math.min(Math.max(chart ? 170 : 0, 30 + types.length * 18), 300)); const top = pdf.y, page = pdf.pageCount;
  pdf.table([{ header: t("Type"), width: 24 }, { header: t("Movements"), width: 13, align: "right" }, { header: t("Pieces in"), width: 13, align: "right" }, { header: t("Pieces out"), width: 13, align: "right" }, { header: t("KG in"), width: 15, align: "right" }, { header: t("KG out"), width: 15, align: "right" }, { header: t("Net weight"), width: 18, align: "right" }], types, { width: chart ? pdf.contentWidth - chartWidth - 24 : undefined, emptyText: t("No stock movements in this period."), mark: (r, c) => c === 6 && d.types[r] ? { color: tone(Number(d.types[r].kg_in) - Number(d.types[r].kg_out)) } : undefined });
  if (chart && pdf.pageCount === page) {
    const x0 = pdf.right - chartWidth, plotX = x0 + 26, plotW = chartWidth - 32, base = top - 146, plotH = 112, max = niceMax(Math.max(...d.days.map((x: Row) => Number(x.count)))), slot = plotW / d.days.length, bar = Math.min(28, slot * 0.6), every = Math.max(1, Math.ceil(30 / slot));
    pdf.text(t("Movements per day").toUpperCase(), x0, top + 6, { size: 8, bold: true, color: PDF_COLORS.ink });
    for (const f of [0, 0.5, 1]) { pdf.rule(base + f * plotH, { from: plotX, to: plotX + plotW, color: f ? PDF_COLORS.hairline : PDF_COLORS.rule }); pdf.text(num(max * f, max * f % 1 ? 1 : 0), plotX - 4, base + f * plotH - 2.5, { size: 6.5, color: PDF_COLORS.muted, align: "right" }); }
    d.days.forEach((x: Row, i: number) => { const cx = plotX + slot * i + slot / 2, h = Number(x.count) / max * plotH; pdf.rect(cx - bar / 2, base, bar, h, { fill: PDF_COLORS.muted }); if (slot >= 12) pdf.text(num(x.count), cx, base + h + 3, { size: 6, align: "center" }); if (i % every === 0) pdf.text(day(x.day).slice(0, 6), cx, base - 10, { size: 6.5, color: PDF_COLORS.muted, align: "center" }); });
    pdf.y = Math.min(pdf.y, base - 24);
  }

  // Every movement, oldest first
  pdf.sectionTitle(t("All movements"), 70); pdf.paragraph(t("Pieces: change, with the bundle count before → after. KG moved: weight in (+) or out (-). KG left: weight remaining in that bundle. Product stock: total weight of that product remaining at that site across all its bundles, right after the movement."), { size: 7.5, color: PDF_COLORS.muted }); pdf.space(4);
  pdf.table([{ header: t("When / movement"), width: 17 }, { header: t("Type / by"), width: 15 }, { header: t("Bundle / product · site"), width: 25 }, { header: t("Pieces"), width: 11, align: "right", wrap: true }, { header: t("KG moved"), width: 10, align: "right" }, { header: t("KG left"), width: 10, align: "right" }, { header: t("Product stock"), width: 12, align: "right" }, { header: t("Location / reference"), width: 28 }],
    d.rows.map((r: Row): PdfTableRow => [`${when(r.at)}\n${movementNo(r.no)}`, `${kind(r.kind)}\n${r.by ?? "—"}`, `${r.lot_code}\n${[r.sku, r.length_mm && `${num(Number(r.length_mm) / 1000, 3).replace(/\.?0+$/, "")} m`, r.site].filter(Boolean).join(" · ")}`, `${signed(r.qty_delta)}\n${pcs(r.qty_before)} → ${pcs(r.qty_after)}`, r.kg_delta === null ? "—" : signed(r.kg_delta, 2), r.kg_after === null ? "—" : num(r.kg_after, 2), left(r), [place(r), shortReference([r.reason?.includes(r.reference) ? null : r.reference, r.reason && dbText(say.lang, r.reason, true)].filter(Boolean).join(" · "))].filter(Boolean).join("\n") || "—"]),
    { size: 7.2, emptyText: t("No stock movements in this period."), mark: (r, c, line) => { const x = d.rows[r]; return c === 3 && line === 0 ? { color: tone(x.qty_delta), bold: true } : c === 4 ? { color: tone(x.kg_delta) } : c === 5 || c === 6 ? { bold: true } : line > 0 && c < 3 ? { color: PDF_COLORS.muted } : undefined; } });
  pdf.paragraph(Number(m.count) > d.rows.length ? t("This period has {a} movements; the first {b} are listed. The totals above include all of them. Choose a shorter period for the complete list.", { a: num(m.count), b: num(d.rows.length) }) : t("Every row is a permanent ledger entry: nothing is edited or deleted, and corrections appear as their own movements. Weights are in kg. Times are IST."), { size: 7.5, color: PDF_COLORS.muted }); pdf.space(10);

  if (d.closing.length) {
    pdf.sectionTitle(t("Stock left by product"), 70); pdf.paragraph(t("Each product moved in this period, per site: net weight moved and the stock of that product left there after its last movement in the period."), { size: 7.5, color: PDF_COLORS.muted }); pdf.space(4);
    pdf.table([{ header: t("Product"), width: 26 }, { header: t("Site"), width: 26 }, { header: t("Movements"), width: 14, align: "right" }, { header: t("Net KG moved"), width: 17, align: "right" }, { header: t("KG left in stock"), width: 17, align: "right" }], d.closing.map((x: Row) => [x.sku, x.site, num(x.count), x.net_kg === null ? "—" : signed(x.net_kg, 2), left(x)]), { mark: (r, c) => c === 3 ? { color: tone(d.closing[r].net_kg) } : c === 4 ? { bold: true } : undefined });
  }
  return pdf.finish();
}
