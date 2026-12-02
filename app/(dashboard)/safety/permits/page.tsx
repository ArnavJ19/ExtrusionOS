import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { PermitList } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";

// FS-60: permits to work — hot work, confined space, work at height, electrical isolation.
export default async function SafetyPermitsPage() {
  await floorPage();
  return <div className="space-y-5"><PageHeader title="Permits to work" description="Requested by the job owner, issued by a different supervisor after every precaution, signed on at site and signed off when the area is safe."
    backHref="/safety" backLabel="Safety" actions={<Link href="/safety/permits/new" className="inline-flex min-h-11 items-center rounded-xl bg-slate-950 px-4 font-bold text-white">Request a permit</Link>} /><PermitList /></div>;
}
