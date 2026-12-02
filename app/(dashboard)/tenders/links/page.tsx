import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { commercialRoles, type CommercialOptions, type Search, serviceFilters, type TenderLink } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { TenderEditor, tenderPath, TenderRegister } from "@/components/modules/customer-service/commercial";
import { SearchForm, ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function TenderLinkRegisterPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await getSessionContext();
  if (session.dealerId || !commercialRoles.includes(session.role)) redirect("/dashboard");
  const { id, order, quote, page, search } = serviceFilters(await searchParams);
  const records = await serviceRpc<{ rows: TenderLink[] }>("fs_commercial_register", "list", id ? { id } : { order, quote, page, search }, "tender");
  if (records.error?.code === "42501") redirect("/tenders");
  const record = id ? records.data?.rows[0] : undefined;
  const options = record ? await serviceRpc<CommercialOptions>("fs_commercial_register", "options", { search,
    order: record.converted_order_id, quote: record.quote_id }, "tender") : null;
  return <main className="space-y-5">
    <ServiceHeading title="Tender quotation and order links">
      {id && <Link className={serviceLink} href={tenderPath}>Tender links</Link>}
      <Link className={serviceLink} href="/tenders">Tender register</Link>
    </ServiceHeading>
    {records.data ? id ? (record && options?.data ? <>
      <SearchForm path={tenderPath} search={search} filters={{ id }} label="Find a quotation or order" />
      <TenderEditor record={record} options={options.data} />
    </> : <Unavailable>Tender unavailable.</Unavailable>) :
      <TenderRegister rows={records.data.rows} page={page} search={search} order={order} quote={quote} /> :
        <Unavailable>The tender register is unavailable.</Unavailable>}
  </main>;
}
