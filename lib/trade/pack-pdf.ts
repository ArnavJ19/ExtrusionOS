// Prints a combined report from the same blocks as the screen.
import { PDF_COLORS, PdfDocumentWriter, type PdfTableRow } from "../pdf/document-kit.ts";
import type { PdfFontLoader } from "../pdf/unicode-text.ts";
import { isNumber, label, short } from "./bi/format.ts";
import type { Kind } from "./bi/types.ts";
import { dbText } from "./db-text.ts";
import { qty, when } from "./model.ts";
import { cardValue, packCell, packPeriod, type T } from "./pack-words.ts";
import type { Block, Card, Pack, PackChart, PackChoices } from "./packs.ts";
import { engineWords, speak } from "./pdf.ts";
import type { TradeLang } from "./text.ts";
const TONE = { good: PDF_COLORS.positive, warn: PDF_COLORS.warning, bad: PDF_COLORS.void } as const, WIDE: Partial<Record<Kind, number>> = { text: 16, words: 11, datetime: 16.5, date: 11.5, money: 12, kg: 10, qty: 10, int: 8, percent: 9, length: 9 };
export async function packPdf(p: Pack, blocks: Block[], c: PackChoices, info: { issuer: { name: string; lines?: string[] }; as_of: string; site: string | null; number?: string; by?: string }, load: PdfFontLoader, lang: TradeLang = "en", generatedAt?: Date): Promise<Uint8Array> {
  const say = speak(lang), { t } = say, own = (text: string, typed = true) => dbText(lang, text, typed), title = t(p.title).toUpperCase(), cells = blocks.map(b => [b.title && t(b.title), b.note && t(b.note, b.vars), b.empty && t(b.empty), b.columns?.map(k => t(k.label)), [...(b.rows ?? []), ...(b.totals ? [b.totals] : [])].map(r => b.columns?.map(k => packCell(k, r, t, own))), b.cards?.map(x => [t(x.label).toUpperCase(), cardValue(x, t), x.sub && t(x.sub, x.vars)]), b.charts?.map(x => [t(x.title).toUpperCase(), x.data.map(y => label(y.label, t))])]);
  const pdf = await PdfDocumentWriter.create({ title, number: info.number, issuer: info.issuer, orientation: p.landscape ? "landscape" : "portrait", generatedAt, subject: t(p.title), ...engineWords(say), meta: [[t(p.when === "period" || p.when === "bundle" ? "Period" : "Date"), packPeriod(p, c, t)], [t("Site"), p.when === "bundle" ? null : info.site ?? t("All permitted sites")], [t("Live records at"), when(info.as_of)], [t("Printed by"), info.by]] }, load, [cells, "0123456789.,-+%₹kLCr"]);
  for (const [i, b] of blocks.entries()) {
    if (b.newPage && i) pdf.addPage();
    if (b.title) pdf.sectionTitle(t(b.title), b.cards ? 60 : 52); if (b.cards?.length) cards(pdf, b.cards, t); if (b.charts?.length) charts(pdf, b.charts, t);
    if (b.columns) { const rows: PdfTableRow[] = (b.rows ?? []).map(r => b.columns!.map(k => packCell(k, r, t, own))); if (b.totals && rows.length) rows.push({ kind: "total", cells: b.columns.map(k => b.totals![k.k] === undefined || b.totals![k.k] === null ? "" : packCell(k, b.totals!, t, own)) });
      pdf.table(b.columns.map(k => ({ header: t(k.label), width: k.k === "reason" || k.k === "title" ? 26 : k.k === "line" ? 22 : k.k === "no" ? 7 : k.k === "reverses" ? 10 : k.k === "result" ? 14 : k.k === "number" || k.k === "against" ? 17 : k.k === "sku" || k.k === "site" ? 13 : k.k === "document" ? 17 : WIDE[k.kind] ?? 12, align: isNumber(k.kind) ? "right" as const : "left" as const })), rows, { size: b.columns.length > 10 ? 6.8 : 7.6, emptyText: t(b.empty ?? "Nothing recorded."), width: b.columns.length < 4 && !b.columns.some(k => k.k === "title") ? pdf.contentWidth * (p.landscape ? 0.55 : 0.7) : undefined }); }
    if (b.note) { pdf.space(2); pdf.paragraph(t(b.note, b.vars), { size: 7.5, color: PDF_COLORS.muted }); } pdf.space(9);
  }
  if (p.when === "bundle") pdf.signatures([t("Checked by"), t("Auditor")]); return pdf.finish();
}
function cards(pdf: PdfDocumentWriter, list: Card[], t: T) {
  const gap = 8, across = 4, width = (pdf.contentWidth - gap * (across - 1)) / across, height = 44;
  for (let i = 0; i < list.length; i += across) { pdf.ensure(height + 6); const top = pdf.y;
    list.slice(i, i + across).forEach((c, k) => { const x = pdf.left + k * (width + gap), color = c.tone ? TONE[c.tone] : PDF_COLORS.ink; pdf.rect(x, top - height, width, height, { border: PDF_COLORS.rule }); pdf.rect(x, top - height, 3, height, { fill: color });
      const name = t(c.label).toUpperCase(); let small = 6.5; while (small > 5 && pdf.measure(name, small, true) > width - 16) small -= 0.25; const lines = pdf.wrap(name, small, width - 16, true).slice(0, 2); lines.forEach((l, j) => pdf.text(l, x + 10, top - 10 - j * 7, { size: small, bold: true, color: PDF_COLORS.muted }));
      const value = cardValue(c, t); let size = 12.5; while (size > 7 && pdf.measure(value, size, true) > width - 16) size -= 0.5; pdf.text(value, x + 10, top - (c.sub ? 28 : 32), { size, bold: true, color }); if (c.sub) pdf.text(t(c.sub, c.vars), x + 10, top - 38, { size: 6.5, color: PDF_COLORS.muted }); }); pdf.y = top - height - 6; }
}
const niceMax = (v: number) => { if (v <= 5) return Math.max(1, Math.ceil(v)); const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= v) ?? v; };
/** Two charts beside each other. Each value is printed, so a chart reads without colour. */
function charts(pdf: PdfDocumentWriter, list: PackChart[], t: T) {
  const gap = 22, half = (pdf.contentWidth - gap) / 2, tall = (c: PackChart) => c.type === "column" ? 120 : 22 + c.data.length * 14; pdf.space(6);
  for (let i = 0; i < list.length; i += 2) { const pair = list.slice(i, i + 2), height = Math.max(...pair.map(tall)); pdf.ensure(height + 8); const top = pdf.y; pair.forEach((c, k) => (c.type === "column" ? columns : bars)(pdf, c, t, pdf.left + k * (half + gap), top, pair.length === 1 && c.type === "column" ? pdf.contentWidth : half)); pdf.y = top - height - 8; }
}
const cut = (pdf: PdfDocumentWriter, s: string, size: number, width: number) => { let out = s; while (out.length > 2 && pdf.measure(out, size) > width) out = `${out.slice(0, -2)}…`; return out; };
function bars(pdf: PdfDocumentWriter, c: PackChart, t: T, x: number, top: number, width: number) {
  pdf.text(t(c.title).toUpperCase(), x, top - 7, { size: 7.5, bold: true, color: PDF_COLORS.ink }); const names = c.data.map(d => label(d.label, t)), left = Math.min(width * 0.38, Math.max(...names.map(s => pdf.measure(s, 7))) + 8), room = width - left - 46, max = c.kind === "percent" ? Math.max(100, ...c.data.map(d => d.value)) : Math.max(...c.data.map(d => d.value), 0.001);
  c.data.forEach((d, i) => { const y = top - 24 - i * 14, w = Math.max(0, d.value / max * room); pdf.text(cut(pdf, names[i], 7, left - 6), x, y, { size: 7 }); pdf.rect(x + left, y - 2, room, 8.5, { fill: PDF_COLORS.fill }); if (w > 0) pdf.rect(x + left, y - 2, w, 8.5, { fill: PDF_COLORS.muted }); pdf.text(`${qty(d.value, "", d.value < 100 ? 1 : 0)}${c.kind === "percent" ? " %" : ""}`, x + left + room + 5, y, { size: 7, bold: true }); });
}
function columns(pdf: PdfDocumentWriter, c: PackChart, t: T, x: number, top: number, width: number) {
  pdf.text(t(c.title).toUpperCase(), x, top - 7, { size: 7.5, bold: true, color: PDF_COLORS.ink }); const plot = x + 30, room = width - 32, base = top - 106, high = 80, max = niceMax(Math.max(...c.data.map(d => d.value))), slot = room / c.data.length, bar = Math.min(26, slot * 0.66), every = Math.max(1, Math.ceil(30 / slot));
  for (const f of [0, 0.5, 1]) { pdf.rule(base + f * high, { from: plot, to: plot + room, color: f ? PDF_COLORS.hairline : PDF_COLORS.rule }); pdf.text(short(c.kind, max * f), plot - 4, base + f * high - 2.5, { size: 6, color: PDF_COLORS.muted, align: "right" }); }
  c.data.forEach((d, i) => { const middle = plot + slot * i + slot / 2, h = d.value / max * high; if (h > 0) pdf.rect(middle - bar / 2, base, bar, h, { fill: PDF_COLORS.muted }); if (d.value && slot >= 24) pdf.text(short(c.kind, d.value), middle, base + h + 2.5, { size: 5.8, align: "center" }); if (i % every === 0) pdf.text(label(d.label, t), middle, base - 9, { size: 6, color: PDF_COLORS.muted, align: "center" }); });
}
