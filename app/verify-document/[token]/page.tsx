import type { Metadata } from "next";
import Link from "next/link";
import { parseDocumentVerification } from "@/lib/pdf/verification";
import { createAdminClient } from "@/lib/supabase/admin";
import { recordHref } from "@/lib/workflow/subscriptions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Verify document", robots: { index: false, follow: false }, referrer: "no-referrer" };

const sources = {
  quote: { table: "quotes", number: "quote_number", date: "quote_date", columns: "quote_number,quote_date,revision_number,status,deleted_at" },
  invoice: { table: "invoices", number: "invoice_number", date: "invoice_date", columns: "invoice_number,invoice_date,status,issued_at,deleted_at" },
  challan: { table: "dispatches", number: "dispatch_number", date: "dispatch_date", columns: "dispatch_number,dispatch_date,delivery_status" },
  "packing-list": { table: "dispatches", number: "dispatch_number", date: "dispatch_date", columns: "dispatch_number,dispatch_date,delivery_status" },
} as const;

export default async function VerifyDocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const reference = parseDocumentVerification((await params).token);
  let verified: { issuer: string; number: string; date: string; version?: number; href: string } | null = null;
  if (reference) {
    const [kind, companyId, id, version] = reference;
    const source = sources[kind];
    try {
      const db = createAdminClient();
      const [document, company] = await Promise.all([
        db.from(source.table).select(source.columns).eq("company_id", companyId).eq("id", id).maybeSingle(),
        db.from("companies").select("name").eq("id", companyId).maybeSingle(),
      ]);
      const row = document.data as Record<string, unknown> | null;
      const current = row && !row.deleted_at && (kind === "quote"
        ? Number(row.revision_number ?? 1) === version && ["sent", "customer_approved", "converted_to_order"].includes(String(row.status))
        : kind === "invoice" ? Boolean(row.issued_at) && ["generated", "sent", "partially_paid", "paid", "overdue"].includes(String(row.status))
          : ["dispatched", "in_transit", "delivered"].includes(String(row.delivery_status)));
      if (current && row && company.data?.name) verified = {
        issuer: company.data.name, number: String(row[source.number]), date: String(row[source.date]),
        version: kind === "quote" ? version : undefined, href: recordHref(kind === "quote" || kind === "invoice" ? kind : "dispatch", id),
      };
    } catch { verified = null; }
  }
  return <main className="mx-auto max-w-lg space-y-4 p-6">
    <h1 className="text-2xl font-black">Document verification</h1>
    {verified ? <section className="space-y-2 rounded-2xl border bg-white p-4">
      <p className="font-bold text-emerald-800">Issued record verified</p>
      <p className="text-lg font-bold">{verified.number}{verified.version ? ` · Revision ${verified.version}` : ""}</p>
      <p className="text-sm">{verified.issuer} · {verified.date}</p>
      <Link href={verified.href} className="text-sm font-semibold underline">Open record in ExtrusionOS</Link>
    </section> : <p>This reference is unavailable or no longer matches an issued record.</p>}
  </main>;
}
