import Link from "next/link";
import { ChecklistScreen } from "@/components/modules/floor/screens";
import { floorPage } from "@/lib/floor/page-access";

// FS-60: today's furnace, press and area safety checks.
export default async function SafetyChecklistsPage() {
  const p = await floorPage();
  return <div className="space-y-4">
    <ChecklistScreen companyId={p.companyId} userId={p.userId} userName={p.userName} lang={p.lang} bilingual={p.bilingual} />
    <p className="mx-auto max-w-3xl"><Link href="/safety/checklists/database" className="inline-flex min-h-11 items-center rounded-xl border px-4 font-bold">View database</Link></p>
  </div>;
}
