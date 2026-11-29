"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { repeatLineFields, repeatQuoteDraft, type RepeatedQuoteDraft } from "@/lib/forms/repeat-quote";
import { todayIso } from "@/lib/utils/format";
import { addBusinessDays } from "@/lib/utils/business-date";

type RepeatResult = { success: true; sourceNumber: string; draft: RepeatedQuoteDraft; customer: any; profiles: any[] } | { success: false; error: string };

export async function repeatQuoteAction(input: string, sourceKind: "quote" | "order" = "quote"): Promise<RepeatResult> {
  try {
    const context = await getSessionContext();
    if (!["owner", "admin"].includes(context.role) || !can(context.role, "read", "quotes") || !can(context.role, "create", "quotes")) return { success: false, error: "Only an owner or admin permitted to prepare quotations can repeat priced lines." };
    const id = z.string().uuid().parse(input);
    const supabase = await createClient();
    const quote = sourceKind === "quote" ? await supabase.from("quotes_authorized").select("id, quote_number, customer_id, gst_percent, valid_until, terms_and_conditions, delivery_timeline, payment_terms, notes")
      .eq("company_id", context.companyId).eq("id", id).maybeSingle() : null;
    const order = sourceKind === "order" ? await supabase.from("orders_authorized").select("id, order_number, customer_id, quote_id")
      .eq("company_id", context.companyId).eq("id", id).maybeSingle() : null;
    if (quote?.error || order?.error || (!quote?.data && !order?.data)) throw new Error("Unavailable source");
    if (order?.data?.quote_id) {
      const result = await repeatQuoteAction(order.data.quote_id);
      return result.success ? { ...result, sourceNumber: order.data.order_number } : result;
    }
    const [items, customer, settings] = await Promise.all([
      sourceKind === "quote"
        ? supabase.from("quote_items_authorized").select(repeatLineFields.join(", ")).eq("company_id", context.companyId).eq("quote_id", id).order("created_at").order("id").limit(101)
        : supabase.from("order_items_authorized").select("profile_id,item_description,quantity_pieces,length_per_piece_m,finishing_type,gst_percent")
          .eq("company_id", context.companyId).eq("order_id", id).order("created_at").order("id").limit(101),
      supabase.from("customers").select("id, customer_name, company_name, gst_number, billing_address, shipping_address").eq("company_id", context.companyId)
        .eq("id", (quote?.data ?? order?.data)?.customer_id).eq("is_active", true).is("deleted_at", null).maybeSingle(),
      supabase.from("company_settings_authorized").select("default_quote_validity_days, default_gst_percent, default_conversion_charge_per_kg, default_margin_percent, minimum_margin_percent")
        .eq("company_id", context.companyId).maybeSingle(),
    ]);
    if (items.error || !Array.isArray(items.data) || !items.data.length || items.data.length > 100 || customer.error || !customer.data || settings.error) return { success: false, error: "The source customer or lines are unavailable, or the quotation exceeds 100 lines. Review the source before repeating it." };
    const sourceItems = z.array(z.object({ profile_id: z.string().uuid() }).passthrough()).max(100).parse(items.data);
    const profileIds = [...new Set(sourceItems.map((item) => item.profile_id))];
    const profiles = await supabase.from("aluminium_profiles").select("id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, drawing_revision, drawing_approval_status").eq("company_id", context.companyId).eq("is_active", true).in("id", profileIds).limit(100);
    if (profiles.error || !Array.isArray(profiles.data)) throw new Error("Unavailable profiles");
    const today = todayIso();
    const days = z.number().int().min(0).max(365).catch(15).parse(settings.data?.default_quote_validity_days ?? 15);
    const validUntil = addBusinessDays(today, days);
    const orderLines = sourceKind === "order" ? sourceItems.map((line) => ({
      ...line, billet_rate_per_kg: 0, conversion_charge_per_kg: settings.data?.default_conversion_charge_per_kg ?? 0,
      finishing_charge: 0, packing_charge: 0, transport_charge: 0, other_charges: 0,
      margin_percent: settings.data?.default_margin_percent ?? 0, minimum_margin_percent: settings.data?.minimum_margin_percent ?? 0
    })) : sourceItems;
    const draft = repeatQuoteDraft(quote?.data ?? { customer_id: order?.data?.customer_id, gst_percent: settings.data?.default_gst_percent ?? 18 },
      orderLines, profiles.data, today, validUntil);
    return { success: true, sourceNumber: quote?.data?.quote_number || order?.data?.order_number || "Previous sale", draft, customer: customer.data, profiles: profiles.data };
  } catch { return { success: false, error: "The previous sale could not be repeated. Check current customer and profile availability and verify that the source has exact pieces and cut lengths." }; }
}
