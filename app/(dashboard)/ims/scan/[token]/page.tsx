import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ScanResult } from "@/components/modules/trade/lot-forms";
import { Problem } from "@/components/modules/trade/parts";
import { can } from "@/lib/trade/model";
import { openDealer, requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
import { logScan } from "@/lib/trade/bi/scan-log";
export const metadata = { title: "Scanned label" };
/** Where the QR on a label points. The label holds only this link, so the figures are always the live ones. */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const t = await tradeText();
  const { token } = await params, ctx = await requireTrade("view"), r = await tradeRead("scan", { code: decodeURIComponent(token).slice(0, 200) });
  if (r.ok && r.data.kind === "other") redirect(openDealer(r.data.unit_id, `/ims/scan/${encodeURIComponent(token)}`));
  if (!r.ok || r.data.kind !== "other") await logScan(ctx.unit.id, token, r.ok ? r.data : null);
  if (r.ok && r.data.kind === "document") redirect(`/ims/documents/${r.data.id}`);
  return <><PageHeader density="compact" title={t("Scanned label")} backHref="/ims/scan" backLabel={t("Scan another")} /><div className="mx-auto max-w-xl">{r.ok ? <ScanResult r={r.data} canSell={can(ctx, "sell")} /> : <Problem text={r.error} />}</div></>;
}
