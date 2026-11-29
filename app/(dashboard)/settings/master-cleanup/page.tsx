import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { masterFieldLabels, masterFilter, type GovernedMasterField, type MasterReviewValue, type MasterType } from "@/lib/database/master-contracts";
import { readMasterGovernance } from "@/lib/database/master-data";
import { formatCurrency } from "@/lib/utils/format";
import { MasterCleanup } from "@/components/modules/master-cleanup";
import { MasterChangeForm, MasterReviewForm } from "@/components/modules/settings/master-governance-forms";

const masterOptions: Record<MasterType, { label: string; href: string; fields?: GovernedMasterField[] }> = {
  customers: { label: "Customers", href: "/customers", fields: ["gst_number"] },
  vendors: { label: "Vendors", href: "/vendors" },
  aluminium_profiles: { label: "Profiles", href: "/profiles", fields: ["section_weight_kg_per_m", "allowed_alloys"] },
  dies: { label: "Dies", href: "/dies" }
};
const linkStyle = "inline-flex min-h-10 items-center rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50";
const sectionStyle = "space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5";
const filterStyle = "mt-1 block min-h-10 rounded-lg border border-slate-300 px-2";

function formatValue(value: MasterReviewValue) {
  if (value === null || value === "") return "Unset";
  if (Array.isArray(value)) return value.join(", ") || "None listed";
  if (typeof value === "object") return `${formatCurrency(value.credit_limit)} / ${value.credit_days ?? "Invoice due date"} credit / ${value.grace_days} days grace`;
  return String(value);
}

export default async function MasterCleanupPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const c = await getSessionContext();
  if (c.dealerId || !["owner", "admin"].includes(c.role)) redirect("/dashboard");
  const filters = masterFilter.parse(await searchParams);
  const option = masterOptions[filters.master];
  const data = await readMasterGovernance(filters).catch(() => null);
  const href = (key: "page" | "reviewPage", n: number) =>
    `/settings/master-cleanup?${new URLSearchParams({ master: filters.master, q: filters.q, scope: filters.scope,
      page: String(filters.page), reviewPage: String(filters.reviewPage), [key]: String(n) })}`;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="space-y-3">
        <p className="text-sm font-semibold text-slate-600">Company settings</p>
        <h1 className="text-2xl font-bold text-slate-950 sm:text-3xl">Master data governance</h1>
        <p className="text-sm text-slate-600">Review incomplete master records, duplicate identities and changes to critical fields.</p>
        <nav aria-label="Master data tools" className="flex flex-wrap gap-2">
          <Link className={linkStyle} href="/settings/data/import">Import masters</Link>
          <Link className={linkStyle} href="/settings/data-health">Reference health</Link>
        </nav>
      </header>
      {data ? (
        <>
          <section aria-label="Business calendar" className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-3">
            <div><p className="text-slate-600">Business date (IST)</p><strong>{data.calendar.today}</strong></div>
            <div><p className="text-slate-600">Current shift</p><strong>{data.calendar.shift ? `${data.calendar.shift.code} / ${data.calendar.shift.shift_date}` : "No scheduled shift"}</strong></div>
            <div><p className="text-slate-600">Financial year</p><strong>{data.calendar.financial_year.label}</strong></div>
          </section>
          <section className={sectionStyle} aria-labelledby="worklist">
            <div>
              <h2 id="worklist" className="text-lg font-semibold">Master completeness</h2>
              <p className="text-sm text-slate-600">{data.worklist.incomplete} incomplete of {data.worklist.active} active {option.label.toLowerCase()} in this search.</p>
            </div>
            <form className="flex flex-wrap items-end gap-3">
              <label className="text-sm font-medium">Master
                <select name="master" defaultValue={filters.master} className={filterStyle}>
                  {Object.entries(masterOptions).map(([key, entry]) => <option key={key} value={key}>{entry.label}</option>)}
                </select>
              </label>
              <label className="text-sm font-medium">Search
                <input name="q" defaultValue={filters.q} maxLength={80} className={filterStyle} />
              </label>
              <label className="text-sm font-medium">Show
                <select name="scope" defaultValue={filters.scope} className={filterStyle}>
                  <option value="incomplete">Incomplete records</option><option value="all">All active records</option>
                </select>
              </label>
              <button className={linkStyle}>Apply filters</button>
            </form>
            {data.worklist.items.length ? (
              <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
                {data.worklist.items.map(row => (
                  <li key={row.id} className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(12rem,0.9fr)] sm:items-start">
                    <div>
                      <Link href={`${option.href}/${row.id}`} className="font-semibold text-slate-950 underline-offset-4 hover:underline">{row.label}</Link>
                      {row.reference ? <p className="text-sm text-slate-600">{row.reference}</p> : null}
                    </div>
                    <div className="text-sm">
                      <span className={row.completeness < 100 ? "font-semibold text-amber-800" : "font-semibold text-emerald-800"}>{row.completeness}% complete</span>
                      <p className="text-slate-600">{row.missing.length ? row.missing.join(", ") : "All required fields present"}</p>
                    </div>
                    {option.fields ? <MasterChangeForm id={row.id} fields={option.fields} /> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">No records match these filters.</p>}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {filters.page > 1 ? <Link className={linkStyle} href={href("page", filters.page - 1)}>Previous records</Link> : null}
              <span>Page {filters.page}</span>
              {filters.page * 10 < data.worklist.total ? <Link className={linkStyle} href={href("page", filters.page + 1)}>Next records</Link> : null}
            </div>
          </section>
          <section className={sectionStyle} aria-labelledby="change-queue">
            <h2 id="change-queue" className="text-lg font-semibold">Critical change reviews</h2>
            {data.reviews.length ? (
              <ul className="space-y-3">
                {data.reviews.map(review => (
                  <li key={review.id} className="rounded-xl border border-slate-200 p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold">{review.master_name} / {masterFieldLabels[review.field]}</h3>
                      <span className={`rounded-md px-2 py-1 font-medium capitalize ${review.status === "pending" ? "bg-amber-50 text-amber-900" : "bg-slate-100 text-slate-800"}`}>{review.status}</span>
                    </div>
                    <dl className="my-2 grid grid-cols-2 gap-3">
                      <div><dt className="text-slate-600">Previous value</dt><dd>{formatValue(review.previous_value)}</dd></div>
                      <div><dt className="text-slate-600">Proposed value</dt><dd>{formatValue(review.proposed_value)}</dd></div>
                    </dl>
                    <p>{review.reason}</p>
                    {review.status === "pending" && (review.requested_by === c.userId
                      ? <p className="mt-3 text-slate-600">Awaiting a different administrator.</p>
                      : <MasterReviewForm id={review.id} />)}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-600">No change requests on this page.</p>}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {filters.reviewPage > 1 ? <Link className={linkStyle} href={href("reviewPage", filters.reviewPage - 1) + "#change-queue"}>Previous reviews</Link> : null}
              {data.reviews.length === 10 ? <Link className={linkStyle} href={href("reviewPage", filters.reviewPage + 1) + "#change-queue"}>Next reviews</Link> : null}
            </div>
          </section>
        </>
      ) : <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">The master worklist or calendar returned an error. Reload this page to try again.</p>}
      <details className={sectionStyle}>
        <summary className="cursor-pointer font-semibold">Find and consolidate duplicates</summary>
        <MasterCleanup key={`${c.companyId}:${c.userId}`} userId={c.userId} />
      </details>
    </div>
  );
}
