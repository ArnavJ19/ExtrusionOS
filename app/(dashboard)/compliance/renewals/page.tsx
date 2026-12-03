import { randomUUID } from "node:crypto";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { type Certificate, type Obligation, qualityRoles, type Search, serviceFilters } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { CertificateForm, CertificateHistory, type ComplianceOwner, RenewalRegister, renewalsPath } from "@/components/modules/customer-service/compliance";
import { ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function RenewalsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await getSessionContext();
  if (session.dealerId) redirect("/dashboard");
  const canManage = qualityRoles.includes(session.role);
  const params = await searchParams;
  const { id, page, search } = serviceFilters(params);
  const creating = params.new === "1" && canManage;
  const [register, history, owners] = await Promise.all([
    creating ? null : serviceRpc<{ rows: Obligation[] }>("fs_compliance_vault", "list", id ? { id } : { page, search }),
    id ? serviceRpc<Certificate[]>("fs_compliance_vault", "history", { id, page }) : null,
    canManage && (creating || id) ? serviceRpc<ComplianceOwner[]>("fs_compliance_vault", "owners", {}) : null
  ]);
  const current = id ? register?.data?.rows.find(r => r.id === id) : undefined;
  return <main className="space-y-5">
    <ServiceHeading title={current?.title ?? "Compliance renewals and certificates"}>
      {(id || creating) && <Link className={serviceLink} href={renewalsPath}>Renewal calendar</Link>}
      {canManage && !id && !creating && <Link className={serviceLink} href={`${renewalsPath}?new=1`}>Add obligation</Link>}
      {canManage && <Link className={serviceLink} href="/compliance">Compliance center</Link>}
    </ServiceHeading>
    {creating ? (owners?.data ? <CertificateForm id={randomUUID()} owners={owners.data} /> :
      <Unavailable>Staff owners could not be loaded.</Unavailable>) :
      id ? (history?.data && current ? <>
        <CertificateHistory id={id} versions={history.data} page={page} />
        {canManage && owners?.data && <CertificateForm key={current.version} id={id} owners={owners.data} current={current} />}
      </> : <Unavailable>This compliance obligation is unavailable.</Unavailable>) :
        register?.data ? <RenewalRegister rows={register.data.rows} page={page} search={search} /> :
          <Unavailable>The renewal calendar is unavailable.</Unavailable>}
  </main>;
}
