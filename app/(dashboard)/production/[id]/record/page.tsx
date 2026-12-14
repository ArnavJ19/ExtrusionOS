import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { JobExecutionRecord } from "@/components/modules/production/mes";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { mesAction } from "@/lib/actions/mes";
import { assessJobRecord, jobRecordSchema } from "@/lib/production/job-record";

export default async function JobExecutionRecordPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().guid().safeParse(id).success) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "production")) redirect("/dashboard");
  const result = await mesAction({ command: "job.record", job_id: id });
  const record = result.success ? jobRecordSchema.safeParse(result.data).data : undefined;
  const assessed = record ? assessJobRecord(record) : null;
  return <div className="space-y-4">
    <PageHeader title={`Execution record${record?.job.job_number ? ` · ${record.job.job_number}` : ""}`}
      description="Everything recorded for this job, from order to handoff, and what is still missing." backHref={`/production/${id}`} backLabel="Back to production job" />
    {record && assessed ? <JobExecutionRecord record={record} gaps={assessed.gaps} unexplained={assessed.unexplained_kg} />
      : <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.success ? "The execution record could not be read." : result.error}</p>}
  </div>;
}
