import { formatDate } from "@/lib/utils/format";
import type { Metadata } from "next";
import Link from "next/link";
import { parseDocumentVerification } from "@/lib/pdf/verification";
import { VERIFICATION_SOURCES, verifiedDocument, type VerifiedDocument } from "@/lib/pdf/verification-records";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Verify document", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function VerifyDocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const reference = parseDocumentVerification((await params).token);
  let verified: (VerifiedDocument & { issuer: string }) | null = null;
  if (reference) {
    const [kind, companyId, id, version] = reference;
    const source = VERIFICATION_SOURCES[kind];
    try {
      const db = createAdminClient();
      const [document, company] = await Promise.all([
        db.from(source.table).select(source.columns).eq("company_id", companyId).eq("id", id).maybeSingle(),
        db.from("companies").select("name").eq("id", companyId).maybeSingle(),
      ]);
      const issued = document.error ? null : verifiedDocument(kind, version, id, document.data as Record<string, unknown> | null);
      if (issued && !company.error && company.data?.name) verified = { issuer: company.data.name, ...issued };
    } catch { verified = null; }
  }
  return <main className="mx-auto max-w-lg space-y-4 p-6">
    <h1 className="text-2xl font-black">Document verification</h1>
    {verified ? <section className="space-y-2 rounded-2xl border bg-white p-4">
      <p className="font-bold text-emerald-800">Issued record verified</p>
      <p className="text-lg font-bold">{verified.number}{verified.version ? ` · Revision ${verified.version}` : ""}</p>
      <p className="text-sm">{verified.issuer} · {formatDate(verified.date)}</p>
      <Link href={verified.href} className="text-sm font-semibold underline">Open record in ExtrusionOS</Link>
    </section> : <p>This reference is unavailable or no longer matches an issued record.</p>}
  </main>;
}
