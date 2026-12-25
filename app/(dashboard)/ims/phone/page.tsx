import Link from "next/link";
import { EntryPage } from "@/components/modules/trade/simple";
import { PhoneAlerts } from "@/components/modules/trade/phone-alerts";
import { Problem, panel } from "@/components/modules/trade/parts";
import { providerStatus } from "@/lib/communications/delivery-server";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Alerts on this phone" };
export default async function Page() {
  const ctx = await requireTrade("view"), t = await tradeText();
  if (ctx.hq) return <EntryPage title="Alerts on this phone" back="/ims" backLabel="Dashboards"><p className={panel}>{t("Omalco's own people switch phone alerts on in their notification settings.")} <Link className="inline-flex min-h-11 items-center font-bold underline" href="/notifications/preferences">{t("Open the notification settings")}</Link></p></EntryPage>;
  const r = await tradeRead("push");
  return <EntryPage title="Alerts on this phone" description="Your alerts and tasks reach this phone even when the system is closed." back="/ims" backLabel="Dashboards">{r.ok ? <PhoneAlerts publicKey={providerStatus().push_public_key} rows={r.data.rows} /> : <Problem text={r.error} />}</EntryPage>;
}
