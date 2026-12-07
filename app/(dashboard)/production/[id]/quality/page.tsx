import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { JobQualityEvidence } from "@/components/modules/quality/quality-evidence";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";

export default async function ProductionQualityPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ id }, { page }] = await Promise.all([params, searchParams]);
  if (!z.string().guid().safeParse(id).success) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "production")) redirect("/dashboard");
  const currentPage = Math.min(100000, Math.max(1, Number.parseInt(page ?? "1", 10) || 1));
  return <div className="space-y-4">
    <PageHeader title="Production quality records" backHref={`/production/${id}`} backLabel="Back to production job" />
    <JobQualityEvidence jobId={id} role={context.role} page={currentPage} full />
  </div>;
}
