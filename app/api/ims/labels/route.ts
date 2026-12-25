import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { appUrl } from "@/lib/communications/delivery-server";
import { can } from "@/lib/trade/model";
import { LABEL_SIZES, tradeLabelsPdf, type LabelSize, type TradeLabel } from "@/lib/trade/pdf";
import { tradeContext, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** QR labels for up to 60 bundles, one location, or the coded pieces of one bundle, sized for thermal or office printers. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, size = (q.get("size") ?? "100x50") as LabelSize, ids = z.array(z.string().guid()).min(1).max(60).safeParse((q.get("ids") ?? "").split(",").filter(Boolean)), place = z.string().guid().safeParse(q.get("location")), lot = z.string().guid().safeParse(q.get("pieces")), range = z.object({ from: z.coerce.number().int().min(1).max(100000), to: z.coerce.number().int().min(1).max(100000) }).safeParse({ from: q.get("from") || 1, to: q.get("to") || 100000 });
  if (!Object.hasOwn(LABEL_SIZES, size) || (!ids.success && !place.success && !lot.success) || !range.success) return NextResponse.json({ error: "Choose the bundles and a label size." }, { status: 400 });
  await getSessionContext();
  const ctx = await tradeContext();
  if (!ctx.ok || !can(ctx.data, "labels")) return NextResponse.json({ error: "Your role does not print labels." }, { status: 403 });
  const labels: TradeLabel[] = [];
  if (lot.success) {
    const [r, p] = await Promise.all([tradeRead("lot.get", { id: lot.data }), tradeRead("pieces", { id: lot.data, labels: true, size: 200, ...range.data })]);
    if (!r.ok || !p.ok) return NextResponse.json({ error: r.ok ? !p.ok && p.error : r.error }, { status: 403 });
    if (p.data.total > 200) return NextResponse.json({ error: "Print at most 200 labels at once. Choose a smaller range." }, { status: 400 });
    if (!p.data.rows.length) return NextResponse.json({ error: "No piece in this range has a code." }, { status: 404 });
    const d = r.data, l = d.lot;
    for (const x of p.data.rows) labels.push({ code: x.code, sku: d.sku, name: d.name, finish: [d.finish, d.colour].filter(Boolean).join(" ") || null, length_mm: l.length_mm, qty: 1, uom: d.uom, kg: Number(l.qty) ? Number(l.kg) / Number(l.qty) : 0, weight_basis: "theoretical", batch: l.batch_no, site: d.site, token: x.token });
  } else if (place.success) {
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
