import { z } from "zod";
import { DOC_TYPES } from "./model.ts";

const row = z.object({ kind: z.enum(["document", "bundle", "product", "customer"]), id: z.string().guid(), number: z.string(), type: z.string().nullable(), status: z.string().nullable(), detail: z.string().nullable(), unit_id: z.string().guid(), unit: z.string() });
const PATHS = { document: "documents", bundle: "stock", product: "products", customer: "customers" } as const;
/** Dealer records for the search bar. Omalco's people go through the dealer switch, so the right dealer is open when the page loads. */
export function tradeFindResults(data: unknown, dealerLogin: boolean) {
  const parsed = z.array(row).safeParse(data); if (!parsed.success) return [];
  return parsed.data.map(r => { const to = `/ims/${PATHS[r.kind]}/${r.id}`; return { id: r.id, resource: `dealer_${r.kind}`, label: r.kind === "document" ? DOC_TYPES[r.type ?? ""]?.label ?? "Dealer document" : { bundle: "Dealer bundle", product: "Dealer product", customer: "Dealer customer" }[r.kind], title: r.number, detail: [r.detail, dealerLogin ? null : r.unit].filter(Boolean).join(" / "), status: r.status ?? "", href: dealerLogin ? to : `/api/ims/open?unit=${r.unit_id}&to=${encodeURIComponent(to)}` }; });
}
