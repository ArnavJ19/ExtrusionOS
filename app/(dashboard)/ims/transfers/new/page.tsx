import { EntryPage } from "@/components/modules/trade/simple";
import { TransferForm } from "@/components/modules/trade/stock-forms";
import { UUID, one, type Query } from "@/components/modules/trade/parts";
import { pickedLots } from "@/lib/trade/picked";
import { requireTrade } from "@/lib/trade/server";
export const metadata = { title: "New transfer" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) { await requireTrade("transfer"); const q = await searchParams, id = (k: string) => UUID.test(one(q, k)) ? one(q, k) : ""; const lots = await pickedLots(q); return <EntryPage title="New stock transfer" description="The bundles are held until the transfer leaves or is cancelled." back="/ims/documents?type=transfer" backLabel="Stock transfers"><TransferForm from={id("from")} to={id("to")} product={one(q, "product").slice(0, 60)} picked={lots} /></EntryPage>; }
