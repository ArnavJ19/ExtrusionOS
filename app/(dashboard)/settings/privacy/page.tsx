import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PrivacyControls } from "@/components/modules/settings/privacy-controls";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export default async function PrivacySettingsPage() {
  const context = await getSessionContext();
  if (context.role !== "owner") redirect("/settings");
  const db = await createClient();
  const policy = await db.from("company_privacy_retention").select("operational_contact_days,enabled")
    .eq("company_id", context.companyId).maybeSingle();
  return <div className="space-y-5">
    <PageHeader title="Privacy & retention" description="Manage operational contact retention and record verified personal data requests."
      actions={<div className="flex flex-wrap gap-3 text-sm font-semibold">
        <Link className="underline" href="/privacy">Privacy notice</Link>
        <Link className="underline" href="/audit-logs?module=privacy">Privacy audit</Link>
      </div>} />
    {policy.error ? <p role="alert" className="text-sm text-red-700">The retention policy could not be loaded.</p>
      : <PrivacyControls days={policy.data?.operational_contact_days ?? 90} enabled={policy.data?.enabled ?? false} />}
  </div>;
}
