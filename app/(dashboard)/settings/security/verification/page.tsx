import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { governanceAction } from "@/lib/actions/governance";
import { GOVERNANCE_ROLES, securityChecksSchema } from "@/lib/governance/security";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const STATE_STYLE = { pass: "bg-emerald-100 text-emerald-900", review: "bg-amber-100 text-amber-900", fail: "bg-rose-100 text-rose-900" } as const;
const STATE_LABEL = { pass: "Pass", review: "Review", fail: "Fail" } as const;

// Phase 15 §46: the database security posture, re-derived from the live catalogue on every visit, so a later change that
// weakens it shows here as a failed check. Read only; owner and administrator.
export default async function SecurityVerificationPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(GOVERNANCE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const result = await governanceAction({ command: "security_checks" });
  const data = result.success ? securityChecksSchema.safeParse(result.data).data : undefined;
  const failing = data?.checks.filter((c) => c.state !== "pass").length ?? 0;
  return <div className="space-y-5">
    <PageHeader title="Security verification" description="Row-level security, grants, signed-out access and the audit trail, checked against the live database."
      backHref="/settings/security" backLabel="Security" density="compact" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The checks could not be read. Refresh and retry.</p> : <>
      <p className={`rounded-2xl border p-4 text-sm font-semibold ${failing ? "border-rose-200 bg-rose-50 text-rose-900" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
        {failing ? `${failing} of ${data.checks.length} checks need attention.` : `All ${data.checks.length} checks pass.`} Read {new Date(data.read_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}.</p>
      <ul className="space-y-3">{data.checks.map((c) => <li key={c.key} className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold">{c.label}</p>
          <span className={`rounded-full px-3 py-0.5 text-xs font-bold ${STATE_STYLE[c.state]}`}>{STATE_LABEL[c.state]}{c.state !== "pass" ? ` · ${c.count}` : ""}</span>
        </div>
        <p className="mt-1 text-sm text-slate-600">{c.detail}</p>
        {c.objects.length ? <details className="mt-2 text-xs text-slate-600"><summary className="cursor-pointer font-semibold">{c.state === "pass" ? "Reviewed items" : "Items"} ({c.objects.length}{c.count > c.objects.length ? ` of ${c.count}` : ""})</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{c.objects.map((o, n) => <li key={n} className="break-all">{typeof o === "string" ? o
            : typeof o === "object" && o && "function" in o ? `${String((o as { function: unknown }).function)}: ${String((o as { credential?: unknown }).credential ?? "")}` : JSON.stringify(o)}</li>)}</ul></details> : null}
      </li>)}</ul>
    </>}
  </div>;
}
