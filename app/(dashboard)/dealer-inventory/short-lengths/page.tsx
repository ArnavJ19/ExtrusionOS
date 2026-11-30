import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { StockForm } from "@/components/modules/inventory/warehouse-forms";
import { getSessionContext } from "@/lib/auth";
import { stockQuantity } from "@/lib/inventory/warehouse";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency } from "@/lib/utils/format";

const route = "/dealer-inventory/short-lengths";
const button = "inline-flex min-h-10 items-center rounded-xl border border-slate-200 px-3 text-sm font-bold";
const roles = ["owner", "admin", "sales_manager", "sales", "inventory_manager", "factory_manager", "production_manager", "accounts", "dealer_admin", "dealer_staff"];
const register = z.object({ total: z.number(), rows: z.array(z.object({
  id: z.string(), profile_code: z.string(), profile_name: z.string(), finish: z.string().nullable(), temper: z.string().nullable(),
  piece_length_m: z.number().nullable(), age_days: z.number(), pieces: z.number(), actual_kg: z.number(),
  rate_per_kg: z.number().nullable(), short_length: z.boolean(),
})) });

export default async function ShortLengthsPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const session = await getSessionContext();
  if (!roles.includes(session.role)) redirect("/dashboard");
  const filters = await searchParams;
  const q = typeof filters.q === "string" ? filters.q.trim().slice(0, 100) : "";
  const page = Math.max(1, Math.min(100000, Number.parseInt(filters.page ?? "1", 10) || 1));
  const mayPrice = !session.dealerId && ["owner", "admin"].includes(session.role);
  const db = await createClient();
  const [result, profiles] = await Promise.all([
    db.rpc("get_short_length_market", { p_page: page, p_search: q }),
    mayPrice ? db.from("aluminium_profiles").select("id, profile_code, profile_name").eq("company_id", session.companyId).eq("is_active", true)
      .ilike("profile_code", `%${q}%`).order("profile_code").limit(40) : null,
  ]);
  const data = register.safeParse(result.data);
  return <div className="space-y-4">
    <PageHeader title={session.dealerId ? "Short-length price list" : "Short lengths and clearance"} density="compact"
      backHref={session.dealerId ? "/dealer-inventory" : "/inventory/warehouse?view=offcuts"} backLabel={session.dealerId ? "Dealer inventory" : "Short-length stock"} />
    <form className="flex flex-wrap items-end gap-3 rounded-2xl border bg-white p-4" action={route}>
      <label className="grid flex-1 gap-1 text-sm font-semibold">Search profiles and lengths<input name="q" defaultValue={q} maxLength={100} className="form-input" /></label>
      <button className={button}>Search</button>
    </form>
    {mayPrice ? <details className="rounded-2xl border bg-white p-4"><summary className="mb-2 cursor-pointer font-bold">Approve a clearance price</summary>
      <StockForm command="clearance.rate" submit="Approve rate">
        <label className="grid gap-1 text-sm font-semibold">Profile<select aria-label="Profile" className="form-input" name="profile" required defaultValue="">
          <option value="" disabled>Choose profile</option>{(profiles?.data ?? []).map(profile => <option key={profile.id} value={profile.id}>{profile.profile_code} · {profile.profile_name}</option>)}
        </select></label>
        <label className="grid gap-1 text-sm font-semibold">INR per actual kg<input className="form-input" name="rate" type="number" min="0.01" step="0.01" required /></label>
        <label className="grid gap-1 text-sm font-semibold">Pricing evidence<input className="form-input" name="evidence" minLength={8} maxLength={240} required /></label>
      </StockForm>
    </details> : null}
    {!data.success ? <p role="alert" className="rounded-2xl bg-amber-50 p-4 text-sm font-semibold">The short-length price list is unavailable.</p> :
      <section className="rounded-2xl border bg-white p-4">
        {data.data.rows.length ? <ul className="divide-y">{data.data.rows.map(row => <li key={row.id} className="grid gap-3 py-4 sm:grid-cols-[1.5fr_1fr_1fr]">
          <div><p className="font-bold">{row.profile_code} · {row.profile_name}</p>
            <p className="text-sm text-slate-600">{row.finish ?? "Finish unrecorded"} · {row.temper ?? "Temper unrecorded"}</p>
            {!session.dealerId ? <p className="text-xs text-slate-600">{row.short_length ? "Short length" : "Slow-moving"} · {row.age_days} days</p> : null}</div>
          <div className="text-sm"><p className="font-semibold">{row.pieces} free {row.pieces === 1 ? "piece" : "pieces"}{row.piece_length_m == null ? "" : ` × ${row.piece_length_m} m`}</p><p>{stockQuantity(row.actual_kg)} actual</p></div>
          <p className="text-sm font-semibold">{row.rate_per_kg == null ? "Price approval due" : `${formatCurrency(row.rate_per_kg)} / kg`}</p>
        </li>)}</ul> : <p className="text-sm text-slate-600">No released stock matches the current filters.</p>}
        <nav className="flex flex-wrap items-center gap-3 py-2 text-sm" aria-label="Price list pages">
          <span>{data.data.total} records</span>
          {page > 1 ? <Link className={button} href={`${route}?q=${encodeURIComponent(q)}&page=${page - 1}`}>Previous page</Link> : null}
          {page * 10 < data.data.total ? <Link className={button} href={`${route}?q=${encodeURIComponent(q)}&page=${page + 1}`}>Next page</Link> : null}
        </nav>
      </section>}
  </div>;
}
