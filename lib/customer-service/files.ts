import { z } from "zod";
import { buildInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifiedPaymentUrl } from "./server";
import type { Statement } from "./models";

export const serviceBucket = "customer-service-private";
export const confidentialHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff" };

const storedFile = z.object({ label: z.string(), path: z.string().regex(
  /^[0-9a-f-]{36}\/(?:publication|compliance|export|complaint)\/(?:[0-9a-f-]{36}\/){1,2}[0-9a-f-]{36}\.(?:pdf|png|jpg|webp)$/
) }).strict();
const invoiceData = z.object({ company: z.record(z.string(), z.unknown()), customer: z.record(z.string(), z.unknown()),
  invoice: z.record(z.string(), z.unknown()), items: z.array(z.record(z.string(), z.unknown())) }).strict();

function attachment(data: BodyInit, type: string, name: string) {
  const filename = name.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(-150);
  return new Response(data, { headers: { ...confidentialHeaders, "Content-Type": type,
    "Content-Disposition": `attachment; filename="${filename || "document"}"` } });
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = typeof value === "string" && /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function csv(rows: unknown[][]) {
  return rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export async function serviceFileResponse(kind: string, data: unknown) {
  if (kind === "invoice") {
    const parsed = invoiceData.safeParse(data);
    if (!parsed.success) return serviceFileError(404);
    try {
      const document = await buildInvoicePdf(parsed.data);
      return attachment(Buffer.from(document), "application/pdf", `invoice-${parsed.data.invoice.invoice_number}.pdf`);
    } catch {
      return serviceFileError(409);
    }
  }
  if (kind === "packing") {
    const parsed = z.object({ reference: z.string().nullable(), rows: z.array(z.object({
      bundle_number: z.string(), profile_code: z.string(), number_of_pieces: z.number(),
      gross_weight_kg: z.number(), tare_weight_kg: z.number(), net_weight_kg: z.number()
    })) }).safeParse(data);
    if (!parsed.success) return serviceFileError(404);
    const { reference, rows } = parsed.data;
    return attachment(csv([["Dispatch", reference], ["Bundle", "Profile", "Pieces", "Gross kg", "Tare kg", "Net kg"],
      ...rows.map(r => [r.bundle_number, r.profile_code, r.number_of_pieces, r.gross_weight_kg, r.tare_weight_kg, r.net_weight_kg])
    ]), "text/csv; charset=utf-8", `packing-list-${reference ?? "dispatch"}.csv`);
  }
  if (kind === "pay") {
    const parsed = z.object({ url: z.string() }).strict().safeParse(data);
    const url = parsed.success ? verifiedPaymentUrl(parsed.data.url) : null;
    if (!url) return serviceFileError(404);
    return new Response(null, { status: 303, headers: { ...confidentialHeaders, Location: url } });
  }
  const parsed = storedFile.safeParse(data);
  if (!parsed.success) return serviceFileError(404);
  const { path, label } = parsed.data;
  const file = await createAdminClient().storage.from(serviceBucket).download(path);
  if (file.error || !file.data) return serviceFileError(404);
  const extension = path.split(".").at(-1);
  const type = { pdf: "application/pdf", jpg: "image/jpeg", png: "image/png", webp: "image/webp" }[extension ?? ""];
  return attachment(file.data, type ?? "application/octet-stream", `${label}.${extension}`);
}

export function serviceStatementResponse(statement: Statement) {
  const rows = statement.rows.map(r => [r.invoice_number, r.invoice_date, r.due_date, r.grand_total, r.amount_paid,
    r.credited_amount, r.balance_due, r.status]);
  return attachment(csv([["Total outstanding (INR)", statement.outstanding],
    ["Invoice", "Date", "Due date", "Invoiced (INR)", "Paid (INR)", "Credited (INR)", "Balance (INR)", "Status"], ...rows
  ]), "text/csv; charset=utf-8", "account-statement.csv");
}

export function serviceFileError(status: number) {
  return Response.json({ error: status === 409 ? "The invoice needs its original issued document." : "The requested document is unavailable." },
    { status, headers: confidentialHeaders });
}
