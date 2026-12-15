import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackupForm } from "@/components/modules/operations/continuity-forms";
import { getSessionContext } from "@/lib/auth";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { continuityAction } from "@/lib/actions/continuity";
import { BACKUP_KIND_LABEL, BACKUP_KINDS, CONTINUITY_ROLES, backupListSchema } from "@/lib/continuity/continuity";

type Kind = (typeof BACKUP_KINDS)[number];
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const when = (value: string) => new Date(value).toLocaleString("en-IN");
const size = (bytes: number | null) => bytes === null ? null : bytes >= 1e9 ? `${formatFixedDecimal(bytes / 1e9, 2)} GB` : `${formatFixedDecimal(bytes / 1e6, 1)} MB`;

// Phase 17 (§52): receipts of every database and private-file backup, newest first. Receipts are never edited.
export default async function ContinuityBackupsPage({ searchParams }: { searchParams: Promise<{ page?: string; kind?: string; new?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(CONTINUITY_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const kind = (BACKUP_KINDS as readonly string[]).includes(params.kind ?? "") ? params.kind as Kind : undefined;
  const result = await continuityAction({ command: "backups", payload: { page, ...(kind ? { kind } : {}) } });
  const data = result.success ? backupListSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: { page?: number; kind?: Kind | null }) => {
    const k = next.kind === null ? undefined : next.kind ?? kind;
    const q = new URLSearchParams({ ...(k ? { kind: k } : {}), ...(next.page && next.page > 1 ? { page: String(next.page) } : {}) });
    return `/settings/continuity/backups${q.size ? `?${q}` : ""}`;
  };
  const showForm = params.new === "1";
  return <div className="space-y-5">
    <PageHeader title="Backups" description="Every database and private-file backup, where it is kept and its checksum." backHref="/settings/continuity" backLabel="Business continuity" density="compact"
      actions={showForm ? undefined : <Link href="/settings/continuity/backups?new=1" className="min-h-11 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Record a backup</Link>} />
    {showForm ? <RecordBackupForm /> : null}
    <nav aria-label="Filter backups" className="flex flex-wrap gap-2">
      {([[null, "All"], ...BACKUP_KINDS.map((k) => [k, BACKUP_KIND_LABEL[k]])] as Array<[Kind | null, string]>).map(([k, label]) =>
        <Link key={label} href={href({ kind: k, page: 1 })} aria-current={(kind ?? null) === k ? "true" : undefined}
          className={`min-h-11 rounded-xl border px-4 py-2.5 text-sm font-semibold ${(kind ?? null) === k ? "border-orange bg-orange/10" : "bg-white"}`}>{label}</Link>)}</nav>
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Backups could not be read. Refresh and retry.</p> : <>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No backup recorded yet. Run <code>scripts/dr/backup-database.mjs</code> and record its receipt.</p>
        : <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"><table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left"><tr><th className="p-3">Taken</th><th className="p-3">What</th><th className="p-3">Where</th><th className="p-3">Protection</th><th className="p-3">Size</th><th className="p-3">Recorded by</th></tr></thead>
          <tbody>{data.rows.map((b) => <tr key={b.id} className="border-t align-top">
            <td className="p-3 whitespace-nowrap">{when(b.taken_at)}</td>
            <td className="p-3">{BACKUP_KIND_LABEL[b.kind]}{b.object_count !== null ? ` · ${b.object_count} files` : ""}</td>
            <td className="p-3">{b.location_label}<br /><span className="text-xs text-slate-500">{b.off_provider ? "Off-provider" : "Provider"}</span></td>
            <td className="p-3">{b.encryption === "aes-256-gcm" ? "AES-256-GCM" : "Provider-managed"}{b.sha256 ? <span className="block break-all font-mono text-xs text-slate-500">{b.sha256.slice(0, 16)}…</span> : null}</td>
            <td className="p-3 whitespace-nowrap">{size(b.size_bytes) ?? "—"}</td>
            <td className="p-3">{b.recorded_by ?? "staff"}<span className="block text-xs text-slate-500">{when(b.recorded_at)}</span></td>
          </tr>)}</tbody></table></div>}
      {pages > 1 ? <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? <Link href={href({ page: page - 1 })} className="underline">Previous</Link> : null}<span>Page {page} of {pages}</span>
        {page < pages ? <Link href={href({ page: page + 1 })} className="underline">Next</Link> : null}</nav> : null}
    </>}
  </div>;
}
