import Link from "next/link";
import { getSessionContext } from "@/lib/auth";
import { PracticeWorkspace } from "@/components/modules/practice-workspace";
import { ROLE_GUIDES_PATH } from "@/lib/training/role-guides";

export default async function PracticePage() {
  const context = await getSessionContext();
  return <div className="space-y-4">
    <div className="mx-auto max-w-3xl"><Link href={ROLE_GUIDES_PATH} className="inline-flex min-h-10 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold">Role quick guides</Link></div>
    <PracticeWorkspace key={`${context.companyId}:${context.userId}`} />
  </div>;
}
