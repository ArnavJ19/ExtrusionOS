import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { type DealerHome, type Search, serviceFilters } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { DealerCatalogue, dealerPath } from "@/components/modules/customer-service/dealer";
import { ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function DealerCataloguePage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await getSessionContext();
  if (!session.dealerId || !["dealer_admin", "dealer_staff"].includes(session.role)) redirect("/dashboard");
  const params = await searchParams;
  const { page, search } = serviceFilters(params);
  const favourites = params.favourites === "true";
  const home = await serviceRpc<DealerHome>("fs_dealer_service", "home", { page, search, favourites_only: favourites });
  return <main className="mx-auto max-w-6xl space-y-5 p-4 sm:p-8">
    <ServiceHeading title="Dealer stock and orders" description={home.data?.slab ? `Your price slab · ${home.data.slab}` : undefined}>
      <Link className={serviceLink} href="/portal/dashboard">Dealer dashboard</Link>
      {home.data?.account_access && <Link className={serviceLink} href={`${dealerPath}/account`}>Account statement</Link>}
      <Link className={serviceLink} href="/dealer-inventory">Dealer ledger</Link>
    </ServiceHeading>
    {home.data ? <DealerCatalogue home={home.data} search={search} page={page} favourites={favourites} /> :
      <Unavailable>Dealer catalogue is unavailable. Refresh or check your dealer assignment.</Unavailable>}
  </main>;
}
