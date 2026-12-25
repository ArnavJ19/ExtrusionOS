import { RackAudit } from "@/components/modules/trade/floor-forms";
import { EntryPage } from "@/components/modules/trade/simple";
import { UUID, one, type Query } from "@/components/modules/trade/parts";
import { requireTrade } from "@/lib/trade/server";
export const metadata = { title: "Audit a rack" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) { await requireTrade("labels"); const q = await searchParams, rack = one(q, "rack"); return <EntryPage title="Audit a rack" description="Scan the rack, then every bundle on it." back="/ims/audits" backLabel="Rack audits"><RackAudit rack={UUID.test(rack) ? rack : ""} /></EntryPage>; }
