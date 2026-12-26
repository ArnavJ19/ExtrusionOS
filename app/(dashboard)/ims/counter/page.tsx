import { EntryPage } from "@/components/modules/trade/simple";
import { SellForm } from "@/components/modules/trade/sell-form";
import type { Query } from "@/components/modules/trade/parts";
import { pickedLots } from "@/lib/trade/picked";
import { requireTrade } from "@/lib/trade/server";
export const metadata = { title: "Counter sale" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) { await requireTrade("sell"); const q = await searchParams, lots = await pickedLots(q); return <EntryPage title="Counter sale" back="/ims/documents?type=invoice" backLabel="Sales invoices"><SellForm mode="counter" picked={lots} /></EntryPage>; }
