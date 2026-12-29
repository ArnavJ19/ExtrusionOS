import type { SupabaseClient } from "@supabase/supabase-js";

export type InventoryOverviewItem = { id: string; item_code: string | null; item_name: string | null; item_category: string | null; current_stock: number | null; reorder_level: number | null; unit: string | null };
const STEP = 1000;

/** Every inventory item, read in steps because one database reply holds at most 1,000 rows; counts and the low-stock ranking need them all. */
export async function loadInventoryItems(supabase: Pick<SupabaseClient, "from">, companyId: string): Promise<InventoryOverviewItem[]> {
  const items: InventoryOverviewItem[] = [];
  for (let start = 0; ; start += STEP) {
    const { data, error } = await supabase.from("inventory_items").select("id, item_code, item_name, item_category, current_stock, reorder_level, unit")
      .eq("company_id", companyId).order("id").range(start, start + STEP - 1);
    if (error) throw new Error("Could not load the inventory items.");
    items.push(...(data ?? []) as InventoryOverviewItem[]);
    if ((data ?? []).length < STEP) return items;
  }
}
