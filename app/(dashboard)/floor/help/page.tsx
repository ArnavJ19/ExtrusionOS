import Link from "next/link";
import { HelpBoardScreen } from "@/components/modules/floor/screens";
import { floorPage } from "@/lib/floor/page-access";

// FS-59: who is waiting for help, by department (live).
export default async function FloorHelpPage() {
  const p = await floorPage();
  return <div className="space-y-4">
    <HelpBoardScreen companyId={p.companyId} userId={p.userId} userName={p.userName} lang={p.lang} bilingual={p.bilingual} />
    <p className="mx-auto max-w-3xl"><Link href="/floor/help/database" className="inline-flex min-h-11 items-center rounded-xl border px-4 font-bold">View database and response times</Link></p>
  </div>;
}
