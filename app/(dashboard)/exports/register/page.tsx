import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { type CommercialOptions, type ExportOrder, exportRoles, type Search, serviceFilters, serviceHref } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { ExportEditor, exportPath, ExportRegister } from "@/components/modules/customer-service/commercial";
import { SearchForm, ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function ExportRegisterPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await getSessionContext();
  if (session.dealerId || !exportRoles.includes(session.role)) redirect("/dashboard");
  const params = await searchParams;
  const { id, order, quote, page, search } = serviceFilters(params);
  const creating = params.new === "1";
  const records = await serviceRpc<{ rows: ExportOrder[] }>("fs_commercial_register", "list",
    id ? { id } : creating ? {} : { order, quote, page, search }, "export");
  if (records.error?.code === "42501") redirect("/exports");
  const record = id ? records.data?.rows[0] : undefined;
  const options = id || creating ? await serviceRpc<CommercialOptions>("fs_commercial_register", "options", {
    order: record?.order_id ?? order, quote: record?.quote_id ?? quote, search
  }, "export") : null;
  return <main className="space-y-5">
    <ServiceHeading title={record ? `${record.export_customer_name} · ${record.destination_country}` : "Export register"}>
      {id || creating ? <Link className={serviceLink} href={exportPath}>Export orders</Link> :
        <Link className={serviceLink} href={serviceHref(exportPath, { new: 1, order, quote })}>New export order</Link>}
      <Link className={serviceLink} href="/exports">Export overview</Link>
    </ServiceHeading>
    {records.data ? id || creating ? (options?.data && (record || creating) ? <>
      <SearchForm path={exportPath} search={search} filters={{ id, order, quote, new: creating ? "1" : undefined }} label="Find a quotation or order" />
      <ExportEditor key={record?.id ?? "new"} record={record} options={options.data} order={order} quote={quote}
        canVerify={["owner", "admin", "dispatch_manager"].includes(session.role)} />
    </> : <Unavailable>Export record unavailable.</Unavailable>) :
      <ExportRegister rows={records.data.rows} page={page} search={search} order={order} quote={quote} /> :
        <Unavailable>The export register is unavailable.</Unavailable>}
  </main>;
}
