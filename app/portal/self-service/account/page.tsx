import Link from "next/link";
import { type Search, serviceFilters, type Statement } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { AccountStatement, portalPath } from "@/components/modules/customer-service/portal";
import { ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function CustomerStatementPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { page } = serviceFilters(await searchParams);
  const statement = await serviceRpc<Statement>("fs_customer_service", "statement", { page });
  return <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
    <ServiceHeading title="Account statement"><Link className={serviceLink} href={portalPath}>Your orders</Link></ServiceHeading>
    {statement.data ? <AccountStatement statement={statement.data} page={page} source="customer" /> :
      <Unavailable>Your account statement is unavailable.</Unavailable>}
  </main>;
}
