import Link from "next/link";
import { redirect } from "next/navigation";
import { type OrderCard, type Search, serviceFilters } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { CustomerOrderList, portalPath } from "@/components/modules/customer-service/portal";
import { Pagination, Panel, SearchForm, ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function SelfServicePage({ searchParams }: { searchParams: Promise<Search> }) {
  const { page, search } = serviceFilters(await searchParams);
  const identity = await serviceRpc<{ name: string }>("portal_self_service_command", "identity.load", {});
  if (!identity.data) redirect("/access-suspended");
  const orders = await serviceRpc<{ items: OrderCard[] }>("portal_self_service_command", "orders.list", { page, search });
  return <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
    <ServiceHeading title="Your orders" description={`Signed in as ${identity.data.name}`}>
      <Link className={serviceLink} href={`${portalPath}/account`}>Account statement</Link>
      <Link className={serviceLink} href={`${portalPath}/responses`}>Delivery requests</Link>
    </ServiceHeading>
    <Panel title="Order register">
      <SearchForm path={portalPath} search={search} label="Order number" />
      {!orders.data ? <Unavailable>Your orders could not be loaded. Refresh to try again.</Unavailable> :
        orders.data.items.length ? <CustomerOrderList orders={orders.data.items} /> : <p className="text-sm">No matching orders.</p>}
      <Pagination path={portalPath} page={page} next={orders.data?.items.length === 10} filters={{ search }} />
    </Panel>
    <footer className="text-sm"><Link className="underline" href="/privacy">Privacy notice</Link></footer>
  </main>;
}
