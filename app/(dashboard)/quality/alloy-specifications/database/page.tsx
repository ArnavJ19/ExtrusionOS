import { RegisterTools } from "@/components/data/register-tools";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/layout/page-header";

export default async function AlloySpecificationDatabase({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; status?: string; sort?: string }> }) {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager"].includes(context.role)) redirect("/dashboard");
  const p = await searchParams;
  const page = Math.min(100000, Math.max(1, Number.parseInt(p.page ?? "1", 10) || 1));
  const q = (p.q ?? "").slice(0, 80);
  const status = ["draft", "approved", "superseded"].includes(p.status ?? "") ? p.status! : "";
  const db = await createClient();
  let query = db.from("alloy_specifications").select("id, alloy, revision, status, source_reference, approved_at", { count: "exact" }).eq("company_id", context.companyId);
  if (q) query = query.ilike("alloy", `%${q}%`);
  if (status) query = query.eq("status", status);
  const { data, error, count } = await query.order(p.sort === "alloy" ? "alloy" : "created_at", { ascending: p.sort === "alloy" }).order("id").range((page - 1) * 10, page * 10 - 1);
  const href = (next: number) => `?${new URLSearchParams({ page: String(next), q, status, sort: p.sort === "alloy" ? "alloy" : "created_at" })}`;
  return <div className="space-y-5"><PageHeader title="Alloy specification database" description="Ten revisions per page, including draft and superseded evidence." />
    <form className="flex flex-wrap items-end gap-3"><label className="space-y-1"><span className="form-label">Alloy</span><input className="form-input" name="q" defaultValue={q} /></label>
      <label className="space-y-1"><span className="form-label">Status</span><select className="form-input" name="status" defaultValue={status}><option value="">All</option>{["draft", "approved", "superseded"].map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="space-y-1"><span className="form-label">Sort</span><select className="form-input" name="sort" defaultValue={p.sort === "alloy" ? "alloy" : "created_at"}><option value="created_at">Newest first</option><option value="alloy">Alloy</option></select></label><button className="rounded-xl border px-4 py-3 font-bold">Filter</button>
      <Link className="px-3 py-3 font-bold text-orange" href="/quality/alloy-specifications/new">New draft</Link></form>
    {error ? <p role="alert" className="rounded-xl border border-red-200 p-4 text-red-800">Specifications could not be loaded. Retry after checking the migration and connection.</p> : <RegisterTools><div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th>Alloy / revision</th><th>Status</th><th>Standard reference</th></tr></thead><tbody>{(data ?? []).map(row => <tr key={row.id}><td><Link className="font-bold underline" href={`/quality/alloy-specifications/${row.id}`}>{row.alloy} / {row.revision}</Link></td><td>{row.status}</td><td>{row.source_reference}</td></tr>)}{!data?.length ? <tr><td colSpan={3}>No specifications match. Quality must enter and approve the applicable standard before release.</td></tr> : null}</tbody></table></div></RegisterTools>}
    <nav aria-label="Specification pages" className="flex gap-4"><span>Page {page}; {count ?? "unknown"} revisions</span>{page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}{count != null && page * 10 < count ? <Link href={href(page + 1)}>Next</Link> : null}</nav>
  </div>;
}
