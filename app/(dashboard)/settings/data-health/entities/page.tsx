import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { entityLink } from "@/lib/entities/registry";
import { PageHeader } from "@/components/layout/page-header";

const schema = z.object({ total: z.number().int().nonnegative(), scope: z.string(), rows: z.array(z.object({
  source_table: z.enum(["tasks", "notifications", "documents", "technical_documents", "outbound_messages", "technical_drawings", "stock_custody_events", "inventory_movements"]),
  id: z.string().guid(), entity_type: z.string().nullable(), entity_id: z.string().guid().nullable(),
  state: z.enum(["valid", "unregistered", "missing_source"]), canonical_type: z.string().nullable()
})) });
export default async function EntityReferenceHealthPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; direction?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/dashboard");
  const query = await searchParams;
  const page = Math.min(100000, Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1));
  const q = (query.q ?? "").slice(0, 100);
  const direction = query.direction === "asc" ? "asc" : "desc";
  const db = await createClient();
  const result = await db.rpc("get_entity_reference_health", { p_page: page, p_search: q, p_direction: direction });
  const parsed = schema.safeParse(result.data);
  const href = (next: number, order = direction) => `?${new URLSearchParams({ page: String(next), q, direction: order })}`;
  if (parsed.success && page > Math.max(1, Math.ceil(parsed.data.total / 10))) redirect(href(Math.max(1, Math.ceil(parsed.data.total / 10))));
  return <div className="space-y-5"><PageHeader title="Entity link review" description="Check whether record and stock movement links resolve within this company." />
    <Link className="font-bold underline" href="/settings/data-health">Structural reference health</Link>
    <form className="flex flex-wrap gap-3"><label><span className="form-label">Record type</span><input className="form-input" name="q" defaultValue={q} maxLength={100} /></label><button className="rounded-xl border px-4 font-bold">Search</button></form>
    {result.error || !parsed.success ? <p role="alert">Entity link evidence is unavailable. Reload before relying on these links.</p> : <>
      <p className="text-sm text-slate-600">{parsed.data.scope}</p>
      <Link className="text-sm font-bold underline" href={href(1, direction === "desc" ? "asc" : "desc")}>Recorded date: {direction === "desc" ? "newest first" : "oldest first"}; reverse order</Link>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th>Record</th><th>Source type</th><th>State</th><th>Linked record</th></tr></thead><tbody>{parsed.data.rows.map(row => {
        const link = row.state === "valid" ? entityLink(row.canonical_type, row.entity_id) : null;
        return <tr key={`${row.source_table}:${row.id}`}><td className="break-all">{row.source_table}: {row.id}</td><td>{row.entity_type ?? "Missing type"}</td><td>{row.state.replaceAll("_", " ")}</td><td>{link ? <Link className="font-bold underline" href={link.href}>{link.label}</Link> : row.entity_id ?? "Missing identifier"}</td></tr>;
      })}{!parsed.data.rows.length ? <tr><td colSpan={4}>No recorded references match this search.</td></tr> : null}</tbody></table></div>
      <nav className="flex gap-4" aria-label="Entity reference pages"><span>Page {page}</span>{page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}{page * 10 < parsed.data.total ? <Link href={href(page + 1)}>Next</Link> : null}</nav>
    </>}
  </div>;
}
