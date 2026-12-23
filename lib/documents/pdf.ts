// Reports & Documents Centre: draws any controlled document from its approved template, its values and its state.
// Deterministic and server-side. The layout never decides whether a document is complete: it prints what the database
// says, and anything unfinished carries that on its face.
import { PDFDocument, rgb, type Color, type PDFImage, type PDFPage } from "pdf-lib";
import { PdfTextKit, type PdfFontLoader } from "../pdf/unicode-text.ts";
import { pdfDateTime } from "../pdf/format.ts";
import { qrRuns } from "../pdf/qr-modules.ts";
import { hindiFor } from "./labels.ts";
import { paperOf, type Paper } from "./paper.ts";
import type { DocBlock, DocSpec, DocState, FieldsBlock, TableBlock, CheckBlock } from "./types.ts";
import { HIDDEN, checkRows, fieldValue, formatValue, indexEntries, tableRows, type DocContent, type DocEntry } from "./values.ts";

export type PrintLanguage = "en" | "both";
export type DocumentPrint = {
  company: { name: string; lines: string[]; logo: Uint8Array | null };
  type: { code: string; title: string; titleHi: string; department: string; route: "none" | "verify" | "verify_approve"; safety: boolean };
  template: { revision: number; approvedAt: string | null; competentName?: string | null };
  spec: DocSpec; content: DocContent; entries: DocEntry[];
  /** Absent for a blank form taken from the library. */
  instance: null | { number: string; revision: number; state: DocState; mode: string; label: string | null; period: string | null; missing: number; failed?: number; createdAt: string; discrepancy: boolean; amendReason: string | null; paperIssuedTo?: string | null };
  signed: { role: string; name: string; at: string }[];
  scanUrl: string | null;
  language: PrintLanguage;
  /** One full set is printed for each label, for example Original and Duplicate. */
  copies: string[];
  generatedAt: Date;
};

const INK = rgb(0.08, 0.09, 0.11), BODY = rgb(0.2, 0.22, 0.25), MUTED = rgb(0.4, 0.43, 0.47), RULE = rgb(0.45, 0.47, 0.5), LIGHT = rgb(0.72, 0.74, 0.77), FILL = rgb(0.93, 0.935, 0.945), MARK = rgb(0.9, 0.9, 0.91), WHITE = rgb(1, 1, 1);
const EDITABLE: DocState[] = ["draft", "generated", "issued", "in_progress", "returned", "on_hold"];

/** What the face of the page says about the document's standing. Text, never colour alone, so it survives a black and white copy. */
export function standing(doc: Pick<DocumentPrint, "instance" | "template" | "type">): { status: string; watermark: string | null } {
  const { instance: i, template, type } = doc;
  if (!template.approvedAt) {
    if (type.safety) return { status: "Specimen. Not for use until a competent person approves the template", watermark: "SPECIMEN" };
    if (!i) return { status: "Blank form. Template not approved", watermark: "PROVISIONAL" };
  }
  if (!i) return { status: "Blank form", watermark: null };
  const provisional = `${i.failed ? ". A check failed" : ""}${template.approvedAt ? "" : ". Template not approved"}`;
  if (i.state === "cancelled" || i.state === "superseded" || i.state === "rejected") return { status: `${i.state[0].toUpperCase()}${i.state.slice(1)}`, watermark: i.state.toUpperCase() };
  if (type.route === "none") return { status: `Generated from ERP records${provisional}`, watermark: provisional ? "PROVISIONAL" : null };
  if (i.state === "approved" || i.state === "archived") return { status: `${i.state === "approved" ? "Approved" : "Archived"}${i.failed ? ". A check failed" : ""}`, watermark: null };
  if (i.state === "verified") return { status: `Verified${provisional}`, watermark: template.approvedAt ? null : "PROVISIONAL" };
  if (EDITABLE.includes(i.state)) return { status: `${i.state === "on_hold" ? "On hold" : i.state === "returned" ? "Returned for correction" : "To be completed"}${provisional}`, watermark: i.missing > 0 || provisional ? "INCOMPLETE" : "NOT VERIFIED" };
  return { status: `${i.state === "pending_approval" ? "Waiting for approval" : "Waiting for verification"}${provisional}`, watermark: "NOT VERIFIED" };
}

const clean = (value: unknown) => String(value ?? "").replace(/[\u200b\ufeff\u2060]/g, "").replace(/[\u00a0\u2007\u202f]/g, " ").replace(/\r\n?/g, "\n");

class Sheet {
  page!: PDFPage; y = 0; readonly left: number; readonly right: number; readonly bottom: number; readonly width: number;
  readonly pages: PDFPage[] = [];
  /** Slightly closer rows, used only when that keeps the signatures on the page they belong to. */
  tight = false;
  private readonly pdf: PDFDocument; readonly kit: PdfTextKit; readonly doc: DocumentPrint; readonly paper: Paper;
  private readonly logo: PDFImage | null; private readonly mark: string | null; readonly status: string; readonly copy: string;
  constructor(pdf: PDFDocument, kit: PdfTextKit, doc: DocumentPrint, paper: Paper, logo: PDFImage | null, copy: string) {
    this.pdf = pdf; this.kit = kit; this.doc = doc; this.paper = paper; this.logo = logo; this.copy = copy;
    const s = standing(doc); this.mark = s.watermark; this.status = s.status;
    this.left = paper.margin; this.right = paper.width - paper.margin; this.width = this.right - this.left; this.bottom = paper.margin + 24;
  }
  text(value: unknown, x: number, y: number, o: { size?: number; bold?: boolean; color?: Color; align?: "left" | "right" | "center"; max?: number } = {}) {
    let text = clean(value), size = o.size ?? 8;
    if (o.max) { while (size > 5 && this.kit.measure(text, size, o.bold) > o.max) size -= 0.25; if (this.kit.measure(text, size, o.bold) > o.max) text = this.kit.wrap(text, size, o.max, o.bold)[0]; }
    const w = o.align && o.align !== "left" ? this.kit.measure(text, size, o.bold) : 0;
    this.kit.draw(this.page, text, { x: o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x, y, size, bold: o.bold, color: o.color ?? BODY });
  }
  wrap(value: unknown, size: number, width: number, bold = false) { return this.kit.wrap(clean(value), size, Math.max(8, width), bold); }
  box(x: number, y: number, w: number, h: number, o: { fill?: Color; border?: Color; weight?: number } = {}) { this.page.drawRectangle({ x, y, width: w, height: h, color: o.fill, borderColor: o.border, borderWidth: o.border ? o.weight ?? 0.5 : undefined }); }
  line(y: number, weight = 0.5, color = RULE, from = this.left, to = this.right) { this.page.drawLine({ start: { x: from, y }, end: { x: to, y }, thickness: weight, color }); }
  tr(label: string) { return this.doc.language === "both" ? hindiFor(label) : null; }

  add() {
    this.page = this.pdf.addPage([this.paper.width, this.paper.height]); this.pages.push(this.page);
    if (this.mark && !this.paper.label) {
      const angle = this.paper.width > this.paper.height ? 28 : 50, rad = angle * Math.PI / 180, length = Math.hypot(this.paper.width, this.paper.height) * 0.62;
      const size = Math.min(96, 10 * length / this.kit.measure(this.mark, 10, true)), w = this.kit.measure(this.mark, size, true);
      this.kit.draw(this.page, this.mark, { x: this.paper.width / 2 - Math.cos(rad) * w / 2 + Math.sin(rad) * size * 0.35, y: this.paper.height / 2 - Math.sin(rad) * w / 2 - Math.cos(rad) * size * 0.35, size, bold: true, color: MARK, rotate: angle });
    }
    this.y = this.paper.height - this.paper.margin;
    if (this.pages.length === 1) this.header(); else this.runningHeader();
  }
  /** Returns true when a new page was started. */
  need(height: number) { if (this.y - height >= this.bottom) return false; this.add(); return true; }

  qr(x: number, top: number, size: number) {
    const qr = this.doc.scanUrl ? qrRuns(this.doc.scanUrl, "M") : null; if (!qr) return;
    const m = size / (qr.size + 4); this.box(x, top - size, size, size, { fill: WHITE });
    for (const r of qr.runs) this.box(x + (r.x + 2) * m, top - (r.y + 3) * m, r.w * m, m, { fill: INK });
  }
  private header() {
    const { doc } = this, small = this.paper.width < 440, qrSize = doc.scanUrl ? (small ? 54 : 62) : 0, top = this.y;
    const rightEdge = this.right - (qrSize ? qrSize + 8 : 0); let x = this.left;
    if (this.logo) { const scale = Math.min((small ? 84 : 120) / this.logo.width, 34 / this.logo.height), w = this.logo.width * scale, h = this.logo.height * scale; this.page.drawImage(this.logo, { x, y: top - h, width: w, height: h }); x += w + 10; }
    let y = top - 10; this.text(doc.company.name, x, y, { size: 11, bold: true, color: INK, max: rightEdge - x });
    for (const line of doc.company.lines.slice(0, 2)) { y -= 9.5; this.text(line, x, y, { size: 7, color: MUTED, max: rightEdge - x }); }
    if (this.copy) this.text(this.copy.toUpperCase(), rightEdge, top - (small ? 40 : 10), { size: 7.5, bold: true, color: INK, align: "right" });
    if (qrSize) this.qr(this.right - qrSize, top, qrSize);
    this.y = top - Math.max(this.logo ? 38 : 0, qrSize ? qrSize - 14 : 0, 34); this.line(this.y, 1.1, INK, this.left, rightEdge); this.y -= 15;
    const titleWidth = rightEdge - this.left;
    for (const line of this.wrap(doc.type.title, small ? 12 : 14, titleWidth, true)) { this.text(line, this.left, this.y, { size: small ? 12 : 14, bold: true, color: INK }); this.y -= small ? 14 : 16; }
    if (doc.language === "both" && doc.type.titleHi && doc.type.titleHi !== doc.type.title) { this.text(doc.type.titleHi, this.left, this.y, { size: 9.5, color: BODY, max: this.width }); this.y -= 13; }
    this.y = Math.min(this.y, top - qrSize - 4) + 4;
    const i = doc.instance, facts: [string, string][] = [["Document no.", i ? `${i.number}${i.revision > 1 ? ` Rev ${i.revision}` : ""}` : "Issue from the ERP"], ["Template", `OEX-${doc.type.code} Rev ${doc.template.revision}`], ["Department", doc.type.department], ["Status", this.status]];
    if (i?.label) facts.push(["Record", i.label]); if (i?.period) facts.push(["Period", i.period]); if (i?.mode === "contingency") facts.push(["Issued to", i.paperIssuedTo || "Contingency form"]);
    const sops = doc.content.sop?.filter(s => s.version !== null) ?? []; facts.push(["SOP", sops.length ? sops.map(s => `${s.title} v${s.version}`).join(", ") : "No released SOP linked"]);
    const per = small ? 2 : 4, cw = this.width / per, rows = Math.ceil(facts.length / per);
    for (let r = 0; r < rows; r++) {
      const cells = facts.slice(r * per, r * per + per).map(([l, v]) => ({ l, lines: this.wrap(v, 8, cw - 10, true).slice(0, 3) })), h = 13 + Math.max(...cells.map(c => c.lines.length)) * 9.5;
      cells.forEach((c, n) => { const x0 = this.left + n * cw; this.box(x0, this.y - h, cw, h, { border: RULE }); this.text(c.l, x0 + 5, this.y - 8, { size: 6.2, color: MUTED }); c.lines.forEach((t, k) => this.text(t, x0 + 5, this.y - 17.5 - k * 9.5, { size: 8, bold: true, color: INK })); });
      this.y -= h;
    }
    if (i?.amendReason) { this.y -= 10; this.text(`Amended: ${i.amendReason}`, this.left, this.y, { size: 7.5, max: this.width }); }
    this.y -= 9;
  }
  private runningHeader() {
    const i = this.doc.instance, right = `${i ? i.number : `OEX-${this.doc.type.code}`}${this.copy ? `  ${this.copy}` : ""}`, w = this.kit.measure(right, 8, true);
    this.text(this.doc.type.title, this.left, this.y - 8, { size: 8.5, bold: true, color: INK, max: this.width - w - 14 }); this.text(right, this.right, this.y - 8, { size: 8, bold: true, color: INK, align: "right" });
    this.line(this.y - 13, 0.9, INK); this.y -= 22;
  }
  footers() {
    const i = this.doc.instance, id = [i ? `${i.number} Rev ${i.revision}` : null, `OEX-${this.doc.type.code} Rev ${this.doc.template.revision}`, `Generated ${pdfDateTime(this.doc.generatedAt)}`].filter(Boolean).join("   ");
    this.pages.forEach((page, n) => { this.page = page; const y = this.paper.margin + 14; this.line(y, 0.5, RULE); const p = `Page ${n + 1} of ${this.pages.length}`, w = this.kit.measure(p, 7, true); this.text(id, this.left, y - 9, { size: 6.8, color: MUTED, max: this.width - w - 12 }); this.text(p, this.right, y - 9, { size: 7, bold: true, color: INK, align: "right" });
      this.text(i ? "Controlled document. A printed copy is valid only while the ERP shows the same number, revision and status." : "Controlled form. Destroy superseded blank copies.", this.left, y - 17, { size: 6, color: MUTED, max: this.width }); });
  }

  title(text: string, keep: number) {
    this.need(18 + keep); const hi = this.tr(text);
    this.box(this.left, this.y - 13, this.width, 13, { fill: FILL, border: RULE }); this.text(hi ? `${text}   ${hi}` : text, this.left + 5, this.y - 9.5, { size: 8, bold: true, color: INK, max: this.width - 10 }); this.y -= 13;
  }
}

function drawFields(s: Sheet, block: FieldsBlock, index: Map<string, DocEntry>) {
  const { doc } = s, per = s.paper.width > 700 ? 4 : s.paper.width < 440 ? 2 : 3;
  const cells = block.fields.map(f => {
    const { value, hidden } = fieldValue(block.k, f, doc.content, index), span = f.type === "note" ? per : 1, hi = s.tr(f.label);
    return { f, span, label: `${f.label}${hi ? ` / ${hi}` : ""}${f.unit ? ` (${f.unit})` : ""}${f.req && !f.src ? " *" : ""}`, text: hidden ? HIDDEN : formatValue(f.type, value), hand: !f.src };
  });
  const rows: (typeof cells)[] = []; let row: typeof cells = [], used = 0;
  for (const c of cells) { if (used + c.span > per) { rows.push(row); row = []; used = 0; } row.push(c); used += c.span; } if (row.length) rows.push(row);
  s.title(block.title, 28);
  for (const r of rows) {
    const total = r.reduce((n, c) => n + c.span, 0), stretch = total < per && r.length === 1 ? per : per, unit = s.width / stretch;
    const parts = r.map(c => ({ ...c, w: unit * c.span })); let blankWidth = s.width - parts.reduce((n, c) => n + c.w, 0);
    const laid = parts.map(c => ({ ...c, labels: s.wrap(c.label, 6.3, c.w - 8).slice(0, 3), lines: c.text ? s.wrap(c.text, 8.2, c.w - 8, true) : [] }));
    const h = Math.max(...laid.map(c => 4 + c.labels.length * 7.2 + (c.lines.length ? c.lines.length * 10 + 3 : c.f.type === "note" ? 34 : c.hand ? 17 : 12)));
    if (s.need(Math.min(h, 400))) s.title(`${block.title} (continued)`, 0);
    // A long note runs over the page rather than being cut.
    let x = s.left;
    for (const c of laid) {
      s.box(x, s.y - h, c.w, h, { border: LIGHT }); c.labels.forEach((t, n) => s.text(t, x + 4, s.y - 7.5 - n * 7.2, { size: 6.3, color: MUTED }));
      const top = s.y - 7.5 - c.labels.length * 7.2 - 2.5; c.lines.forEach((t, n) => s.text(t, x + 4, top - n * 10, { size: 8.2, bold: true, color: INK }));
      if (!c.text && c.f.type === "yn" && c.hand) { s.box(x + 4, s.y - h + 4, 8, 8, { border: INK, weight: 0.7 }); s.text("Yes", x + 15, s.y - h + 5.5, { size: 7 }); s.box(x + 36, s.y - h + 4, 8, 8, { border: INK, weight: 0.7 }); s.text("No", x + 47, s.y - h + 5.5, { size: 7 }); }
      if (!c.text && c.f.type === "pick" && c.hand) s.text((c.f.opts ?? []).map(o => formatValue("text", o)).join(" / "), x + 4, s.y - h + 3.5, { size: 5.6, color: MUTED, max: c.w - 8 });
      x += c.w;
    }
    if (blankWidth > 1) { s.box(x, s.y - h, blankWidth, h, { border: LIGHT }); blankWidth = 0; }
    s.y -= h;
  }
  s.y -= s.tight ? 5 : 8;
}

const NUMERIC = ["num", "int", "money"];
function drawTable(s: Sheet, block: TableBlock) {
  const { doc } = s, columns = [...block.cols.map(c => ({ key: c.c, label: c.label, type: c.type, unit: c.unit, hand: false })), ...block.extra.map(x => ({ key: x.k, label: x.label, type: x.type, unit: x.unit, hand: true }))];
  const rows = tableRows(block, doc.content, doc.entries), open = !doc.instance || EDITABLE.includes(doc.instance.state);
  const body = rows.map(r => columns.map(c => { const v = (c.hand ? r.recorded : r.source)[c.key]; return formatValue(c.type, v); }));
  const spare = open && doc.type.route !== "none" ? Math.max(0, block.blank - rows.length) : 0;
  const size = columns.length > 11 ? 6.6 : columns.length > 8 ? 7.1 : 7.8, headSize = size - 0.8;
  const natural = columns.map((c, n) => {
    const longest = body.slice(0, 200).reduce((m, r) => Math.max(m, Math.min(150, s.kit.measure(r[n], size))), 0);
    const word = Math.max(...`${c.label} ${c.unit ?? ""}`.split(/\s+/).map(w => s.kit.measure(w, headSize, true)));
    return Math.max(word + 7, longest + 8, c.hand ? (c.type === "note" || c.key === "remarks" ? 80 : c.type === "text" ? 48 : 34) : 26);
  });
  const sum = natural.reduce((a, b) => a + b, 0), widths = natural.map(w => w * s.width / sum);
  const heads = columns.map((c, n) => { const hi = s.tr(c.label); return [...s.wrap(`${c.label}${c.unit ? ` (${c.unit})` : ""}`, headSize, widths[n] - 5, true), ...(hi ? s.wrap(hi, headSize - 0.3, widths[n] - 5) : [])]; });
  const headHeight = Math.max(...heads.map(h => h.length)) * (headSize + 1.6) + 6;
  const head = () => { let x = s.left; heads.forEach((lines, n) => { s.box(x, s.y - headHeight, widths[n], headHeight, { fill: FILL, border: RULE }); lines.forEach((t, k) => s.text(t, x + 2.5, s.y - headSize - 2 - k * (headSize + 1.6), { size: headSize, bold: true, color: INK })); x += widths[n]; }); s.y -= headHeight; };
  s.title(block.title, headHeight + 18); head();
  if (!rows.length && !spare) { s.text("No records for this document.", s.left + 5, s.y - 11, { size: 7.8, color: MUTED }); s.box(s.left, s.y - 16, s.width, 16, { border: LIGHT }); s.y -= 24; return; }
  const hand = block.extra.length > 0 && open;
  for (const cells of [...body, ...Array.from({ length: spare }, () => columns.map(() => ""))]) {
    const lines = cells.map((t, n) => t ? s.wrap(t, size, widths[n] - 5) : []), h = Math.max(hand ? (s.tight ? 15 : 17.5) : s.tight ? 12 : 13, Math.max(...lines.map(l => l.length)) * (size + 1.7) + 5);
    if (s.need(h)) { s.title(`${block.title} (continued)`, headHeight); head(); }
    let x = s.left;
    lines.forEach((l, n) => { s.box(x, s.y - h, widths[n], h, { border: LIGHT }); const right = NUMERIC.includes(columns[n].type); l.forEach((t, k) => s.text(t, right ? x + widths[n] - 2.5 : x + 2.5, s.y - size - 3 - k * (size + 1.7), { size, color: INK, align: right ? "right" : "left" })); x += widths[n]; });
    s.y -= h;
  }
  s.y -= s.tight ? 5 : 8;
}

function drawCheck(s: Sheet, block: CheckBlock, index: Map<string, DocEntry>) {
  const boxes = ["yes", "no", "na"], names = ["Yes", "No", "N/A"], bw = 30, labelWidth = s.width - bw * 3;
  const head = () => { s.box(s.left, s.y - 12, labelWidth, 12, { border: RULE }); names.forEach((n, k) => { s.box(s.left + labelWidth + bw * k, s.y - 12, bw, 12, { border: RULE }); s.text(n, s.left + labelWidth + bw * k + bw / 2, s.y - 8.5, { size: 7, bold: true, color: INK, align: "center" }); }); s.y -= 12; };
  s.title(block.title, 30); head();
  checkRows(block, index).forEach((item, n) => {
    const hi = s.tr(item.label), lines = [...s.wrap(`${n + 1}. ${item.label}`, 7.8, labelWidth - 8), ...(hi ? s.wrap(hi, 7.4, labelWidth - 18) : [])], h = Math.max(s.tight ? 13.5 : 15, lines.length * 9.4 + (s.tight ? 3.5 : 5));
    if (s.need(h)) { s.title(`${block.title} (continued)`, 12); head(); }
    s.box(s.left, s.y - h, labelWidth, h, { border: LIGHT }); lines.forEach((t, k) => s.text(t, s.left + 4, s.y - 10 - k * 9.4, { size: 7.8, color: INK }));
    boxes.forEach((b, k) => { const x = s.left + labelWidth + bw * k; s.box(x, s.y - h, bw, h, { border: LIGHT }); const cx = x + bw / 2 - 4.5, cy = s.y - h / 2 - 4.5; s.box(cx, cy, 9, 9, { border: INK, weight: 0.7 });
      if (item.value === b) { s.page.drawLine({ start: { x: cx + 1.8, y: cy + 4.4 }, end: { x: cx + 3.8, y: cy + 2 }, thickness: 1.3, color: INK }); s.page.drawLine({ start: { x: cx + 3.8, y: cy + 2 }, end: { x: cx + 7.6, y: cy + 7.4 }, thickness: 1.3, color: INK }); } });
    s.y -= h;
  });
  s.y -= s.tight ? 5 : 8;
}

function drawSignatures(s: Sheet) {
  const { doc } = s, signers = doc.spec.signers;
  if (signers.length) {
    const per = Math.min(signers.length, s.paper.width < 440 ? 3 : 6), rows = Math.ceil(signers.length / per), h = 40; s.need(rows * h + 6);
    for (let r = 0; r < rows; r++) { const list = signers.slice(r * per, r * per + per), w = s.width / list.length; list.forEach((name, n) => { const x = s.left + n * w, hi = s.tr(name); s.box(x, s.y - h, w, h, { border: RULE }); s.text(hi ? `${name} / ${hi}` : name, x + 4, s.y - 8, { size: 6.8, bold: true, color: INK, max: w - 8 }); s.text("Name, signature, date and time", x + 4, s.y - h + 4, { size: 5.8, color: MUTED, max: w - 8 }); }); s.y -= h; }
    s.y -= 6;
  }
  for (const x of doc.signed) { s.need(11); s.text(`${x.role}: ${x.name}, ${pdfDateTime(x.at)} (recorded in the ERP)`, s.left, s.y - 7, { size: 7.4, color: INK, max: s.width }); s.y -= 10.5; }
}

/** A tag: large values, one QR code and the status in words. Fits any label size; extra fields are listed on a second label. */
function drawLabel(s: Sheet, index: Map<string, DocEntry>) {
  const { doc, paper } = s, i = doc.instance, small = paper.height < 180, qrSize = small ? Math.min(62, paper.height * 0.42) : 92;
  const fields = doc.spec.blocks.flatMap(b => b.t === "fields" ? b.fields.map(f => { const { value, hidden } = fieldValue(b.k, f, doc.content, index); return { label: f.label, unit: f.unit, text: hidden ? "" : formatValue(f.type, value), hand: !f.src }; }) : []);
  const start = () => {
    s.page = (s as unknown as { pdf: PDFDocument }).pdf.addPage([paper.width, paper.height]); s.pages.push(s.page); s.y = paper.height - paper.margin;
    s.text(doc.company.name, s.left, s.y - 8, { size: small ? 7 : 9, bold: true, color: INK, max: s.width }); s.text(doc.type.title, s.left, s.y - (small ? 17 : 22), { size: small ? 8.5 : 12, bold: true, color: INK, max: s.width });
    if (doc.language === "both") s.text(doc.type.titleHi, s.left, s.y - (small ? 26 : 35), { size: small ? 7 : 9, max: s.width });
    s.y -= doc.language === "both" ? (small ? 31 : 41) : (small ? 22 : 28); s.line(s.y, 1, INK); s.y -= 3;
  };
  const foot = paper.margin + (small ? 16 : 22), end = () => { s.line(foot, 0.6, INK); s.text(i ? i.number : `OEX-${doc.type.code}`, s.left, foot - (small ? 8 : 10), { size: small ? 7 : 9, bold: true, color: INK, max: s.width }); s.text(`Rev ${doc.template.revision}  ${s.status}  ${pdfDateTime(doc.generatedAt)}`, s.left, foot - (small ? 15 : 19), { size: small ? 5 : 6, color: MUTED, max: s.width }); };
  start(); s.qr(s.right - qrSize, s.y, qrSize); let narrow = s.y - qrSize; const step = small ? 17 : 27;
  for (const f of fields) {
    if (s.y - step < foot) { end(); start(); narrow = Infinity; }
    const w = (doc.scanUrl && s.y > narrow ? s.width - qrSize - 6 : s.width);
    s.text(`${f.label}${f.unit ? ` (${f.unit})` : ""}`, s.left, s.y - (small ? 5.5 : 8), { size: small ? 5 : 6.8, color: MUTED, max: w });
    if (f.text) s.text(f.text, s.left, s.y - (small ? 14 : 22), { size: small ? 9 : 14, bold: true, color: INK, max: w }); else if (f.hand || !i) s.line(s.y - (small ? 15 : 24), 0.5, LIGHT, s.left, s.left + w);
    s.y -= step;
  }
  end();
}

export async function renderDocuments(docs: DocumentPrint[], loadFont: PdfFontLoader): Promise<Uint8Array> {
  if (!docs.length) throw new Error("Nothing to print.");
  const pdf = await PDFDocument.create(), texts: string[] = [];
  const gather = (v: unknown, depth = 0): void => { if (depth > 9 || v === null || v === undefined || v instanceof Date || v instanceof Uint8Array) return; if (typeof v === "string") texts.push(clean(v)); else if (typeof v === "object") Object.values(v).forEach(x => gather(x, depth + 1)); };
  gather(docs); if (docs.some(d => d.language === "both")) texts.push("हिन्दी");
  const kit = await PdfTextKit.create(pdf, loadFont, texts), logos = new Map<Uint8Array, PDFImage | null>();
  for (const doc of docs) {
    const paper = paperOf(doc.spec.size), bytes = doc.company.logo;
    if (bytes && !logos.has(bytes)) logos.set(bytes, await (bytes[0] === 0x89 ? pdf.embedPng(bytes) : pdf.embedJpg(bytes)).catch(() => null));
    const index = indexEntries(doc.entries);
    for (const copy of doc.copies.length ? doc.copies : [""]) {
      const sheet = () => new Sheet(pdf, kit, doc, paper, bytes ? logos.get(bytes) ?? null : null, copy);
      if (paper.label) { drawLabel(sheet(), index); continue; }
      // Signatures never stand alone on a page. First try closer rows, then move the last section over with them.
      let s = sheet(), alone = layOut(s, index, false);
      for (const move of [false, true]) if (alone) { s.pages.forEach(() => pdf.removePage(pdf.getPageCount() - 1)); s = sheet(); s.tight = !move; alone = layOut(s, index, move); }
      if (paper.duplex && s.pages.length % 2) { s.add(); s.text("Notes", s.left, s.y - 8, { size: 8, bold: true, color: INK }); for (let y = s.y - 34; y > s.bottom + 6; y -= 22) s.line(y, 0.4, LIGHT); }
      s.footers();
    }
  }
  const first = docs[0], single = docs.length === 1;
  pdf.setTitle(single ? `${first.type.title} ${first.instance?.number ?? `OEX-${first.type.code}`}` : `${docs.length} documents`, { showInWindowTitleBar: true });
  pdf.setAuthor(first.company.name); pdf.setCreator("ExtrusionOS"); pdf.setProducer("ExtrusionOS document engine"); pdf.setCreationDate(first.generatedAt); pdf.setModificationDate(first.generatedAt);
  return pdf.save();
}

/** Draws one copy. Returns true when the signatures ended up on a page of their own. */
function layOut(s: Sheet, index: Map<string, DocEntry>, moveLast: boolean): boolean {
  s.add();
  s.doc.spec.blocks.forEach((block, n, all) => { if (moveLast && n > 0 && n === all.length - 1) s.add(); drawBlock(s, block, index); });
  const before = s.pages.length; drawSignatures(s); return s.pages.length > before;
}

function drawBlock(s: Sheet, block: DocBlock, index: Map<string, DocEntry>) {
  if (block.t === "fields") return drawFields(s, block, index);
  if (block.t === "table") return drawTable(s, block);
  if (block.t === "check") return drawCheck(s, block, index);
  const lines = s.wrap(block.text, 7.6, s.width - 10); s.need(Math.min(lines.length * 9.6 + 8, 300));
  for (const t of lines) { s.need(10); s.text(t, s.left + 5, s.y - 8, { size: 7.6 }); s.y -= 9.6; } s.y -= 8;
}
