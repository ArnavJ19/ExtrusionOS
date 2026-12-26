import { EntryPage } from "@/components/modules/trade/simple";
import { ProductForm } from "@/components/modules/trade/master-forms";
import { one, panel, type Query } from "@/components/modules/trade/parts";
import { requireTrade } from "@/lib/trade/server";
export const metadata = { title: "New product" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) { await requireTrade("master"); const accessory = one(await searchParams, "kind") === "accessory"; return <EntryPage title={accessory ? "New accessory" : "New section"} back="/ims/products" backLabel="Products"><section className={panel}><ProductForm accessory={accessory} /></section></EntryPage>; }
