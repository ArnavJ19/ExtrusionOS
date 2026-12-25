// Statements of account for customers and suppliers, and receipts for single payments. Every figure comes from the database.
import { PdfDocumentWriter, type DocumentIdentity, type PdfTableRow } from "../pdf/document-kit.ts";
import type { PdfFontLoader } from "../pdf/unicode-text.ts";
import { buildXlsx } from "../exports/xlsx.ts";
import { numberToHindiWordsINR } from "../utils/number-to-hindi-words.ts";
import { numberToWordsINR } from "../utils/number-to-words.ts";
import { day, money, words } from "./model.ts";
import { engineWords, speak, type Say } from "./pdf.ts";
import type { TradeLang } from "./text.ts";

type Row = Record<string, any>;
export type LedgerKind = "customer" | "supplier";
const plain = (v: unknown) => money(v as number).replace("₹", "").trim(), some = (v: unknown) => v === null || v === undefined ? "" : plain(v);
const ENTRY: Record<string, string> = { invoice: "Invoice", credit_note: "Credit note", receipt: "Payment received", refund: "Refund paid", opening: "Balance brought forward", bill: "Bill", payment: "Payment made", credit: "Credit from the supplier", reversal: "Reversal" };
const MODE: Record<string, string> = { cash: "Cash", upi: "UPI", bank: "Bank transfer", cheque: "Cheque" };
/** What one line of a ledger says, without its number: the same on the screen, in the PDF and in the file. */
export const entryText = (t: Say["t"], e: Row) => [t(ENTRY[e.kind] ?? words(e.kind)), e.reverses, e.mode && t(MODE[e.mode] ?? words(e.mode)), e.reference, e.kind !== "invoice" && e.kind !== "credit_note" ? e.doc_no : null, e.reversed && t("reversed")].filter(Boolean).join(" · ");
/** Entries with the balance after each one, starting from the balance carried in. */
export const withBalance = <T extends Row>(d: { opening: unknown; entries: T[] }): (T & { balance: number })[] => { let paise = Math.round(Number(d.opening) * 100); return d.entries.map(e => { paise += Math.round(Number(e.added ?? 0) * 100) - Math.round(Number(e.taken ?? 0) * 100); return { ...e, balance: paise / 100 }; }); };
const heads = (kind: LedgerKind) => kind === "customer" ? { title: "STATEMENT OF ACCOUNT", party: "Customer", added: "Billed", taken: "Received or credited", owe: "Balance due to us", ahead: "Balance in the customer's favour" } : { title: "SUPPLIER LEDGER", party: "Supplier", added: "Billed", taken: "Paid or credited", owe: "Balance we owe", ahead: "Balance in our favour" };
const issuer = (e: Row | null): DocumentIdentity["issuer"] => ({ name: e?.legal_name ?? "Dealer", lines: [e?.address, e?.gstin && `GSTIN ${e.gstin}`, [e?.phone, e?.email].filter(Boolean).join(" · ")].filter(Boolean) as string[] });
const partyLines = (p: Row) => [p.address, p.phone, p.gstin && `GSTIN ${p.gstin}`].filter(Boolean) as string[];

export async function ledgerPdf(kind: LedgerKind, d: Row, loadFont: PdfFontLoader, options: { lang?: TradeLang; generatedAt?: Date } = {}): Promise<Uint8Array> {
  const say = speak(options.lang ?? "en"), { t } = say, h = heads(kind), closing = Number(d.closing), result = closing < 0 ? t(h.ahead) : t(h.owe), rows = withBalance(d as { opening: unknown; entries: Row[] });
  const pdf = await PdfDocumentWriter.create({ title: t(h.title), issuer: issuer(d.entity), meta: [[t("Period"), t("{a} to {b}", { a: day(d.from), b: day(d.to) })], [result, money(Math.abs(closing))]], subject: t(h.title), generatedAt: options.generatedAt, ...engineWords(say) }, loadFont, [d, result, "₹"]);
  pdf.panels([{ label: t(h.party), title: d.party.name, lines: partyLines(d.party) }]);
  const table: PdfTableRow[] = [[day(d.from), "", t("Opening balance"), "", "", plain(d.opening)], ...rows.map((e): PdfTableRow => [day(e.day), e.number, [entryText(t, e), e.note].filter(Boolean).join("\n"), some(e.added), some(e.taken), plain(e.balance)]), { kind: "total", cells: [day(d.to), "", t("Closing balance"), plain(d.added), plain(d.taken), plain(d.closing)] }];
  pdf.table([{ header: t("Date"), width: 12 }, { header: t("Number"), width: 20 }, { header: t("Entry"), width: 32 }, { header: t(h.added), width: 14, align: "right" }, { header: t(h.taken), width: 14, align: "right" }, { header: t("Balance"), width: 14, align: "right" }], table, { keepWithNext: 60 });
  pdf.totals([{ label: t("Opening balance"), value: plain(d.opening) }, { label: t(h.added), value: plain(d.added) }, { label: t(h.taken), value: `- ${plain(d.taken)}` }, { label: `${result} (₹)`, value: plain(Math.abs(closing)), emphasis: true }]);
  if (kind === "customer") {
    if (Number(d.on_account) > 0) { pdf.paragraph(t("Money on account, not yet set against a bill: {a}", { a: money(d.on_account) }), { bold: true }); pdf.space(8); }
    if (d.open.length) { pdf.sectionTitle(t("Bills still open today"), 40); pdf.table([{ header: t("Bill"), width: 24 }, { header: t("Date"), width: 15 }, { header: t("Due by"), width: 15 }, { header: t("Days late"), width: 12, align: "right" }, { header: t("Bill amount"), width: 17, align: "right" }, { header: t("Still due"), width: 17, align: "right" }], d.open.map((x: Row) => [x.number, day(x.day), day(x.due_on), x.late ? String(x.late) : "", plain(x.total), plain(x.due)])); }
    if (d.entity?.bank_details) { pdf.sectionTitle(t("Bank details")); for (const line of String(d.entity.bank_details).split("\n")) pdf.paragraph(line); pdf.space(6); }
    pdf.paragraph(t("Please tell us within 7 days if anything here differs from your books."));
  } else if (d.unbilled.length || d.uncredited.length) {
    pdf.notice(t("This ledger is not complete: the goods and returns below have no bill or credit yet."), "warning");
    pdf.table([{ header: t("Document"), width: 26 }, { header: t("Date"), width: 16 }, { header: t("Reference"), width: 24 }, { header: t("Waiting for"), width: 18 }, { header: t("Value without GST"), width: 16, align: "right" }], [...d.unbilled.map((x: Row) => [x.number, day(x.day), x.reference ?? "", t("Bill"), some(x.value)]), ...d.uncredited.map((x: Row) => [x.number, day(x.day), x.reference ?? "", t("Credit from the supplier"), some(x.value)])]);
  }
  pdf.signatures([t("Prepared by"), t("Authorised signatory")], { forName: d.entity?.legal_name });
  return pdf.finish();
}

/** A receipt for money taken, or a voucher for money given back. */
export async function paymentPdf(d: Row, loadFont: PdfFontLoader, options: { lang?: TradeLang; generatedAt?: Date } = {}): Promise<Uint8Array> {
  const say = speak(options.lang ?? "en"), { t } = say, back = d.kind === "refund", title = t(back ? "REFUND VOUCHER" : "PAYMENT RECEIPT");
  const pdf = await PdfDocumentWriter.create({ title, number: d.number, issuer: issuer(d.entity), meta: [[t(back ? "Voucher number" : "Receipt number"), d.number], [t("Date"), day(d.day)], [t("Site"), d.site]], subject: title, generatedAt: options.generatedAt, ...engineWords(say) }, loadFont, [d, title, "₹"]);
  pdf.panels([{ label: t(back ? "Paid to" : "Received from"), title: d.party.name ?? t("Walk-in customer"), lines: partyLines(d.party) }, { label: t("Amount"), title: money(d.amount), lines: [t(MODE[d.mode] ?? words(d.mode)), d.reference].filter(Boolean) as string[] }]);
  pdf.amountInWords((say.lang === "hi" ? numberToHindiWordsINR : numberToWordsINR)(Number(d.amount)), t("Amount in words"));
  const i: Row | null = d.invoice, open = i?.status === "posted";
  pdf.fields([[t("For"), i ? t("Bill {a} of {b}", { a: i.number, b: day(i.day) }) : back ? t("Money that was on account") : t("Advance, kept on account")], ...(i ? [[t("Bill amount"), money(i.total)], ...(open ? [[t("Still due when this was printed"), money(i.due)] as [string, string]] : [])] as [string, string][] : []), ...(d.note ? [[t("Note"), d.note] as [string, string]] : []), [t("Recorded by"), d.by]], { columns: 1 });
  if (i && !open) pdf.notice(t("This bill was cancelled later. The money is on account."), "warning");
  if (d.mode === "cheque") pdf.notice(t("Valid only after the cheque is cleared."));
  pdf.paragraph(t("This is not a tax invoice."));
  pdf.signatures([t(back ? "Received by" : "Paid by"), t("Authorised signatory")], { forName: d.entity?.legal_name });
  return pdf.finish();
}

/** The same ledger as a workbook, for the accountant. */
export function ledgerWorkbook(kind: LedgerKind, d: Row, lang: TradeLang = "en") {
  const { t } = speak(lang), h = heads(kind);
  return buildXlsx([{ name: "Ledger", title: `${d.party.name} · ${t("{a} to {b}", { a: d.from, b: d.to })}`, columns: [{ header: t("Date"), kind: "date" }, { header: t("Number"), kind: "text", width: 24 }, { header: t("Entry"), kind: "text", width: 40 }, { header: t(h.added), kind: "currency" }, { header: t(h.taken), kind: "currency" }, { header: t("Balance"), kind: "currency" }],
    rows: [[d.from, "", t("Opening balance"), "", "", Number(d.opening)], ...withBalance(d as { opening: unknown; entries: Row[] }).map(e => [e.day, e.number, entryText(t, e), e.added === null ? "" : Number(e.added), e.taken === null ? "" : Number(e.taken), e.balance])] }]);
}
/** The period a ledger opens with: this financial year. */
export const yearStart = (today: string) => { const [y, m] = today.split("-").map(Number); return `${m < 4 ? y - 1 : y}-04-01`; };
