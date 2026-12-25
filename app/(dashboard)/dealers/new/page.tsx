import { EntryPage } from "@/components/modules/trade/simple";
import { AddDealer } from "@/components/modules/trade/dealer-forms";
import { one, panel, type Query } from "@/components/modules/trade/parts";
import { getSessionContext } from "@/lib/auth";
import { tradeRead } from "@/lib/trade/server";
export const metadata = { title: "Add a dealer" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const [q, session] = await Promise.all([searchParams, getSessionContext()]), id = one(q, "dealer"), r = id ? await tradeRead("dealers") : null, existing = r?.ok ? r.data.rows.find((d: any) => d.dealer_id === id && d.status === "no_system") : undefined;
  return <EntryPage title={existing ? `Give ${existing.name} its own system` : "Add a dealer"} description="The dealer gets a complete inventory and billing system at once. Create its owner's login on the next page." back="/dealers" backLabel="Dealers"><section className={panel}><AddDealer existing={existing} owner={session.role === "owner"} /></section></EntryPage>;
}
