import Link from "next/link";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { entityLink } from "@/lib/entities/registry";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import type { SessionContext } from "@/types/app";

export async function ProfilePricingHistory({ id, context }: { id: string; context: SessionContext }) {
  const mayReadMargin = ["owner", "admin", "accounts"].includes(context.role);
  if (!mayReadMargin && !["sales", "sales_manager"].includes(context.role)) return null;
  const supabase = await createClient();
  const lines = await supabase.from("quote_items_authorized").select("id,quote_id,created_at,price_per_kg,estimated_profit_percent")
    .eq("company_id", context.companyId).eq("profile_id", id).order("created_at", { ascending: false }).order("id").limit(10);
  const quoteIds = [...new Set((lines.data ?? []).map(line => line.quote_id))];
  const quotes = quoteIds.length ? await supabase.from("quotes_authorized").select("id,quote_number,status").eq("company_id", context.companyId).in("id", quoteIds) : { data: [], error: null };
  const numbers = new Map((quotes.data ?? []).map(quote => [quote.id, quote.quote_number]));
  const rows = (lines.data ?? []).filter(line => numbers.has(line.quote_id));
  return <Card><CardHeader><h2 className="section-title">Recent quotation pricing</h2></CardHeader><CardContent>
    {lines.error || quotes.error ? <p role="status" className="text-sm text-amber-900">Pricing history could not be loaded. Refresh to retry.</p>
      : rows.length ? <ul className="divide-y">{rows.map(row => <li key={row.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3 text-sm">
        <Link href={entityLink("quote", row.quote_id)!.href} className="font-semibold underline">{numbers.get(row.quote_id)}</Link>
        <span>{formatDate(row.created_at)}</span>
        <span>{row.price_per_kg == null ? "Rate unavailable" : `${formatCurrency(row.price_per_kg)} per kg`}</span>
        {mayReadMargin && row.estimated_profit_percent != null ? <span>Quoted margin {formatFixedDecimal(Number(row.estimated_profit_percent), 1)}%</span> : null}
      </li>)}</ul> : <p className="text-sm text-slate-600">No quote lines are available for this profile.</p>}
  </CardContent></Card>;
}
