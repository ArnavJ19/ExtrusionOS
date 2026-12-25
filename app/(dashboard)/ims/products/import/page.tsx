import { AccessoryImport } from "@/components/modules/trade/accessory-import";
import { EntryPage } from "@/components/modules/trade/simple";
import { requireTrade } from "@/lib/trade/server";
export const metadata = { title: "Accessories from a list" };
export default async function Page() { await requireTrade("master"); return <EntryPage title="Accessories from a list" description="The whole list is checked first. It is saved only when every row is right." back="/ims/products?kind=accessory" backLabel="Products"><div className="max-w-3xl"><AccessoryImport /></div></EntryPage>; }
