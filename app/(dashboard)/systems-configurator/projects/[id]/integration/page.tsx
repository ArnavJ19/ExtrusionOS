import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { configuratorIntegrationAction } from "@/lib/actions/configurator-integration";
import { getSystemsConfiguratorContext } from "@/lib/systems-configurator/access";
import { FINDING_ACTIONS, STATE_LABEL, integrationMapSchema, type IntegrationState } from "@/lib/systems-configurator/integration";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const TONE: Record<IntegrationState, string> = { linked: "bg-emerald-100 text-emerald-900", gap: "bg-rose-100 text-rose-900", not_recorded: "bg-amber-100 text-amber-900", not_in_release: "bg-slate-100 text-slate-600" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Phase 14 §45: one configuration mapped onto the sixteen integrations — what is linked to a controlled record, what
// is a gap, what is not recorded yet, and what belongs to the separate fenestration workstream. Read only.
export default async function ConfigurationIntegrationPage({ params }: { params: Promise<{ id: string }> }) {
  await getSystemsConfiguratorContext("read");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const result = await configuratorIntegrationAction({ command: "configuration", configuration_id: id });
  if (!result.success && result.code === "not_found") notFound();
  const data = result.success ? integrationMapSchema.safeParse(result.data).data : undefined;
  const title = data?.configuration.number ?? "Configuration";
  return <div className="space-y-5">
    <PageHeader title={`${title}: integration`} description="Whether this configuration's manufacturing output uses the same controlled profiles, materials and commercial records as ExtrusionOS."
      backHref={`/systems-configurator/projects/${id}`} backLabel="Configuration" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The check could not be read. Refresh and retry.</p> : <>
      <p className="text-sm text-slate-600">{data.configuration.project ?? "No project name"} · {data.configuration.width_mm} × {data.configuration.height_mm} mm × {data.configuration.quantity} · {(data.configuration.status ?? "").replace(/_/g, " ")}
        {data.released ? " · output released" : " · output not released"}</p>
      <section aria-labelledby="ci-findings" className="space-y-2">
        <h2 id="ci-findings" className="text-lg font-bold">Findings</h2>
        {data.findings.length === 0 ? <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">
            {data.configuration.status === "draft" || data.configuration.status === "cancelled" ? "Drafts and cancelled configurations are not checked." : "Every line uses a controlled record."}</p>
          : <ul className="space-y-2">{data.findings.map((x, n) => <li key={`${x.code}-${n}`} className="rounded-2xl border border-slate-200 bg-white p-4">
            <p className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2 text-xs font-bold ${x.severity === "high" ? "bg-rose-100 text-rose-900" : x.severity === "medium" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>{x.severity}</span>
              <span className="font-semibold [overflow-wrap:anywhere]">{x.message}</span></p>
            <p className="mt-1 text-sm text-slate-600">{FINDING_ACTIONS[x.code] ?? "Review the linked record."} <Link href={x.href} className="font-semibold underline">Open</Link></p>
          </li>)}</ul>}
      </section>
      <section aria-labelledby="ci-map" className="space-y-2">
        <h2 id="ci-map" className="text-lg font-bold">Integrations</h2>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{data.integrations.map((t) => <li key={t.key} className="min-w-0">
          <Link href={t.href} className="block h-full rounded-2xl border border-slate-200 bg-white p-4 hover:border-orange/60">
            <p className="font-semibold">{t.label}</p>
            <p className="mt-1"><span className={`rounded-full px-2 text-xs font-bold ${TONE[t.state]}`}>{STATE_LABEL[t.state]}</span></p>
            <p className="mt-2 text-xs text-slate-600 [overflow-wrap:anywhere]">{t.detail}</p>
          </Link></li>)}</ul>
      </section>
    </>}
  </div>;
}
