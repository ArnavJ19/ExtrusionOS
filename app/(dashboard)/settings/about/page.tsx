import { redirect, notFound } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/layout/page-header";
import { releaseStateSchema, releaseAgreement } from "@/lib/releases/release-state";
import { ReleaseApproval } from "@/components/modules/settings/release-approval";
import { SHOW_INTERNAL_SCREENS } from "@/lib/internal-screens";

export default async function AboutPage() {
  if (!SHOW_INTERNAL_SCREENS) notFound();
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) redirect("/dashboard");
  const db = await createClient();
  const result = await db.rpc("get_software_release_state");
  const parsed = releaseStateSchema.safeParse(result.data);
  const commit = /^[0-9a-f]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") ? process.env.VERCEL_GIT_COMMIT_SHA! : null;
  const deployment = process.env.VERCEL_DEPLOYMENT_ID || null;
  return <div className="max-w-3xl space-y-5"><PageHeader title="About this release" description="Build identity and the actual applied database ledger, shown separately." />
    <dl className="grid gap-3 rounded-2xl border bg-white p-5 sm:grid-cols-[12rem_1fr]"><dt className="font-bold">Runtime commit</dt><dd className="break-all">{commit ?? "Unavailable for this build"}</dd>
      <dt className="font-bold">Deployment ID</dt><dd className="break-all">{deployment ?? "Unavailable for this environment"}</dd>
      <dt className="font-bold">Applied DB migration</dt><dd>{!result.error && parsed.success ? parsed.data.database_migration ?? "Ledger unavailable" : "Could not verify the database ledger"}</dd></dl>
    {result.error || !parsed.success ? <p role="alert" className="rounded-xl border border-red-200 p-4 text-red-800">Release evidence could not be loaded. Retry after checking the connection and release migration.</p> : <>
      <p role="status" className="rounded-xl border bg-neutral-50 p-4 text-sm">{releaseAgreement(parsed.data, { commit, deployment })}</p>
      {parsed.data.approved_release ? <div className="space-y-2 rounded-2xl border bg-white p-5 text-sm"><h2 className="font-bold">Latest approved release</h2><p className="break-all">Commit {parsed.data.approved_release.git_commit}; deployment {parsed.data.approved_release.deployment_id}; migration {parsed.data.approved_release.migration_version}.</p><p className="break-all">Approved by staff {parsed.data.approved_release.approved_by} at {parsed.data.approved_release.approved_at}.</p><p>{parsed.data.approved_release.approval_note}</p></div> : null}
      {context.role === "owner" && commit && deployment && parsed.data.database_migration ? <ReleaseApproval commit={commit} deployment={deployment} migration={parsed.data.database_migration} /> : null}
    </>}
  </div>;
}
