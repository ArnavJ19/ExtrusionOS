import Link from "next/link";
import { notFound } from "next/navigation";
import { type Search, serviceFilters, type Statement } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { AccountStatement } from "@/components/modules/customer-service/portal";
import { ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function DealerStatementPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { page } = serviceFilters(await searchParams);
  const statement = await serviceRpc<Statement>("fs_dealer_service", "statement", { page });
  if (statement.error?.code === "42501") notFound();
  return <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
    <ServiceHeading title="Dealer account statement"><Link className={serviceLink} href="/portal/dealer">Dealer stock and orders</Link></ServiceHeading>
    {statement.data ? <AccountStatement statement={statement.data} page={page} source="dealer" /> :
      <Unavailable>Your dealer statement is unavailable.</Unavailable>}
  </main>;
}
