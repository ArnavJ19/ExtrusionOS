import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackupForm } from "@/components/modules/operations/continuity-forms";
import { getSessionContext } from "@/lib/auth";
import { continuityAction } from "@/lib/actions/continuity";
import { CONTINUITY_ROLES, continuityStatusSchema } from "@/lib/continuity/continuity";
import { SHOW_INTERNAL_SCREENS } from "@/lib/internal-screens";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const STEPS = [
  "Plug the pen drive into the office computer.",
  "On its desktop, open “Copy backup to pen drive”.",
  "Wait for “Done”. The copy is checked and recorded here by itself.",
  "Eject the pen drive and keep it away from the office computer and away from the backup key.",
];

// FS-45: the owner's weekly pen drive copy: when it was last made, how to make it, and a way to record one made by hand.
export default async function WeeklyBackupPage({ searchParams }: { searchParams: Promise<{ manual?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(CONTINUITY_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const manual = (await searchParams).manual === "1";
  const result = manual ? null : await continuityAction({ command: "status", payload: {} });
  const status = result?.success ? continuityStatusSchema.safeParse(result.data).data : undefined;
  const nightly = status?.signals.find((s) => s.key === "database_backup"), weekly = status?.signals.find((s) => s.key === "removable_copy");
  return <div className="space-y-5">
    <PageHeader title="Weekly pen drive copy" description="Once a week, keep a copy of the backup that no computer or online account can delete." backHref={SHOW_INTERNAL_SCREENS ? "/settings/continuity" : "/settings"} backLabel={SHOW_INTERNAL_SCREENS ? "Business continuity" : "Settings"} density="compact" />
    {manual ? <><RecordBackupForm medium="removable" /><Link href="/settings/continuity/weekly" className="text-sm font-semibold underline">Back to the steps</Link></> : <>
      {result && !result.success ? <p role="alert" className={alert}>{result.error}</p> : !nightly || !weekly ? <p role="alert" className={alert}>Backups could not be read. Refresh and retry.</p>
        : <ul className="grid gap-3 md:grid-cols-2">{[nightly, weekly].map((s) => <li key={s.key} className={`rounded-2xl border p-4 text-sm ${s.state === "ok" ? "border-emerald-200 bg-emerald-50" : s.state === "warn" ? "border-amber-300 bg-amber-50" : "border-rose-300 bg-rose-50"}`}>
          <p className="font-semibold">{s.key === "database_backup" ? "Nightly backup" : "Pen drive copy"}</p><p className="mt-1">{s.detail}</p></li>)}</ul>}
      <section aria-labelledby="h-steps" className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 id="h-steps" className="font-bold">How to make the copy</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">{STEPS.map((step) => <li key={step}>{step}</li>)}</ol>
        <p className="mt-3 text-sm text-slate-600">The files are encrypted, so a lost pen drive cannot be read. They also cannot be opened without the backup key: keep it in two safe places. Once a month, open drive.google.com and check that last night&apos;s file is there.</p>
      </section>
      <p className="text-sm"><Link href="/settings/continuity/weekly?manual=1" className="font-semibold underline">Record a copy made by hand</Link></p>
    </>}
  </div>;
}
