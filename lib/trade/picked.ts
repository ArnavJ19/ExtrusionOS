import "server-only";
import { tradeRead } from "./server";
import type { Query } from "@/components/modules/trade/parts";

/** The bundles a person collected on the scan page, read again as they stand now. One that is gone, sold or held is left out. */
export async function pickedLots(q: Query): Promise<Record<string, any>[]> {
  const codes = [...new Set((typeof q.lots === "string" ? q.lots : "").split(",").filter(c => /^[A-Z0-9][A-Z0-9-]{2,39}$/.test(c)))].slice(0, 60); if (!codes.length) return [];
  const found = await Promise.all(codes.map(code => tradeRead("scan", { code })));
  const lots = found.flatMap(r => r.ok && r.data.kind === "lot" && r.data.status === "available" && Number(r.data.qty) > Number(r.data.reserved) ? [{ ...r.data, free: Number(r.data.qty) - Number(r.data.reserved), kind: r.data.uom === "pcs" ? "profile" : "accessory" }] : []);
  return lots.filter(l => l.site_id === lots[0].site_id);
}
