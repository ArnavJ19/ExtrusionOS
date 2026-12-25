import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { appUrl } from "@/lib/communications/delivery-server";
import { can } from "@/lib/trade/model";
import { LABEL_SIZES, tradeLabelsPdf, type LabelSize, type TradeLabel } from "@/lib/trade/pdf";
import { tradeContext, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** QR labels for up to 60 bundles (or one location), sized for thermal or office printers. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, size = (q.get("size") ?? "100x50") as LabelSize, ids = z.array(z.string().guid()).min(1).max(60).safeParse((q.get("ids") ?? "").split(",").filter(Boolean)), place = z.string().guid().safeParse(q.get("location"));
  if (!Object.hasOwn(LABEL_SIZES, size) || (!ids.success && !place.success)) return NextResponse.json({ error: "Choose the bundles and a label size." }, { status: 400 });
  await getSessionContext();
  const ctx = await tradeContext();
  if (!ctx.ok || !can(ctx.data, "labels")) return NextResponse.json({ error: "Your role does not print labels." }, { status: 403 });
  const labels: TradeLabel[] = [];
  if (place.success) {
    const r = await tradeRead("locations"), l = r.ok ? r.data.rows.find((x: any) => x.id === place.data) : null;
    if (!l?.token) return NextResponse.json({ error: "That location is not available to you." }, { status: 404 });
    labels.push({ code: l.name ?? "", sku: l.code, name: l.site, finish: null, length_mm: null, qty: l.capacity_bundles ?? 0, uom: "bundles capacity", kg: 0, weight_basis: "none", batch: null, site: l.site, token: l.token });
  } else for (const r of await Promise.all((ids.data ?? []).map(id => tradeRead("lot.get", { id })))) {
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 403 });
    const d = r.data, l = d.lot;
    labels.push({ code: l.lot_code, sku: d.sku, name: d.name, finish: [d.finish, d.colour].filter(Boolean).join(" ") || null, length_mm: l.length_mm, qty: l.qty, uom: d.uom, kg: Number(l.kg), weight_basis: l.weight_basis, batch: l.batch_no, site: d.site, token: d.token });
  }
  const bytes = await tradeLabelsPdf(labels, size, appUrl(), nodeFontLoader);
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="labels.pdf"', "Cache-Control": "private, no-store" } });
}
