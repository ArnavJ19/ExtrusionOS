import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

// FS-45: the owner's prompt on the home page. It shows the open backup reminder raised by the morning job
// (private.backup_watch) and goes away by itself when the copy it asks for is recorded.
export async function BackupReminder({ companyId }: { companyId: string }) {
  const { data } = await (await createClient()).from("notifications").select("id, title, body, severity, action_link")
    .eq("company_id", companyId).eq("recipient_role", "owner").in("notification_type", ["backup_due", "backup_missed"]).is("resolved_at", null)
    .order("created_at", { ascending: false }).limit(2);
  if (!data?.length) return null;
  return <div className="space-y-3">{data.map((item) => <div key={item.id} role="status"
    className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 text-sm ${item.severity === "critical" ? "border-rose-300 bg-rose-50 text-rose-950" : "border-amber-300 bg-amber-50 text-amber-950"}`}>
    <div className="min-w-0"><p className="font-bold">{item.title}</p><p className="mt-1">{item.body}</p></div>
    <Link href={item.action_link ?? "/settings/continuity/weekly"} className="min-h-11 rounded-xl bg-slate-900 px-4 py-2.5 font-semibold text-white">Open</Link>
  </div>)}</div>;
}
