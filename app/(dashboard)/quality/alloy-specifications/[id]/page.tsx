import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { alloyLimitsSchema } from "@/lib/quality/alloy-specifications";
import { ApproveAlloySpecification } from "@/components/modules/quality/alloy-specification-form";
import { PageHeader } from "@/components/layout/page-header";
import { formatDateTime } from "@/lib/utils/format";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function AlloySpecificationDetail({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager"].includes(context.role)) redirect("/dashboard");
  const { id } = await params;
  const db = await createClient();
  const { data, error } = await db.from("alloy_specifications").select("id, alloy, revision, source_reference, limits, status, created_by, approved_by, approved_at").eq("company_id", context.companyId).eq("id", id).maybeSingle();
  if (error) return <p role="alert">The specification could not be loaded. Please retry.</p>;
  if (!data) notFound();
  const people = [data.created_by, data.approved_by].filter((person): person is string => Boolean(person));
  const names = people.length ? await db.from("app_users").select("id, full_name").eq("company_id", context.companyId).in("id", people) : null;
  const nameOf = (person: string | null) => names?.data?.find((row) => row.id === person)?.full_name ?? "a staff member";
  const limits = alloyLimitsSchema.safeParse(data.limits);
  return <div className="mx-auto max-w-3xl space-y-5"><PageHeader title={`${data.alloy}, revision ${data.revision}`} description={`${data.status}. ${data.source_reference}`} />
    {limits.success ? <div className="overflow-x-auto"><table className="industrial-table"><thead><tr><th>Element</th><th>Minimum %</th><th>Maximum %</th></tr></thead><tbody>{Object.entries(limits.data).map(([element, range]) => <tr key={element}><td>{element}</td><td>{range.min}</td><td>{range.max}</td></tr>)}</tbody></table></div> : <p role="alert">The saved limits could not be verified. Quality must check this record before approval.</p>}
    <p className="text-sm text-neutral-600">Drafted by {nameOf(data.created_by)}. {data.approved_at ? `Approved by ${nameOf(data.approved_by)} on ${formatDateTime(data.approved_at)}.` : "Awaiting independent approval."}</p>
    {limits.success && data.status === "draft" && data.created_by !== context.userId && ["owner", "quality"].includes(context.role) ? <ApproveAlloySpecification id={id} /> : null}
    {data.status === "draft" && data.created_by === context.userId ? <p>A different quality approver or owner must approve this draft.</p> : null}
    <Link href="/quality/alloy-specifications/database" className="mt-4 inline-flex min-h-10 items-center font-bold text-orange">Back to specification database</Link>
    <RecordHistory type="alloy_specification" id={id} />
  </div>;
}
