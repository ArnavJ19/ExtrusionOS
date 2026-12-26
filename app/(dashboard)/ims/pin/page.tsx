import { EntryPage } from "@/components/modules/trade/simple";
import { PinForm } from "@/components/modules/trade/service-forms";
import { Problem, panel } from "@/components/modules/trade/parts";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "My PIN" };
export default async function Page() {
  await requireTrade("view"); const t = await tradeText(), r = await tradeRead("pin");
  return <EntryPage title="My PIN" description="For the shared counter computers of this dealer. Everywhere else you sign in with your password." back="/ims" backLabel="Dashboards">{!r.ok ? <Problem text={r.error} /> : r.data.allowed ? <section className={panel}><PinForm has={r.data.has_pin} /></section> : <p className={panel}>{t("A PIN is for the staff of a dealer. Administrators sign in with their password.")}</p>}</EntryPage>;
}
