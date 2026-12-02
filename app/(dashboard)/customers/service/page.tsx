import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { commercialRoles, integrationRoles, orderServiceRoles, type DealerDetail, type DealerOptions, type Integrations,
  type Search, serviceFilters, serviceHref, type StaffOrder } from "@/lib/customer-service/models";
import { serviceRpc, webhookDestinations } from "@/lib/customer-service/server";
import { CustomerIntegrations, StaffOrderService } from "@/components/modules/customer-service/staff";
import { DealerSetup } from "@/components/modules/customer-service/dealer";
import { Pagination, Panel, Row, SearchForm, ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

const path = "/customers/service";
type OrderOption = { id: string; order_number: string; customer: string };

export default async function CustomerServiceWorkspace({ searchParams }: { searchParams: Promise<Search> }) {
  const context = await getSessionContext();
  if (context.dealerId || !orderServiceRoles.includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const filters = serviceFilters(params);
  const canDealers = commercialRoles.includes(context.role);
  const canIntegrate = integrationRoles.includes(context.role);
  const tab = params.tab === "dealers" && canDealers ? "dealers" : params.tab === "integrations" && canIntegrate ? "integrations" : "orders";
  return <main className="space-y-5">
    <ServiceHeading title="Customer and dealer service">
      <Link className={serviceLink} href={path}>Customer orders</Link>
      {canDealers && <Link className={serviceLink} href={serviceHref(path, { tab: "dealers" })}>Dealer setup</Link>}
      {canIntegrate && <Link className={serviceLink} href={serviceHref(path, { tab: "integrations" })}>API and webhooks</Link>}
    </ServiceHeading>
    {tab === "orders" && <StaffOrders filters={filters} role={context.role} />}
    {tab === "dealers" && <Dealers filters={filters} canLink={canIntegrate} />}
    {tab === "integrations" && <IntegrationsPanel filters={filters} company={context.companyId} />}
  </main>;
}

async function StaffOrders({ filters, role }: { filters: ReturnType<typeof serviceFilters>; role: string }) {
  const { order, page, search } = filters;
  if (order) {
    const detail = await serviceRpc<StaffOrder>("fs_service_staff_orders", "detail", { order_id: order });
    return <><Link className={serviceLink} href={path}>Back to customer order register</Link>
      {detail.data ? <StaffOrderService key={detail.data.id} order={detail.data} role={role} /> : <Unavailable>Order unavailable.</Unavailable>}</>;
  }
  const queue = await serviceRpc<{ orders: OrderOption[] }>("fs_service_staff_orders", "queue", { page, search });
  return <Panel title="Customer order register">
    <SearchForm path={path} search={search} label="Order number" />
    {queue.data ? <ul className="space-y-2">{queue.data.orders.map(o => <Row key={o.id}>
      <Link className={serviceLink} href={serviceHref(path, { order: o.id })}>{o.order_number}</Link><span>{o.customer}</span>
    </Row>)}</ul> : <Unavailable>The order register could not be loaded.</Unavailable>}
    {queue.data?.orders.length === 0 && <p className="text-sm text-slate-600">No matching orders.</p>}
    <Pagination path={path} page={page} next={queue.data?.orders.length === 10} filters={{ search }} />
  </Panel>;
}

async function Dealers({ filters, canLink }: { filters: ReturnType<typeof serviceFilters>; canLink: boolean }) {
  const { dealer, search, page } = filters;
  const [options, detail] = await Promise.all([
    serviceRpc<DealerOptions>("fs_dealer_service_admin", "options", { search }),
    dealer ? serviceRpc<DealerDetail>("fs_dealer_service_admin", "detail", { dealer, page }) : null
  ]);
  if (!options.data || (dealer && !detail?.data)) return <Unavailable>Dealer setup is unavailable for this selection.</Unavailable>;
  return <>
    <Panel title={options.data.dealers.find(d => d.id === dealer)?.dealer_name ?? "Choose a dealer"}>
      {dealer ? <><SearchForm path={path} search={search} filters={{ tab: "dealers", dealer }} label="Filter profile options" />
        <Link className={serviceLink} href={serviceHref(path, { tab: "dealers" })}>Choose another dealer</Link></> :
        <ul className="space-y-2">{options.data.dealers.map(d => <Row key={d.id}>
          <Link className={serviceLink} href={serviceHref(path, { tab: "dealers", dealer: d.id })}>{d.dealer_name}</Link><span>{d.dealer_code}</span>
        </Row>)}</ul>}
    </Panel>
    {dealer && detail?.data && <>
      <DealerSetup key={dealer} options={options.data} detail={detail.data} dealer={dealer} canLink={canLink} />
      <Pagination path={path} page={page} next={detail.data.rates.length === 10} filters={{ tab: "dealers", dealer, search }} />
    </>}
  </>;
}

async function IntegrationsPanel({ filters, company }: { filters: ReturnType<typeof serviceFilters>; company: string }) {
  const { customer, search } = filters;
  if (customer) {
    const data = await serviceRpc<Integrations>("fs_customer_integration_admin", "list", { customer });
    return <><Link className={serviceLink} href={serviceHref(path, { tab: "integrations" })}>Choose another customer</Link>
      {data.data ? <CustomerIntegrations key={customer} record={data.data} customer={customer}
        destinations={webhookDestinations(company, customer).map(d => d.label)} /> : <Unavailable>Customer integration unavailable.</Unavailable>}</>;
  }
  const customers = await serviceRpc<{ id: string; name: string }[]>("fs_customer_integration_admin", "customers", { search });
  return <Panel title="Choose an integration customer">
    <SearchForm path={path} search={search} filters={{ tab: "integrations" }} label="Customer name" />
    {customers.data ? <ul className="space-y-2">{customers.data.map(c => <Row key={c.id}>
      <Link className={serviceLink} href={serviceHref(path, { tab: "integrations", customer: c.id })}>{c.name}</Link>
    </Row>)}</ul> : <Unavailable>The customer list is unavailable.</Unavailable>}
  </Panel>;
}
