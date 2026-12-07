import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { AlloySpecificationRegister } from "@/components/modules/foundry/foundry-registers";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { normalizeFoundryAlloy } from "@/lib/foundry/workstream";
import { createClient } from "@/lib/supabase/server";

export default async function SpecificationsPage({ searchParams }: { searchParams: Promise<{ page?: string; alloy?: string }> }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "foundry")) redirect("/dashboard");
  const { page, alloy } = await searchParams;
  const number = Math.min(10000, Math.max(1, Number.parseInt(page ?? "1", 10) || 1));
  const filter = normalizeFoundryAlloy(alloy ?? "").slice(0, 40);
  const supabase = await createClient();
  const rows = supabase.from("alloy_specifications").select("id,alloy,revision,standard_reference,limits,status,created_by,approved_by", { count: "exact" }).eq("company_id", context.companyId);
  if (filter) rows.eq("alloy", filter);
  const { data, count, error } = await rows.order("created_at", { ascending: false }).range((number - 1) * 10, number * 10 - 1);
  const href = (value: number) => `?page=${value}&alloy=${encodeURIComponent(filter)}`;
  return <div className="space-y-5">
    <PageHeader title="Alloy specifications" description="Approved chemistry limits and their revision history." backHref="/foundry" backLabel="Foundry" />
    <form className="flex flex-wrap items-end gap-3"><label className="min-w-44"><span className="form-label">Filter by alloy</span>
      <input className="form-input" name="alloy" defaultValue={filter} /></label><button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Apply filter</button></form>
    {error ? <p role="alert">The alloy specifications could not be loaded.</p> : <AlloySpecificationRegister rows={data ?? []} actor={context.userId} role={context.role} />}
    <nav className="flex gap-3 text-sm font-semibold underline" aria-label="Alloy specification pages">
      {number > 1 ? <Link href={href(number - 1)}>Previous</Link> : null}
      {(count ?? 0) > number * 10 ? <Link href={href(number + 1)}>Next</Link> : null}
    </nav>
  </div>;
}
