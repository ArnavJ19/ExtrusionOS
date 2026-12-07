import { z } from "zod";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/layout/page-header";
import { ReferenceValidation } from "@/components/modules/settings/reference-validation";
import { entityLink } from "@/lib/entities/registry";

const identity = z.object({ table: z.string(), column: z.string(), parent: z.string().nullable() });
const healthSchema = z.array(identity.extend({
  constraint: z.string(), validated: z.boolean(), unresolved: z.number().int().nonnegative(), blocker: z.string().optional()
}));
const orphanSchema = identity.extend({
  total: z.number().int().nonnegative(),
  rows: z.array(z.object({ id: z.string().guid(), missing_parent_id: z.string().guid() }))
});

export default async function ReferenceHealthPage({ searchParams }: {
  searchParams: Promise<{ constraint?: string; page?: string }>;
}) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/dashboard");
  const db = await createClient();
  const { constraint, page: rawPage } = await searchParams;
  if (typeof constraint === "string" && /^fs_[a-z0-9_]{1,65}$/.test(constraint)) {
    const page = Math.min(100000, Math.max(1, Number.parseInt(rawPage ?? "1", 10) || 1));
    const result = await db.rpc("get_fs_reference_orphans", { p_constraint: constraint, p_page: page });
    const parsed = orphanSchema.safeParse(result.data);
    const data = parsed.success && !result.error ? parsed.data : null;
    const href = (next: number) => `?${new URLSearchParams({ constraint, page: String(next) })}`;
    const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / 10));
    if (data && page > lastPage) redirect(href(lastPage));
    return <div className="space-y-5">
      <PageHeader title="Unresolved reference records" description={data ? `${data.table}.${data.column}` : undefined} />
      <Link className="font-bold underline" href="/settings/data-health">Back to reference health</Link>
      {!data ? <p role="alert">These records could not be loaded. Check the reference and refresh.</p> : <>
        <p className="text-sm">{data.total} unresolved references. {data.parent ? `Expected parent is ${data.parent}.` : "The maintenance reference needs a confirmed source type."}</p>
        {data.rows.length ? <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table">
          <thead><tr><th scope="col">Record</th><th scope="col">Stored reference</th></tr></thead>
          <tbody>{data.rows.map(row => {
            const link = entityLink(data.table, row.id);
            const recordHref = data.table === "expense_ledger" ? `/expenses/${row.id}` : link?.href;
            return <tr key={row.id}>
              <td className="break-all">{recordHref ? <Link className="font-bold underline" href={recordHref}>{row.id}</Link> : row.id}</td>
              <td className="break-all">{row.missing_parent_id}</td>
            </tr>;
          })}</tbody>
        </table></div> : <p role="status">All references in this group are resolved.</p>}
        <nav className="flex gap-4" aria-label="Unresolved reference pages">
          {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}
          <span>Page {page} of {lastPage}</span>
          {page < lastPage ? <Link href={href(page + 1)}>Next</Link> : null}
        </nav>
      </>}
    </div>;
  }
  const result = await db.rpc("get_fs_reference_health");
  const parsed = healthSchema.safeParse(result.data);
  return <div className="space-y-5"><PageHeader title="Structural reference health" description="Live checks for the FS-116 reference repairs. Historical unresolved links are retained for reconciliation." />
    <ReferenceValidation />
    <Link className="font-bold underline" href="/settings/data-health/entities">Review task, notification, and document source links</Link>
    {result.error || !parsed.success ? <p role="alert">Reference health could not be loaded. Check the migration and retry.</p> : <div className="space-y-3">{parsed.data.map(row => <article key={row.constraint} className="space-y-2 rounded-2xl border bg-white p-4">
      <h2 className="break-all font-bold">{row.table}.{row.column}</h2><p className="text-sm">{row.parent ? `References ${row.parent}; ${row.validated ? "all historical rows validated" : "new rows protected; historical validation pending"}.` : "Canonical parent requires a decision."} Unresolved in this company: {row.unresolved}.</p>
      {row.blocker ? <p role="status" className="text-sm text-amber-800">{row.blocker}</p> : null}
      {row.unresolved > 0 ? <Link className="text-sm font-bold underline" href={`?${new URLSearchParams({ constraint: row.constraint })}`}>Review unresolved records</Link> : null}
    </article>)}</div>}
  </div>;
}
